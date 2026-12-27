import { useEffect, useMemo, useRef, useState } from "react";
import type { MatchView } from "../../shared/types.ts";
import { buildGame } from "../../shared/scorecard.ts";
import { api, setSession } from "./api.ts";
import { useSession } from "./session.ts";
import { useMatch, type MatchState } from "./useMatch.ts";
import { Scoreboard } from "./Scoreboard.tsx";
import { Feed } from "./Feed.tsx";
import { Scorecard } from "./Scorecard.tsx";
import { Predict } from "./Predict.tsx";
import { Chat } from "./Chat.tsx";
import { Ask } from "./Ask.tsx";
import { AuthDialog } from "./AuthDialog.tsx";
import { AdminBar } from "./AdminBar.tsx";
import { WicketAlerts } from "./WicketAlerts.tsx";

const TABS = [["feed", "Live"], ["card", "Scorecard"], ["predict", "Predict"], ["chat", "Chat"], ["ask", "Ask"]] as const;
type Tab = (typeof TABS)[number][0];

export function App() {
  const [matchId, setMatchId] = useState(() => new URLSearchParams(location.search).get("match") ?? "demo");
  const [matches, setMatches] = useState<MatchView[]>([]);
  const [tab, setTab] = useState<Tab>("feed");
  const [authOpen, setAuthOpen] = useState(false);
  const session = useSession();
  const state = useMatch(matchId);
  const cards = useMemo(() => buildGame(state.balls), [state.balls]);
  const seenChat = useRef(0);
  const lastChat = state.chat?.at(-1)?.id ?? 0;
  if (tab === "chat" || seenChat.current === 0) seenChat.current = lastChat;

  useEffect(() => {
    let timer: number | undefined, gone = false;
    // Tried again until it works: a server that is waking up can take a minute to answer.
    const load = () => { api<{ matches: MatchView[] }>("/matches").then((r) => { if (!gone) setMatches(r.matches); }, () => { if (!gone) timer = window.setTimeout(load, 5000); }); };
    load();
    return () => { gone = true; window.clearTimeout(timer); };
  }, []);

  const choose = (id: string) => {
    setMatchId(id);
    history.replaceState(null, "", id === "demo" ? "/" : `/?match=${encodeURIComponent(id)}`);
  };
  const login = () => setAuthOpen(true);
  const panel = (id: Tab) => ({ id: `panel-${id}`, className: `panel panel-${id}${tab === id ? " shown" : ""}` });

  return (
    <>
      <a className="skip" href="#main">Skip to the match</a>
      <header className="top">
        <h1>Krikbuzz <span>Live</span></h1>
        {matches.length > 1 && (
          <select aria-label="Match" value={matchId} onChange={(e) => choose(e.target.value)}>
            {matches.map((m) => <option key={m.id} value={m.id}>{m.teams.A.short} v {m.teams.B.short}{m.id === "demo" ? " (live)" : ""}</option>)}
          </select>
        )}
        <div className="top-actions">
          <WicketAlerts matchId={matchId} onNeedLogin={login} />
          {session
            ? <>
                <span className="me" title={`Logged in as ${session.user.name}`}>
                  <span className="sr">Logged in as {session.user.name}</span>
                  <b aria-hidden="true">{[...session.user.name][0]?.toUpperCase()}</b><span className="me-name" aria-hidden="true">{session.user.name}</span>
                </span>
                <button className="quiet logout" onClick={() => setSession(null)} aria-label="Log out" title="Log out">
                  <span>Log out</span>
                  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M10 4H5v16h5M15 8l4 4-4 4M19 12H9" /></svg>
                </button>
              </>
            : <button className="quiet" onClick={login}>Log in</button>}
        </div>
      </header>

      <ConnectionNote state={state} />

      {state.error && !state.match ? (
        <main id="main" className="problem">
          <h2>We couldn't open this match</h2>
          <p>{state.error}</p>
          <button className="primary" onClick={state.retry}>Try again</button>
          {matchId !== "demo" && <button className="plain" onClick={() => choose("demo")}>Open the live demo match</button>}
        </main>
      ) : (
        <main id="main">
          <Scoreboard state={state} cards={cards} />
          {session?.user.role === "admin" && state.match && <AdminBar match={state.match} />}
          <nav className="tabs" aria-label="Match sections">
            {TABS.map(([id, label]) => (
              <button key={id} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>
                {label}{id === "chat" && session && tab !== "chat" && lastChat > seenChat.current && <span className="dot"><span className="sr"> (new messages)</span></span>}
              </button>
            ))}
          </nav>
          <div className="panels">
            <section {...panel("feed")} aria-label="Ball by ball"><Feed state={state} /></section>
            <section {...panel("card")} aria-label="Scorecard"><Scorecard match={state.match} cards={cards} loading={!state.match} /></section>
            <section {...panel("predict")} aria-label="Predictions"><Predict state={state} matchId={matchId} onNeedLogin={login} /></section>
            <section {...panel("chat")} aria-label="Fan chat"><Chat state={state} matchId={matchId} visible={tab === "chat"} onNeedLogin={login} /></section>
            <section {...panel("ask")} aria-label="Ask the match"><Ask key={matchId} matchId={matchId} /></section>
          </div>
        </main>
      )}
      <AuthDialog open={authOpen} onClose={() => setAuthOpen(false)} />
    </>
  );
}

function ConnectionNote({ state }: { state: MatchState }) {
  // A refresh is live again in about a second, so only one that takes longer gets a note.
  const [slow, setSlow] = useState(false);
  const connecting = state.connection === "connecting";
  useEffect(() => {
    setSlow(false);
    if (!connecting) return;
    const timer = window.setTimeout(() => setSlow(true), 3000);
    return () => window.clearTimeout(timer);
  }, [connecting]);
  if (state.connection === "live" || (connecting && (!slow || !state.savedAt))) return null;
  const when = state.savedAt ? ` Showing the scorecard saved at ${new Date(state.savedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.` : "";
  return (
    <p className="note" role="status">
      {state.connection === "offline" ? "You're offline." : state.connection === "connecting" ? "Connecting." : "Connection lost. Reconnecting; you won't miss a ball."}{when}
    </p>
  );
}
