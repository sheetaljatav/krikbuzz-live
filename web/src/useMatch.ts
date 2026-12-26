import { useEffect, useReducer, useRef } from "react";
import type { Ball, ChatMessage, LeaderRow, MatchView, ServerMessage, Summary } from "../../shared/types.ts";
import { followMatch, readSaved } from "./connection.ts";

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

export type Action =
  | { type: "reset"; state: MatchState }
  | { type: "clearBalls" }
  | { type: "fill"; balls: Ball[] }
  | { type: "loaded"; match: MatchView; summaries: Summary[]; viewers: number }
  | { type: "messages"; list: ServerMessage[] }
  | { type: "chat"; messages: ChatMessage[] }
  | { type: "leaderboard"; rows: LeaderRow[] }
  | { type: "connection"; connection: Connection }
  | { type: "error"; error: string };

const mergeChat = (a: ChatMessage[], b: ChatMessage[]) =>
  [...new Map([...a, ...b].map((m) => [m.id, m])).values()].sort((x, y) => x.id - y.id).slice(-200);

function reduce(s: MatchState, a: Action): MatchState {
  switch (a.type) {
    case "reset": return a.state;
    case "clearBalls": return { ...s, balls: [] };
    case "fill": {
      const written = new Map(a.balls.filter((b) => b.commentary).map((b) => [b.seq, b]));
      return { ...s, balls: s.balls.map((b) => {
        const w = b.commentary ? undefined : written.get(b.seq);
        return w ? { ...b, commentary: w.commentary, commentarySource: w.commentarySource } : b;
      }) };
    }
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

/** Keeps one match up to date: see connection.ts. */
export function useMatch(id: string): MatchState & { retry: () => void } {
  const [state, dispatch] = useReducer(reduce, id, readSaved);
  const [attempt, retry] = useReducer((n: number) => n + 1, 0);
  const latest = useRef(state);
  latest.current = state;
  useEffect(() => followMatch(id, dispatch, () => latest.current), [id, attempt]);
  return { ...state, retry };
}
