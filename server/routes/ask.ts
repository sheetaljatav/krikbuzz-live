import { Router } from "express";
import type { Ball, MatchView, User } from "../../shared/types.ts";
import { ask, RouteCache } from "../ai/ask.ts";
import { HttpError } from "../errors.ts";
import { matchId, type Context } from "./context.ts";

const VISITOR_LIMIT = "Visitors have used up today's free-form questions. Log in to ask in your own words, or try \"Who is the top scorer?\" or \"What is the score?\".";

export function askRoutes({ auth, matches, ai, anonymousAsk, limit, clientIp }: Context) {
  const api = Router();
  const routes = new RouteCache();
  // One copy of the current game per match, topped up with new balls, so questions do not re-read it all.
  const games = new Map<string, { game: number; balls: Ball[] }>();
  const gameOf = async (match: MatchView) => {
    let cached = games.get(match.id);
    const balls = cached?.game === match.game
      ? [...cached.balls, ...(await matches.ballsAfter(match.id, cached.balls.at(-1)?.seq ?? match.gameStartSeq - 1, 500))]
      : await matches.gameBalls(match.id, match.game);
    games.set(match.id, (cached = { game: match.game, balls: balls.filter((b) => b.game === match.game) }));
    return cached.balls;
  };
  api.post("/matches/:id/ask", auth.optional, async (req, res) => {
    const user = res.locals.user as User | null;
    const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
    if (!question || question.length > 300) throw new HttpError(400, "invalid_input", "Ask a question of 1 to 300 characters.");
    const match = await matches.get(matchId(req));
    await limit(`ask:${user?.id ?? clientIp(req)}`, 20, 60_000, "You have asked a lot of questions.");
    const answer = await ask(user ? ai.ask : anonymousAsk, question, match, await gameOf(match), routes);
    // A model is set up, but visitors who are not logged in have used up their calls for the day.
    if (!user && answer.via === "none" && ai.ask.enabled && !anonymousAsk.enabled) answer.answer = VISITOR_LIMIT;
    res.json(answer);
  });
  return api;
}
