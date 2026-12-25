import type { Db } from "./db.ts";

const WINDOW_MS = 10 * 60_000;
const STRIKES = 5;
const FIRST_MUTE_MS = 10 * 60_000;
const LATER_MUTE_MS = 24 * 60 * 60_000;

/** Counts blocked messages per account and closes chat for fans who keep sending them. Kept in Postgres, so every instance agrees. */
export class Mutes {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }

  /** When chat opens again for this fan, or null if it is open. */
  async until(userId: string): Promise<Date | null> {
    const [row] = await this.db.query("SELECT muted_until FROM chat_penalties WHERE user_id = $1 AND muted_until > $2", [userId, new Date()]);
    return row ? new Date(row.muted_until) : null;
  }

  /** Records a blocked message. One sent during a mute adds nothing, so a mute cannot grow by itself. */
  async strike(userId: string): Promise<{ until: Date | null; left: number }> {
    return this.db.tx(async (q) => {
      await q.query("INSERT INTO chat_penalties (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [userId]);
      const row = (await q.query("SELECT * FROM chat_penalties WHERE user_id = $1 FOR UPDATE", [userId]))[0]!;
      const now = Date.now();
      if (row.muted_until && new Date(row.muted_until).getTime() > now) return { until: new Date(row.muted_until), left: 0 };
      const strikes = [...(row.strikes as number[]).filter((t) => t > now - WINDOW_MS), now];
      const muted = strikes.length >= STRIKES;
      const until = muted ? new Date(now + (row.mutes === 0 ? FIRST_MUTE_MS : LATER_MUTE_MS)) : null;
      await q.query("UPDATE chat_penalties SET strikes = $2::jsonb, mutes = $3, muted_until = $4 WHERE user_id = $1",
        [userId, JSON.stringify(muted ? [] : strikes), row.mutes + (muted ? 1 : 0), until]);
      return { until, left: STRIKES - strikes.length };
    });
  }
}

/** What the browser needs to show when chat opens again. Seconds, because a phone's clock can be wrong. */
export const muteInfo = (until: Date | null) => ({
  mutedUntil: until?.toISOString() ?? null,
  mutedFor: until ? Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000)) : 0,
});
