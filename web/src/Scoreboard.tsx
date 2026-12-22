import { useEffect, useRef, useState } from "react";
import type { Ball } from "../../shared/types.ts";
import { describeBall, type InningsCard } from "../../shared/scorecard.ts";
import type { MatchState } from "./useMatch.ts";

export function chipOf(b: Ball): { text: string; kind: string; label: string } {
  if (b.wicket) return { text: "W", kind: "wicket", label: "wicket" };
  if (b.extraType === "wide") return { text: b.runs > 1 ? `${b.runs}wd` : "wd", kind: "extra", label: `wide, ${b.runs}` };
  if (b.extraType === "noball") return { text: b.runs > 1 ? `${b.runs}nb` : "nb", kind: "extra", label: `no-ball, ${b.runs}` };
  if (b.extraType) return { text: `${b.runs}${b.extraType === "bye" ? "b" : "lb"}`, kind: "extra", label: `${b.runs} ${b.extraType === "bye" ? "byes" : "leg byes"}` };
  if (b.batRuns === 6) return { text: "6", kind: "six", label: "six" };
  if (b.batRuns === 4) return { text: "4", kind: "four", label: "four" };
  return { text: b.runs === 0 ? "•" : String(b.runs), kind: "run", label: b.runs === 0 ? "dot ball" : `${b.runs}` };
}
export const Chip = ({ ball }: { ball: Ball }) => {
  const c = chipOf(ball);
  return <span className={`chip ${c.kind}`}><span aria-hidden="true">{c.text}</span><span className="sr">{c.label}</span></span>;
};

export function Scoreboard({ state, cards }: { state: MatchState; cards: [InningsCard | null, InningsCard | null] }) {
  const { match, balls } = state;
  const last = balls.at(-1);
  const announce = useAnnouncement(last);
  if (!match) {
    return <section className="board loading" aria-busy="true" aria-label="Loading the score"><div className="ghost wide" /><div className="ghost big" /><div className="ghost" /></section>;
  }
  const card = cards[1] ?? cards[0];
  const score = card?.score ?? match.score;
  const batting = match.teams[card?.battingTeam ?? match.battingTeam];
  const first = cards[1] ? cards[0] : null;
  const over = card?.overs.at(-1);
  const crease = (card?.atCrease ?? []).map((id) => card!.batting.find((l) => l.id === id)!);
  const bowler = last && card?.bowling.find((l) => l.id === last.bowlerId);
  const left = match.maxOvers * 6 - score.legalBalls;
  const need = score.target === null ? 0 : score.target - score.runs;

  const line =
    last?.result ? last.result :
    // Before the balls arrive, go by what the server says about the match.
    !last && match.status === "finished" ? match.result ?? "This match has finished." :
    !last && match.status === "innings_break" ? `Innings break. Target ${score.runs + 1}.` :
    match.status === "upcoming" && !last ? "This match hasn't started yet." :
    last?.inningsComplete ? `Innings break. Target ${score.runs + 1}.` :
    score.target !== null ? `Need ${need} from ${left} ball${left === 1 ? "" : "s"} (${((need * 6) / left).toFixed(2)} an over)` :
    `First innings, ${match.maxOvers} overs a side`;

  return (
    <section className={`board ${last?.wicket ? "just-wicket" : ""}`} aria-label="Scoreboard">
      <div className="board-head">
        <span>{batting.name}</span>
        {state.viewers > 0 && state.connection === "live" && <span className="watching"><i aria-hidden="true" />{state.viewers.toLocaleString("en-IN")} watching</span>}
      </div>
      <div className="board-main">
        <p className="total">
          <span className="sr">{score.runs} for {score.wickets}</span>
          <span aria-hidden="true" className="tiles">{String(score.runs).split("").map((d, i) => <b key={`${i}-${d}`}>{d}</b>)}</span>
          <span aria-hidden="true" className="slash">/</span>
          <span aria-hidden="true" className="tiles"><b key={score.wickets}>{score.wickets}</b></span>
        </p>
        <dl>
          <div><dt>Overs</dt><dd>{score.overs}</dd></div>
          <div><dt>Run rate</dt><dd>{score.runRate.toFixed(2)}</dd></div>
          {score.target !== null && <div><dt>Target</dt><dd>{score.target}</dd></div>}
        </dl>
      </div>
      <p className="situation">{line}</p>
      {first && <p className="first-innings">{match.teams[first.battingTeam].name} made {first.score.runs}/{first.score.wickets} in {first.score.overs} overs</p>}

      {card && !card.complete && (
        <div className="middle">
          <ul aria-label="Batting">
            {crease.map((l, i) => <li key={l.id}><span>{l.name}{i === 0 && <abbr title="on strike">*</abbr>}</span><b>{l.runs}</b><small>{l.balls}</small></li>)}
            {crease.length === 1 && <li className="waiting"><span>New batter coming in</span></li>}
          </ul>
          {bowler && <ul aria-label="Bowling"><li><span>{bowler.name}</span><b>{bowler.wickets}/{bowler.runs}</b><small>{bowler.overs}</small></li></ul>}
        </div>
      )}
      {over && (
        <div className="this-over">
          <span>Over {over.over}</span>
          <ol>{over.balls.map((b) => <li key={b.seq}><Chip ball={b} /></li>)}</ol>
          <span className="over-runs">{over.runs} run{over.runs === 1 ? "" : "s"}</span>
        </div>
      )}
      <p className="sr" aria-live="polite">{announce}</p>
    </section>
  );
}

/** Reads out what matters (wickets, boundaries, the end of an over), not every ball. */
function useAnnouncement(last: Ball | undefined) {
  const [text, setText] = useState("");
  const start = useRef(true);
  useEffect(() => {
    if (!last) return;
    if (start.current) { start.current = false; return; }
    const score = `${last.score.runs} for ${last.score.wickets}`;
    if (last.wicket || last.batRuns >= 4) setText(`${describeBall(last)} ${score}.`);
    else if (last.overComplete) setText(`End of over ${last.over}. ${score}.`);
  }, [last?.seq]);
  return text;
}
