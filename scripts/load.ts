/**
 * The realtime check from the brief: many fans on one link, every ball to every fan within a second,
 * then a reconnect that must replay what was missed.
 *
 *   npm run test:load -- http://localhost:3000 50 30     (url, clients, seconds)
 *
 * Two figures are printed. "Spread" is the time between the first and the last fan getting a ball: it does not
 * depend on clocks. "Latency" is from the server's timestamp to arrival, so it needs this machine's clock to be right.
 */
import { WebSocket } from "ws";

const base = process.argv[2] ?? "http://localhost:3000";
const clients = Number(process.argv[3] ?? 50);
const seconds = Number(process.argv[4] ?? 30);
const wsBase = base.replace(/^http/, "ws").replace(/\/$/, "");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Client { got: Map<number, number>; order: number[]; ws: WebSocket; errors: number }
const latency: number[] = [];
let recording = false;

function connect(since?: number): Promise<Client> {
  const c: Client = { got: new Map(), order: [], ws: new WebSocket(`${wsBase}/ws?matchId=demo${since === undefined ? "" : `&since=${since}`}`), errors: 0 };
  c.ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    if (m.type !== "ball") return;
    c.got.set(m.seq, Date.now());
    c.order.push(m.seq);
    if (recording) latency.push(Date.now() - Date.parse(m.ts));
  });
  return new Promise((res, rej) => { c.ws.once("open", () => res(c)); c.ws.once("error", rej); });
}
const pct = (list: number[], p: number) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))] ?? NaN;
const gapFree = (order: number[]) => order.every((s, i) => i === 0 || s === order[i - 1]! + 1);

const fans = await Promise.all(Array.from({ length: clients }, () => connect()));
console.log(`${fans.length} fans connected to ${base}. Watching for ${seconds}s.`);
await sleep(500);
recording = true;

// One fan drops for ten seconds, or a third of a shorter run, and comes back with the last seq it saw.
await sleep(seconds * 333);
const dropped = fans[0]!;
const lastSeen = dropped.order.at(-1);
dropped.ws.terminate();
await sleep(Math.min(10_000, seconds * 333));
recording = false; // replayed balls are old by design
const back = await connect(lastSeen);
await sleep(300);
recording = true;
await sleep(seconds * 333);
recording = false;

const rest = fans.slice(1);
const first = Math.max(...rest.map((f) => f.order[0] ?? Infinity));
const last = Math.min(...rest.map((f) => f.order.at(-1) ?? 0));
let missing = 0;
const spreads: number[] = [];
for (let seq = first; seq <= last; seq++) {
  const times = rest.map((f) => f.got.get(seq)).filter((t) => t !== undefined);
  missing += rest.length - times.length;
  spreads.push(Math.max(...times) - Math.min(...times));
}
const balls = last - first + 1;
const orderOk = rest.every((f) => gapFree(f.order));
const replayOk = back.order[0] === lastSeen! + 1 && gapFree(back.order) && back.order.at(-1)! >= last;
console.log(`balls: ${balls} (one every ${(seconds / balls).toFixed(2)}s or so)`);
console.log(`missing deliveries: ${missing}; in order with no gap: ${orderOk}`);
console.log(`spread   p50 ${pct(spreads, 0.5)} ms, max ${Math.max(...spreads)} ms`);
console.log(`latency  p50 ${pct(latency, 0.5)} ms, p99 ${pct(latency, 0.99)} ms, max ${Math.max(...latency)} ms`);
console.log(`reconnect: left after ball ${lastSeen}, came back and got ${back.order[0]} to ${back.order.at(-1)}, complete and in order: ${replayOk}`);
const pass = balls > 0 && missing === 0 && orderOk && replayOk && Math.max(...spreads) <= 1000 && Math.max(...latency) <= 1000;
console.log(pass ? "PASS" : "FAIL");
process.exit(pass ? 0 : 1);
