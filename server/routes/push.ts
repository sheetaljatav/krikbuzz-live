import { Router } from "express";
import type { User } from "../../shared/types.ts";
import type { Context } from "./context.ts";

export function pushRoutes({ auth, matches, push }: Context) {
  const api = Router();
  api.get("/push/key", (_req, res) => { res.json({ publicKey: push.publicKey }); });
  api.post("/push/subscribe", auth.required, async (req, res) => {
    const match = await matches.get(String(req.body?.matchId ?? "demo"));
    await push.subscribe((res.locals.user as User).id, match.id, req.body?.subscription);
    res.status(201).json({ ok: true });
  });
  api.post("/push/unsubscribe", auth.required, async (req, res) => {
    await push.unsubscribe((res.locals.user as User).id, req.body?.endpoint);
    res.json({ ok: true });
  });
  return api;
}
