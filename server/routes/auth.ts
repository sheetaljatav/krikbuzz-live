import { Router } from "express";
import type { Context } from "./context.ts";

export function authRoutes({ auth, limit, clientIp }: Context) {
  const api = Router();
  api.post("/auth/signup", async (req, res) => {
    await limit(`signup:${clientIp(req)}`, 100, 60_000, "Too many sign-ups from this network.");
    res.status(201).json(await auth.signup(req.body));
  });
  api.post("/auth/login", async (req, res) => {
    const ip = clientIp(req);
    await limit(`login:${ip}:${String(req.body?.email).toLowerCase().slice(0, 254)}`, 10, 60_000, "Too many login attempts.");
    // One address trying many accounts. High enough for fans who share a mobile network.
    await limit(`login-ip:${ip}`, 60, 60_000, "Too many login attempts from this network.");
    res.json(await auth.login(req.body));
  });
  api.get("/auth/me", auth.required, (_req, res) => { res.json({ user: res.locals.user }); });
  return api;
}
