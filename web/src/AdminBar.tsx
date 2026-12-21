import { useState } from "react";
import type { MatchView } from "../../shared/types.ts";
import { api, messageOf } from "./api.ts";

/** Shown to admins only. The server checks the role again on every request. */
export function AdminBar({ match }: { match: MatchView }) {
  const [note, setNote] = useState("");
  const go = async (body: object, done: string) => {
    setNote("");
    try { await api(`/matches/${match.id}/simulate`, body); setNote(done); } catch (e) { setNote(messageOf(e)); }
  };
  return (
    <div className="admin" role="group" aria-label="Simulator controls">
      <b>Simulator</b>
      <button onClick={() => go({ outcome: "six" }, "Bowled a six.")}>Bowl a six</button>
      <button onClick={() => go({ outcome: "wicket" }, "Bowled a wicket.")}>Bowl a wicket</button>
      {match.id !== "demo" && <>
        <button onClick={() => go({ action: "start" }, "Match started.")}>Start match</button>
        <button onClick={() => go({ action: "stop" }, "Match stopped.")}>Stop match</button>
      </>}
      <span role="status">{note}</span>
    </div>
  );
}
