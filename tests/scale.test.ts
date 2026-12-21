import test from "node:test";
import assert from "node:assert/strict";
import { fakeRedis, sleep, startApp, testDb, until } from "./helpers.ts";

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
