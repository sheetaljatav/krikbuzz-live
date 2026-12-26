export type TeamKey = "A" | "B";
/** "ai": written for this ball. "phrasebook": written by the AI in advance, filled in with this ball's facts. "template": plain facts. */
export type CommentarySource = "ai" | "phrasebook" | "template";
export type Role = "bat" | "ar" | "bowl" | "wk";
export interface Player { id: string; name: string; role: Role }
export interface Team { key: TeamKey; name: string; short: string; players: Player[] }

export type ExtraType = "wide" | "noball" | "bye" | "legbye";
export type WicketKind = "bowled" | "caught" | "lbw" | "stumped" | "run out";
export interface Wicket { kind: WicketKind; playerOutId: string; playerOut: string; fielder: string | null }

export interface Score {
  runs: number;
  wickets: number;
  /** Cricket notation: completed overs, then legal balls, e.g. "3.2". */
  overs: string;
  legalBalls: number;
  runRate: number;
  target: number | null;
}

/** One delivery. This exact object is stored, replayed over HTTP and pushed over the WebSocket. */
export interface Ball {
  type: "ball";
  matchId: string;
  seq: number;
  /** The demo match loops; `game` counts the loops. `seq` never resets. */
  game: number;
  innings: 1 | 2;
  /** 1-based over number: the first over is over 1. */
  over: number;
  /** Legal ball number in the over (1-6). A wide or no-ball carries the number of the ball it delays. */
  ball: number;
  legal: boolean;
  battingTeam: TeamKey;
  batterId: string;
  batter: string;
  nonStrikerId: string;
  nonStriker: string;
  bowlerId: string;
  bowler: string;
  /** Total runs added to the team score, extras included. */
  runs: number;
  batRuns: number;
  extras: number;
  extraType: ExtraType | null;
  freeHit: boolean;
  wicket: Wicket | null;
  length: string;
  shot: string;
  zone: string;
  score: Score;
  overComplete: boolean;
  inningsComplete: boolean;
  /** Set only on the last ball of a game. */
  result: string | null;
  commentary: string | null;
  commentarySource: CommentarySource | null;
  ts: string;
}

export type Bucket = "0-5" | "6-10" | "11+";
export const BUCKETS: readonly Bucket[] = ["0-5", "6-10", "11+"];

export type MatchStatus = "upcoming" | "live" | "innings_break" | "finished";

export interface MatchView {
  id: string;
  title: string;
  venue: string;
  status: MatchStatus;
  loops: boolean;
  game: number;
  /** Balls of the current game are those with seq >= gameStartSeq. */
  gameStartSeq: number;
  lastSeq: number;
  innings: 1 | 2;
  maxOvers: number;
  battingTeam: TeamKey;
  teams: Record<TeamKey, Team>;
  score: Score;
  innings1: Score | null;
  result: string | null;
  /** The next over that has not started, or null when none can be predicted. */
  nextOver: { game: number; innings: 1 | 2; over: number } | null;
}

export interface ChatMessage { id: number; matchId: string; userId: string; name: string; text: string; ts: string }
export interface LeaderRow { rank: number; userId: string; name: string; points: number; predictions: number; correct: number }
export interface Prediction {
  id: number; game: number; innings: number; over: number; bucket: Bucket;
  status: "open" | "scored" | "void"; points: number; actualRuns: number | null;
}
export interface Summary {
  matchId: string; game: number; innings: number; headline: string; highlights: string[]; source: "ai" | "template"; ts: string;
}
export interface User { id: string; email: string; name: string; role: "fan" | "admin" }

export type ServerMessage =
  | { type: "hello"; matchId: string; lastSeq: number; since: number; match: MatchView; viewers: number }
  | Ball
  | { type: "commentary"; matchId: string; ballSeq: number; text: string; source: CommentarySource }
  | { type: "chat"; matchId: string; message: ChatMessage }
  | { type: "leaderboard"; matchId: string; leaderboard: LeaderRow[]; settled: { game: number; innings: number; over: number; runs: number } | null }
  | { type: "summary"; matchId: string; summary: Summary }
  | { type: "presence"; matchId: string; viewers: number };
