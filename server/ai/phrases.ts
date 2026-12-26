import type { Ball } from "../../shared/types.ts";
import { PHRASES } from "./phrasebook.ts";

/**
 * Commentary the model wrote in advance (`npm run phrases`), with gaps for the facts. The server fills the gaps from the ball,
 * so every ball gets an AI-written line even when no model call is available, and it costs nothing.
 */
export const KINDS = {
  dot: "no run was scored", one: "one run", two: "two runs", three: "three runs", four: "a four", six: "a six",
  wide: "a wide; {runs} says how many runs were added", noball: "a no-ball; {runs} says how many runs were added",
  bye: "byes, the ball missed the bat; {runs} says how many", legbye: "leg byes, the ball came off the pads; {runs} says how many",
  bowled: "the batter is out, bowled", caught: "the batter is out, caught by {fielder}", lbw: "the batter is out, lbw",
  stumped: "the batter is out, stumped by {fielder}", "run out": "the batter is run out by {fielder}, with no run completed",
} as const;
export type Kind = keyof typeof KINDS;

export function kindOf(b: Ball): Kind {
  if (b.wicket) return b.wicket.kind;
  if (b.extraType) return b.extraType;
  return ({ 1: "one", 2: "two", 3: "three", 4: "four", 6: "six" } as Record<number, Kind>)[b.batRuns] ?? "dot";
}

/** The gaps a line of each kind must and may have. A fact that does not belong to that kind of ball cannot be asked for. */
export function gapsOf(kind: Kind): { must: string[]; may: string[] } {
  if (["one", "two", "three", "four", "six"].includes(kind)) return { must: ["bat", "shot", "zone"], may: ["bowl", "length"] };
  if (["wide", "noball", "bye", "legbye"].includes(kind)) return { must: ["runs"], may: ["bat", "bowl"] };
  if (["caught", "stumped", "run out"].includes(kind)) return { must: ["bat", "fielder"], may: ["bowl", "length"] };
  return { must: kind === "dot" ? [] : ["bat"], may: ["bat", "bowl", "length"] };
}

const COUNT = ["no runs", "one run", "two runs", "three runs", "four runs", "five runs", "six runs", "seven runs"];

export function fill(phrase: string, b: Ball): string {
  const facts: Record<string, string> = {
    bat: b.batter, bowl: b.bowler, fielder: b.wicket?.fielder ?? "", shot: b.shot, zone: b.zone, length: b.length, runs: COUNT[b.runs] ?? `${b.runs} runs`,
  };
  const text = phrase.replace(/\{(\w+)\}/g, (gap, key) => facts[key] ?? gap);
  return text[0]!.toUpperCase() + text.slice(1);
}

/** Steps through the lines of a kind, so none comes back before the others have been used. */
const turn = new Map<Kind, number>();
export function phraseFor(b: Ball): string | null {
  const kind = kindOf(b);
  const list = PHRASES[kind];
  if (!list?.length) return null;
  const n = turn.get(kind) ?? b.seq;
  turn.set(kind, n + 1);
  return fill(list[n % list.length]!, b);
}
