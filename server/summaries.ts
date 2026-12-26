import type { Db } from "./db.ts";
import type { Summary } from "../shared/types.ts";

export class Summaries {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }

  /** `skipped` marks a plain summary written because nobody was watching, so the model can still write it later. */
  async save(s: Summary, skipped = false) {
    await this.db.query(
      `INSERT INTO summaries (match_id, game, innings, headline, highlights, source) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [s.matchId, s.game, s.innings, s.headline, JSON.stringify(s.highlights), skipped ? "skipped" : s.source]);
  }

  /** Takes the newest summary if it was skipped. Only one caller gets it, on any instance, and only once. */
  async claimSkipped(matchId: string): Promise<{ game: number; innings: number } | null> {
    const [row] = await this.db.query(
      `UPDATE summaries s SET source = 'template' WHERE match_id = $1 AND source = 'skipped'
         AND NOT EXISTS (SELECT 1 FROM summaries n WHERE n.match_id = s.match_id AND (n.game, n.innings) > (s.game, s.innings))
       RETURNING game, innings`, [matchId]);
    return row ? { game: row.game, innings: row.innings } : null;
  }

  async replace(s: Summary) {
    await this.db.query("UPDATE summaries SET headline = $4, highlights = $5, source = $6 WHERE match_id = $1 AND game = $2 AND innings = $3",
      [s.matchId, s.game, s.innings, s.headline, JSON.stringify(s.highlights), s.source]);
  }

  async recent(matchId: string): Promise<Summary[]> {
    const rows = await this.db.query("SELECT * FROM summaries WHERE match_id = $1 ORDER BY game DESC, innings DESC LIMIT 4", [matchId]);
    return rows.map((r) => ({
      matchId: r.match_id, game: r.game, innings: r.innings, headline: r.headline, highlights: r.highlights,
      source: r.source === "ai" ? "ai" : "template", ts: new Date(r.created_at).toISOString(),
    }));
  }
}
