import type { Db, Row } from "./db.ts";
import type { Ball, CommentarySource, MatchView, Score } from "../shared/types.ts";
import { makeScore } from "../shared/scorecard.ts";
import type { Predictions } from "./predictions.ts";
import { bowl, newGame, nextOver, type GameState, type Outcome, type Teams } from "./engine.ts";
import { DEMO_TEAMS, SECOND_TEAMS } from "./teams.ts";
import { HttpError } from "./errors.ts";

export interface BowlResult {
  ball: Ball;
  /** Set when this ball ended an over: predictions for it have been scored. */
  settled: { game: number; innings: number; over: number; runs: number } | null;
}

const toBall = (r: Row): Ball => ({ ...r.data, commentary: r.commentary, commentarySource: r.commentary_source });

export class Matches {
  private readonly db: Db;
  private readonly predictions: Predictions;
  constructor(db: Db, predictions: Predictions) { this.db = db; this.predictions = predictions; }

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
    // The clock has a connection of its own, so a crowd of requests cannot make it queue for one.
    const done = await (this.db.dedicated ?? this.db).tx(async (q) => {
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
        const runs = await this.predictions.scoreOver(q, ball);
        settled = { game: ball.game, innings: ball.innings, over: ball.over, runs };
      }
      if (ball.inningsComplete) await this.predictions.voidRest(q, ball);
      return { ball, settled };
    });
    if (done && "ball" in done && done.settled) this.predictions.forget(id);
    return done;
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

  /** Balls left without commentary by a crash or a restart. Recent ones may still be in an instance's queue. */
  async ballsMissingCommentary(): Promise<Ball[]> {
    const rows = await this.db.query(
      "SELECT data, commentary, commentary_source FROM balls WHERE commentary IS NULL AND created_at < now() - interval '1 minute' ORDER BY seq LIMIT 1000");
    return rows.map(toBall);
  }

  async ballsBySeq(id: string, seqs: number[]): Promise<Ball[]> {
    const rows = await this.db.query(
      "SELECT data, commentary, commentary_source FROM balls WHERE match_id = $1 AND seq = ANY($2::int[]) ORDER BY seq", [id, seqs]);
    return rows.map(toBall);
  }

  /** Seconds since the newest ball of each running match: a score that has stopped shows here. */
  async lastBallAges(): Promise<{ matchId: string; lastSeq: number; secondsSinceLastBall: number | null }[]> {
    const rows = await this.db.query(
      `SELECT m.id, m.last_seq, EXTRACT(EPOCH FROM now() - b.created_at)::float8 AS age
       FROM matches m LEFT JOIN balls b ON b.match_id = m.id AND b.seq = m.last_seq WHERE m.running ORDER BY m.sort`);
    return rows.map((r) => ({ matchId: r.id, lastSeq: r.last_seq, secondsSinceLastBall: r.age === null ? null : Math.round(r.age * 10) / 10 }));
  }

  async prune(id: string, keepGames: number, currentGame: number) {
    await this.db.query("DELETE FROM balls WHERE match_id = $1 AND game <= $2", [id, currentGame - keepGames]);
  }
}
