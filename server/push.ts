import * as webpush from "web-push";
import type { Db } from "./db.ts";
import type { Ball } from "../shared/types.ts";
import { describeBall } from "../shared/scorecard.ts";
import { HttpError } from "./errors.ts";

// The server posts to the endpoint a client gives it, so only real browser push services are accepted.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /\.push\.apple\.com$/];

export class Push {
  private readonly db: Db;
  publicKey = "";
  /** Alerts are sent one wicket after another, away from the code that bowls. */
  private queue: Promise<void> = Promise.resolve();
  private waiting = 0;
  private closed = false;
  constructor(db: Db) { this.db = db; }

  /** Uses the keys from the environment, or creates one pair and keeps it in the database. */
  async init(keys: { publicKey: string; privateKey: string } | null, subject: string) {
    if (!keys) {
      await this.db.query("INSERT INTO settings (key, value) VALUES ('vapid', $1) ON CONFLICT DO NOTHING", [JSON.stringify(webpush.generateVAPIDKeys())]);
      keys = (await this.db.query("SELECT value FROM settings WHERE key = 'vapid'"))[0]!.value;
    }
    webpush.setVapidDetails(subject, keys!.publicKey, keys!.privateKey);
    this.publicKey = keys!.publicKey;
  }

  async subscribe(userId: string, matchId: string, sub: any) {
    let host = "";
    try { const u = new URL(sub?.endpoint); if (u.protocol === "https:" && !u.port) host = u.hostname; } catch { /* handled below */ }
    if (!PUSH_HOSTS.some((h) => h.test(host)) || typeof sub?.keys?.p256dh !== "string" || typeof sub?.keys?.auth !== "string" || JSON.stringify(sub).length > 2000) {
      throw new HttpError(400, "invalid_input", "That is not a valid push subscription.");
    }
    const clean = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } };
    await this.db.query(
      `INSERT INTO push_subscriptions (endpoint, user_id, match_id, subscription) VALUES ($1,$2,$3,$4)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, match_id = EXCLUDED.match_id, subscription = EXCLUDED.subscription`,
      [clean.endpoint, userId, matchId, JSON.stringify(clean)]);
  }

  async unsubscribe(userId: string, endpoint: unknown) {
    await this.db.query("DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2", [String(endpoint), userId]);
  }

  wicket(ball: Ball, teamShort: string) {
    if (this.closed || this.waiting >= 20) return; // an alert that far behind is old news
    this.waiting++;
    this.queue = this.queue.then(() => this.send(ball, teamShort))
      .catch((e) => console.error("wicket alerts failed:", e.message)).finally(() => { this.waiting--; });
  }

  async close() {
    this.closed = true;
    await Promise.race([this.queue, new Promise((r) => setTimeout(r, 2000).unref())]);
  }

  private async send(ball: Ball, teamShort: string) {
    const payload = JSON.stringify({
      title: `Wicket! ${teamShort} ${ball.score.runs}/${ball.score.wickets} (${ball.score.overs})`, body: describeBall(ball), tag: `wicket-${ball.matchId}`,
    });
    // Read in pages, so any number of subscribers takes the same memory.
    for (let after = "", rows; !this.closed; after = rows.at(-1)!.endpoint) {
      rows = await this.db.query("SELECT endpoint, subscription FROM push_subscriptions WHERE match_id = $1 AND endpoint > $2 ORDER BY endpoint LIMIT 50", [ball.matchId, after]);
      if (!rows.length) break;
      await Promise.all(rows.map(async (r) => {
        try { await webpush.sendNotification(r.subscription, payload, { TTL: 60, timeout: 10_000 }); } catch (e: any) {
          if (e.statusCode === 404 || e.statusCode === 410) await this.db.query("DELETE FROM push_subscriptions WHERE endpoint = $1", [r.endpoint]);
          else console.warn("push failed:", e.statusCode ?? e.message);
        }
      }));
    }
  }
}
