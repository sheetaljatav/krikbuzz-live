import test from "node:test";
import assert from "node:assert/strict";
import { bowl, checkPredictable, newGame, nextOver, oversStarted, type GameState } from "../server/engine.ts";
import { DEMO_TEAMS } from "../server/teams.ts";
import { buildInnings, buildGame, bucketOf, creaseAfter, nextOverAfter, oversText, pointsFor, rate } from "../shared/scorecard.ts";
import { playGame, seeded } from "./helpers.ts";

test("500 simulated games obey the laws the scoreboard depends on", () => {
  for (let seed = 1; seed <= 500; seed++) {
    const { balls, state } = playGame(seed);
    for (const innings of [1, 2] as const) {
      const list = balls.filter((b) => b.innings === innings);
      const card = buildInnings(list)!;
      let runs = 0, wickets = 0, legal = 0;
      list.forEach((b, i) => {
        runs += b.runs;
        if (b.wicket) wickets++;
        if (b.legal) legal++;
        assert.equal(b.score.runs, runs);
        assert.equal(b.score.wickets, wickets);
        assert.equal(b.score.overs, oversText(legal));
        assert.equal(b.score.runRate, rate(runs, legal));
        const next = list[i + 1];
        if (next) for (const id of creaseAfter(b)) assert.ok([next.batterId, next.nonStrikerId].includes(id), `seed ${seed}`);
        if (next && !b.wicket) assert.equal(next.batterId, creaseAfter(b)[0], `strike, seed ${seed} ball ${b.seq}`);
        if (b.freeHit && b.wicket) assert.equal(b.wicket.kind, "run out");
      });
      assert.ok(wickets <= 10 && legal <= 120);
      assert.deepEqual(card.score, list.at(-1)!.score);
      assert.equal(card.batting.reduce((n, p) => n + p.runs, 0) + card.extras.total, runs);
      assert.equal(card.overs.reduce((n, o) => n + o.runs, 0), runs);
      assert.equal(card.bowling.reduce((n, p) => n + p.legalBalls, 0), legal);
      assert.equal(card.bowling.reduce((n, p) => n + p.runs, 0), runs - card.extras.byes - card.extras.legbyes);
      for (const p of card.bowling) assert.ok(p.legalBalls <= 24, "a bowler gets four overs at most");
      card.overs.forEach((o, i) => {
        if (i) assert.notEqual(o.balls[0]!.bowlerId, card.overs[i - 1]!.balls[0]!.bowlerId, "no consecutive overs");
      });
    }
    const [a, b] = buildGame(balls);
    if (b!.score.runs > a!.score.runs) assert.match(state.result!, /won by \d+ wickets?$/);
    else if (b!.score.runs === a!.score.runs) assert.equal(state.result, "Match tied");
    else assert.match(state.result!, new RegExp(`won by ${a!.score.runs - b!.score.runs} runs?$`));
  }
});

test("wides and no-balls add runs but are not legal balls", () => {
  const wide = bowl(newGame(DEMO_TEAMS, 1, 20), DEMO_TEAMS, seeded(1), "wide");
  assert.equal(wide.ball.score.overs, "0.0");
  assert.equal(wide.ball.score.runs, 1);
  const nb = bowl(wide.state, DEMO_TEAMS, seeded(2), "noball");
  assert.equal(nb.ball.score.overs, "0.0");
  assert.equal(nb.state.current.freeHit, true);
  const w = bowl(nb.state, DEMO_TEAMS, seeded(3), "wicket");
  assert.equal(w.ball.freeHit, true);
  assert.equal(w.ball.wicket!.kind, "run out");
});

test("an over has six legal balls, then the strike and the bowler change", () => {
  let s = newGame(DEMO_TEAMS, 1, 20);
  let bowler = "";
  for (let i = 0; i < 6; i++) {
    const r = bowl(s, DEMO_TEAMS, seeded(i), "dot");
    s = r.state;
    bowler = r.ball.bowlerId;
    assert.equal(r.ball.overComplete, i === 5);
  }
  const next = bowl(s, DEMO_TEAMS, seeded(9), "dot");
  assert.equal(next.ball.over, 2);
  assert.equal(next.ball.ball, 1);
  assert.equal(next.ball.batterId, "A2");
  assert.notEqual(next.ball.bowlerId, bowler);
});

test("buckets and points follow the brief", () => {
  assert.deepEqual([0, 5, 6, 10, 11, 36].map(bucketOf), ["0-5", "0-5", "6-10", "6-10", "11+", "11+"]);
  assert.equal(pointsFor("6-10", 8), 10);
  assert.equal(pointsFor("0-5", 8), 3);
  assert.equal(pointsFor("11+", 8), 3);
  assert.equal(pointsFor("0-5", 14), 0);
});

test("an over locks at its first ball, even when that ball is a wide", () => {
  let s: GameState = newGame(DEMO_TEAMS, 1, 2);
  assert.equal(checkPredictable(s, true, 1, 1).ok, true);
  s = bowl(s, DEMO_TEAMS, seeded(1), "wide").state;
  assert.equal(oversStarted(s), 1);
  assert.equal(checkPredictable(s, true, 1, 1).ok, false);
  assert.deepEqual(nextOver(s, true), { game: 1, innings: 1, over: 2 });
  assert.equal(checkPredictable(s, true, 1, 3).ok, false);
  for (let i = 0; i < 7; i++) s = bowl(s, DEMO_TEAMS, seeded(i), "single").state;
  assert.deepEqual(nextOver(s, true), { game: 1, innings: 2, over: 1 });
});

test("after a looping game ends, the next ball starts the next game", () => {
  const { state } = playGame(7, 2);
  assert.deepEqual(nextOver(state, true), { game: 2, innings: 1, over: 1 });
  assert.equal(nextOver(state, false), null);
  const r = bowl(state, DEMO_TEAMS, seeded(1));
  assert.equal(r.ball.game, 2);
  assert.equal(r.ball.innings, 1);
  assert.equal(r.ball.battingTeam, "B");
});

test("the browser works out the same next over as the server", () => {
  for (let seed = 1; seed <= 30; seed++) {
    const rng = seeded(seed);
    let state = newGame(DEMO_TEAMS, 1, 5);
    do {
      const r = bowl(state, DEMO_TEAMS, rng);
      state = r.state;
      assert.deepEqual(nextOverAfter({ ...r.ball, matchId: "t", seq: 1, ts: "" }, 5, true), nextOver(state, true));
    } while (state.status !== "finished");
  }
});
