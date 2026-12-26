import { Fragment, memo, useMemo, useState } from "react";
import type { Ball } from "../../shared/types.ts";
import { describeBall } from "../../shared/scorecard.ts";
import type { MatchState } from "./useMatch.ts";
import { Chip } from "./Scoreboard.tsx";

const STEP = 40;

/** A plain line starts with "bowler to batter", which the row already shows above it. */
function lineOf(b: Ball) {
  const text = b.commentary ?? describeBall(b);
  const who = `${b.bowler} to ${b.batter}: `;
  return text.startsWith(who) ? text.charAt(who.length).toUpperCase() + text.slice(who.length + 1) : text;
}

const Row = memo(function Row({ b, short }: { b: Ball; short: string }) {
  return (
    <Fragment>
      {b.overComplete && (
        <li className="over-end">
          <span>{b.inningsComplete ? "End of innings" : `End of over ${b.over}`}</span>
          <span>{short} {b.score.runs}/{b.score.wickets}</span>
        </li>
      )}
      <li className={`ball ${b.wicket ? "is-wicket" : b.batRuns === 6 ? "is-six" : ""}`}>
        <span className="no">{b.over - 1}.{b.ball}</span>
        <Chip ball={b} />
        <p>
          <span className="who">{b.bowler} to {b.batter}{b.freeHit && <em>Free hit</em>}</span>
          {lineOf(b)}
          {(b.commentarySource === "ai" || b.commentarySource === "phrasebook") && (
            <small className="ai-tag" title={b.commentarySource === "ai" ? "Written by AI from this ball's data" : "Written by AI in advance, filled in with this ball's data"}>AI</small>
          )}
        </p>
      </li>
    </Fragment>
  );
});

export function Feed({ state }: { state: MatchState }) {
  const { balls, match, summaries } = state;
  const [count, setCount] = useState(STEP);
  const shown = useMemo(() => balls.slice(-count).reverse(), [balls, count]);
  const latest = summaries[0];

  return (
    <>
      <h2>Ball by ball</h2>
      {latest && match && (
        <article className="summary">
          <h3>{latest.innings === 1 ? "First" : "Second"} innings summary{latest.game !== match.game ? ", last game" : ""}{latest.source === "ai" && <small className="ai-tag" title="Written by AI. The figures come from the stored balls.">AI</small>}</h3>
          <p>{latest.headline}</p>
          <ul>{latest.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
        </article>
      )}
      {!match ? <FeedGhost /> : balls.length === 0 ? (
        <p className="empty">{match.status === "upcoming" ? "No balls yet. They will appear here the moment play starts." : "Waiting for the first ball."}</p>
      ) : (
        <>
          <ol className="feed">{shown.map((b) => <Row key={b.seq} b={b} short={match.teams[b.battingTeam].short} />)}</ol>
          {balls.length > count && <button className="more" onClick={() => setCount((c) => c + STEP)}>Show earlier balls</button>}
        </>
      )}
    </>
  );
}

const FeedGhost = () => <div aria-busy="true" aria-label="Loading balls">{Array.from({ length: 6 }, (_, i) => <div key={i} className="ghost row" />)}</div>;
