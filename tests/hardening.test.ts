// Problems found while auditing the app against the brief. Each test failed before its fix.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { looksAbusive } from "../server/ai/moderation.ts";
import { routeByRules } from "../server/ai/ask.ts";
import { DEMO_TEAMS } from "../server/teams.ts";
import type { MatchView } from "../shared/types.ts";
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

test("rules never answer a different question from the one asked", () => {
  const match = { id: "demo", teams: DEMO_TEAMS, maxOvers: 20 } as MatchView;
  const intent = (q: string) => routeByRules(q, match)?.intent ?? null;
  assert.equal(intent("Who has the highest score?"), "top_scorer");
  for (const q of ["how many runs in the last four overs", "how many overs are left", "how many wickets are left", "which bowler has given the most runs",
    "highest partnership", "who has hit the most boundaries", "which bowler has the most dots", "how many runs in sixes", "what was the first wicket", "most extras"]) {
    assert.equal(intent(q), null, q);
  }
  const good: [string, string][] = [
    ["Who is the top scorer?", "top_scorer"], ["who is the top scorer right now", "top_scorer"], ["what is the score", "score"], ["how many wickets have fallen", "score"], ["How many runs are needed to win?", "target"],
    ["how many runs are left to win", "target"], ["Who took the most wickets?", "top_wicket_taker"], ["who has taken the most wickets", "top_wicket_taker"], ["Most expensive over?", "best_over"], ["how many wickets in the last over", "last_over"],
    ["how many sixes and fours", "boundaries"], ["how many sixes have been hit", "boundaries"], ["score in the first innings", "score"], ["current run rate", "run_rate"], ["required run rate", "target"],
    ["who got out last", "last_wicket"], ["what happened on the last ball", "last_ball"], ["who won the match", "result"], ["how many runs in over 3", "over"], ["how many extras", "extras"], ["who is batting now", "at_crease"],
  ];
  for (const [q, want] of good) assert.equal(intent(q), want, q);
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
