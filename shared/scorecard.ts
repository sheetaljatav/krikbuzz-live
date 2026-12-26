/**
 * Pure functions that rebuild every statistic from the stored balls.
 * The browser uses them for the scorecard and the server uses them to answer "Ask the match",
 * so both always show the same numbers.
 */
import type { Ball, Bucket, Score, TeamKey } from "./types.ts";

export const oversText = (legalBalls: number) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
export const rate = (runs: number, legalBalls: number) =>
  legalBalls === 0 ? 0 : Math.round((runs * 600) / legalBalls) / 100;

export function makeScore(runs: number, wickets: number, legalBalls: number, target: number | null): Score {
  return { runs, wickets, overs: oversText(legalBalls), legalBalls, runRate: rate(runs, legalBalls), target };
}

export const bucketOf = (runs: number): Bucket => (runs <= 5 ? "0-5" : runs <= 10 ? "6-10" : "11+");

const BUCKET_INDEX: Record<Bucket, number> = { "0-5": 0, "6-10": 1, "11+": 2 };
/** 10 for the right bucket, 3 for a neighbouring bucket, otherwise 0. */
export function pointsFor(guess: Bucket, runs: number): number {
  const distance = Math.abs(BUCKET_INDEX[guess] - BUCKET_INDEX[bucketOf(runs)]);
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}

export interface BattingLine {
  id: string; name: string; runs: number; balls: number; fours: number; sixes: number; strikeRate: number;
  out: string | null;
}
export interface BowlingLine {
  id: string; name: string; legalBalls: number; overs: string; maidens: number; runs: number; wickets: number;
  economy: number; dots: number;
}
export interface OverLine { over: number; runs: number; wickets: number; bowler: string; balls: Ball[]; complete: boolean }
export interface InningsCard {
  innings: 1 | 2; battingTeam: TeamKey; score: Score; complete: boolean;
  batting: BattingLine[]; bowling: BowlingLine[]; overs: OverLine[];
  extras: { total: number; wides: number; noballs: number; byes: number; legbyes: number };
  fallOfWickets: { wicket: number; player: string; runs: number; overs: string }[];
  partnership: { runs: number; balls: number };
  fours: number; sixes: number; dots: number;
  /** Ids of the batters in the middle, striker first. */
  atCrease: string[];
}

export function dismissalText(b: Ball): string {
  const w = b.wicket!;
  switch (w.kind) {
    case "bowled": return `b ${b.bowler}`;
    case "lbw": return `lbw b ${b.bowler}`;
    case "caught": return `c ${w.fielder} b ${b.bowler}`;
    case "stumped": return `st ${w.fielder} b ${b.bowler}`;
    case "run out": return `run out (${w.fielder})`;
  }
}

const EXTRA_KEY = { wide: "wides", noball: "noballs", bye: "byes", legbye: "legbyes" } as const;
/** Byes and leg-byes are not charged to the bowler. */
const charged = (b: Ball) => (b.extraType === "bye" || b.extraType === "legbye" ? 0 : b.runs);

/** Builds one innings card from its balls, which must be in seq order. */
export function buildInnings(balls: Ball[]): InningsCard | null {
  if (balls.length === 0) return null;
  const batting = new Map<string, BattingLine>();
  const bowling = new Map<string, BowlingLine>();
  const overs: OverLine[] = [];
  const extras = { total: 0, wides: 0, noballs: 0, byes: 0, legbyes: 0 };
  const fallOfWickets: InningsCard["fallOfWickets"] = [];
  let runs = 0, wickets = 0, legal = 0, fours = 0, sixes = 0, dots = 0;
  let partnership = { runs: 0, balls: 0 };

  const bat = (id: string, name: string) => {
    let line = batting.get(id);
    if (!line) batting.set(id, (line = { id, name, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, out: null }));
    return line;
  };
  const bowl = (id: string, name: string) => {
    let line = bowling.get(id);
    if (!line) bowling.set(id, (line = { id, name, legalBalls: 0, overs: "0.0", maidens: 0, runs: 0, wickets: 0, economy: 0, dots: 0 }));
    return line;
  };

  for (const b of balls) {
    const striker = bat(b.batterId, b.batter);
    bat(b.nonStrikerId, b.nonStriker);
    const bowler = bowl(b.bowlerId, b.bowler);
    let over = overs.at(-1);
    if (!over || over.over !== b.over) {
      over = { over: b.over, runs: 0, wickets: 0, bowler: b.bowler, balls: [], complete: false };
      overs.push(over);
    }

    runs += b.runs;
    over.runs += b.runs;
    over.balls.push(b);
    partnership.runs += b.runs;
    if (b.legal) { legal++; bowler.legalBalls++; partnership.balls++; }

    if (b.extraType !== "wide") striker.balls++; // a wide is not a ball faced, a no-ball is
    striker.runs += b.batRuns;
    if (b.batRuns === 4) { striker.fours++; fours++; }
    if (b.batRuns === 6) { striker.sixes++; sixes++; }
    if (b.extraType) {
      extras.total += b.extras;
      extras[EXTRA_KEY[b.extraType]] += b.extras;
    }
    bowler.runs += charged(b);
    if (b.runs === 0) { dots++; bowler.dots++; }

    if (b.wicket) {
      wickets++;
      over.wickets++;
      if (b.wicket.kind !== "run out") bowler.wickets++;
      bat(b.wicket.playerOutId, b.wicket.playerOut).out = dismissalText(b);
      fallOfWickets.push({ wicket: wickets, player: b.wicket.playerOut, runs, overs: oversText(legal) });
      partnership = { runs: 0, balls: 0 };
    }
    if (b.overComplete) {
      over.complete = true;
      const conceded = over.balls.reduce((n, x) => n + charged(x), 0);
      if (conceded === 0 && over.balls.filter((x) => x.legal).length === 6) bowler.maidens++;
    }
  }

  for (const line of batting.values()) line.strikeRate = line.balls ? Math.round((line.runs * 10000) / line.balls) / 100 : 0;
  for (const line of bowling.values()) { line.overs = oversText(line.legalBalls); line.economy = rate(line.runs, line.legalBalls); }

  const last = balls.at(-1)!;
  return {
    innings: last.innings, battingTeam: last.battingTeam,
    score: makeScore(runs, wickets, legal, last.score.target), complete: last.inningsComplete,
    batting: [...batting.values()], bowling: [...bowling.values()], overs, extras, fallOfWickets, partnership,
    fours, sixes, dots, atCrease: last.inningsComplete ? [] : creaseAfter(last),
  };
}

/** Runs the batters actually ran, which decides the strike: the one-run wide and no-ball penalties are not run. */
export const runsRun = (b: Pick<Ball, "extraType" | "extras" | "batRuns">) =>
  b.extraType === "wide" ? b.extras - 1 : b.extraType === "noball" ? b.batRuns : b.batRuns + b.extras;

/** Who is in the middle after this ball. A wicket leaves one place empty until the next batter faces. */
export function creaseAfter(b: Ball): string[] {
  const pair = [b.batterId, b.nonStrikerId];
  if (runsRun(b) % 2 === 1) pair.reverse();
  if (b.overComplete) pair.reverse();
  return b.wicket ? pair.filter((id) => id !== b.wicket!.playerOutId) : pair;
}

export function buildGame(balls: Ball[]): [InningsCard | null, InningsCard | null] {
  return [buildInnings(balls.filter((b) => b.innings === 1)), buildInnings(balls.filter((b) => b.innings === 2))];
}

export const lastName = (name: string) => name.split(" ").at(-1)!;

/** A plain factual description of a ball: shown until commentary arrives, and the safe fallback for it. */
export function describeBall(b: Ball): string {
  const who = `${b.bowler} to ${b.batter}`;
  const name = lastName(b.batter);
  if (b.wicket) {
    const w = b.wicket;
    const how =
      w.kind === "bowled" ? `bowled by ${b.bowler}` :
      w.kind === "lbw" ? `trapped lbw by ${b.bowler}` :
      w.kind === "caught" ? `caught by ${w.fielder} off ${b.bowler}` :
      w.kind === "stumped" ? `stumped by ${w.fielder} off ${b.bowler}` : `run out by ${w.fielder}`;
    return `OUT! ${w.playerOut} is ${how}.`;
  }
  const s = (n: number, unit = "run") => `${n} ${unit}${n === 1 ? "" : "s"}`;
  switch (b.extraType) {
    case "wide": return `${who}: wide, ${s(b.runs)} added.`;
    case "noball": return `${who}: no-ball, ${s(b.runs)} added. Free hit next.`;
    case "bye": return `${who}: past the bat, ${s(b.extras, "bye")}.`;
    case "legbye": return `${who}: off the pads, ${s(b.extras, "leg bye")}.`;
  }
  if (b.batRuns === 6) return `${who}: SIX! ${name} ${b.shot} it over ${b.zone}.`;
  if (b.batRuns === 4) return `${who}: FOUR! ${name} ${b.shot} it past ${b.zone}.`;
  if (b.batRuns === 0) return `${who}: ${b.length} ball, no run.`;
  return `${who}: ${name} ${b.shot} it towards ${b.zone}, ${s(b.batRuns)}.`;
}

export type NextOver = { game: number; innings: 1 | 2; over: number } | null;

/** After a finished game: the first over of the next one, if the match loops. */
export const nextGameOver = (game: number, loops: boolean): NextOver => (loops ? { game: game + 1, innings: 1, over: 1 } : null);

/** The next over in a game that is still on, when `started` overs of this innings have begun. */
export function overAfter(game: number, innings: 1 | 2, started: number, maxOvers: number): NextOver {
  if (started < maxOvers) return { game, innings, over: started + 1 };
  return innings === 1 ? { game, innings: 2, over: 1 } : null;
}

/** The next over a fan can predict, worked out from the last ball alone, so the browser needs no extra request. */
export function nextOverAfter(b: Ball, maxOvers: number, loops: boolean): NextOver {
  if (b.result) return nextGameOver(b.game, loops);
  if (b.inningsComplete) return { game: b.game, innings: 2, over: 1 };
  return overAfter(b.game, b.innings, b.over, maxOvers);
}
