import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";

export type BusEvent =
  | { kind: "ball"; matchId: string; json: string }
  | { kind: "commentary"; matchId: string; json: string }
  | { kind: "message"; matchId: string; json: string }
  | { kind: "viewers"; matchId: string; count: number };
export type BusHandler = (event: BusEvent, origin: string) => void;

/**
 * Carries events between instances. Delivery to this instance's own clients is always direct,
 * so losing Redis never stops the instance that made the event.
 */
export interface Bus {
  readonly id: string;
  /** False while events from other instances may be missed. The hub then polls the database. */
  readonly healthy: boolean;
  publish(event: BusEvent): void;
  subscribe(handler: BusHandler, onRecovered: () => void): void;
  readonly redis: Redis | null;
  close(): Promise<void>;
}

const CHANNEL = "krikbuzz:events";

export function createBus(redisUrl: string | null): Bus {
  const id = randomUUID();
  const handlers: BusHandler[] = [];
  const recovered: (() => void)[] = [];
  const local = (event: BusEvent, origin: string) => { for (const h of handlers) h(event, origin); };

  if (!redisUrl) {
    return {
      id, healthy: true, redis: null,
      publish: (e) => local(e, id),
      subscribe: (h) => { handlers.push(h); },
      close: async () => {},
    };
  }

  const retryStrategy = (n: number) => Math.min(n * 200, 2000);
  const pub = new Redis(redisUrl, { protocol: 2, retryStrategy, enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  const sub = new Redis(redisUrl, { protocol: 2, retryStrategy, maxRetriesPerRequest: null, autoResubscribe: false });
  let healthy = false;
  let lastError = "";
  for (const c of [pub, sub]) c.on("error", (e: Error) => { if (e.message !== lastError) console.warn("redis:", (lastError = e.message)); });
  sub.on("ready", () => {
    sub.subscribe(CHANNEL).then(() => { healthy = true; lastError = ""; for (const f of recovered) f(); }, () => {});
  });
  sub.on("close", () => { healthy = false; });
  sub.on("message", (_channel: string, raw: string) => {
    try {
      const { origin, event } = JSON.parse(raw);
      if (origin !== id) local(event, origin);
    } catch { console.warn("redis: ignored a malformed event"); }
  });

  return {
    id, redis: pub,
    get healthy() { return healthy; },
    publish(event) {
      local(event, id);
      // If this fails, other instances find the ball in the database: see Hub.sync.
      pub.publish(CHANNEL, JSON.stringify({ origin: id, event })).catch(() => {});
    },
    subscribe(h, onRecovered) { handlers.push(h); recovered.push(onRecovered); },
    async close() { pub.disconnect(); sub.disconnect(); },
  };
}
