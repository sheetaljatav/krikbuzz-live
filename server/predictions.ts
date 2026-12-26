import type { Db, Queryable, Row } from "./db.ts";
import type { Ball, Bucket, LeaderRow, Prediction } from "../shared/types.ts";
import { pointsFor } from "../shared/scorecard.ts";
import { checkPredictable } from "./engine.ts";
import { HttpError } from "./errors.ts";

/** How long one reading of a leaderboard is shared. Scoring an over drops it at once on the instance that scored. */
const BOARD_MS = 1500;

export class Predictions {
  private readonly db: Db;
  private readonly boards = new Map<string, { at: number; rows: Promise<LeaderRow[]> }>();
  constructor(db: Db) { this.db = db; }

  /**
   * Stores a prediction. FOR SHARE makes this wait for a ball being bowled, and makes the next ball wait for this,
   * so nobody can slip a prediction in after the over has started.
   */
  async add(matchId: string, userId: string, input: { innings: number; over: number; bucket: Bucket; game?: number }): Promise<Prediction> {
    return this.db.tx(async (q) => {
      const [m] = await q.query("SELECT state, loops FROM matches WHERE id = $1 FOR SHARE", [matchId]);
      if (!m) throw new HttpError(404, "not_found", "There is no match with that id.");
      const check = checkPredictable(m.state, m.loops, input.innings, input.over);
      if (!check.ok) throw new HttpError(check.code === "locked" ? 409 : 400, check.code, check.message);
      if (input.game !== undefined && input.game !== check.game) throw new HttpError(409, "locked", "That game has already ended.");
      const [row] = await q.query(
        `INSERT INTO predictions (match_id, user_id, game, innings, over_no, bucket) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (match_id, user_id, game, innings, over_no) DO NOTHING RETURNING *`,
        [matchId, userId, check.game, input.innings, input.over, input.bucket]);
      if (!row) throw new HttpError(409, "already_predicted", `You have already predicted over ${input.over}.`);
      return toPrediction(row);
    });
  }

  async of(matchId: string, userId: string): Promise<Prediction[]> {
    const rows = await this.db.query("SELECT * FROM predictions WHERE match_id = $1 AND user_id = $2 ORDER BY id DESC LIMIT 50", [matchId, userId]);
    return rows.map(toPrediction);
  }

  /** Scores the over that just ended, inside the transaction of its last ball. Returns the runs it made. */
  async scoreOver(q: Queryable, ball: Ball): Promise<number> {
    const over = [ball.matchId, ball.game, ball.innings, ball.over];
    const [sum] = await q.query("SELECT sum(runs)::int AS runs FROM balls WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no = $4", over);
    const runs: number = sum!.runs;
    await q.query(
      `UPDATE predictions SET status = 'scored', actual_runs = $5,
         points = CASE bucket WHEN '0-5' THEN $6::int WHEN '6-10' THEN $7::int ELSE $8::int END
       WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no = $4 AND status = 'open'`,
      [...over, runs, pointsFor("0-5", runs), pointsFor("6-10", runs), pointsFor("11+", runs)]);
    return runs;
  }

  /** Overs that will never be bowled earn nothing and do not count as a wrong guess. */
  async voidRest(q: Queryable, ball: Ball) {
    await q.query("UPDATE predictions SET status = 'void' WHERE match_id = $1 AND game = $2 AND innings = $3 AND status = 'open'",
      [ball.matchId, ball.game, ball.innings]);
  }

  forget(matchId: string) {
    for (const key of this.boards.keys()) if (key.startsWith(`${matchId}|`)) this.boards.delete(key);
  }

  /**
   * Every fan on the board, best first. Many fans ask at the same moment, so they share one database read:
   * the ranking is kept for a moment, and requests that arrive while it is being read wait for that read.
   */
  ranking(matchId: string, game: number | null = null): Promise<LeaderRow[]> {
    const key = `${matchId}|${game ?? ""}`;
    const cached = this.boards.get(key);
    if (cached && Date.now() - cached.at < BOARD_MS) return cached.rows;
    const rows = this.read(matchId, game);
    this.boards.set(key, { at: Date.now(), rows });
    rows.catch(() => this.boards.delete(key));
    return rows;
  }

  private async read(matchId: string, game: number | null): Promise<LeaderRow[]> {
    const rows = await this.db.query(
      `SELECT u.id, u.name, sum(p.points)::int AS points,
         count(*) FILTER (WHERE p.status = 'scored')::int AS predictions, count(*) FILTER (WHERE p.points = 10)::int AS correct
       FROM predictions p JOIN users u ON u.id = p.user_id
       WHERE p.match_id = $1 AND p.status <> 'void' AND ($2::int IS NULL OR p.game = $2)
       GROUP BY u.id, u.name ORDER BY points DESC, correct DESC, predictions ASC, min(p.id) ASC`, [matchId, game]);
    return rows.map((r, i) => ({ rank: i + 1, userId: r.id, name: r.name, points: r.points, predictions: r.predictions, correct: r.correct }));
  }
}

const toPrediction = (r: Row): Prediction => ({
  id: Number(r.id), game: r.game, innings: r.innings, over: r.over_no, bucket: r.bucket, status: r.status, points: r.points, actualRuns: r.actual_runs,
});
