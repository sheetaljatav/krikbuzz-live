import { useEffect, useReducer, useRef } from "react";
import type { Ball, ChatMessage, LeaderRow, MatchView, ServerMessage, Summary } from "../../shared/types.ts";
import { api, ApiError, messageOf } from "./api.ts";

export type Connection = "connecting" | "live" | "reconnecting" | "offline";
export interface MatchState {
  match: MatchView | null;
  /** Balls of the current game, in seq order. */
  balls: Ball[];
  chat: ChatMessage[] | null;
  leaderboard: LeaderRow[] | null;
  summaries: Summary[];
  viewers: number;
  connection: Connection;
  error: string | null;
  /** Rises each time an over is scored, so panels can refresh what is private to the fan. */
  settledCount: number;
  /** Set while the screen shows a copy saved on this device. */
  savedAt: number | null;
}

type Action =
  | { type: "reset"; state: MatchState }
  | { type: "clearBalls" }
  | { type: "loaded"; match: MatchView; summaries: Summary[]; viewers: number }
  | { type: "messages"; list: ServerMessage[] }
  | { type: "chat"; messages: ChatMessage[] }
  | { type: "leaderboard"; rows: LeaderRow[] }
  | { type: "connection"; connection: Connection }
  | { type: "error"; error: string };

const empty: MatchState = {
  match: null, balls: [], chat: null, leaderboard: null, summaries: [], viewers: 0, connection: "connecting", error: null, settledCount: 0, savedAt: null,
};
const mergeChat = (a: ChatMessage[], b: ChatMessage[]) =>
  [...new Map([...a, ...b].map((m) => [m.id, m])).values()].sort((x, y) => x.id - y.id).slice(-200);

function reduce(s: MatchState, a: Action): MatchState {
  switch (a.type) {
    case "reset": return a.state;
    case "clearBalls": return { ...s, balls: [] };
    case "loaded": return { ...s, match: a.match, summaries: a.summaries, viewers: a.viewers, error: null };
    case "chat": return { ...s, chat: mergeChat(s.chat ?? [], a.messages) };
    case "leaderboard": return { ...s, leaderboard: a.rows };
    case "connection": return { ...s, connection: a.connection, ...(a.connection === "live" ? { savedAt: null } : {}) };
    case "error": return { ...s, error: a.error };
    case "messages": {
      const next = { ...s };
      let balls = s.balls;
      const own = () => (balls === s.balls ? (balls = [...balls]) : balls);
      for (const m of a.list) {
        switch (m.type) {
          case "hello":
            next.match = m.match;
            next.viewers = m.viewers;
            // The server's history is shorter than ours: its data was reset, so ours is stale.
            if (balls.length && balls.at(-1)!.seq > m.lastSeq) balls = [];
            break;
          case "ball": {
            const last = balls.at(-1);
            if (last && m.seq <= last.seq) break;
            if (last && m.game !== last.game) balls = [m]; else own().push(m);
            break;
          }
          case "commentary": {
            const i = balls.findLastIndex((b) => b.seq === m.ballSeq);
            if (i >= 0) own()[i] = { ...balls[i]!, commentary: m.text, commentarySource: m.source };
            break;
          }
          case "chat": next.chat = mergeChat(next.chat ?? [], [m.message]); break;
          case "leaderboard": next.leaderboard = m.leaderboard; next.settledCount++; break;
          case "summary": next.summaries = [m.summary, ...next.summaries.filter((x) => x.game !== m.summary.game || x.innings !== m.summary.innings)].sort((a, b) => b.game - a.game || b.innings - a.innings).slice(0, 4); break;
          case "presence": next.viewers = m.viewers; break;
        }
      }
      next.balls = balls;
      return next;
    }
  }
}

const savedKey = (id: string) => `krikbuzz:match:${id}`;
function readSaved(id: string): MatchState {
  try {
    const v = JSON.parse(localStorage.getItem(savedKey(id)) ?? "null");
    if (v?.match?.id === id && Array.isArray(v.balls)) return { ...empty, match: v.match, balls: v.balls, summaries: v.summaries ?? [], savedAt: v.at };
  } catch { /* no saved copy */ }
  return empty;
}

/** Keeps one match up to date: loads it, follows the WebSocket, and catches up after a lost connection. */
export function useMatch(id: string): MatchState & { retry: () => void } {
  const [state, dispatch] = useReducer(reduce, id, readSaved);
  const [attempt, retry] = useReducer((n: number) => n + 1, 0);
  const latest = useRef(state);
  latest.current = state;

  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let tries = 0;
    let run = 0; // only the newest attempt to connect counts
    let lastHeard = Date.now();
    let timer: number | undefined;
    let buffer: ServerMessage[] = [];
    let flushTimer: number | undefined;
    const saved = readSaved(id);
    /** seq of the last ball received: this is what a reconnect sends as `since`. */
    let lastSeq = saved.balls.at(-1)?.seq ?? -1;
    dispatch({ type: "reset", state: saved });
    /** A refresh: the copy is seconds old, so the socket can open at once and bring the few balls since. */
    let fresh = lastSeq >= 0 && Math.abs(Date.now() - (saved.savedAt ?? 0)) < 60_000;

    const flush = () => { flushTimer = undefined; const list = buffer; buffer = []; dispatch({ type: "messages", list }); };

    const extras = () => {
      api<{ messages: ChatMessage[] }>(`/matches/${id}/chat`).then((r) => !closed && dispatch({ type: "chat", messages: r.messages }), () => {});
      api<{ leaderboard: LeaderRow[] }>(`/matches/${id}/leaderboard`).then((r) => !closed && dispatch({ type: "leaderboard", rows: r.leaderboard }), () => {});
    };

    async function connect() {
      if (closed) return;
      const mine = ++run;
      window.clearTimeout(timer);
      timer = undefined;
      const old = ws; ws = null; old?.close();
      const details = api<{ match: MatchView; summaries: Summary[]; viewers: number }>(`/matches/${id}`);
      if (fresh) {
        fresh = false; // only the first attempt: any later one takes the careful way below
        details.then((r) => { if (!closed && mine === run) dispatch({ type: "loaded", ...r }); }, () => {});
        return open();
      }
      try {
        const r = await details;
        if (closed || mine !== run) return;
        dispatch({ type: "loaded", ...r });
        // Our copy is from an older game, or there is none: start from the first ball of this game.
        if (lastSeq < r.match.gameStartSeq - 1 || lastSeq > r.match.lastSeq) {
          lastSeq = r.match.gameStartSeq - 1;
          dispatch({ type: "clearBalls" });
        }
      } catch (e) {
        if (closed || mine !== run) return;
        if (e instanceof ApiError && e.status === 404) return dispatch({ type: "error", error: e.message });
        if (!latest.current.match) dispatch({ type: "error", error: messageOf(e) });
        return again();
      }
      open();
    }

    function open() {
      const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws?matchId=${encodeURIComponent(id)}&since=${lastSeq}`);
      ws = socket;
      lastHeard = Date.now();
      socket.onopen = () => { if (ws !== socket) return; tries = 0; dispatch({ type: "connection", connection: "live" }); extras(); };
      socket.onmessage = (e) => {
        if (ws !== socket) return;
        lastHeard = Date.now();
        const m = JSON.parse(e.data) as ServerMessage;
        // The server knows fewer balls than our copy: its data was reset, so start over without the copy.
        if (m.type === "hello" && m.lastSeq < lastSeq) { lastSeq = -1; void connect(); return; }
        if (m.type === "ball") { if (m.seq <= lastSeq) return; lastSeq = m.seq; }
        // A replay can bring hundreds of balls at once: draw them together.
        buffer.push(m);
        flushTimer ??= window.setTimeout(flush, 30);
      };
      socket.onclose = () => { if (ws === socket) { ws = null; again(); } };
    }

    function again() {
      if (closed || timer !== undefined) return;
      dispatch({ type: "connection", connection: navigator.onLine ? "reconnecting" : "offline" });
      // Random spread, so a server restart does not bring every fan back in the same instant.
      const wait = Math.min(500 * 2 ** tries++, 8000) * (0.5 + Math.random());
      timer = window.setTimeout(connect, wait);
    }
    const drop = () => { const s = ws; ws = null; s?.close(); again(); };

    const online = () => { tries = 0; if (!ws) void connect(); };
    // Phones pause a page in the background. Back on screen, it catches up at once instead of at the next check.
    const shown = () => { if (document.visibilityState === "visible" && (!ws || Date.now() - lastHeard > 15_000)) { tries = 0; void connect(); } };
    const save = () => {
      const s = latest.current;
      if (s.match && s.balls.length) {
        try { localStorage.setItem(savedKey(id), JSON.stringify({ match: s.match, balls: s.balls, summaries: s.summaries, at: s.savedAt ?? Date.now() })); } catch { /* storage is full or blocked */ }
      }
    };
    const watchdog = window.setInterval(() => {
      // Fan counts arrive every 5 s, so 15 s of silence means the connection is dead even if it looks open.
      if (ws && Date.now() - lastHeard > 15_000) drop();
      save();
    }, 5000);
    // Saved once more on the way out, so a refresh starts from the score that was on screen.
    window.addEventListener("pagehide", save);
    window.addEventListener("online", online);
    window.addEventListener("offline", drop);
    document.addEventListener("visibilitychange", shown);
    void connect();
    return () => {
      closed = true;
      window.clearTimeout(timer); window.clearTimeout(flushTimer); window.clearInterval(watchdog);
      window.removeEventListener("pagehide", save);
      window.removeEventListener("online", online); window.removeEventListener("offline", drop);
      document.removeEventListener("visibilitychange", shown);
      const s = ws; ws = null; s?.close();
    };
  }, [id, attempt]);

  return { ...state, retry };
}
