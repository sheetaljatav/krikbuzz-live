import { createServer, type IncomingMessage, type Server } from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import compression from "compression";
import { providersFor, type AiFeature, type Config } from "./config.ts";
import type { Db } from "./db.ts";
import { Auth } from "./auth.ts";
import { createBus } from "./bus.ts";
import { Chat } from "./chat.ts";
import { HttpError } from "./errors.ts";
import { Hub } from "./hub.ts";
import { Matches } from "./matches.ts";
import { Mutes } from "./mutes.ts";
import { Predictions } from "./predictions.ts";
import { Push } from "./push.ts";
import { RateLimiter } from "./ratelimit.ts";
import { Simulator } from "./simulator.ts";
import { Summaries } from "./summaries.ts";
import { createLlm, type Budget, type Llm } from "./ai/llm.ts";
import { dailyBudget } from "./ai/budget.ts";
import type { Context } from "./routes/context.ts";
import { adminRoutes } from "./routes/admin.ts";
import { askRoutes } from "./routes/ask.ts";
import { authRoutes } from "./routes/auth.ts";
import { chatRoutes } from "./routes/chat.ts";
import { matchRoutes } from "./routes/matches.ts";
import { predictionRoutes } from "./routes/predictions.ts";
import { pushRoutes } from "./routes/push.ts";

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
  const anonymousAsk = client("ask", dailyBudget(db, "anonymous_ask_calls", config.anonymousAskDailyCalls));
  const bus = createBus(config.redisUrl);
  const predictions = new Predictions(db);
  const matches = new Matches(db, predictions);
  const summaries = new Summaries(db);
  const chat = new Chat(db);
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
  const hub = new Hub(matches, chat, bus, clientIp, config.maxSocketsPerIp);
  const simulator = new Simulator({ matches, predictions, summaries }, hub, ai, push, {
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
      imgSrc: ["'self'", "data:"], connectSrc: ["'self'"], upgradeInsecureRequests: null,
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

  /** Separate from /health, whose shape is fixed: this shows a score that has stopped. */
  api.get("/status", async (_req, res) => { res.json({ matches: await matches.lastBallAges() }); });

  const context: Context = { config, auth, chat, hub, matches, predictions, summaries, mutes, push, simulator, ai, anonymousAsk, limit, clientIp };
  for (const routes of [authRoutes, matchRoutes, predictionRoutes, chatRoutes, askRoutes, adminRoutes, pushRoutes]) api.use(routes(context));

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
      await simulator.stop();
      await push.close();
      hub.close();
      limiter.close();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await bus.close();
    },
  };
}
