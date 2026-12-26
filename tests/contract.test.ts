// The contract in the brief, checked over real HTTP and WebSocket connections.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { startApp, until, sleep } from "./helpers.ts";
import { buildGame, bucketOf, pointsFor } from "../shared/scorecard.ts";
import type { Ball, LeaderRow, MatchView, Prediction } from "../shared/types.ts";

let s: Awaited<ReturnType<typeof startApp>>;
before(async () => { s = await startApp(); });
after(() => s.stop());

const match = async (id = "demo"): Promise<MatchView> => (await s.call("GET", `/api/matches/${id}`)).body.match;

test("GET /api/health", async () => {
  const r = await s.call("GET", "/api/health");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { status: "ok" });
});

test("sign-up and login return a token and user, never the password hash", async () => {
  const a = await s.call("POST", "/api/auth/signup", { email: "Asha@Test.dev", password: "password-1", name: "Asha", role: "admin" });
  assert.equal(a.status, 201);
  assert.ok(a.body.token);
  assert.deepEqual(Object.keys(a.body.user).sort(), ["email", "id", "name", "role"]);
  assert.equal(a.body.user.role, "fan", "a role sent by the client is ignored");
  assert.equal((await s.call("POST", "/api/auth/signup", { email: "asha@test.dev", password: "password-1", name: "B" })).status, 409);
  const l = await s.call("POST", "/api/auth/login", { email: "asha@test.dev", password: "password-1" });
  assert.equal(l.status, 200);
  assert.equal((await s.call("GET", "/api/auth/me", undefined, l.body.token)).body.user.name, "Asha");
  assert.equal((await s.call("POST", "/api/auth/login", { email: "asha@test.dev", password: "wrong-password" })).status, 401);
  assert.equal((await s.call("POST", "/api/auth/login", { email: "nobody@test.dev", password: "password-1" })).status, 401);
  assert.equal((await s.call("POST", "/api/auth/signup", { email: "bad", password: "password-1", name: "B" })).status, 400);
  assert.equal((await s.call("POST", "/api/auth/signup", { email: "c@test.dev", password: "short", name: "B" })).status, 400);
  assert.equal((await s.call("GET", "/api/auth/me", undefined, "not.a.token")).status, 401);
});

test("login attempts on one account are limited", async () => {
  const f = await s.fan();
  const codes: number[] = [];
  for (let i = 0; i < 12; i++) codes.push((await s.call("POST", "/api/auth/login", { email: f.email, password: "wrong-password" })).status);
  assert.deepEqual([...new Set(codes)], [401, 429]);
});

test("GET /api/matches lists the live demo", async () => {
  const r = await s.call("GET", "/api/matches");
  assert.equal(r.status, 200);
  assert.ok(r.body.matches.some((m: MatchView) => m.id === "demo"));
  assert.equal((await s.call("GET", "/api/matches/nope")).status, 404);
  assert.equal((await s.call("GET", "/api/nope")).status, 404);
});

test("GET balls?since returns every later ball, in order, with no gap", async () => {
  await until("15 balls", async () => (await match()).lastSeq >= 15);
  const all: Ball[] = (await s.call("GET", "/api/matches/demo/balls?since=0")).body.balls;
  all.forEach((b, i) => { assert.equal(b.type, "ball"); assert.equal(b.seq, i + 1); });
  const later: Ball[] = (await s.call("GET", "/api/matches/demo/balls?since=7")).body.balls;
  assert.equal(later[0]!.seq, 8);
  assert.ok(later.length >= all.length - 7);
  assert.deepEqual((await s.call("GET", "/api/matches/demo/balls?since=99999999")).body, { balls: [] });
  assert.equal((await s.call("GET", "/api/matches/demo/balls?since=abc")).status, 400);
  assert.equal((await s.call("GET", "/api/matches/nope/balls?since=0")).status, 404);
});

test("the scoreboard equals a recount of the stored balls", async () => {
  const m = await match();
  const balls: Ball[] = (await s.call("GET", `/api/matches/demo/balls?since=${m.gameStartSeq - 1}`)).body.balls;
  const upTo = balls.filter((b) => b.seq <= m.lastSeq);
  const card = buildGame(upTo)[m.innings - 1]!;
  assert.deepEqual(m.score, card.score);
});

test("live fans get every ball; a fan who reconnects gets the missed ones first, in order", async () => {
  const live = s.ws();
  await until("live balls", () => live.balls.length >= 5);
  assert.equal(live.messages[0]!.type, "hello");
  const last = live.seqs.at(-1)!;
  live.close();
  await sleep(700); // offline while several balls are bowled
  const back = s.ws(last);
  await until("replay and live balls", () => back.balls.length >= 14);
  back.close();
  back.seqs.forEach((seq, i) => assert.equal(seq, last + 1 + i));
  live.seqs.forEach((seq, i) => assert.equal(seq, live.seqs[0]! + i));
});

test("fans joining from any seq while balls are bowled never see a gap or a repeat", async () => {
  const admin = await s.adminToken();
  const fans = Array.from({ length: 30 }, (_, i) => s.ws(i));
  await s.call("POST", "/api/matches/demo/simulate", { count: 36 }, admin);
  const { lastSeq } = await match();
  await until("everyone caught up", () => fans.every((f) => (f.seqs.at(-1) ?? 0) >= lastSeq));
  fans.forEach((f, i) => f.seqs.forEach((seq, k) => assert.equal(seq, i + 1 + k)));
  fans.forEach((f) => f.close());
});

test("the WebSocket refuses bad requests", async () => {
  await assert.rejects(s.ws(0, "nope").opened, /404/);
  await assert.rejects(s.ws(-1).opened, /400/);
});

test("predictions: validation, lock, one per over, scoring and leaderboard", async () => {
  const f = await s.fan("Predictor");
  const post = (body: unknown, token: string | undefined = f.token) => s.call("POST", "/api/matches/demo/predictions", body, token);
  assert.equal((await s.call("POST", "/api/matches/demo/predictions", { innings: 1, over: 1, bucket: "0-5" })).status, 401);
  for (const bad of [{ innings: 1, over: 5, bucket: "7-9" }, { innings: 3, over: 5, bucket: "0-5" }, { innings: 1, over: 0, bucket: "0-5" }, { innings: 1, over: 21, bucket: "0-5" }, {}]) {
    assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
  }
  const next = (await until("a next over", async () => (await match()).nextOver))!;
  const { innings, over } = next;
  const parallel = await Promise.all(Array.from({ length: 8 }, () => post({ innings, over, bucket: "6-10" })));
  assert.deepEqual(parallel.map((r) => r.status).sort(), [201, 409, 409, 409, 409, 409, 409, 409], "only one of eight parallel tries is kept");

  const mine = await until("the over to be scored", async () => {
    const list: Prediction[] = (await s.call("GET", "/api/matches/demo/predictions", undefined, f.token)).body.predictions;
    return list.find((p) => p.status === "scored");
  });
  const balls: Ball[] = (await s.call("GET", "/api/matches/demo/balls?since=0")).body.balls;
  const runs = balls.filter((b) => b.game === mine.game && b.innings === mine.innings && b.over === mine.over).reduce((n, b) => n + b.runs, 0);
  assert.equal(mine.actualRuns, runs);
  assert.equal(mine.points, pointsFor("6-10", runs), bucketOf(runs));
  const board: LeaderRow[] = (await s.call("GET", "/api/matches/demo/leaderboard")).body.leaderboard;
  assert.equal(board.find((r) => r.userId === f.user.id)!.points, mine.points);
  assert.equal((await post({ innings, over, bucket: "0-5", game: mine.game })).status, 409, "a finished over stays locked");
});

test("a new account cannot predict the over that is being bowled", async () => {
  const f = await s.fan();
  const fan = s.ws();
  const ball = await until("a ball that does not end an over", () => fan.balls.find((b) => !b.overComplete && b.ball === 1));
  fan.close();
  const r = await s.call("POST", "/api/matches/demo/predictions", { innings: ball.innings, over: ball.over, bucket: "0-5" }, f.token);
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "locked");
});

test("chat is realtime, limited to 5 per 10 seconds, and blocks abuse with 422", async () => {
  const [a, b] = [await s.fan("Meera"), await s.fan("Rude")];
  const reader = s.ws();
  await reader.opened;
  const say = (text: unknown, token?: string) => s.call("POST", "/api/matches/demo/chat", { text }, token);
  assert.equal((await say("hello")).status, 401);
  assert.equal((await say("  ", a.token)).status, 400);
  const ok = await say("What a shot!", a.token);
  assert.equal(ok.status, 201);
  const got = await until("the chat message", () => reader.messages.find((m) => m.type === "chat"));
  assert.equal(got.message.text, "What a shot!");
  assert.equal(got.message.name, "Meera");
  assert.equal((await say("you are a fucking idiot", b.token)).status, 422);
  const rest = [];
  for (let i = 0; i < 6; i++) rest.push((await say(`message ${i}`, a.token)).status);
  assert.deepEqual(rest, [201, 201, 201, 201, 429, 429]);
  reader.close();
  const history = (await s.call("GET", "/api/matches/demo/chat")).body.messages;
  assert.ok(!history.some((m: any) => /idiot/.test(m.text)), "a blocked message is never stored");
});

test("ask answers from stored balls and refuses the rest", async () => {
  const ask = async (question: unknown) => s.call("POST", "/api/matches/demo/ask", { question });
  const m = await match();
  const top = await ask("Who is the top scorer?");
  assert.equal(top.status, 200);
  assert.equal(typeof top.body.answer, "string");
  const balls: Ball[] = (await s.call("GET", `/api/matches/demo/balls?since=${m.gameStartSeq - 1}`)).body.balls.filter((b: Ball) => b.seq <= top.body.asOfSeq);
  const lines = buildGame(balls.filter((b) => b.game === balls.at(-1)!.game)).flatMap((c) => c?.batting ?? []);
  const best = lines.sort((x, y) => y.runs - x.runs)[0]!;
  if (best.runs > 0) assert.ok(top.body.answer.includes(best.name) && top.body.answer.includes(String(best.runs)), top.body.answer);
  const no = await ask("Who won the 2011 World Cup?");
  assert.equal(no.body.answered, false);
  assert.doesNotMatch(no.body.answer, /\d/);
  assert.equal((await ask("")).status, 400);
  assert.equal((await ask(5)).status, 400);
});

test("simulate is admin only", async () => {
  const f = await s.fan();
  const admin = await s.adminToken();
  const go = (body: unknown, token?: string, id = "demo") => s.call("POST", `/api/matches/${id}/simulate`, body, token);
  assert.equal((await go({})).status, 401);
  assert.equal((await go({}, f.token)).status, 403);
  const r = await go({ outcome: "six" }, admin);
  assert.equal(r.status, 200);
  assert.equal(r.body.balls[0].batRuns, 6);
  assert.equal((await go({ action: "stop" }, admin)).status, 409, "the demo cannot be stopped");
  assert.equal((await go({ count: 1000 }, admin)).status, 400);
  assert.equal((await match("final")).status, "upcoming");
  assert.equal((await go({ action: "start" }, admin, "final")).status, 200);
  await until("the final to go live", async () => (await match("final")).lastSeq > 2);
  assert.equal((await go({ action: "stop" }, admin, "final")).status, 200);
});

test("every ball gets a stored line of commentary", async () => {
  const { lastSeq } = await match();
  const balls: Ball[] = await until("commentary", async () => {
    const list: Ball[] = (await s.call("GET", "/api/matches/demo/balls?since=0")).body.balls.filter((b: Ball) => b.seq <= lastSeq);
    return list.every((b) => b.commentary) ? list : null;
  });
  assert.ok(balls.every((b) => b.commentarySource === "phrasebook"), "every ball has an AI-written line, even without a model");
});

test("push subscriptions only accept real push services", async () => {
  const f = await s.fan();
  assert.ok((await s.call("GET", "/api/push/key")).body.publicKey);
  const sub = (endpoint: string) => s.call("POST", "/api/push/subscribe", { matchId: "final", subscription: { endpoint, keys: { p256dh: "x", auth: "y" } } }, f.token);
  assert.equal((await sub("http://169.254.169.254/latest")).status, 400);
  assert.equal((await sub("https://fcm.googleapis.com.evil.dev/x")).status, 400);
  assert.equal((await sub("https://fcm.googleapis.com/fcm/send/abc")).status, 201);
});

test("five blocked messages mute the account, abuse still gets a 422, and the second mute lasts a day", async () => {
  const [rude, other] = [await s.fan("Mutable"), await s.fan("Bystander")];
  // The rate limit is per match, so a second match leaves room for more than 5 messages.
  const say = (text: string, id = "demo", token = rude.token) => s.call("POST", `/api/matches/${id}/chat`, { text }, token);
  const status = async () => (await s.call("GET", "/api/chat/status", undefined, rude.token)).body;
  assert.equal((await s.call("GET", "/api/chat/status")).status, 401);
  assert.deepEqual(await status(), { mutedUntil: null, mutedFor: 0 });

  for (let i = 1; i <= 5; i++) {
    const r = await say("you are an idiot");
    assert.equal(r.status, 422);
    assert.equal(r.body.mutedFor > 0, i === 5, `strike ${i}`);
  }
  const minutes = async () => Math.round((await status()).mutedFor / 60);
  assert.equal(await minutes(), 10);
  const clean = await say("well played", "final");
  assert.equal(clean.status, 403);
  assert.equal(clean.body.code, "chat_muted");
  assert.ok(clean.body.mutedUntil && Number(clean.headers.get("retry-after")) > 590);
  assert.equal((await say("bsdk", "final")).status, 422, "abuse from a muted account");
  assert.equal(await minutes(), 10, "a blocked message during a mute does not lengthen it");
  assert.equal((await say("well played", "final", other.token)).status, 201, "other fans are not affected");

  // The first mute ends. Four fresh strikes and one that is too old are not enough; the next one is.
  const now = Date.now();
  await s.db.query("UPDATE chat_penalties SET muted_until = $2, strikes = $3::jsonb WHERE user_id = $1",
    [rude.user.id, new Date(now - 1000), JSON.stringify([now - 11 * 60_000, now - 3000, now - 2000, now - 1000])]);
  assert.equal((await say("well played", "final")).status, 201);
  assert.match((await say("bsdk", "final")).body.error, /One more/);
  assert.equal((await say("bsdk", "final")).status, 422);
  assert.equal(await minutes(), 24 * 60);
});
