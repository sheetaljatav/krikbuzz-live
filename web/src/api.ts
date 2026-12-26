import type { User } from "../../shared/types.ts";

export class ApiError extends Error {
  readonly status: number;
  /** The whole error reply, for the fields beyond `error`. */
  readonly data: any;
  constructor(status: number, message: string, data: any = null) { super(message); this.status = status; this.data = data; }
}

export interface Session { token: string; user: User }
const KEY = "krikbuzz:session";
let session: Session | null = null;
try {
  const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
  if (typeof saved?.token === "string" && saved.user?.id) session = saved;
} catch { /* storage is blocked or damaged: start logged out */ }

const listeners = new Set<() => void>();
export const getSession = () => session;
export function setSession(s: Session | null) {
  session = s;
  try { if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY); } catch { /* keep it for this visit */ }
  listeners.forEach((f) => f());
}
export const onSession = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

export async function api<T>(path: string, body?: unknown, timeoutMs = body === undefined ? 15_000 : 70_000): Promise<T> {
  let res: Response;
  let data: any;
  try {
    res = await fetch(`/api${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(session ? { authorization: `Bearer ${session.token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // A request that never ends would stop the page from reconnecting. Reads are retried, so they give up sooner.
      signal: AbortSignal.timeout?.(timeoutMs) ?? null,
    });
    data = await res.json().catch((e) => { if (e instanceof SyntaxError) return null; throw e; });
  } catch {
    throw new ApiError(0, "Can't reach Krikbuzz. Check your connection and try again.");
  }
  if (!res.ok) {
    if (res.status === 401 && session && !path.startsWith("/auth/log")) setSession(null);
    throw new ApiError(res.status, data?.error ?? "Something went wrong. Please try again.", data);
  }
  return data as T;
}
export const messageOf = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Please try again.");
