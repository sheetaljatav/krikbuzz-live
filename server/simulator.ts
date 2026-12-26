import type { Ball } from "../shared/types.ts";
import type { Outcome, Teams } from "./engine.ts";
import type { Matches } from "./matches.ts";
import type { Predictions } from "./predictions.ts";
import type { Summaries } from "./summaries.ts";
import type { Hub } from "./hub.ts";
import type { Llm } from "./ai/llm.ts";
import type { Push } from "./push.ts";
import { Commentator, readyLine } from "./ai/commentary.ts";
import { summarise } from "./ai/summary.ts";

export interface SimulatorOptions { intervalMs: number; keepGames: number; commentaryGapMs: number; commentaryWhenIdle: boolean }

/** Runs the clock for every live match and starts the follow-up work once a ball is stored and sent. */
export class Simulator {
  readonly commentator: Commentator;
  private readonly loops = new Map<string, { timer: NodeJS.Timeout | null }>();
  private readonly teams = new Map<string, Teams>();
  private stopped = false;
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly matches: Matches;
  private readonly predictions: Predictions;
  private readonly summaries: Summaries;
  private readonly hub: Hub;
  private readonly ai: { commentary: Llm; summary: Llm };
  private readonly push: Push;
  private readonly opts: SimulatorOptions;

  constructor({ matches, predictions, summaries }: { matches: Matches; predictions: Predictions; summaries: Summaries }, hub: Hub, ai: { commentary: Llm; summary: Llm }, push: Push, opts: SimulatorOptions) {
    this.matches = matches;
    this.predictions = predictions;
    this.summaries = summaries;
    this.hub = hub;
    this.ai = ai;
    this.push = push;
    this.opts = opts;
    this.commentator = new Commentator(ai.commentary, async (ball, text, source) => {
      await matches.setCommentary(ball.matchId, ball.seq, text, source);
      hub.publish({ type: "commentary", matchId: ball.matchId, ballSeq: ball.seq, text, source });
    }, opts.commentaryGapMs, (id) => this.wanted(id));
    hub.onFirstFan = (id) => this.background(this.lateSummary(id));
  }

  /** Nobody watching means no model calls, unless the settings ask for them. */
  private wanted(id: string) { return this.opts.commentaryWhenIdle || this.hub.viewers(id) > 0; }

  async start() {
    await this.watchMatches();
    await this.repair();
    // A match may be started on another instance that then goes away, and a crash leaves balls without a line.
    this.timers.push(
      setInterval(() => this.background(this.watchMatches()), 5000).unref(),
      setInterval(() => this.background(this.repair()), 60_000).unref(),
    );
  }

  private async watchMatches() {
    for (const id of await this.matches.runningIds()) this.run(id);
  }

  private async repair() {
    for (const b of await this.matches.ballsMissingCommentary()) await this.fillIn(b);
  }

  private async fillIn(b: Ball) {
    const line = readyLine(b);
    await this.matches.setCommentary(b.matchId, b.seq, line.text, line.source);
    this.hub.publish({ type: "commentary", matchId: b.matchId, ballSeq: b.seq, text: line.text, source: line.source });
  }

  /** Every instance runs this loop. The row lock in `bowlNext` makes sure each ball is bowled once. */
  run(id: string) {
    if (this.loops.has(id) || this.stopped) return;
    const loop: { timer: NodeJS.Timeout | null } = { timer: null };
    this.loops.set(id, loop);
    const tick = async () => {
      const started = Date.now();
      let wait = 500; // after a database error, try again soon
      try {
        const r = await this.matches.bowlNext(id, this.opts.intervalMs);
        if (r === null) { this.loops.delete(id); return; }
        if ("ball" in r) {
          this.afterBall(r.ball, r.settled);
          wait = Math.max(0, this.opts.intervalMs - (Date.now() - started));
        } else {
          wait = Math.max(5, r.waitMs);
          this.hub.catchUp(id);
        }
      } catch (e: any) {
        console.error(`simulator ${id}:`, e.message);
      }
      if (!this.stopped) loop.timer = setTimeout(tick, wait);
      else this.loops.delete(id);
    };
    void tick();
  }

  /** Bowls one ball now, for the admin endpoint. */
  async bowlNow(id: string, force?: Outcome): Promise<Ball | null> {
    const r = await this.matches.bowlNext(id, this.opts.intervalMs, { now: true, ...(force ? { force } : {}) });
    if (!r || !("ball" in r)) return null;
    this.afterBall(r.ball, r.settled);
    return r.ball;
  }

  private background(p: Promise<unknown>) { p.catch((e) => console.error("background task failed:", e.message)); }

  private afterBall(ball: Ball, settled: { game: number; innings: number; over: number; runs: number } | null) {
    this.hub.publishBall(ball); // first, always
    this.background(this.followUp(ball, settled));
  }

  private async followUp(ball: Ball, settled: Parameters<Simulator["afterBall"]>[1]) {
    let teams = this.teams.get(ball.matchId);
    if (!teams) this.teams.set(ball.matchId, (teams = (await this.matches.get(ball.matchId)).teams));
    this.commentator.add(ball);
    if (ball.wicket) this.push.wicket(ball, teams[ball.battingTeam].short);
    if (settled) this.hub.publish({ type: "leaderboard", matchId: ball.matchId, leaderboard: (await this.predictions.ranking(ball.matchId)).slice(0, 20), settled });
    if (ball.inningsComplete) {
      const balls = (await this.matches.gameBalls(ball.matchId, ball.game)).filter((b) => b.innings === ball.innings);
      const wanted = this.wanted(ball.matchId);
      const summary = await summarise(wanted ? this.ai.summary : null, ball.matchId, balls, teams);
      await this.summaries.save(summary, !wanted);
      this.hub.publish({ type: "summary", matchId: ball.matchId, summary });
      if (!wanted && this.wanted(ball.matchId)) await this.lateSummary(ball.matchId); // a fan arrived meanwhile
      if (ball.result && this.opts.keepGames > 0) await this.matches.prune(ball.matchId, this.opts.keepGames, ball.game);
    }
  }

  /** The innings ended with nobody watching, so its summary is still the plain one. The first fan to arrive gets the AI one. */
  private async lateSummary(id: string) {
    if (this.stopped || !this.ai.summary.enabled) return;
    const claim = await this.summaries.claimSkipped(id);
    if (!claim) return;
    const balls = (await this.matches.gameBalls(id, claim.game)).filter((b) => b.innings === claim.innings);
    if (!balls.length) return;
    const summary = await summarise(this.ai.summary, id, balls, (await this.matches.get(id)).teams);
    if (summary.source !== "ai") return;
    await this.summaries.replace(summary);
    this.hub.publish({ type: "summary", matchId: id, summary });
  }

  async stop() {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    for (const l of this.loops.values()) if (l.timer) clearTimeout(l.timer);
    await this.commentator.close();
  }
}
