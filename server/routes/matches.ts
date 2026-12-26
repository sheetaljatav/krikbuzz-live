import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Router } from "express";
import { HttpError } from "../errors.ts";
import { matchId, type Context } from "./context.ts";

/** A reply with more balls than this is a full-history download. */
const LONG_HISTORY = 2000;

export function matchRoutes({ matches, summaries, hub, limit, clientIp }: Context) {
  const api = Router();
  api.get("/matches", async (_req, res) => { res.json({ matches: await matches.list() }); });
  api.get("/matches/:id", async (req, res) => {
    const id = matchId(req);
    res.json({ match: await matches.get(id), summaries: await summaries.recent(id), viewers: hub.viewers(id) });
  });

  /** Every ball after `since`, streamed in pages so a long history never sits in memory at once. */
  api.get("/matches/:id/balls", async (req, res) => {
    const id = matchId(req);
    const raw = req.query.since ?? "0";
    if (typeof raw !== "string" || !/^\d{1,9}$/.test(raw)) throw new HttpError(400, "invalid_input", "since must be a whole number of 0 or more.");
    const { lastSeq } = await matches.get(id);
    // Long histories are never cut short, but one address cannot ask for them over and over.
    if (lastSeq - Number(raw) > LONG_HISTORY) await limit(`history:${clientIp(req)}`, 10, 60_000, "The full history was asked for many times.");
    // The first page is read before anything is sent, so a database error is still a proper error reply.
    const start = await matches.ballsAfter(id, Number(raw), 500);
    async function* body() {
      yield '{"balls":[';
      for (let page = start, comma = ""; page.length; comma = ",") {
        yield comma + page.map((b) => JSON.stringify(b)).join(",");
        const cursor = page.at(-1)!.seq;
        page = page.length < 500 || cursor >= lastSeq ? [] : await matches.ballsAfter(id, cursor, 500);
      }
      yield "]}";
    }
    res.type("application/json");
    try { await pipeline(Readable.from(body()), res); } catch (e: any) {
      if (e.code !== "ERR_STREAM_PREMATURE_CLOSE") throw e; // otherwise the client left early, which is fine
    }
  });
  return api;
}
