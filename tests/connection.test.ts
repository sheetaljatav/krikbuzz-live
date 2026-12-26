/** The browser's reconnect logic, run against a stand-in browser and server. */
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { sleep, until } from "./helpers.ts";
import type { Action } from "../web/src/useMatch.ts";

const stored = new Map<string, string>();
const sockets: FakeSocket[] = [];
const calls: string[] = [];
let status = 200;
let holdDetails = false;
let match = { id: "demo", gameStartSeq: 1, lastSeq: 3 };

class FakeSocket {
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (e: { data: string }) => void;
  closed = false;
  readonly url: string;
  constructor(url: string) { this.url = url; sockets.push(this); }
  get since() { return Number(new URL(this.url).searchParams.get("since")); }
  send(m: object) { this.onmessage!({ data: JSON.stringify(m) }); }
  close() { this.closed = true; }
}

const heard = new Map<string, () => void>();
const listeners = { addEventListener(name: string, f: () => void) { heard.set(name, f); }, removeEventListener() {} };
const fake = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
fake("window", { ...listeners, setTimeout, clearTimeout, setInterval, clearInterval });
fake("document", { ...listeners, visibilityState: "visible" });
fake("navigator", { onLine: true });
fake("location", { origin: "http://test.local" });
fake("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) });
fake("WebSocket", FakeSocket);
fake("fetch", async (url: string) => {
  calls.push(url);
  if (url === "/api/matches/demo") {
    if (holdDetails) await new Promise(() => {});
    return new Response(JSON.stringify(status === 200 ? { match, summaries: [], viewers: 1 } : { error: "no such match" }), { status });
  }
  if (url.includes("/balls?")) return new Response(JSON.stringify({ balls: [{ seq: 2, commentary: "written late", commentarySource: "ai" }] }));
  return new Response(JSON.stringify({ messages: [], leaderboard: [] }));
});
const { followMatch, readSaved } = await import("../web/src/connection.ts");

const ball = (seq: number) => ({ type: "ball", seq, game: 1 });
const saveCopy = (seqs: number[], at = Date.now()) => stored.set("krikbuzz:match:demo", JSON.stringify({ match, balls: seqs.map(ball), at }));
function follow() {
  const actions: Action[] = [];
  const stop = followMatch("demo", (a) => actions.push(a), () => readSaved("demo"));
  const balls = () => actions.flatMap((a) => (a.type === "messages" ? a.list : [])).flatMap((m) => (m.type === "ball" ? [m.seq] : []));
  return { actions, balls, stop };
}
beforeEach(() => { stored.clear(); sockets.length = 0; calls.length = 0; status = 200; holdDetails = false; match = { id: "demo", gameStartSeq: 1, lastSeq: 3 }; });

test("a lost connection is reopened from the last ball received, and repeats are dropped", async () => {
  const f = follow();
  const first = await until("a socket", () => sockets[0]);
  assert.equal(first.since, 0);
  first.onopen!();
  for (const seq of [1, 2, 2, 1, 3]) first.send(ball(seq));
  await until("the balls", () => f.balls().length === 3);
  assert.deepEqual(f.balls(), [1, 2, 3]);
  first.onclose!();
  const second = await until("a second socket", () => sockets[1]);
  assert.equal(second.since, 3);
  f.stop();
});

test("a refresh opens the socket before the match details arrive", async () => {
  saveCopy([1, 2, 3]);
  holdDetails = true;
  const f = follow();
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0]!.since, 3);
  f.stop();
});

test("an old copy waits for the match and starts from the current game", async () => {
  saveCopy([1, 2], Date.now() - 600_000);
  match = { id: "demo", gameStartSeq: 50, lastSeq: 60 };
  const f = follow();
  assert.equal(sockets.length, 0);
  const socket = await until("a socket", () => sockets[0]);
  assert.equal(socket.since, 49);
  assert.ok(f.actions.some((a) => a.type === "clearBalls"));
  f.stop();
});

test("a server that knows fewer balls than the copy is followed from its own start", async () => {
  saveCopy([500, 501]);
  const f = follow();
  sockets[0]!.send({ type: "hello", matchId: "demo", lastSeq: 3, match, viewers: 1 });
  const again = await until("a second socket", () => sockets[1]);
  assert.equal(sockets[0]!.closed, true);
  assert.equal(again.since, 0);
  f.stop();
});

test("a match that does not exist is reported and not retried", async () => {
  status = 404;
  const f = follow();
  await until("the error", () => f.actions.some((a) => a.type === "error"));
  await sleep(100);
  assert.equal(sockets.length, 0);
  assert.equal(calls.length, 1);
  f.stop();
});

test("after stopping, nothing reconnects", async () => {
  const f = follow();
  const socket = await until("a socket", () => sockets[0]);
  f.stop();
  assert.equal(socket.closed, true);
  socket.onclose!();
  await sleep(1000);
  assert.equal(sockets.length, 1);
});

test("commentary missed while away is read again after reconnecting", async () => {
  saveCopy([1, 2, 3]);
  const f = follow();
  sockets[0]!.onopen!();
  sockets[0]!.send({ type: "hello", matchId: "demo", lastSeq: 5, match, viewers: 1 });
  await until("the fill", () => f.actions.some((a) => a.type === "fill"));
  assert.ok(calls.includes("/api/matches/demo/balls?since=0"));
  f.stop();
});

test("coming back online while connecting does not open a second socket", async () => {
  const f = follow();
  heard.get("online")!();
  await until("a socket", () => sockets[0]);
  heard.get("online")!();
  await sleep(100);
  assert.equal(sockets.length, 1);
  assert.equal(calls.filter((c) => c === "/api/matches/demo").length, 1);
  f.stop();
});
