// Problems found while auditing the app against the brief. Each test failed before its fix.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { looksAbusive } from "../server/ai/moderation.ts";
import { fakeRedis, startApp, testDb, until } from "./helpers.ts";

let s: Awaited<ReturnType<typeof startApp>>;
before(async () => { s = await startApp(); });
after(() => s.stop());

test("ordinary cricket talk is not blocked as abuse", () => {
  for (const t of ["kya chakka mara!", "we will beat you today", "you played an ugly shot there", "are you watching this pathetic bowling", "that was a stupid run out"]) {
    assert.equal(looksAbusive(t), false, t);
  }
  for (const t of ["you are an idiot", "you are so stupid", "u r pathetic", "you ugly loser", "i will kill you", "we will beat you up"]) assert.equal(looksAbusive(t), true, t);
});

test("an abusive display name is refused at sign-up", async () => {
  const r = await s.call("POST", "/api/auth/signup", { email: "rude@test.dev", password: "password-1", name: "fuck you all" });
  assert.equal(r.status, 422);
});

test("a NUL character is a bad request, never a server error", async () => {
  const f = await s.fan();
  assert.equal((await s.call("POST", "/api/auth/signup", { email: "nul@test.dev", password: "password-1", name: "a\u0000b" })).status, 400);
  assert.equal((await s.call("POST", "/api/auth/login", { email: "a\u0000@test.dev", password: "password-1" })).status, 400);
  assert.equal((await s.call("POST", "/api/matches/demo/chat", { text: "hi\u0000there" }, f.token)).status, 400);
  assert.equal((await s.call("GET", "/api/matches/%00")).status, 400);
});

test("a long history arrives complete, without leaking listeners", async () => {
  const warnings: string[] = [];
  const onWarning = (w: Error) => warnings.push(w.name);
  process.on("warning", onWarning);
  const db = await testDb();
  const app = await startApp({}, { db, simulate: false });
  const admin = await app.adminToken();
  await app.call("POST", "/api/matches/demo/simulate", {}, admin);
  await db.query(`INSERT INTO balls (match_id, seq, game, innings, over_no, runs, legal, wicket, data)
    SELECT match_id, n, game, innings, over_no, runs, legal, wicket, jsonb_set(data, '{seq}', to_jsonb(n)) FROM balls, generate_series(2, 12000) n WHERE seq = 1 AND match_id = 'demo'`);
  await db.query("UPDATE matches SET last_seq = 12000 WHERE id = 'demo'");
  const { balls } = (await app.call("GET", "/api/matches/demo/balls?since=0")).body;
  assert.equal(balls.length, 12000);
  assert.ok(balls.every((b: any, i: number) => b.seq === i + 1));
  const fan = app.ws(0);
  await until("the whole replay", () => fan.seqs.length >= 12000, 20_000);
  assert.ok(fan.seqs.every((n, i) => n === i + 1));
  fan.close();
  process.off("warning", onWarning);
  await app.stop();
  await db.close();
  assert.deepEqual(warnings.filter((w) => w.startsWith("MaxListeners")), []);
});

test("an instance with no fans of its own still knows the match is being watched", async (t) => {
  const db = await testDb();
  const redis = process.env.TEST_REDIS_URL ? { url: process.env.TEST_REDIS_URL, kill: null } : await fakeRedis();
  const a = await startApp({ redisUrl: redis.url }, { db });
  const b = await startApp({ redisUrl: redis.url }, { db });
  t.after(async () => { await a.stop(); await b.stop(); await db.close(); redis.kill?.(); });
  const fan = b.ws();
  await fan.opened;
  // Instance A bowls some of the balls: it writes AI commentary only if it can see that fan.
  await until("A to count B's fan", () => a.app.hub.viewers("demo") === 1, 12_000);
  fan.close();
});

// Not a bug that was found: this guards the limit the Render blueprint sets.
test("only the newest games are kept, and what is left still replays in order without a gap", async () => {
  const s = await startApp({ keepGames: 2, oversPerInnings: 1, ballIntervalMs: 50 });
  try {
    const all = async () => (await s.call("GET", "/api/matches/demo/balls?since=0")).body.balls as { seq: number; game: number }[];
    const balls = await until("old games to go", async () => { const b = await all(); return b[0]!.game >= 3 ? b : null; }, 30_000);
    assert.ok(new Set(balls.map((b) => b.game)).size >= 2, "the last games are still there");
    assert.ok(balls[0]!.seq > 1, "numbers do not restart");
    assert.ok(balls.every((b, i) => i === 0 || b.seq === balls[i - 1]!.seq + 1));
    const fan = s.ws(0); // a fan who has been away for longer than the history
    await until("the replay and live balls", () => (fan.balls.at(-1)?.seq ?? 0) > balls.at(-1)!.seq + 3);
    assert.ok(fan.balls.every((b, i) => i === 0 || b.seq === fan.balls[i - 1]!.seq + 1));
    fan.close();
  } finally { await s.stop(); }
});

test("a fan far down the leaderboard still gets their own place", async () => {
  const s = await startApp({}, { simulate: false });
  const f = await s.fan("Last Place");
  for (let i = 0; i <= 60; i++) {
    const id = i === 60 ? f.user.id : `rank-${i}`;
    if (i < 60) await s.db.query("INSERT INTO users (id, email, name, password_hash) VALUES ($1,$2,$1,'x') ON CONFLICT DO NOTHING", [id, `${id}@test.dev`]);
    await s.db.query("INSERT INTO predictions (match_id, user_id, game, innings, over_no, bucket, status, points) VALUES ('demo',$1,999,1,1,'0-5','scored',$2)", [id, i === 60 ? 0 : 10]);
  }
  const mine = (await s.call("GET", "/api/matches/demo/leaderboard?scope=all", undefined, f.token)).body;
  assert.equal(mine.leaderboard.length, 50);
  assert.equal(mine.me.userId, f.user.id);
  assert.ok(mine.me.rank > 50);
  assert.equal((await s.call("GET", "/api/matches/demo/leaderboard")).body.me, null);
  await s.db.query("DELETE FROM predictions WHERE game = 999"); // the real Postgres run shares one database
  await s.stop();
});

test("one address cannot keep trying different accounts", async () => {
  const s = await startApp({}, { simulate: false });
  const statuses: number[] = [];
  for (let i = 0; i < 61; i++) statuses.push((await s.call("POST", "/api/auth/login", { email: `nobody${i}@example.com`, password: "wrong-password" })).status);
  assert.equal(statuses[59], 401);
  assert.equal(statuses[60], 429);
  await s.stop();
});
