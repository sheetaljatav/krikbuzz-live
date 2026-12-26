import { createServer, type IncomingMessage, type Server } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import compression from "compression";
import { providersFor, type AiFeature, type Config } from "./config.ts";
import type { Db } from "./db.ts";
import type { Ball, ChatMessage, MatchView, User } from "../shared/types.ts";
import { BUCKETS } from "../shared/types.ts";
import { Auth } from "./auth.ts";
import { createBus } from "./bus.ts";
import { HttpError } from "./errors.ts";
import { Hub } from "./hub.ts";
import { Matches } from "./matches.ts";
import { Mutes, muteInfo } from "./mutes.ts";
import { Push } from "./push.ts";
import { RateLimiter } from "./ratelimit.ts";
import { Simulator } from "./simulator.ts";
import { OUTCOMES } from "./engine.ts";
import { createLlm, type Budget, type Llm } from "./ai/llm.ts";
import { dailyBudget } from "./ai/budget.ts";
import { moderate } from "./ai/moderation.ts";
import { ask, RouteCache } from "./ai/ask.ts";

export interface App { server: Server; hub: Hub; matches: Matches; simulator: Simulator; ai: Record<AiFeature, Llm>; close(): Promise<void> }

/** Builds one instance. Tests build several on one database to check scale-out. */
export async function createApp(config: Config, db: Db): Promise<App> {
  const client = (feature: AiFeature, budget?: Budget) => createLlm(providersFor(config, feature), budget);
  const ai: Record<AiFeature, Llm> = {
    moderation: client("moderation"),
    ask: client("ask"),
    commentary: client("commentary", dailyBudget(db, "commentary_calls", config.commentaryDailyCalls)),
    summary: client("summary"),
  };
  const askRoutes = new RouteCache();
  const bus = createBus(config.redisUrl);
  const matches = new Matches(db);
  const auth = new Auth(db, config.jwtSecret);
  const limiter = new RateLimiter(bus.redis);
  const push = new Push(db);
  const mutes = new Mutes(db);

  await matches.seed(config.oversPerInnings);
  if (config.admin) await auth.seedAdmin(config.admin.email, config.admin.password);
  await push.init(config.vapid, config.vapidSubject);

  /** The nth address from the right of X-Forwarded-For is the one our own proxy wrote; the rest can be forged. */
  const clientIp = (req: IncomingMessage) => {
    const chain = String(req.headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    return (config.trustProxy && chain.at(-config.trustProxy)) || req.socket.remoteAddress || "unknown";
  };
  const hub = new Hub(matches, bus, clientIp, config.maxSocketsPerIp);
  const simulator = new Simulator(matches, hub, ai, push, {
    intervalMs: config.ballIntervalMs, keepGames: config.keepGames,
    commentaryGapMs: config.commentaryGapMs, commentaryWhenIdle: config.commentaryWhenIdle,
  });

  const limit = async (key: string, max: number, windowMs: number, message: string) => {
    const wait = await limiter.hit(key, max, windowMs);
    if (wait) throw new HttpError(429, "rate_limited", `${message} Try again in ${wait}s.`, wait);
  };

  const app = express();
  app.disable("x-powered-by");
  app.use(helmet({
    contentSecurityPolicy: { directives: {
      defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], fontSrc: ["'self'", "data:"],
      imgSrc: ["'self'", "data:"], connectSrc: ["'self'", "ws:", "wss:"], upgradeInsecureRequests: null,
    } },
  }));
  app.use(compression());

  const api = express.Router();
  api.use(express.json({ limit: "16kb" }));
  api.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });

  api.get("/health", async (_req, res) => {
    await db.query("SELECT 1");
    res.json({ status: "ok" });
  });

  api.post("/auth/signup", async (req, res) => {
    await limit(`signup:${clientIp(req)}`, 100, 60_000, "Too many sign-ups from this network.");
    res.status(201).json(await auth.signup(req.body));
  });
  api.post("/auth/login", async (req, res) => {
    await limit(`login:${clientIp(req)}:${String(req.body?.email).toLowerCase().slice(0, 254)}`, 10, 60_000, "Too many login attempts.");
    res.json(await auth.login(req.body));
  });
  api.get("/auth/me", auth.required, (_req, res) => { res.json({ user: res.locals.user }); });

  const matchId = (req: Request) => String(req.params.id);

  api.get("/matches", async (_req, res) => { res.json({ matches: await matches.list() }); });
  api.get("/matches/:id", async (req, res) => {
    const id = matchId(req);
    res.json({ match: await matches.get(id), summaries: await matches.summaries(id), viewers: hub.viewers(id) });
  });

  /** Every ball after `since`, streamed in pages so a long history never sits in memory at once. */
  api.get("/matches/:id/balls", async (req, res) => {
    const id = matchId(req);
    const raw = req.query.since ?? "0";
    if (typeof raw !== "string" || !/^\d{1,9}$/.test(raw)) throw new HttpError(400, "invalid_input", "since must be a whole number of 0 or more.");
    const { lastSeq } = await matches.get(id);
    // The first page is read before anything is sent, so a database error is still a proper error reply.
    const start = await matches.ballsAfter(id, Number(raw), 500);
    async function* body() {
      yield '{"balls":[';
      for (let page = start, comma = ""; page.length; comma = ",") {
        yield comma + page.map((b) => JSON.stringify(b)).join(",");
        const cursor = page.at(-1)!.seq;
        page = page.length < 500 || cursor >= lastSeq ? [] : await matches.ballsAfter(id, cursor, 500);
      }
      yield "]}";
    }
    res.type("application/json");
    try { await pipeline(Readable.from(body()), res); } catch (e: any) {
      if (e.code !== "ERR_STREAM_PREMATURE_CLOSE") throw e; // otherwise the client left early, which is fine
    }
  });

  api.post("/matches/:id/predictions", auth.required, async (req, res) => {
    const { innings, over, bucket, game } = req.body ?? {};
    if (innings !== 1 && innings !== 2) throw new HttpError(400, "invalid_input", "innings must be 1 or 2.");
    if (!Number.isInteger(over) || over < 1) throw new HttpError(400, "invalid_input", "over must be a whole number from 1.");
    if (!BUCKETS.includes(bucket)) throw new HttpError(400, "invalid_input", `bucket must be one of ${BUCKETS.join(", ")}.`);
    if (game !== undefined && !Number.isInteger(game)) throw new HttpError(400, "invalid_input", "game must be a whole number.");
    const prediction = await matches.predict(matchId(req), (res.locals.user as User).id, { innings, over, bucket, game });
    res.status(201).json({ prediction });
  });
  api.get("/matches/:id/predictions", auth.required, async (req, res) => {
    res.json({ predictions: await matches.predictionsOf(matchId(req), (res.locals.user as User).id) });
  });
  api.get("/matches/:id/leaderboard", async (req, res) => {
    const match = await matches.get(matchId(req));
    res.json({ leaderboard: await matches.leaderboard(match.id, req.query.scope === "game" ? match.game : null) });
  });

  api.get("/matches/:id/chat", async (req, res) => {
    const { id } = await matches.get(matchId(req));
    const rows = await db.query(
      "SELECT c.*, u.name FROM chat c JOIN users u ON u.id = c.user_id WHERE c.match_id = $1 ORDER BY c.id DESC LIMIT 50", [id]);
    res.json({ messages: rows.reverse().map((r) => toChat(r, r.name)) });
  });
  api.post("/matches/:id/chat", auth.required, async (req, res) => {
    const user = res.locals.user as User;
    const { id } = await matches.get(matchId(req));
    const text = typeof req.body?.text === "string" ? req.body.text.replace(/\s+/g, " ").trim() : "";
    if (!text || text.length > 300) throw new HttpError(400, "invalid_input", "Write a message of 1 to 300 characters.");
    // Counted before moderation, so blocked messages use up the limit too and cannot run up the model bill.
    await limit(`chat:${id}:${user.id}`, 5, 10_000, "You can send 5 messages every 10 seconds.");
    const verdict = await moderate(ai.moderation, text);
    // Abuse is always a 422, muted or not, so the text is judged before the mute is looked at.
    if (!verdict.allowed) {
      const { until, left } = await mutes.strike(user.id);
      const next = until ? "Chat is closed for you for now." : left === 1 ? "One more blocked message will close chat for you for a while." : "Please rephrase it.";
      throw new HttpError(422, "abusive_message", `That message was blocked because it reads as abusive. ${next}`, undefined, muteInfo(until));
    }
    const until = await mutes.until(user.id);
    if (until) {
      const info = muteInfo(until);
      throw new HttpError(403, "chat_muted", "Chat is closed for you for now, because several of your messages were blocked.", info.mutedFor, info);
    }
    const [row] = await db.query("INSERT INTO chat (match_id, user_id, text) VALUES ($1,$2,$3) RETURNING *", [id, user.id, text]);
    const message = toChat(row!, user.name);
    hub.publish({ type: "chat", matchId: id, message });
    res.status(201).json({ message });
  });

  api.get("/chat/status", auth.required, async (_req, res) => { res.json(muteInfo(await mutes.until((res.locals.user as User).id))); });

  // One copy of the current game per match, topped up with new balls, so questions do not re-read it all.
  const games = new Map<string, { game: number; balls: Ball[] }>();
  const gameOf = async (match: MatchView) => {
    let cached = games.get(match.id);
    const balls = cached?.game === match.game
      ? [...cached.balls, ...(await matches.ballsAfter(match.id, cached.balls.at(-1)?.seq ?? match.gameStartSeq - 1, 500))]
      : await matches.gameBalls(match.id, match.game);
    games.set(match.id, (cached = { game: match.game, balls: balls.filter((b) => b.game === match.game) }));
    return cached.balls;
  };
  api.post("/matches/:id/ask", auth.optional, async (req, res) => {
    const user = res.locals.user as User | null;
    const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
    if (!question || question.length > 300) throw new HttpError(400, "invalid_input", "Ask a question of 1 to 300 characters.");
    const match = await matches.get(matchId(req));
    await limit(`ask:${user?.id ?? clientIp(req)}`, 20, 60_000, "You have asked a lot of questions.");
    res.json(await ask(ai.ask, question, match, await gameOf(match), askRoutes));
  });

  /** Admin control of the simulator: bowl balls now, or start and stop a match. */
  api.post("/matches/:id/simulate", auth.required, auth.admin, async (req, res) => {
    const id = matchId(req);
    const { action = "ball", count = 1, outcome } = req.body ?? {};
    const match = await matches.get(id);
    if (action === "start") {
      if (match.status === "finished" && !match.loops) throw new HttpError(409, "finished", "This match has finished.");
      await matches.setRunning(id, true);
      simulator.run(id);
    } else if (action === "stop") {
      if (id === "demo") throw new HttpError(409, "always_live", "The demo match is always live and cannot be stopped.");
      await matches.setRunning(id, false);
    } else if (action === "ball") {
      if (!Number.isInteger(count) || count < 1 || count > 36) throw new HttpError(400, "invalid_input", "count must be from 1 to 36.");
      if (outcome !== undefined && !OUTCOMES.includes(outcome)) throw new HttpError(400, "invalid_input", `outcome must be one of ${OUTCOMES.join(", ")}.`);
      const balls: Ball[] = [];
      for (let i = 0; i < count; i++) {
        const ball = await simulator.bowlNow(id, outcome);
        if (!ball) break;
        balls.push(ball);
      }
      if (!balls.length) throw new HttpError(409, "finished", "This match has finished.");
      return void res.json({ balls, match: await matches.get(id) });
    } else throw new HttpError(400, "invalid_input", "action must be ball, start or stop.");
    res.json({ match: await matches.get(id) });
  });

  api.get("/push/key", (_req, res) => { res.json({ publicKey: push.publicKey }); });
  api.post("/push/subscribe", auth.required, async (req, res) => {
    const match = await matches.get(String(req.body?.matchId ?? "demo"));
    await push.subscribe((res.locals.user as User).id, match.id, req.body?.subscription);
    res.status(201).json({ ok: true });
  });
  api.post("/push/unsubscribe", auth.required, async (req, res) => {
    await push.unsubscribe((res.locals.user as User).id, req.body?.endpoint);
    res.json({ ok: true });
  });

  api.use((_req, _res, next) => next(new HttpError(404, "not_found", "There is no such endpoint.")));
  app.use("/api", api);

  const dist = join(import.meta.dirname, "..", "dist");
  if (existsSync(dist)) {
    app.use("/assets", express.static(join(dist, "assets"), { immutable: true, maxAge: "1y", fallthrough: false }));
    app.use(express.static(dist, { maxAge: 0 }));
    app.get(/^\/[^.]*$/, (_req, res) => { res.sendFile(join(dist, "index.html")); });
  }

  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    // Postgres cannot store a NUL character (22021), so text with one in it is bad input.
    let status = err instanceof HttpError ? err.status : err.code === "22021" ? 400 : Number(err.status) || 500;
    if (status < 400 || status > 599) status = 500;
    if (status >= 500) console.error("request failed:", err.stack ?? err); // the stack only: a database error object also holds the query's values
    const code = err instanceof HttpError ? err.code : status < 500 ? "bad_request" : "server_error";
    const message = err instanceof HttpError ? err.message : status < 500 ? "The request could not be read." : "Something went wrong. Please try again.";
    if (err.retryAfter) res.set("Retry-After", String(err.retryAfter));
    res.status(status).json({ error: message, code, ...(err instanceof HttpError ? err.details : undefined) });
  });

  const server = createServer(app);
  hub.attach(server);

  return {
    server, hub, matches, simulator, ai,
    async close() {
      simulator.stop();
      hub.close();
      limiter.close();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await bus.close();
    },
  };
}

const toChat = (r: any, name: string): ChatMessage =>
  ({ id: Number(r.id), matchId: r.match_id, userId: r.user_id, name, text: r.text, ts: new Date(r.created_at).toISOString() });
