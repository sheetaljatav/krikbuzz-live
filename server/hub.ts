import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { Ball, ServerMessage } from "../shared/types.ts";
import type { Bus, BusEvent } from "./bus.ts";
import type { Chat } from "./chat.ts";
import type { Matches } from "./matches.ts";

const RING = 600;           // recent balls kept in memory, more than one T20 game
const PAGE = 500;           // balls read from the database per replay step
const MAX_BUFFER = 1 << 20; // a client this far behind (1 MB) is dropped; it reconnects with its last seq
const PAUSE_BUFFER = 256 << 10;

interface Entry { seq: number; json: string }
interface Client {
  ws: WebSocket;
  /** seq of the last ball sent. Every send goes through `cursor + 1`, so order and completeness are guaranteed. */
  cursor: number;
  replaying: boolean;
  alive: boolean;
  ip: string;
}

/** One match on this instance: its recent balls and its connected fans. */
class Room {
  readonly clients = new Set<Client>();
  readonly ring: Entry[] = [];
  head = 0;
  /** id of the newest chat message known to have reached this instance. */
  lastChat = 0;
  private chatSyncing = false;
  ready: Promise<void>;
  /** Fans on other instances: origin -> [count, time heard]. */
  readonly remote = new Map<string, [number, number]>();
  private syncing: Promise<void> | null = null;
  private syncAgain = false;
  readonly id: string;
  private readonly matches: Matches;
  private readonly chat: Chat;

  constructor(id: string, matches: Matches, chat: Chat) {
    this.id = id;
    this.matches = matches;
    this.chat = chat;
    this.ready = this.load();
  }

  private async load() {
    const { lastSeq } = await this.matches.get(this.id);
    this.lastChat = await this.chat.lastId(this.id);
    for (const b of await this.matches.ballsAfter(this.id, Math.max(0, lastSeq - RING), RING)) this.push(b.seq, JSON.stringify(b));
    this.head = Math.max(this.head, lastSeq);
  }

  private push(seq: number, json: string) {
    this.ring.push({ seq, json });
    if (this.ring.length > RING) this.ring.shift();
    this.head = seq;
  }

  /** A ball from the simulator or from another instance. */
  async ingest(seq: number, json: string) {
    await this.ready;
    if (seq <= this.head) return;
    if (seq !== this.head + 1 || this.syncing) return this.sync(); // one was missed: read it from the database
    this.push(seq, json);
    this.broadcastHead(json);
  }

  /** Reads any ball after `head` from the database. Safe to call at any time. */
  sync(): Promise<void> {
    if (this.syncing) { this.syncAgain = true; return this.syncing; }
    this.syncing = (async () => {
      await this.ready;
      const bare: number[] = [];
      do {
        this.syncAgain = false;
        for (;;) {
          const balls = await this.matches.ballsAfter(this.id, this.head, PAGE);
          for (const b of balls) {
            const json = JSON.stringify(b);
            this.push(b.seq, json);
            this.broadcastHead(json);
            if (!b.commentary) bare.push(b.seq);
          }
          if (balls.length < PAGE) break;
        }
      } while (this.syncAgain);
      if (bare.length) this.chase(bare.slice(-20), [3000, 10_000, 30_000]);
    })().finally(() => { this.syncing = null; });
    return this.syncing;
  }

  /** Balls read before their commentary was written: whoever wrote it may not be able to tell us, so look again. */
  private chase(seqs: number[], waits: number[]) {
    const [wait, ...later] = waits;
    if (wait === undefined || !this.clients.size) return;
    setTimeout(async () => {
      try {
        const left = new Set(seqs);
        for (const b of await this.matches.ballsBySeq(this.id, seqs)) {
          if (!b.commentary) continue;
          left.delete(b.seq);
          this.annotate(b.seq, b.commentary, b.commentarySource!);
          this.broadcast(JSON.stringify({ type: "commentary", matchId: this.id, ballSeq: b.seq, text: b.commentary, source: b.commentarySource! } satisfies ServerMessage));
        }
        if (left.size) this.chase([...left], later);
      } catch (e: any) { console.error("commentary not read:", e.message); }
    }, wait).unref();
  }

  /** Reads chat another instance stored but could not send. Fans drop a message they already have. */
  async syncChat() {
    if (this.chatSyncing) return;
    this.chatSyncing = true;
    try {
      await this.ready;
      for (const message of await this.chat.after(this.id, this.lastChat)) {
        this.lastChat = message.id;
        this.broadcast(JSON.stringify({ type: "chat", matchId: this.id, message } satisfies ServerMessage));
      }
    } finally { this.chatSyncing = false; }
  }

  private broadcastHead(json: string) {
    for (const c of this.clients) {
      if (c.replaying) continue; // its replay loop will reach this ball
      if (c.cursor !== this.head - 1) { void this.replay(c); continue; }
      if (c.ws.bufferedAmount > MAX_BUFFER) { c.ws.terminate(); continue; }
      c.cursor = this.head;
      c.ws.send(json);
    }
  }

  /** Other messages have no order to protect, so they go to everyone at once. */
  broadcast(json: string) {
    for (const c of this.clients) if (c.ws.readyState === c.ws.OPEN && c.ws.bufferedAmount < MAX_BUFFER) c.ws.send(json);
  }

  /** Puts late commentary into the ring so replays include it. */
  annotate(seq: number, text: string, source: string) {
    const first = this.ring[0]?.seq;
    const entry = first === undefined ? undefined : this.ring[seq - first];
    if (entry?.seq === seq) entry.json = JSON.stringify({ ...JSON.parse(entry.json), commentary: text, commentarySource: source });
  }

  /** Sends every ball after the client's cursor, in order, then switches it to live in the same tick. */
  async replay(c: Client) {
    if (c.replaying) return;
    c.replaying = true;
    try {
      while (c.ws.readyState === c.ws.OPEN) {
        if (c.cursor >= this.head) break; // caught up; no await between here and `replaying = false`
        const first = this.ring[0]?.seq ?? Infinity;
        if (c.cursor + 1 >= first) {
          const from = c.cursor + 1 - first;
          for (const e of this.ring.slice(from, from + PAGE)) { c.ws.send(e.json); c.cursor = e.seq; }
        } else {
          const balls = await this.matches.ballsAfter(this.id, c.cursor, PAGE);
          if (balls.length === 0) { c.cursor = this.head; break; }
          for (const b of balls) { c.ws.send(JSON.stringify(b)); c.cursor = b.seq; }
        }
        // A slow phone sets its own pace, and memory stays bounded.
        const giveUp = Date.now() + 30_000;
        while (c.ws.readyState === c.ws.OPEN && c.ws.bufferedAmount > PAUSE_BUFFER) {
          if (Date.now() > giveUp) { c.ws.terminate(); return; }
          await new Promise((r) => setTimeout(r, 25));
        }
      }
    } catch (e: any) {
      console.error("replay failed:", e.message);
      c.ws.close(1011, "replay failed"); // the client reconnects with its last seq
    } finally {
      c.replaying = false;
    }
  }

  viewers() {
    let n = this.clients.size;
    for (const [origin, [count, at]] of this.remote) {
      if (Date.now() - at > 15_000) this.remote.delete(origin);
      else n += count;
    }
    return n;
  }
}

export class Hub {
  private readonly rooms = new Map<string, Room>();
  private readonly wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 4096 });
  private readonly perIp = new Map<string, number>();
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly matches: Matches;
  private readonly chat: Chat;
  private readonly bus: Bus;
  private readonly clientIp: (req: IncomingMessage) => string;
  private readonly maxPerIp: number;
  /** Called when the first fan of a match connects to this instance. */
  onFirstFan: (matchId: string) => void = () => {};

  constructor(matches: Matches, chat: Chat, bus: Bus, clientIp: (req: IncomingMessage) => string, maxPerIp: number) {
    this.chat = chat;
    this.maxPerIp = maxPerIp;
    this.matches = matches;
    this.bus = bus;
    this.clientIp = clientIp;
    bus.subscribe((e, origin) => this.onEvent(e, origin), () => { for (const r of this.rooms.values()) { this.safeSync(r); this.safeSyncChat(r); } });
    this.timers.push(
      setInterval(() => this.heartbeat(), 25_000),
      setInterval(() => this.announce(), 5_000),
      // With Redis down, balls bowled by another instance still arrive within half a second.
      setInterval(() => { if (!bus.healthy) for (const r of this.rooms.values()) { this.safeSync(r); this.safeSyncChat(r); } }, 500),
    );
    for (const t of this.timers) t.unref();
  }

  private safeSync(room: Room) { room.sync().catch((e) => console.error("sync failed:", e.message)); }
  private safeSyncChat(room: Room) { room.syncChat().catch((e) => console.error("chat sync failed:", e.message)); }

  /** Another instance bowled. Without a working Redis it cannot say so, so the ball is read now. */
  catchUp(matchId: string) {
    if (this.bus.redis && this.bus.healthy) return;
    const room = this.rooms.get(matchId);
    if (room) this.safeSync(room);
  }

  private onEvent(e: BusEvent, origin: string) {
    const room = this.rooms.get(e.matchId);
    if (!room) {
      // Fans on another instance count too: this instance may be the one bowling, and asks who is watching.
      if (e.kind === "viewers" && e.count > 0) {
        this.room(e.matchId).then((r) => r.remote.set(origin, [e.count, Date.now()]), (err) => console.error("room not opened:", err.message));
      }
      return;
    }
    if (e.kind === "ball") {
      const { seq } = JSON.parse(e.json) as Ball;
      room.ingest(seq, e.json).catch((err) => console.error("ingest failed:", err.message));
    } else if (e.kind === "commentary") {
      const m = JSON.parse(e.json);
      room.annotate(m.ballSeq, m.text, m.source);
      room.broadcast(e.json);
    } else if (e.kind === "message") {
      const m = JSON.parse(e.json) as ServerMessage;
      // While Redis is down only the database poll moves this on, so nothing from elsewhere is skipped.
      if (m.type === "chat" && this.bus.healthy) room.lastChat = Math.max(room.lastChat, m.message.id);
      room.broadcast(e.json);
    }
    else if (origin !== this.bus.id) room.remote.set(origin, [e.count, Date.now()]);
  }

  publishBall(ball: Ball) { this.bus.publish({ kind: "ball", matchId: ball.matchId, json: JSON.stringify(ball) }); }
  publish(message: Exclude<ServerMessage, { type: "ball" }>) {
    this.bus.publish({ kind: message.type === "commentary" ? "commentary" : "message", matchId: message.matchId, json: JSON.stringify(message) });
  }

  async room(matchId: string): Promise<Room> {
    let room = this.rooms.get(matchId);
    if (!room) {
      room = new Room(matchId, this.matches, this.chat);
      this.rooms.set(matchId, room);
      room.ready.catch(() => this.rooms.delete(matchId));
    }
    await room.ready;
    return room;
  }

  viewers(matchId: string) { return this.rooms.get(matchId)?.viewers() ?? 0; }

  attach(server: Server) {
    server.on("upgrade", (req, socket, head) => {
      this.upgrade(req, socket, head).catch((e) => {
        console.error("upgrade failed:", e.message);
        reject(socket, 500, "Internal Server Error");
      });
    });
  }

  private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on("error", () => socket.destroy());
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/ws") return reject(socket, 404, "Not Found");
    const matchId = url.searchParams.get("matchId") ?? "";
    const rawSince = url.searchParams.get("since");
    if (!matchId || (rawSince && !/^\d{1,9}$/.test(rawSince))) return reject(socket, 400, "Bad Request");
    const ip = this.clientIp(req);
    if ((this.perIp.get(ip) ?? 0) >= this.maxPerIp) return reject(socket, 429, "Too Many Requests");
    let room: Room;
    try { room = await this.room(matchId); } catch (e: any) {
      return e.status === 404 ? reject(socket, 404, "Not Found") : reject(socket, 503, "Service Unavailable");
    }
    const match = await this.matches.get(matchId);
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      // No `since` means live only. A seq from the future (the database was reset) also starts live.
      const since = Math.min(rawSince ? Number(rawSince) : room.head, room.head);
      const c: Client = { ws, cursor: since, replaying: false, alive: true, ip };
      this.perIp.set(ip, (this.perIp.get(ip) ?? 0) + 1);
      ws.on("pong", () => { c.alive = true; });
      ws.on("error", () => ws.terminate());
      ws.on("close", () => {
        room.clients.delete(c);
        const n = (this.perIp.get(ip) ?? 1) - 1;
        if (n > 0) this.perIp.set(ip, n); else this.perIp.delete(ip);
      });
      ws.send(JSON.stringify({ type: "hello", matchId, lastSeq: room.head, since, match, viewers: room.viewers() + 1 } satisfies ServerMessage));
      room.clients.add(c);
      void room.replay(c);
      if (room.clients.size === 1) this.onFirstFan(matchId);
    });
  }

  private heartbeat() {
    for (const room of this.rooms.values()) for (const c of room.clients) {
      if (!c.alive) { c.ws.terminate(); continue; }
      c.alive = false;
      c.ws.ping();
    }
  }

  private announce() {
    for (const room of this.rooms.values()) {
      this.bus.publish({ kind: "viewers", matchId: room.id, count: room.clients.size });
      if (room.clients.size) room.broadcast(JSON.stringify({ type: "presence", matchId: room.id, viewers: room.viewers() } satisfies ServerMessage));
    }
  }

  close() {
    for (const t of this.timers) clearInterval(t);
    for (const room of this.rooms.values()) for (const c of room.clients) c.ws.close(1001, "server restarting");
    setTimeout(() => { for (const c of this.wss.clients) c.terminate(); }, 500).unref();
    this.wss.close();
  }
}

function reject(socket: Duplex, status: number, text: string) {
  if (socket.writable) socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}
