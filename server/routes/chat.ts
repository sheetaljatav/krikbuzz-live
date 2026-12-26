import { Router } from "express";
import type { User } from "../../shared/types.ts";
import { moderate } from "../ai/moderation.ts";
import { HttpError } from "../errors.ts";
import { muteInfo } from "../mutes.ts";
import { matchId, type Context } from "./context.ts";

export function chatRoutes({ auth, matches, chat, mutes, hub, ai, limit }: Context) {
  const api = Router();
  api.get("/matches/:id/chat", async (req, res) => {
    const { id } = await matches.get(matchId(req));
    res.json({ messages: await chat.recent(id) });
  });
  api.post("/matches/:id/chat", auth.required, async (req, res) => {
    const user = res.locals.user as User;
    const { id } = await matches.get(matchId(req));
    const text = typeof req.body?.text === "string" ? req.body.text.replace(/\s+/g, " ").trim() : "";
    if (!text || text.length > 300) throw new HttpError(400, "invalid_input", "Write a message of 1 to 300 characters.");
    // Counted before moderation, so blocked messages use up the limit too and cannot run up the model bill.
    await limit(`chat:${id}:${user.id}`, 5, 10_000, "You can send 5 messages every 10 seconds.");
    const verdict = await moderate(ai.moderation, text);
    // Abuse is always a 422, muted or not, so the text is judged before the mute is looked at.
    if (!verdict.allowed) {
      const { until, left } = await mutes.strike(user.id);
      const next = until ? "Chat is closed for you for now." : left === 1 ? "One more blocked message will close chat for you for a while." : "Please rephrase it.";
      throw new HttpError(422, "abusive_message", `That message was blocked because it reads as abusive. ${next}`, undefined, muteInfo(until));
    }
    const until = await mutes.until(user.id);
    if (until) {
      const info = muteInfo(until);
      throw new HttpError(403, "chat_muted", "Chat is closed for you for now, because several of your messages were blocked.", info.mutedFor, info);
    }
    const message = await chat.post(id, user, text);
    hub.publish({ type: "chat", matchId: id, message });
    res.status(201).json({ message });
  });
  api.get("/chat/status", auth.required, async (_req, res) => { res.json(muteInfo(await mutes.until((res.locals.user as User).id))); });
  return api;
}
