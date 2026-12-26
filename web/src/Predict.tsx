import { useCallback, useEffect, useState } from "react";
import { BUCKETS, type Bucket, type LeaderRow, type Prediction } from "../../shared/types.ts";
import { nextOverAfter } from "../../shared/scorecard.ts";
import { api, messageOf } from "./api.ts";
import { useSession } from "./session.ts";
import type { MatchState } from "./useMatch.ts";

const LABEL: Record<Bucket, string> = { "0-5": "0 to 5", "6-10": "6 to 10", "11+": "11 or more" };

export function Predict({ state, matchId, onNeedLogin }: { state: MatchState; matchId: string; onNeedLogin: () => void }) {
  const session = useSession();
  const { match, balls, leaderboard } = state;
  const [mine, setMine] = useState<Prediction[]>([]);
  const [busy, setBusy] = useState(false);
  /** The fan's own place, which may be far below the rows shown. */
  const [own, setOwn] = useState<LeaderRow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const last = balls.at(-1);
  const next = match ? (last ? nextOverAfter(last, match.maxOvers, match.loops) : match.nextOver) : null;
  const key = next && `${next.game}-${next.innings}-${next.over}`;

  const refresh = useCallback(() => {
    if (!session) { setMine([]); return setOwn(null); }
    api<{ predictions: Prediction[] }>(`/matches/${matchId}/predictions`).then((r) => setMine(r.predictions), () => {});
    api<{ me: LeaderRow | null }>(`/matches/${matchId}/leaderboard`).then((r) => setOwn(r.me), () => {});
  }, [session?.token, matchId]);
  useEffect(refresh, [refresh]);
  // Every fan hears that an over was scored in the same instant, so each waits a moment of its own before asking.
  useEffect(() => {
    if (!state.settledCount) return;
    const timer = window.setTimeout(refresh, Math.random() * 4000);
    return () => window.clearTimeout(timer);
  }, [state.settledCount]);
  useEffect(() => setError(null), [key]);

  const pick = async (bucket: Bucket) => {
    if (!session) return onNeedLogin();
    if (!next) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ prediction: Prediction }>(`/matches/${matchId}/predictions`, { ...next, bucket });
      setMine((m) => [r.prediction, ...m]);
    } catch (e) { setError(messageOf(e)); refresh(); } finally { setBusy(false); }
  };

  const chosen = next && mine.find((p) => p.game === next.game && p.innings === next.innings && p.over === next.over);
  const ballsLeft = !last ? null : last.overComplete ? 0 : 6 - last.ball + (last.legal ? 0 : 1);
  const settled = mine.filter((p) => p.status !== "open").slice(0, 5);
  const open = mine.filter((p) => p.status === "open" && p !== chosen);

  return (
    <>
      <h2>Predict the next over</h2>
      {next ? (
        <div className="predict">
          <p id="predict-q">How many runs will come from <b>over {next.over}</b>{last && last.innings !== next.innings ? " of the next innings" : ""}?</p>
          <div className="buckets" role="group" aria-labelledby="predict-q">
            {BUCKETS.map((b) => (
              <button key={b} disabled={busy || !!chosen || state.connection !== "live"} aria-pressed={chosen?.bucket === b} onClick={() => pick(b)}>{LABEL[b]}</button>
            ))}
          </div>
          <p className="hint" role="status">
            {error ? <span className="bad">{error}</span>
              : chosen ? `Locked in: ${LABEL[chosen.bucket]}. Scored when the over ends.`
              : ballsLeft === null ? "Closes at the first ball."
              : ballsLeft === 0 ? "Closes at the next ball."
              : "Closes when the current over ends."}
          </p>
          <p className="hint">Right bucket: 10 points. One bucket away: 3 points.</p>
        </div>
      ) : <p className="empty">{!match ? "Loading the next over." : match.loops ? "This is the last over. Predictions open again when the next game starts." : "No more overs to predict in this match."}</p>}

      {(open.length > 0 || settled.length > 0) && (
        <>
          <h3>Your predictions</h3>
          <ul className="mine">
            {open.map((p) => <li key={p.id}><span>Over {p.over}: {LABEL[p.bucket]}</span><span>Waiting</span></li>)}
            {settled.map((p) => (
              <li key={p.id}>
                <span>Over {p.over}: {LABEL[p.bucket]}{p.status === "scored" && <small>{p.actualRuns} scored</small>}</span>
                <b className={p.points === 10 ? "good" : ""}>{p.status === "void" ? "Not bowled" : `+${p.points}`}</b>
              </li>
            ))}
          </ul>
        </>
      )}

      <h3>Leaderboard</h3>
      {leaderboard === null ? <div className="ghost row" aria-busy="true" aria-label="Loading the leaderboard" />
        : leaderboard.length === 0 ? <p className="empty">Nobody is on the board yet. Predict an over to be first.</p>
        : (
          <ol className="board-list">
            {[...leaderboard.slice(0, 10), ...(own && !leaderboard.slice(0, 10).some((r) => r.userId === own.userId) ? [own] : [])].map((r) => (
              // `value` keeps the true place for screen readers when rows are skipped.
              <li key={r.userId} value={r.rank} className={r.userId === session?.user.id ? "me" : ""}>
                <span className="rank">{r.rank}</span>
                <span className="name">{r.name}{r.userId === session?.user.id && " (you)"}<small>{r.correct} of {r.predictions} right</small></span>
                <b>{r.points}</b>
              </li>
            ))}
          </ol>
        )}
    </>
  );
}
