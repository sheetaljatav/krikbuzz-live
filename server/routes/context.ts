import type { IncomingMessage } from "node:http";
import type { Request } from "express";
import type { Config } from "../config.ts";
import type { AiFeature } from "../config.ts";
import type { Auth } from "../auth.ts";
import type { Chat } from "../chat.ts";
import type { Hub } from "../hub.ts";
import type { Matches } from "../matches.ts";
import type { Predictions } from "../predictions.ts";
import type { Summaries } from "../summaries.ts";
import type { Mutes } from "../mutes.ts";
import type { Push } from "../push.ts";
import type { Simulator } from "../simulator.ts";
import type { Llm } from "../ai/llm.ts";

/** Everything the routers share. */
export interface Context {
  config: Config;
  auth: Auth;
  chat: Chat;
  hub: Hub;
  matches: Matches;
  predictions: Predictions;
  summaries: Summaries;
  mutes: Mutes;
  push: Push;
  simulator: Simulator;
  ai: Record<AiFeature, Llm>;
  /** Ask for fans who are not logged in, with a daily limit of its own. */
  anonymousAsk: Llm;
  /** Throws 429 once `key` has been used `max` times in the window. */
  limit(key: string, max: number, windowMs: number, message: string): Promise<void>;
  clientIp(req: IncomingMessage): string;
}

export const matchId = (req: Request) => String(req.params.id);
