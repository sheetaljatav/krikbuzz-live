import { Router } from "express";
import type { Ball } from "../../shared/types.ts";
import { OUTCOMES } from "../engine.ts";
import { HttpError } from "../errors.ts";
import { matchId, type Context } from "./context.ts";

export function adminRoutes({ auth, matches, simulator }: Context) {
  const api = Router();
  /** Admin control of the simulator: bowl balls now, or start and stop a match. */
  api.post("/matches/:id/simulate", auth.required, auth.admin, async (req, res) => {
    const id = matchId(req);
    const { action = "ball", count = 1, outcome } = req.body ?? {};
    const match = await matches.get(id);
    if (action === "start") {
      if (match.status === "finished" && !match.loops) throw new HttpError(409, "finished", "This match has finished.");
      await matches.setRunning(id, true);
      simulator.run(id);
    } else if (action === "stop") {
      if (id === "demo") throw new HttpError(409, "always_live", "The demo match is always live and cannot be stopped.");
      await matches.setRunning(id, false);
    } else if (action === "ball") {
      if (!Number.isInteger(count) || count < 1 || count > 36) throw new HttpError(400, "invalid_input", "count must be from 1 to 36.");
      if (outcome !== undefined && !OUTCOMES.includes(outcome)) throw new HttpError(400, "invalid_input", `outcome must be one of ${OUTCOMES.join(", ")}.`);
      const balls: Ball[] = [];
      for (let i = 0; i < count; i++) {
        const ball = await simulator.bowlNow(id, outcome);
        if (!ball) break;
        balls.push(ball);
      }
      if (!balls.length) throw new HttpError(409, "finished", "This match has finished.");
      return void res.json({ balls, match: await matches.get(id) });
    } else throw new HttpError(400, "invalid_input", "action must be ball, start or stop.");
    res.json({ match: await matches.get(id) });
  });
  /** How many commentary lines the model wrote, and how many were replaced, since this instance started. */
  api.get("/admin/stats", auth.required, auth.admin, (_req, res) => { res.json({ commentary: simulator.commentator.stats }); });
  return api;
}
