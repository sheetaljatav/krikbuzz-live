/** A small client for any OpenAI-compatible chat API, with a provider chain and a breaker per provider. */
export interface ProviderConfig { name: string; baseUrl: string; apiKey: string; model: string }
export interface Llm {
  readonly enabled: boolean;
  /** Returns the parsed JSON object, or null if no provider gave a usable answer in time. */
  json(system: string, input: unknown, opts: { timeoutMs: number; maxTokens?: number }): Promise<Record<string, any> | null>;
}

export function parseJsonObject(text: string): Record<string, any> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const v = JSON.parse(text.slice(start, end + 1));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

export function createLlm(configs: ProviderConfig[]): Llm {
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
    return parseJsonObject(String(body?.choices?.[0]?.message?.content ?? ""));
  }

  return {
    enabled: providers.length > 0,
    async json(system, input, { timeoutMs, maxTokens = 900 }) {
      const deadline = Date.now() + timeoutMs;
      for (const p of providers) {
        if (Date.now() < p.pausedUntil) continue;
        const left = deadline - Date.now();
        if (left < 200) break;
        try {
          const out = await call(p, system, input, AbortSignal.timeout(left), maxTokens);
          p.failures = 0;
          if (out) return out;
        } catch (e: any) {
          // A rate limit pauses the provider for as long as it asks; repeated failures pause it for a while.
          p.failures++;
          const pause = e.status === 429 ? Math.max(e.retryAfter * 1000, 30_000) : e.status === 401 || e.status === 403 || e.status === 404 ? 600_000 : p.failures >= 3 ? 60_000 : 0;
          if (pause) p.pausedUntil = Date.now() + Math.min(pause, 3_600_000);
          console.warn(`llm ${p.name}: ${e.name === "TimeoutError" ? "timed out" : e.message}${pause ? `, paused for ${Math.round(pause / 1000)}s` : ""}`);
        }
      }
      return null;
    },
  };
}
