import test from "node:test";
import assert from "node:assert/strict";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { openDb } from "../server/db.ts";
import { dailyBudget } from "../server/ai/budget.ts";
import { fakeLlm, fakeRedis, sleep, startApp, testDb, until } from "./helpers.ts";

test("two instances share one match through Redis and survive losing it", async (t) => {
  const db = await testDb();
  const redis = process.env.TEST_REDIS_URL ? { url: process.env.TEST_REDIS_URL, kill: null } : await fakeRedis();
  const a = await startApp({ redisUrl: redis.url }, { db });
  const b = await startApp({ redisUrl: redis.url }, { db });
  t.after(async () => { await a.stop(); await b.stop(); await db.close(); redis.kill?.(); });
  const { lastSeq } = (await a.call("GET", "/api/matches/demo")).body.match;
  const fans = [a.ws(lastSeq), b.ws(lastSeq)];
  await until("20 balls on both", () => fans.every((f) => f.balls.length >= 20));
  for (const f of fans) f.seqs.forEach((seq, i) => assert.equal(seq, lastSeq + 1 + i, "each ball is bowled once and seen once"));

  const speaker = await a.fan("Across");
  await a.call("POST", "/api/matches/demo/chat", { text: "hello from instance A" }, speaker.token);
  await until("chat on the other instance", () => fans[1]!.messages.some((m) => m.type === "chat"));
  await until("fans counted across instances", () => fans.every((f) => f.messages.some((m) => m.type === "presence" && m.viewers === 2)), 12_000);

  if (redis.kill) {
    redis.kill();
    await sleep(300);
    const before = fans.map((f) => f.balls.length);
    await until("balls without Redis", () => fans.every((f, i) => f.balls.length >= before[i]! + 15));
    for (const f of fans) f.seqs.forEach((seq, i) => assert.equal(seq, lastSeq + 1 + i));
  }
  fans.forEach((f) => f.close());
});

test("a restart resumes the match at the next seq", async () => {
  const db = await testDb();
  const first = await startApp({}, { db });
  const id = "demo";
  await until("balls", async () => (await first.call("GET", `/api/matches/${id}`)).body.match.lastSeq >= 5);
  await first.stop();
  const { last_seq } = (await db.query("SELECT last_seq FROM matches WHERE id = 'demo'"))[0]!;
  const second = await startApp({}, { db });
  const fan = second.ws(0);
  await until("more balls", () => fan.balls.length >= last_seq + 5);
  fan.seqs.forEach((seq, i) => assert.equal(seq, fan.seqs[0]! + i));
  assert.equal(fan.seqs[0], 1);
  fan.close();
  await second.stop();
  await db.close();
});

// Kept in this file because CI runs it on a real Postgres server too.
test("the daily commentary limit is shared by instances, survives a restart and spares moderation", async (t) => {
  const db = await testDb();
  const running = new Set<Awaited<ReturnType<typeof startApp>>>();
  const start = async () => { const s = await startApp(over, { db }); running.add(s); return s; };
  const stop = async (s: Awaited<ReturnType<typeof startApp>>) => { running.delete(s); await s.stop(); };
  await db.query("DELETE FROM settings WHERE key IN ('commentary_calls', 'test_calls')");
  let commentary = 0;
  const llm = await fakeLlm((_s, input) => {
    if (!input.balls) return { abusive: String(input.message).includes("subtle") };
    commentary++;
    return { lines: [] };
  });
  t.after(async () => { for (const s of running) await s.stop(); await db.close(); llm.close(); }); // also after a failure
  const over = { llm: llm.config, commentaryDailyCalls: 4 };
  const [a, b] = [await start(), await start()];
  // Either instance may bowl any ball, so only one of them is sure to notice the limit.
  await until("the limit", () => !a.app.ai.commentary.enabled || !b.app.ai.commentary.enabled, 20_000);
  const lastSeq = async () => (await a.call("GET", "/api/matches/demo")).body.match.lastSeq;
  const then = await lastSeq();
  await until("10 more balls", async () => (await lastSeq()) >= then + 10);
  assert.equal(commentary, 4);
  const fan = await a.fan();
  assert.equal((await a.call("POST", "/api/matches/demo/chat", { text: "a subtle insult" }, fan.token)).status, 422);
  await Promise.all([stop(a), stop(b)]);

  const again = await start();
  const viewer = again.ws();
  await until("phrasebook lines after a restart", () => viewer.messages.filter((m) => m.type === "commentary" && m.source === "phrasebook").length >= 5);
  assert.equal(commentary, 4);
  viewer.close();
  await stop(again);

  // Many at once never take more than the limit, and a new day starts again.
  let day = "2026-01-01";
  const budgets = [dailyBudget(db, "test_calls", 5, () => day), dailyBudget(db, "test_calls", 5, () => day)];
  const taken = async () => (await Promise.all(Array.from({ length: 20 }, (_, i) => budgets[i % 2]!.take()))).filter(Boolean).length;
  assert.equal(await taken(), 5);
  day = "2026-01-02";
  assert.equal(await taken(), 5);
  assert.equal(await dailyBudget(db, "test_calls", 0).take(), false);
});

test("a database connection that is cut or goes silent never stops the server for long", { skip: !process.env.TEST_DATABASE_URL && "needs a real Postgres server" }, async (t) => {
  const target = new URL(process.env.TEST_DATABASE_URL!);
  const links = new Set<{ app: Socket; pg: Socket; silent: boolean }>();
  const relay = createServer((app) => {
    const link = { app, pg: connect(Number(target.port || 5432), target.hostname), silent: false };
    links.add(link);
    app.on("data", (d) => { if (!link.silent) link.pg.write(d); });
    link.pg.on("data", (d) => { if (!link.silent) app.write(d); });
    for (const s of [app, link.pg]) { s.on("error", () => {}); s.on("close", () => { links.delete(link); app.destroy(); link.pg.destroy(); }); }
  });
  await new Promise<void>((r) => relay.listen(0, "127.0.0.1", r));
  const url = new URL(target);
  url.hostname = "127.0.0.1";
  url.port = String((relay.address() as AddressInfo).port);
  const db = await openDb(url.href, "");
  t.after(async () => { for (const l of links) { l.app.destroy(); l.pg.destroy(); } await db.close(); relay.close(); });

  // Cut between two queries of a transaction, when nothing is waiting for an answer. This used to end the process.
  await assert.rejects(db.tx(async (q) => {
    await q.query("SELECT 1");
    for (const l of links) l.app.resetAndDestroy();
    await sleep(100);
    await q.query("SELECT 1");
  }));
  assert.equal((await db.query("SELECT 1 AS ok"))[0]!.ok, 1);

  for (const l of links) l.silent = true;
  const started = Date.now();
  await assert.rejects(db.tx((q) => q.query("SELECT 1")));
  assert.ok(Date.now() - started < 7000, `gave up after ${Date.now() - started} ms`);
  assert.equal((await db.query("SELECT 1 AS ok"))[0]!.ok, 1);
});
