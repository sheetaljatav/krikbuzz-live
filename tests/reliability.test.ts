/** Two copies of the server, restarts and outages. */
import test from "node:test";
import assert from "node:assert/strict";
import { fakeLlm, fakeRedis, sleep, startApp, testDb, until } from "./helpers.ts";

test("two copies without Redis: fans get every ball quickly, and a started match outlives the copy that took the request", async () => {
  const db = await testDb();
  const a = await startApp({ ballIntervalMs: 300 }, { db });
  const b = await startApp({ ballIntervalMs: 300 }, { db });
  const fan = b.ws();
  await fan.opened;
  await sleep(500);
  const late: number[] = [];
  const from = fan.balls.length;
  fan.ws.on("message", (d) => { const m = JSON.parse(String(d)); if (m.type === "ball") late.push(Date.now() - Date.parse(m.ts)); });
  await sleep(2500);
  assert.ok(fan.balls.length - from >= 6);
  assert.ok(Math.max(...late) < 700, `slowest ball took ${Math.max(...late)} ms`);
  assert.ok(fan.seqs.every((s, i) => i === 0 || s === fan.seqs[i - 1]! + 1));

  const token = await a.adminToken();
  assert.equal((await a.call("POST", "/api/matches/final/simulate", { action: "start" }, token)).status, 200);
  fan.close();
  await a.stop();
  const seq = async () => (await b.call("GET", "/api/matches/final")).body.match.lastSeq as number;
  const before = await seq();
  await until("the other copy to bowl the started match", async () => (await seq()) > before + 2, 9000);
  await b.call("POST", "/api/matches/final/simulate", { action: "stop" }, await b.adminToken());
  await b.stop();
  await db.close();
});

test("balls waiting for the model get a line when the server stops", async () => {
  const llm = await fakeLlm(async () => { await sleep(3000); return { lines: [] }; });
  const db = await testDb();
  const s = await startApp({ llm: llm.config, ballIntervalMs: 100 }, { db });
  const fan = s.ws();
  await fan.opened;
  await until("some balls", () => fan.balls.length >= 6);
  const last = fan.seqs.at(-1)!;
  await s.app.simulator.stop();
  const [r] = await db.query("SELECT count(*)::int AS n FROM balls WHERE match_id = 'demo' AND seq > $1 AND seq <= $2 AND commentary IS NULL", [fan.seqs[0]! - 1, last]);
  assert.equal(r!.n, 0);
  fan.close();
  await s.stop();
  await db.close();
  llm.close();
});

test("chat still reaches fans on the other copy while Redis is down", async () => {
  const redis = process.env.TEST_REDIS_URL ? null : await fakeRedis();
  if (!redis) return; // the outage can only be staged with the stand-in
  const db = await testDb();
  const a = await startApp({ redisUrl: redis.url }, { db, simulate: false });
  const b = await startApp({ redisUrl: redis.url }, { db, simulate: false });
  const fan = b.ws();
  await fan.opened;
  redis.kill();
  await sleep(300);
  const speaker = await a.fan("Outage");
  assert.equal((await a.call("POST", "/api/matches/demo/chat", { text: "still here" }, speaker.token)).status, 201);
  await until("the message on the other copy", () => fan.messages.some((m) => m.type === "chat" && m.message.text === "still here"), 4000);
  fan.close();
  await a.stop();
  await b.stop();
  await db.close();
});
