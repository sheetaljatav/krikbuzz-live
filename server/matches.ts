import type { Db, Row } from "./db.ts";
import type { Ball, CommentarySource, LeaderRow, MatchView, Prediction, Bucket, Score, Summary } from "../shared/types.ts";
import { makeScore, pointsFor } from "../shared/scorecard.ts";
import { bowl, checkPredictable, newGame, nextOver, type GameState, type Outcome, type Teams } from "./engine.ts";
import { DEMO_TEAMS, SECOND_TEAMS } from "./teams.ts";
import { HttpError } from "./errors.ts";

export interface BowlResult {
  ball: Ball;
  /** Set when this ball ended an over: predictions for it have been scored. */
  settled: { game: number; innings: number; over: number; runs: number } | null;
}

const toBall = (r: Row): Ball => ({ ...r.data, commentary: r.commentary, commentarySource: r.commentary_source });
const iso = (v: unknown) => new Date(v as string).toISOString();

export class Matches {
  readonly db: Db;
  constructor(db: Db) { this.db = db; }

  async seed(overs: number) {
    const add = (id: string, title: string, venue: string, teams: Teams, loops: boolean, sort: number) =>
      this.db.query(
        `INSERT INTO matches (id, title, venue, teams, state, loops, running, sort) VALUES ($1,$2,$3,$4,$5,$6,$6,$7) ON CONFLICT (id) DO NOTHING`,
        [id, title, venue, JSON.stringify(teams), JSON.stringify(newGame(teams, 1, overs)), loops, sort],
      );
    await add("demo", "Mumbai Mariners v Chennai Cyclones", "Simulated match, always live", DEMO_TEAMS, true, 0);
    await add("final", "Delhi Drifters v Kolkata Comets", "Simulated match, started by an admin", SECOND_TEAMS, false, 1);
    // The demo must never stop, whatever happened before a restart.
    await this.db.query(`UPDATE matches SET running = true WHERE id = 'demo'`);
  }

  private view(r: Row): MatchView {
    const state = r.state as GameState;
    const atBreak = state.status === "innings_break" || state.status === "finished";
    const { runs, wickets, legalBalls, battingTeam } = state.current;
    const last = r.last_score as (Score & { battingTeam: "A" | "B"; innings: 1 | 2 }) | null;
    // At a break keep showing the innings that just ended, not an empty new one.
    const show = atBreak && last ? last : { ...makeScore(runs, wickets, legalBalls, state.target), battingTeam, innings: state.innings };
    return {
      id: r.id, title: r.title, venue: r.venue, status: state.status, loops: r.loops, game: state.game,
      gameStartSeq: r.game_start_seq, lastSeq: r.last_seq, innings: show.innings, maxOvers: state.maxOvers,
      battingTeam: show.battingTeam, teams: r.teams,
      score: makeScore(show.runs, show.wickets, show.legalBalls, show.target),
      innings1: r.innings1, result: state.result, nextOver: nextOver(state, r.loops),
    };
  }

  async list(): Promise<MatchView[]> {
    return (await this.db.query("SELECT * FROM matches ORDER BY sort, id")).map((r) => this.view(r));
  }

  async get(id: string): Promise<MatchView> {
    const [r] = await this.db.query("SELECT * FROM matches WHERE id = $1", [id]);
    if (!r) throw new HttpError(404, "not_found", "There is no match with that id.");
    return this.view(r);
  }

  async runningIds(): Promise<string[]> {
    return (await this.db.query("SELECT id FROM matches WHERE running")).map((r) => r.id);
  }

  async setRunning(id: string, running: boolean) {
    await this.db.query("UPDATE matches SET running = $2, next_ball_at = now() WHERE id = $1", [id, running]);
  }

  /**
   * Bowls the next ball in one transaction: lock the match row, store the ball, move the state on and score the over.
   * The row lock gives every ball a unique, gap-free seq even when several instances run the simulator:
   * the first one bowls, and the others find `next_ball_at` has moved and get the wait instead.
   */
  async bowlNext(id: string, intervalMs: number, opts: { now?: boolean; force?: Outcome } = {}): Promise<BowlResult | { waitMs: number } | null> {
    return this.db.tx(async (q) => {
      const [m] = await q.query(
        `SELECT *, GREATEST(0, EXTRACT(EPOCH FROM next_ball_at - clock_timestamp()) * 1000)::float8 AS wait_ms FROM matches WHERE id = $1 FOR UPDATE`, [id]);
      if (!m) return null;
      const prev = m.state as GameState;
      if (!opts.now) {
        if (!m.running) return null;
        if (m.wait_ms > 0) return { waitMs: m.wait_ms };
      }
      if (prev.status === "finished" && !m.loops) return null;

      const { state, ball: draft } = bowl(prev, m.teams, Math.random, opts.force);
      const seq: number = m.last_seq + 1;
      const ball: Ball = { ...draft, matchId: id, seq, ts: new Date().toISOString() };
      const newGameStarted = state.game !== prev.game;
      await q.query(
        `INSERT INTO balls (match_id, seq, game, innings, over_no, runs, legal, wicket, data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [id, seq, ball.game, ball.innings, ball.over, ball.runs, ball.legal, ball.wicket !== null, JSON.stringify(ball)]);
      const innings1 = ball.innings === 1 && ball.inningsComplete ? ball.score : newGameStarted ? null : m.innings1;
      const lastScore = { ...ball.score, battingTeam: ball.battingTeam, innings: ball.innings };
      const stop = state.status === "finished" && !m.loops;
      await q.query(
        `UPDATE matches SET state = $2, last_seq = $3, game_start_seq = $4, innings1 = $5, last_score = $6, running = running AND NOT $7,
           next_ball_at = clock_timestamp() + $8 * interval '1 millisecond' WHERE id = $1`,
        [id, JSON.stringify(state), seq, newGameStarted ? seq : m.game_start_seq, innings1 && JSON.stringify(innings1),
          JSON.stringify(lastScore), stop, intervalMs]);

      let settled: BowlResult["settled"] = null;
      if (ball.overComplete) {
        const [sum] = await q.query(
          `SELECT sum(runs)::int AS runs FROM balls WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no = $4`,
          [id, ball.game, ball.innings, ball.over]);
        const runs: number = sum!.runs;
        await q.query(
          `UPDATE predictions SET status = 'scored', actual_runs = $5,
             points = CASE bucket WHEN '0-5' THEN $6::int WHEN '6-10' THEN $7::int ELSE $8::int END
           WHERE match_id = $1 AND game = $2 AND innings = $3 AND over_no = $4 AND status = 'open'`,
          [id, ball.game, ball.innings, ball.over, runs, pointsFor("0-5", runs), pointsFor("6-10", runs), pointsFor("11+", runs)]);
        settled = { game: ball.game, innings: ball.innings, over: ball.over, runs };
      }
      if (ball.inningsComplete) {
        // Overs that will never be bowled earn nothing and do not count as a wrong guess.
        await q.query(`UPDATE predictions SET status = 'void' WHERE match_id = $1 AND game = $2 AND innings = $3 AND status = 'open'`,
          [id, ball.game, ball.innings]);
      }
      return { ball, settled };
    });
  }

  async ballsAfter(id: string, since: number, limit: number): Promise<Ball[]> {
    const rows = await this.db.query(
      "SELECT data, commentary, commentary_source FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq LIMIT $3", [id, since, limit]);
    return rows.map(toBall);
  }

  async gameBalls(id: string, game: number): Promise<Ball[]> {
    const rows = await this.db.query(
      "SELECT data, commentary, commentary_source FROM balls WHERE match_id = $1 AND game = $2 ORDER BY seq", [id, game]);
    return rows.map(toBall);
  }

  async setCommentary(id: string, seq: number, text: string, source: CommentarySource) {
    await this.db.query("UPDATE balls SET commentary = $3, commentary_source = $4 WHERE match_id = $1 AND seq = $2", [id, seq, text, source]);
  }

  /** Balls left without commentary by a crash. Recent ones may still be in another instance's queue. */
  async ballsMissingCommentary(): Promise<Ball[]> {
    const rows = await this.db.query(
      "SELECT data, commentary, commentary_source FROM balls WHERE commentary IS NULL AND created_at < now() - interval '2 minutes' ORDER BY seq LIMIT 1000");
    return rows.map(toBall);
  }

  async prune(id: string, keepGames: number, currentGame: number) {
    await this.db.query("DELETE FROM balls WHERE match_id = $1 AND game <= $2", [id, currentGame - keepGames]);
  }

  /**
   * Stores a prediction. FOR SHARE makes this wait for a ball being bowled, and makes the next ball wait for this,
   * so nobody can slip a prediction in after the over has started.
   */
  async predict(id: string, userId: string, input: { innings: number; over: number; bucket: Bucket; game?: number }): Promise<Prediction> {
    return this.db.tx(async (q) => {
      const [m] = await q.query("SELECT state, loops FROM matches WHERE id = $1 FOR SHARE", [id]);
      if (!m) throw new HttpError(404, "not_found", "There is no match with that id.");
      const check = checkPredictable(m.state, m.loops, input.innings, input.over);
      if (!check.ok) throw new HttpError(check.code === "locked" ? 409 : 400, check.code, check.message);
      if (input.game !== undefined && input.game !== check.game) throw new HttpError(409, "locked", "That game has already ended.");
      const [row] = await q.query(
        `INSERT INTO predictions (match_id, user_id, game, innings, over_no, bucket) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (match_id, user_id, game, innings, over_no) DO NOTHING RETURNING *`,
        [id, userId, check.game, input.innings, input.over, input.bucket]);
      if (!row) throw new HttpError(409, "already_predicted", `You have already predicted over ${input.over}.`);
      return toPrediction(row);
    });
  }

  async predictionsOf(id: string, userId: string): Promise<Prediction[]> {
    const rows = await this.db.query("SELECT * FROM predictions WHERE match_id = $1 AND user_id = $2 ORDER BY id DESC LIMIT 50", [id, userId]);
    return rows.map(toPrediction);
  }

  async leaderboard(id: string, game: number | null = null, limit = 50): Promise<LeaderRow[]> {
    const rows = await this.db.query(
      `SELECT u.id, u.name, sum(p.points)::int AS points, count(*)::int AS predictions, count(*) FILTER (WHERE p.points = 10)::int AS correct
       FROM predictions p JOIN users u ON u.id = p.user_id
       WHERE p.match_id = $1 AND p.status <> 'void' AND ($2::int IS NULL OR p.game = $2)
       GROUP BY u.id, u.name ORDER BY points DESC, correct DESC, predictions ASC, min(p.id) ASC LIMIT $3`, [id, game, limit]);
    return rows.map((r, i) => ({ rank: i + 1, userId: r.id, name: r.name, points: r.points, predictions: r.predictions, correct: r.correct }));
  }

  /** `skipped` marks a plain summary written because nobody was watching, so the model can still write it later. */
  async saveSummary(s: Summary, skipped = false) {
    await this.db.query(
      `INSERT INTO summaries (match_id, game, innings, headline, highlights, source) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [s.matchId, s.game, s.innings, s.headline, JSON.stringify(s.highlights), skipped ? "skipped" : s.source]);
  }

  /** Takes the newest summary if it was skipped. Only one caller gets it, on any instance, and only once. */
  async claimSkippedSummary(id: string): Promise<{ game: number; innings: number } | null> {
    const [row] = await this.db.query(
      `UPDATE summaries s SET source = 'template' WHERE match_id = $1 AND source = 'skipped'
         AND NOT EXISTS (SELECT 1 FROM summaries n WHERE n.match_id = s.match_id AND (n.game, n.innings) > (s.game, s.innings))
       RETURNING game, innings`, [id]);
    return row ? { game: row.game, innings: row.innings } : null;
  }

  async replaceSummary(s: Summary) {
    await this.db.query("UPDATE summaries SET headline = $4, highlights = $5, source = $6 WHERE match_id = $1 AND game = $2 AND innings = $3",
      [s.matchId, s.game, s.innings, s.headline, JSON.stringify(s.highlights), s.source]);
  }

  async summaries(id: string): Promise<Summary[]> {
    const rows = await this.db.query("SELECT * FROM summaries WHERE match_id = $1 ORDER BY game DESC, innings DESC LIMIT 4", [id]);
    return rows.map((r) => ({
      matchId: r.match_id, game: r.game, innings: r.innings, headline: r.headline, highlights: r.highlights, source: r.source === "ai" ? "ai" : "template", ts: iso(r.created_at),
    }));
  }
}

const toPrediction = (r: Row): Prediction => ({
  id: Number(r.id), game: r.game, innings: r.innings, over: r.over_no, bucket: r.bucket, status: r.status, points: r.points, actualRuns: r.actual_runs,
});
