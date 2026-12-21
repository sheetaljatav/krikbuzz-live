import type { MatchView } from "../../shared/types.ts";
import type { InningsCard } from "../../shared/scorecard.ts";

export function Scorecard({ match, cards, loading }: { match: MatchView | null; cards: [InningsCard | null, InningsCard | null]; loading: boolean }) {
  if (loading || !match) return <><h2>Scorecard</h2><div aria-busy="true" aria-label="Loading the scorecard"><div className="ghost row" /><div className="ghost row" /><div className="ghost row" /></div></>;
  const list = cards.filter((c): c is InningsCard => c !== null).reverse();
  return (
    <>
      <h2>Scorecard</h2>
      {list.length === 0 && <p className="empty">The scorecard fills in once play starts.</p>}
      {list.map((c, i) => <Innings key={c.innings} card={c} match={match} open={i === 0} />)}
    </>
  );
}

function Innings({ card: c, match, open }: { card: InningsCard; match: MatchView; open: boolean }) {
  const team = match.teams[c.battingTeam];
  const seen = new Set(c.batting.map((l) => l.id));
  const waiting = team.players.filter((p) => !seen.has(p.id));
  return (
    <details open={open} className="innings">
      <summary><span>{team.name}</span><b>{c.score.runs}/{c.score.wickets}</b><small>{c.score.overs} overs</small></summary>
      <div className="scroll" tabIndex={0} role="region" aria-label={`${team.name} batting`}>
        <table>
          <thead><tr><th scope="col">Batter</th><th scope="col"><abbr title="Runs">R</abbr></th><th scope="col"><abbr title="Balls">B</abbr></th><th scope="col"><abbr title="Fours">4s</abbr></th><th scope="col"><abbr title="Sixes">6s</abbr></th><th scope="col"><abbr title="Strike rate">SR</abbr></th></tr></thead>
          <tbody>
            {c.batting.map((l) => (
              <tr key={l.id}><th scope="row">{l.name}<small>{l.out ?? "not out"}</small></th><td><b>{l.runs}</b></td><td>{l.balls}</td><td>{l.fours}</td><td>{l.sixes}</td><td>{l.strikeRate.toFixed(1)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="extras">Extras {c.extras.total} <span>(wides {c.extras.wides}, no-balls {c.extras.noballs}, byes {c.extras.byes}, leg byes {c.extras.legbyes})</span></p>
      {waiting.length > 0 && <p className="extras">{c.complete ? "Did not bat" : "Still to bat"} <span>{waiting.map((p) => p.name).join(", ")}</span></p>}
      <div className="scroll" tabIndex={0} role="region" aria-label={`Bowling to ${team.name}`}>
        <table>
          <thead><tr><th scope="col">Bowler</th><th scope="col"><abbr title="Overs">O</abbr></th><th scope="col"><abbr title="Maidens">M</abbr></th><th scope="col"><abbr title="Runs">R</abbr></th><th scope="col"><abbr title="Wickets">W</abbr></th><th scope="col"><abbr title="Economy">Econ</abbr></th></tr></thead>
          <tbody>
            {c.bowling.map((l) => <tr key={l.id}><th scope="row">{l.name}</th><td>{l.overs}</td><td>{l.maidens}</td><td>{l.runs}</td><td><b>{l.wickets}</b></td><td>{l.economy.toFixed(2)}</td></tr>)}
          </tbody>
        </table>
      </div>
      {c.fallOfWickets.length > 0 && <p className="extras">Fall of wickets <span>{c.fallOfWickets.map((f) => `${f.runs}/${f.wicket} (${f.player}, ${f.overs})`).join("; ")}</span></p>}
    </details>
  );
}
