// One AI feature running out of calls must not switch the others off.
import test from "node:test";
import assert from "node:assert/strict";
import { quotaDay } from "../server/ai/budget.ts";
import { loadConfig, providersFor } from "../server/config.ts";
import { fakeLlm, startApp, until } from "./helpers.ts";

/** Refuses commentary, as a provider does over its limit, and answers everything else. */
const busyWithCommentary = () => {
  const seen = { commentary: 0, moderation: 0, ask: 0 };
  return fakeLlm((_s, input) => {
    if (input.balls) { seen.commentary++; return 429; }
    if (input.question) { seen.ask++; return { intent: "top_scorer", names: [] }; }
    seen.moderation++;
    return { abusive: String(input.message).includes("subtle") };
  }).then((llm) => ({ ...llm, seen }));
};
const ODD_QUESTION = "sabse zyada run kisne banaye?"; // needs the model: it is not one of the exact questions

test("while commentary is refused with 429, abuse still gets a 422 and Ask still answers", async () => {
  const llm = await busyWithCommentary();
  const s = await startApp({ llm: llm.config });
  try {
    const fan = await s.fan();
    await until("a refused commentary call", () => llm.seen.commentary > 0);
    await until("a paused provider", async () => (await s.call("GET", "/api/matches/demo/balls?since=0")).body.balls.length >= 3);
    assert.equal((await s.call("POST", "/api/matches/demo/chat", { text: "a subtle insult" }, fan.token)).status, 422);
    assert.equal((await s.call("POST", "/api/matches/demo/chat", { text: "what a shot" }, fan.token)).status, 201);
    const a = await s.call("POST", "/api/matches/demo/ask", { question: ODD_QUESTION });
    assert.equal(a.body.answered, true);
    assert.equal(a.body.via, "ai");
    assert.equal(llm.seen.commentary, 1, "commentary itself stays paused");
  } finally { await s.stop(); llm.close(); }
});

test("each feature uses the provider chosen for it", async () => {
  const [a, b] = [await busyWithCommentary(), await busyWithCommentary()];
  const llm = [{ ...a.config[0]!, name: "groq" }, { ...b.config[0]!, name: "gemini" }];
  const s = await startApp({ llm, aiProviders: { commentary: ["groq"], moderation: ["gemini"], ask: ["gemini"] } });
  try {
    const fan = await s.fan();
    await until("commentary", () => a.seen.commentary > 0);
    assert.equal((await s.call("POST", "/api/matches/demo/chat", { text: "a subtle insult" }, fan.token)).status, 422);
    assert.equal((await s.call("POST", "/api/matches/demo/ask", { question: ODD_QUESTION })).body.via, "ai");
    assert.deepEqual([a.seen.moderation, a.seen.ask, b.seen.commentary], [0, 0, 0]);
    assert.deepEqual([b.seen.moderation, b.seen.ask], [1, 1]);
  } finally { await s.stop(); a.close(); b.close(); }
});

test("a chosen provider without a key does not switch moderation off, and a typo is reported", () => {
  const groq = { name: "groq", baseUrl: "http://x", apiKey: "k", model: "m" };
  assert.deepEqual(providersFor({ llm: [groq], aiProviders: { moderation: ["gemini"] } }, "moderation"), [groq]);
  assert.deepEqual(providersFor({ llm: [groq], aiProviders: { moderation: ["gemini", "groq"] } }, "moderation"), [groq]);
  process.env.MODERATION_PROVIDERS = "gemni";
  try { assert.throws(loadConfig, /MODERATION_PROVIDERS: "gemni"/); } finally { delete process.env.MODERATION_PROVIDERS; }
});

test("the commentary day follows Pacific time, when Google resets its quotas", () => {
  assert.equal(quotaDay(new Date("2026-12-24T07:59:00Z")), "2026-12-23");
  assert.equal(quotaDay(new Date("2026-12-24T08:01:00Z")), "2026-12-24");
});

test("a visitor past the daily limit is told to log in, not that there is no model", async () => {
  const llm = await fakeLlm(() => ({ intent: "score", names: [] }));
  const s = await startApp({ llm: llm.config, anonymousAskDailyCalls: 1 }, { simulate: false });
  const ask = async (question: string, token?: string) => (await s.call("POST", "/api/matches/demo/ask", { question }, token)).body;
  assert.equal((await ask("how are we going")).via, "ai");
  for (const q of ["how is it going", "tell me how things stand"]) assert.match((await ask(q)).answer, /Log in/);
  assert.equal((await ask("What is the score?")).via, "exact");
  assert.equal((await ask("how goes it", (await s.fan("Member")).token)).via, "ai");
  await s.stop();
  llm.close();
});
