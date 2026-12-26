import { bowl, newGame } from "../server/engine.ts";
import { DEMO_TEAMS } from "../server/teams.ts";
import type { Ball } from "../shared/types.ts";

/** Small seeded generator, so a failing game can be reproduced. */
export function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Plays one whole game with the real engine. */
export function playGame(seed: number, overs = 20) {
  const rng = seeded(seed);
  let state = newGame(DEMO_TEAMS, 1, overs);
  const balls: Ball[] = [];
  do {
    const r = bowl(state, DEMO_TEAMS, rng);
    state = r.state;
    balls.push({ ...r.ball, matchId: "demo", seq: balls.length + 1, ts: "" });
  } while (state.status !== "finished");
  return { balls, state };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until<T>(what: string, fn: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(20);
  }
}

// ---- A running instance ----

import { randomUUID } from "node:crypto";
import { createServer, type AddressInfo } from "node:net";
import { createServer as createHttp } from "node:http";
import { WebSocket } from "ws";
import type { Config } from "../server/config.ts";
import { openDb, type Db } from "../server/db.ts";
import { createApp } from "../server/app.ts";
import type { ServerMessage } from "../shared/types.ts";

export const testConfig = (over: Partial<Config> = {}): Config => ({
  port: 0, databaseUrl: null, dataDir: "memory://", redisUrl: null, jwtSecret: "test-secret-test-secret-test-secret",
  admin: { email: "admin@test.dev", password: "admin-password" }, ballIntervalMs: 100, oversPerInnings: 20, keepGames: 0,
  trustProxy: 0, maxSocketsPerIp: 200, llm: [], aiProviders: {}, commentaryDailyCalls: 1_000_000, commentaryGapMs: 0, anonymousAskDailyCalls: 1_000_000, commentaryWhenIdle: true, vapid: null, vapidSubject: "mailto:test@example.com", ...over,
});

/** TEST_DATABASE_URL runs the same tests on a real Postgres server. */
export const testDb = () => openDb(process.env.TEST_DATABASE_URL ?? null, "memory://");

export async function startApp(over: Partial<Config> = {}, opts: { db?: Db; simulate?: boolean } = {}) {
  const db = opts.db ?? (await testDb());
  const app = await createApp(testConfig(over), db);
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  const port = (app.server.address() as AddressInfo).port;
  if (opts.simulate !== false) await app.simulator.start();
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  };
  return {
    app, db, port, call,
    fan: async (name = "Fan") => {
      const email = `${randomUUID()}@test.dev`;
      const r = await call("POST", "/api/auth/signup", { email, password: "password-1", name });
      return { token: r.body.token as string, user: r.body.user, email };
    },
    adminToken: async () => (await call("POST", "/api/auth/login", { email: "admin@test.dev", password: "admin-password" })).body.token as string,
    ws: (since?: number, matchId = "demo") => new Fan(`ws://127.0.0.1:${port}/ws?matchId=${matchId}${since === undefined ? "" : `&since=${since}`}`),
    stop: async () => { await app.close(); if (!opts.db) await db.close(); },
  };
}

/** A connected fan that records everything it receives. */
export class Fan {
  readonly messages: ServerMessage[] = [];
  readonly ws: WebSocket;
  readonly opened: Promise<void>;
  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on("message", (d) => this.messages.push(JSON.parse(String(d))));
    this.opened = new Promise((res, rej) => { this.ws.once("open", res); this.ws.once("error", rej); });
    this.opened.catch(() => {});
  }
  get balls() { return this.messages.filter((m) => m.type === "ball"); }
  get seqs() { return this.balls.map((b) => b.seq); }
  close() { this.ws.terminate(); }
}

/** A stand-in for an OpenAI-compatible model. `reply` returns the JSON the model would answer with. */
export async function fakeLlm(reply: (system: string, input: any) => unknown | Promise<unknown>) {
  const state = { calls: 0 };
  const server = createHttp(async (req, res) => {
    state.calls++;
    let raw = "";
    for await (const c of req) raw += c;
    const { messages } = JSON.parse(raw);
    const out = await reply(messages[0].content, JSON.parse(messages[1].content));
    if (typeof out === "number") return void res.writeHead(out).end();
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { content: typeof out === "string" ? out : JSON.stringify(out) } }] }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    state,
    config: [{ name: "fake", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, apiKey: "", model: "fake" }],
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

/**
 * Speaks just enough of the Redis protocol (handshake, PUBLISH, SUBSCRIBE) to test the bus on a machine
 * without Redis. Set TEST_REDIS_URL to use a real server, as CI does.
 */
export async function fakeRedis() {
  const subscribers = new Set<import("node:net").Socket>();
  const sockets = new Set<import("node:net").Socket>();
  const bulk = (s: string) => `$${Buffer.byteLength(s)}\r\n${s}\r\n`;
  const server = createServer((socket) => {
    let buf = Buffer.alloc(0);
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => { sockets.delete(socket); subscribers.delete(socket); });
    socket.on("data", (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        const args = readCommand();
        if (!args) return;
        const cmd = args[0]!.toUpperCase();
        if (cmd === "SUBSCRIBE") { subscribers.add(socket); socket.write(`*3\r\n${bulk("subscribe")}${bulk(args[1]!)}:1\r\n`); }
        else if (cmd === "PUBLISH") {
          for (const s of subscribers) s.write(`*3\r\n${bulk("message")}${bulk(args[1]!)}${bulk(args[2]!)}`);
          socket.write(`:${subscribers.size}\r\n`);
        }
        else if (cmd === "INFO") socket.write(bulk("redis_version:7.0.0\r\nloading:0"));
        else if (cmd === "HELLO" || cmd === "EVAL") socket.write("-ERR unknown command\r\n");
        else socket.write("+OK\r\n");
      }
    });
    function readCommand(): string[] | null {
      const line = (from: number) => { const i = buf.indexOf("\r\n", from); return i < 0 ? null : { text: buf.toString("utf8", from, i), next: i + 2 }; };
      const head = line(0);
      if (!head) return null;
      let at = head.next;
      const args: string[] = [];
      for (let i = 0; i < Number(head.text.slice(1)); i++) {
        const len = line(at);
        if (!len) return null;
        const size = Number(len.text.slice(1));
        if (buf.length < len.next + size + 2) return null;
        args.push(buf.toString("utf8", len.next, len.next + size));
        at = len.next + size + 2;
      }
      buf = buf.subarray(at);
      return args;
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `redis://127.0.0.1:${(server.address() as AddressInfo).port}`,
    /** Cuts every connection and refuses new ones, like a Redis outage. */
    kill: () => { server.close(); for (const s of sockets) s.destroy(); },
  };
}
