import { randomBytes } from "node:crypto";
import type { ProviderConfig } from "./ai/llm.ts";

export const AI_FEATURES = ["moderation", "ask", "commentary", "summary"] as const;
export type AiFeature = (typeof AI_FEATURES)[number];

export interface Config {
  port: number;
  databaseUrl: string | null;
  dataDir: string;
  redisUrl: string | null;
  jwtSecret: string;
  admin: { email: string; password: string } | null;
  ballIntervalMs: number;
  oversPerInnings: number;
  /** Games of the looping match to keep. 0 keeps every ball. */
  keepGames: number;
  trustProxy: number;
  maxSocketsPerIp: number;
  llm: ProviderConfig[];
  /** Names of the providers a feature uses, in order. A feature left out uses all of them. */
  aiProviders: Partial<Record<AiFeature, string[]>>;
  /** Provider requests commentary may send in a day, so moderation and Ask always have some left. */
  commentaryDailyCalls: number;
  commentaryGapMs: number;
  /** Model requests a day for Ask from fans who are not logged in. */
  anonymousAskDailyCalls: number;
  /** Spend LLM calls on commentary and summaries even when nobody is watching. */
  commentaryWhenIdle: boolean;
  vapid: { publicKey: string; privateKey: string } | null;
  vapidSubject: string;
}

const int = (name: string, fallback: number, min: number, max: number) => {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  return n;
};

/** Every provider here speaks the OpenAI chat-completions protocol. They are tried in this order. */
function providers(env: NodeJS.ProcessEnv): ProviderConfig[] {
  const list: ProviderConfig[] = [];
  if (env.LLM_BASE_URL && env.LLM_MODEL) {
    list.push({ name: "custom", baseUrl: env.LLM_BASE_URL, apiKey: env.LLM_API_KEY ?? "", model: env.LLM_MODEL });
  }
  if (env.GROQ_API_KEY) {
    list.push({ name: "groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: env.GROQ_API_KEY, model: env.GROQ_MODEL || "openai/gpt-oss-20b" });
  }
  if (env.GEMINI_API_KEY) {
    list.push({ name: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL || "gemini-3.5-flash-lite" });
  }
  if (env.OPENROUTER_API_KEY) {
    list.push({ name: "openrouter", baseUrl: "https://openrouter.ai/api/v1", apiKey: env.OPENROUTER_API_KEY, model: env.OPENROUTER_MODEL || "openai/gpt-oss-20b" });
  }
  return list;
}

const PROVIDER_NAMES = ["custom", "groq", "gemini", "openrouter"];

/** Reads MODERATION_PROVIDERS, ASK_PROVIDERS, COMMENTARY_PROVIDERS and SUMMARY_PROVIDERS, such as "gemini,groq". */
function featureProviders(env: NodeJS.ProcessEnv): Config["aiProviders"] {
  const out: Config["aiProviders"] = {};
  for (const feature of AI_FEATURES) {
    const setting = `${feature.toUpperCase()}_PROVIDERS`;
    const names = (env[setting] ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    const unknown = names.find((n) => !PROVIDER_NAMES.includes(n));
    if (unknown) throw new Error(`${setting}: "${unknown}" is not one of ${PROVIDER_NAMES.join(", ")}`);
    if (names.length) out[feature] = names;
  }
  return out;
}

/** The providers for one feature. If none of the chosen ones has a key, all are used: a missing key must not switch moderation off. */
export function providersFor(config: Pick<Config, "llm" | "aiProviders">, feature: AiFeature): ProviderConfig[] {
  const names = config.aiProviders[feature];
  if (!names) return config.llm;
  const chosen = names.flatMap((n) => config.llm.filter((p) => p.name === n));
  if (chosen.length || !config.llm.length) return chosen;
  console.warn(`${feature.toUpperCase()}_PROVIDERS names no provider with a key, so ${feature} uses ${config.llm.map((p) => p.name).join(", ")}`);
  return config.llm;
}

export function loadConfig(): Config {
  const env = process.env;
  const production = env.NODE_ENV === "production";
  if (production && (env.JWT_SECRET ?? "").length < 32) throw new Error("JWT_SECRET must be set to at least 32 characters in production");
  if (!env.JWT_SECRET) console.warn("JWT_SECRET is not set: using a random one, so logins end when the server restarts.");
  if (env.ADMIN_PASSWORD && env.ADMIN_PASSWORD.length < 8) throw new Error("ADMIN_PASSWORD must have at least 8 characters");
  return {
    port: int("PORT", 3000, 0, 65535),
    databaseUrl: env.DATABASE_URL || null,
    dataDir: env.DATA_DIR || "./data/pg",
    redisUrl: env.REDIS_URL || null,
    jwtSecret: env.JWT_SECRET || randomBytes(48).toString("hex"),
    admin: env.ADMIN_EMAIL && env.ADMIN_PASSWORD ? { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD } : null,
    // The brief asks for a ball at least every 3 seconds; 2.5 s leaves room for a slow write.
    ballIntervalMs: int("BALL_INTERVAL_MS", 2500, 50, 3000),
    oversPerInnings: int("OVERS_PER_INNINGS", 20, 1, 20),
    keepGames: int("KEEP_GAMES", 0, 0, 1_000_000),
    trustProxy: int("TRUST_PROXY", 0, 0, 10),
    maxSocketsPerIp: int("MAX_SOCKETS_PER_IP", 200, 1, 1_000_000),
    llm: providers(env),
    aiProviders: featureProviders(env),
    // Half of the smallest daily limit we know of (100 requests, Groq), so set it from your own provider's limit.
    commentaryDailyCalls: int("COMMENTARY_DAILY_CALLS", 50, 0, 1_000_000),
    anonymousAskDailyCalls: int("ANONYMOUS_ASK_DAILY_CALLS", 300, 0, 1_000_000),
    commentaryGapMs: int("COMMENTARY_GAP_MS", 5000, 0, 600_000),
    commentaryWhenIdle: env.COMMENTARY_WHEN_IDLE === "true",
    vapid: env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY } : null,
    vapidSubject: env.VAPID_SUBJECT || "mailto:admin@example.com",
  };
}
