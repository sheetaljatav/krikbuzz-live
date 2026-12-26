/** A small client for any OpenAI-compatible chat API, with a provider chain and a breaker per provider. */
export interface ProviderConfig { name: string; baseUrl: string; apiKey: string; model: string }
export interface JsonOptions {
  /** For the whole call, a second try included. */
  timeoutMs: number;
  maxTokens?: number;
  /** Ask once more after a dropped connection, a server error or an unreadable reply, if there is still time. */
  retry?: boolean;
}
export interface Llm {
  readonly enabled: boolean;
  /** Returns the parsed JSON object, or null if no provider gave a usable answer in time. */
  json(system: string, input: unknown, opts: JsonOptions): Promise<Record<string, any> | null>;
}

/** Limits how many requests a client may send. `spent` must be cheap; `take` is asked before every request. */
export interface Budget { spent(): boolean; take(): Promise<boolean> }

export function parseJsonObject(text: string): Record<string, any> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  const json = text.slice(start, end + 1);
  // Models sometimes leave a comma before a closing bracket.
  for (const s of [json, json.replace(/,(\s*[}\]])/g, "$1")]) {
    try {
      const v = JSON.parse(s);
      return v && typeof v === "object" && !Array.isArray(v) ? v : null;
    } catch { /* try the repaired text, then give up */ }
  }
  return null;
}

/** Each AI feature has a client of its own, so a pause caused by one never silences another. */
export function createLlm(configs: ProviderConfig[], budget?: Budget): Llm {
  const providers = configs.map((c) => ({ ...c, pausedUntil: 0, failures: 0 }));

  async function call(p: ProviderConfig, system: string, input: unknown, signal: AbortSignal, maxTokens: number) {
    const res = await fetch(`${p.baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      signal,
      headers: { "content-type": "application/json", ...(p.apiKey ? { authorization: `Bearer ${p.apiKey}` } : {}) },
      body: JSON.stringify({
        model: p.model, temperature: 0.4, max_tokens: maxTokens,
        // Both models think before they answer, and that counts towards max_tokens. These tasks need little of it.
        ...(/gpt-oss|gemini-[3-9]/.test(p.model) ? { reasoning_effort: "low" } : {}),
        messages: [{ role: "system", content: system }, { role: "user", content: JSON.stringify(input) }],
      }),
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status, retryAfter: Number(res.headers.get("retry-after")) || 0 });
    }
    const body: any = await res.json();
    const out = parseJsonObject(String(body?.choices?.[0]?.message?.content ?? ""));
    if (!out) console.warn(`llm ${p.name}: the reply was not readable JSON (finish reason: ${body?.choices?.[0]?.finish_reason ?? "none"})`);
    return out;
  }

  return {
    get enabled() { return providers.length > 0 && !budget?.spent(); },
    async json(system, input, { timeoutMs, maxTokens = 900, retry = false }) {
      const deadline = Date.now() + timeoutMs;
      const again: typeof providers = [];
      // Each provider gets a share of the time left, so one that hangs cannot use up its backup's turn.
      const attempt = async (p: (typeof providers)[number], mayRetry: boolean, others = 0) => {
        try {
          if (budget && !(await budget.take())) return null;
          const out = await call(p, system, input, AbortSignal.timeout(Math.max(1, Math.floor((deadline - Date.now()) / (others + 1)))), maxTokens);
          p.failures = 0;
          if (!out && mayRetry) again.push(p);
          return out;
        } catch (e: any) {
          if (mayRetry && e.name !== "TimeoutError" && (!e.status || e.status >= 500)) {
            again.push(p); // not counted as a failure yet: the second try decides
            console.warn(`llm ${p.name}: ${e.message}, will try once more if there is time`);
            return null;
          }
          // A rate limit pauses the provider for as long as it asks; repeated failures pause it for a while.
          p.failures++;
          const pause = e.status === 429 ? Math.max(e.retryAfter * 1000, 30_000) : e.status === 401 || e.status === 403 || e.status === 404 ? 600_000 : p.failures >= 3 ? 60_000 : 0;
          if (pause) p.pausedUntil = Date.now() + Math.min(pause, 3_600_000);
          console.warn(`llm ${p.name}: ${e.name === "TimeoutError" ? "timed out" : e.message}${pause ? `, paused for ${Math.round(pause / 1000)}s` : ""}`);
          return null;
        }
      };
      const open = providers.filter((p) => Date.now() >= p.pausedUntil);
      for (const [i, p] of open.entries()) {
        if (deadline - Date.now() < 200) break;
        const out = await attempt(p, retry, open.length - 1 - i);
        if (out) return out;
      }
      for (const p of again) {
        if (deadline - Date.now() < 1000) break; // too little time for a model to answer
        await new Promise((r) => setTimeout(r, 150));
        const out = await attempt(p, false);
        if (out) return out;
      }
      return null;
    },
  };
}
