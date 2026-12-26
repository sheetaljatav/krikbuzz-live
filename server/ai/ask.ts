/**
 * "Ask the match". The model never writes the answer: it only turns a question into one of the
 * queries below. The server runs the query on the stored balls and writes the sentence, so a
 * figure that is not in the data has no way into an answer.
 */
import type { Ball, MatchView } from "../../shared/types.ts";
import type { Llm } from "./llm.ts";
import { type Answer, SYSTEM, UNAVAILABLE, NO_MODEL, exactQuestion, checkRoute } from "./ask/query.ts";
import { answerFromData } from "./ask/answer.ts";
export { INTENTS, checkRoute, exactQuestion, type Intent } from "./ask/query.ts";
export { answerFromData } from "./ask/answer.ts";

/**
 * Remembers how the model read a question, never the answer. The model sees only the question and the
 * team lists, so the same question means the same query all match long; the figures are fetched every time.
 */
export class RouteCache {
  private readonly entries = new Map<string, { at: number; route: Promise<Record<string, any> | null> }>();
  private readonly ttlMs: number;
  private readonly max: number;
  constructor(ttlMs = 10 * 60_000, max = 500) { this.ttlMs = ttlMs; this.max = max; }

  /** Fans who ask the same thing at the same moment share one call. A failed call is not remembered. */
  get(match: MatchView, question: string, read: () => Promise<Record<string, any> | null>) {
    const key = JSON.stringify([match.id, question.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").replace(/[\s?!.]+$/, "").trim()]);
    const hit = this.entries.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.route;
    const entry = { at: Date.now(), route: read() };
    this.entries.delete(key);
    this.entries.set(key, entry);
    if (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
    const forget = () => { if (this.entries.get(key) === entry) this.entries.delete(key); };
    entry.route.then((raw) => { if (typeof raw?.intent !== "string") forget(); }, forget);
    return entry.route;
  }
}

export async function ask(llm: Llm, question: string, match: MatchView, balls: Ball[], routes = new RouteCache()): Promise<Answer> {
  const asOfSeq = balls.at(-1)?.seq ?? 0;
  const exact = exactQuestion(question);
  if (exact) return { answer: answerFromData(exact, match, balls), answered: true, intent: exact.intent, via: "exact", asOfSeq };
  if (llm.enabled) {
    const raw = await routes.get(match, question, () => llm.json(SYSTEM, {
      question,
      teams: { A: match.teams.A.name, B: match.teams.B.name },
      players: [...match.teams.A.players, ...match.teams.B.players].map((p) => p.name),
    }, { timeoutMs: 6000, maxTokens: 500, retry: true }));
    if (!raw) return { answer: UNAVAILABLE, answered: false, intent: null, via: "none", asOfSeq };
    const route = checkRoute(raw, question, match);
    if (!("refuse" in route)) return { answer: answerFromData(route, match, balls), answered: true, intent: route.intent, via: "ai", asOfSeq };
    return { answer: route.refuse, answered: false, intent: null, via: "ai", asOfSeq };
  }
  return { answer: NO_MODEL, answered: false, intent: null, via: "none", asOfSeq };
}
