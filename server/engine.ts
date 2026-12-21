/**
 * The ball simulator: pure functions, no clock and no database.
 * `bowl(state)` returns the next ball and the next state.
 */
import type { Ball, ExtraType, MatchStatus, Player, Team, TeamKey, Wicket, WicketKind } from "../shared/types.ts";
import { makeScore } from "../shared/scorecard.ts";

export interface InningsState {
  battingTeam: TeamKey;
  runs: number; wickets: number; legalBalls: number;
  strikerId: string; nonStrikerId: string;
  nextBatter: number;
  bowlerId: string | null;
  lastBowlerId: string | null;
  /** Overs started by each bowler. */
  oversBy: Record<string, number>;
  freeHit: boolean;
}

export interface GameState {
  game: number;
  innings: 1 | 2;
  maxOvers: number;
  status: MatchStatus;
  target: number | null;
  first: { battingTeam: TeamKey; runs: number; wickets: number; legalBalls: number } | null;
  current: InningsState;
  result: string | null;
}

export const OUTCOMES = ["wicket", "six", "four", "dot", "single", "wide", "noball"] as const;
export type Outcome = (typeof OUTCOMES)[number];
export type Rng = () => number;
export type Teams = Record<TeamKey, Team>;

const pick = <T>(rng: Rng, items: readonly T[]): T => items[Math.floor(rng() * items.length)]!;
const other = (k: TeamKey): TeamKey => (k === "A" ? "B" : "A");

function newInnings(teams: Teams, battingTeam: TeamKey): InningsState {
  const order = teams[battingTeam].players;
  return {
    battingTeam, runs: 0, wickets: 0, legalBalls: 0, strikerId: order[0]!.id, nonStrikerId: order[1]!.id,
    nextBatter: 2, bowlerId: null, lastBowlerId: null, oversBy: {}, freeHit: false,
  };
}

export function newGame(teams: Teams, game: number, maxOvers: number): GameState {
  // The side batting first alternates, so consecutive loops do not look the same.
  const battingTeam: TeamKey = game % 2 === 1 ? "A" : "B";
  return {
    game, innings: 1, maxOvers, status: "upcoming", target: null, first: null,
    current: newInnings(teams, battingTeam), result: null,
  };
}

function chooseBowler(s: InningsState, team: Team, maxOvers: number, rng: Rng): Player {
  const quota = Math.ceil(maxOvers / 5);
  const left = (p: Player) => quota - (s.oversBy[p.id] ?? 0);
  // Nobody bowls two overs in a row. Preferring bowlers with most overs left stops the attack running out.
  const available = team.players
    .filter((p) => (p.role === "bowl" || p.role === "ar") && p.id !== s.lastBowlerId && left(p) > 0)
    .sort((a, b) => left(b) - left(a));
  return pick(rng, available.slice(0, 2));
}

const LENGTHS = ["good length", "short", "full", "yorker-length", "back of a length", "slower"] as const;
const GROUND_SHOTS = ["drives", "flicks", "cuts", "pushes", "sweeps", "guides", "pulls"] as const;
const BIG_SHOTS = ["launches", "slog-sweeps", "lofts", "pulls", "hammers"] as const;
const ZONES = ["cover", "mid-wicket", "point", "long-on", "long-off", "square leg", "fine leg", "third man"] as const;

interface Delivery { batRuns: number; extras: number; extraType: ExtraType | null; wicket: WicketKind | null }
const offBat = (batRuns: number): Delivery => ({ batRuns, extras: 0, extraType: null, wicket: null });
const extra = (extraType: ExtraType, extras: number, batRuns = 0): Delivery => ({ batRuns, extras, extraType, wicket: null });

const FORCED: Record<Exclude<Outcome, "wicket">, Delivery> = {
  six: offBat(6), four: offBat(4), dot: offBat(0), single: offBat(1), wide: extra("wide", 1), noball: extra("noball", 1),
};

function wicketFell(rng: Rng, freeHit: boolean): Delivery {
  const r = rng();
  // A run out is the only dismissal the simulator allows on a free hit.
  const kind: WicketKind = freeHit ? "run out"
    : r < 0.55 ? "caught" : r < 0.75 ? "bowled" : r < 0.88 ? "lbw" : r < 0.94 ? "stumped" : "run out";
  return { ...offBat(0), wicket: kind };
}

function drawDelivery(s: InningsState, role: string, maxOvers: number, rng: Rng, force?: Outcome): Delivery {
  if (force === "wicket") return wicketFell(rng, s.freeHit);
  if (force) return FORCED[force];

  const roll = rng();
  if (roll < 0.035) return extra("wide", rng() < 0.08 ? 5 : 1);
  if (roll < 0.041) return extra("noball", 1, pick(rng, [0, 0, 1, 2, 4, 6]));
  if (roll < 0.047) return extra("bye", pick(rng, [1, 1, 2, 4]));
  if (roll < 0.06) return extra("legbye", pick(rng, [1, 1, 1, 2, 4]));

  const death = s.legalBalls >= maxOvers * 6 * 0.8;
  const tail = role === "bowl";
  const pWicket = (tail ? 0.1 : 0.043) * (death ? 1.4 : 1) * (s.freeHit ? 0.1 : 1);
  if (rng() < pWicket) return wicketFell(rng, s.freeHit);

  const weights: [runs: number, weight: number][] = tail
    ? [[0, 44], [1, 38], [2, 7], [3, 0.5], [4, 8], [6, 2.5]]
    : death
      ? [[0, 24], [1, 38], [2, 10], [3, 0.5], [4, 15], [6, 12.5]]
      : [[0, 34], [1, 40], [2, 7], [3, 0.6], [4, 13], [6, 5.4]];
  let r = rng() * weights.reduce((n, [, w]) => n + w, 0);
  for (const [runs, w] of weights) if ((r -= w) < 0) return offBat(runs);
  return offBat(0);
}

export type BallDraft = Omit<Ball, "matchId" | "seq" | "ts">;

/** Bowls one ball. If the last game has finished, the next game starts with this ball. */
export function bowl(prev: GameState, teams: Teams, rng: Rng = Math.random, force?: Outcome): { state: GameState; ball: BallDraft } {
  const state: GameState = prev.status === "finished" ? newGame(teams, prev.game + 1, prev.maxOvers) : structuredClone(prev);
  state.status = "live";
  const s = state.current;
  const batTeam = teams[s.battingTeam];
  const bowlTeam = teams[other(s.battingTeam)];

  if (!s.bowlerId) {
    s.bowlerId = chooseBowler(s, bowlTeam, state.maxOvers, rng).id;
    s.oversBy[s.bowlerId] = (s.oversBy[s.bowlerId] ?? 0) + 1;
  }
  const bowler = bowlTeam.players.find((p) => p.id === s.bowlerId)!;
  const striker = batTeam.players.find((p) => p.id === s.strikerId)!;
  const nonStriker = batTeam.players.find((p) => p.id === s.nonStrikerId)!;
  const d = drawDelivery(s, striker.role, state.maxOvers, rng, force);

  const over = Math.floor(s.legalBalls / 6) + 1;
  const ballNo = (s.legalBalls % 6) + 1;
  const legal = d.extraType !== "wide" && d.extraType !== "noball";
  const freeHit = s.freeHit;
  const runs = d.batRuns + d.extras;

  let wicket: Wicket | null = null;
  if (d.wicket) {
    const fielder =
      d.wicket === "stumped" ? bowlTeam.players.find((p) => p.role === "wk")!.name
      : d.wicket === "caught" || d.wicket === "run out" ? pick(rng, bowlTeam.players.filter((p) => p.id !== bowler.id)).name
      : null;
    wicket = { kind: d.wicket, playerOutId: striker.id, playerOut: striker.name, fielder };
    s.wickets++;
  }

  s.runs += runs;
  if (legal) s.legalBalls++;
  s.freeHit = d.extraType === "noball" || (freeHit && !legal); // a free hit survives a wide

  // Strike rotates on runs actually run; the wide and no-ball penalties are not run.
  const ran = d.extraType === "wide" ? d.extras - 1 : d.extraType === "noball" ? d.batRuns : d.batRuns + d.extras;
  if (ran % 2 === 1) [s.strikerId, s.nonStrikerId] = [s.nonStrikerId, s.strikerId];
  // Wickets here always fall with no run completed, so the new batter takes the striker's end.
  if (wicket && s.wickets < 10) s.strikerId = batTeam.players[s.nextBatter++]!.id;

  const overDone = legal && s.legalBalls % 6 === 0;
  if (overDone) {
    [s.strikerId, s.nonStrikerId] = [s.nonStrikerId, s.strikerId];
    s.lastBowlerId = s.bowlerId;
    s.bowlerId = null;
  }

  const chased = state.target !== null && s.runs >= state.target;
  const inningsComplete = s.wickets === 10 || s.legalBalls === state.maxOvers * 6 || chased;

  const ball: BallDraft = {
    type: "ball", game: state.game, innings: state.innings, over, ball: ballNo, legal,
    battingTeam: s.battingTeam, batterId: striker.id, batter: striker.name,
    nonStrikerId: nonStriker.id, nonStriker: nonStriker.name, bowlerId: bowler.id, bowler: bowler.name,
    runs, batRuns: d.batRuns, extras: d.extras, extraType: d.extraType, freeHit, wicket,
    length: pick(rng, LENGTHS), shot: pick(rng, d.batRuns === 6 ? BIG_SHOTS : GROUND_SHOTS), zone: pick(rng, ZONES),
    score: makeScore(s.runs, s.wickets, s.legalBalls, state.target),
    // An innings that ends mid-over also ends that over.
    overComplete: overDone || inningsComplete, inningsComplete, result: null,
    commentary: null, commentarySource: null,
  };

  if (inningsComplete && state.innings === 1) {
    state.first = { battingTeam: s.battingTeam, runs: s.runs, wickets: s.wickets, legalBalls: s.legalBalls };
    state.target = s.runs + 1;
    state.innings = 2;
    state.current = newInnings(teams, other(s.battingTeam));
    state.status = "innings_break";
  } else if (inningsComplete) {
    const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
    const first = state.first!;
    state.result = chased
      ? `${batTeam.name} won by ${plural(10 - s.wickets, "wicket")}`
      : s.runs === first.runs ? "Match tied"
      : `${teams[first.battingTeam].name} won by ${plural(first.runs - s.runs, "run")}`;
    state.status = "finished";
    ball.result = state.result;
  }
  return { state, ball };
}

/** The highest over that has started in the current innings (0 before the first ball). */
export function oversStarted({ current: s }: GameState): number {
  return Math.floor(s.legalBalls / 6) + (s.bowlerId ? 1 : 0);
}

/** The next over a fan can predict. */
export function nextOver(state: GameState, loops: boolean): { game: number; innings: 1 | 2; over: number } | null {
  if (state.status === "finished") return loops ? { game: state.game + 1, innings: 1, over: 1 } : null;
  const over = oversStarted(state) + 1;
  if (over <= state.maxOvers) return { game: state.game, innings: state.innings, over };
  return state.innings === 1 ? { game: state.game, innings: 2, over: 1 } : null;
}

export type LockCheck = { ok: true; game: number } | { ok: false; code: "bad_over" | "locked"; message: string };

/** Decides whether an over can still be predicted. An over locks when its first ball is bowled. */
export function checkPredictable(state: GameState, loops: boolean, innings: number, over: number): LockCheck {
  if (over > state.maxOvers) return { ok: false, code: "bad_over", message: `This match has ${state.maxOvers} overs per innings.` };
  if (state.status === "finished") {
    return loops ? { ok: true, game: state.game + 1 } : { ok: false, code: "locked", message: "This match has finished." };
  }
  if (innings < state.innings || (innings === state.innings && over <= oversStarted(state))) {
    return { ok: false, code: "locked", message: `Over ${over} of innings ${innings} has already started.` };
  }
  return { ok: true, game: state.game };
}
