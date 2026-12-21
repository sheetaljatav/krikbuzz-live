import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";

/** Sliding-window limiter. Uses Redis when there is one, so the limit holds across instances. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly redis: Redis | null;
  private readonly sweep: NodeJS.Timeout;

  constructor(redis: Redis | null) {
    this.redis = redis;
    this.sweep = setInterval(() => {
      const cut = Date.now() - 120_000;
      for (const [k, v] of this.hits) if ((v.at(-1) ?? 0) < cut) this.hits.delete(k);
    }, 60_000).unref();
  }

  /** Returns 0 when allowed, otherwise the seconds to wait. Refused attempts do not extend the wait. */
  async hit(key: string, limit: number, windowMs: number): Promise<number> {
    if (this.redis?.status === "ready") {
      try {
        const wait = await this.redis.eval(LUA, 1, `krikbuzz:rl:${key}`, Date.now(), windowMs, limit, randomUUID());
        return Math.ceil(Number(wait) / 1000);
      } catch { /* Redis failed: fall back to this instance's own window */ }
    }
    const now = Date.now();
    const list = (this.hits.get(key) ?? []).filter((t) => t > now - windowMs);
    this.hits.set(key, list);
    if (list.length >= limit) return Math.max(1, Math.ceil((list[0]! + windowMs - now) / 1000));
    list.push(now);
    return 0;
  }

  close() { clearInterval(this.sweep); }
}

const LUA = `
local now, window, limit = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
if redis.call('ZCARD', KEYS[1]) >= limit then
  local first = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return math.max(1000, tonumber(first[2]) + window - now)
end
redis.call('ZADD', KEYS[1], now, ARGV[4])
redis.call('PEXPIRE', KEYS[1], window)
return 0`;
