import { Router } from "express";
import { BUCKETS, type User } from "../../shared/types.ts";
import { HttpError } from "../errors.ts";
import { matchId, type Context } from "./context.ts";

export function predictionRoutes({ auth, matches, predictions }: Context) {
  const api = Router();
  api.post("/matches/:id/predictions", auth.required, async (req, res) => {
    const { innings, over, bucket, game } = req.body ?? {};
    if (innings !== 1 && innings !== 2) throw new HttpError(400, "invalid_input", "innings must be 1 or 2.");
    if (!Number.isInteger(over) || over < 1) throw new HttpError(400, "invalid_input", "over must be a whole number from 1.");
    if (!BUCKETS.includes(bucket)) throw new HttpError(400, "invalid_input", `bucket must be one of ${BUCKETS.join(", ")}.`);
    if (game !== undefined && !Number.isInteger(game)) throw new HttpError(400, "invalid_input", "game must be a whole number.");
    const prediction = await predictions.add(matchId(req), (res.locals.user as User).id, { innings, over, bucket, game });
    res.status(201).json({ prediction });
  });
  api.get("/matches/:id/predictions", auth.required, async (req, res) => {
    res.json({ predictions: await predictions.of(matchId(req), (res.locals.user as User).id) });
  });
  /** The top 50, and for a logged-in fan their own place however low it is. */
  api.get("/matches/:id/leaderboard", auth.optional, async (req, res) => {
    const match = await matches.get(matchId(req));
    const all = await predictions.ranking(match.id, req.query.scope === "game" ? match.game : null);
    const user = res.locals.user as User | null;
    res.json({ leaderboard: all.slice(0, 50), me: (user && all.find((r) => r.userId === user.id)) || null });
  });
  return api;
}
