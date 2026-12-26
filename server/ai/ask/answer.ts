/** Writing the answer: every figure is computed here from the stored balls. */
import type { Ball, MatchView, TeamKey } from "../../../shared/types.ts";
import { buildGame, creaseAfter, describeBall, oversText, type BattingLine, type BowlingLine, type InningsCard } from "../../../shared/scorecard.ts";
import { type Side, type Query, n, list, BOWLING } from "./query.ts";

export function answerFromData(q: Query, match: MatchView, balls: Ball[]): string {
  const { teams } = match;
  if (q.intent === "teams") {
    const squad = (k: TeamKey) => `${teams[k].name}: ${teams[k].players.map((p) => p.name).join(", ")}.`;
    return q.team ? squad(q.team) : `This is ${teams.A.name} against ${teams.B.name}. ${squad("A")} ${squad("B")}`;
  }
  if (balls.length === 0) return "This match hasn't started, so there is nothing to report yet.";

  if (q.player && q.intent !== "player") {
    return `${answerFromData({ intent: "player", player: q.player }, match, balls)} ${answerFromData({ ...q, player: null }, match, balls)}`;
  }

  const [first, second] = buildGame(balls);
  const cards = [first, second].filter((c): c is InningsCard => c !== null);
  const current = cards.at(-1)!;
  const last = balls.at(-1)!;
  const teamOf = (c: InningsCard) => teams[c.battingTeam].name;
  const bowlersOf = (c: InningsCard) => teams[c.battingTeam === "A" ? "B" : "A"].name;
  const ownerOf = (c: InningsCard) => teamOf(c).replace(/(s?)$/, (s) => (s ? "s'" : "'s"));
  const scoreOf = (c: InningsCard) => `${c.score.runs}/${c.score.wickets} in ${c.score.overs} overs`;

  // Which innings the question is about. A named team's figures come from the innings in which it was on the side meant.
  const chosen = q.innings ? cards.filter((c) => c.innings === q.innings) : cards;
  if (chosen.length === 0) return `Innings ${q.innings} hasn't started yet.`;
  const usual: Side = BOWLING.has(q.intent) ? "bowling" : "batting";
  const sideMeant = q.side ?? usual;
  const batted = q.team ? chosen.filter((c) => (c.battingTeam === q.team) === (sideMeant === "batting")) : chosen;
  const one = batted.at(-1);
  const inInnings = q.innings ? ` in the ${q.innings === 1 ? "first" : "second"} innings` : "";
  const scope = `${q.team ? ` ${sideMeant === usual ? "for" : "against"} ${teams[q.team].name}` : ""}${inInnings}`;
  /** The named team was not on that side: not in the innings asked about, or not so far. */
  const notBatted = () => {
    const [now, done, doing] = sideMeant === "batting" ? ["bat", "batted", "batting"] : ["bowl", "bowled", "bowling"];
    const name = teams[q.team!].name;
    if (!q.innings) return `${name} haven't ${done} yet.`;
    return chosen[0]!.complete ? `${name} didn't ${now}${inInnings}.` : `${name} aren't ${doing}${inInnings}.`;
  };
  const battingLines = batted.flatMap((c) => c.batting);
  const bowlingLines = batted.flatMap((c) => c.bowling);

  const leaders = <T>(lines: T[], key: (l: T) => number) => {
    const max = Math.max(...lines.map(key));
    return { max, lines: lines.filter((l) => key(l) === max) };
  };
  const rate = (l: BattingLine) => (l.balls ? `, a strike rate of ${l.strikeRate.toFixed(1)}` : "");
  const batText = (l: BattingLine) => `${l.name} with ${n(l.runs, "run")} off ${n(l.balls, "ball")}`;
  const bowlText = (l: BowlingLine) => `${l.name} with ${l.wickets}/${l.runs} in ${l.overs} overs`;

  switch (q.intent) {
    case "score": {
      if (!one) return notBatted();
      if (q.team || q.innings) return `${teamOf(one)} ${one.complete ? "finished on" : "are"} ${scoreOf(one)}${inInnings}.`;
      if (last.result) return `The match is over. ${last.result}. ${cards.map((c) => `${teamOf(c)} made ${scoreOf(c)}`).join("; ")}.`;
      const chase = second ? ` They are chasing ${second.score.target}.` : "";
      return `${teamOf(current)} ${current.complete ? "finished on" : "are"} ${scoreOf(current)}, a run rate of ${current.score.runRate.toFixed(2)}.${chase}`;
    }
    case "wickets_taken":
      if (!one) return notBatted();
      return batted.map((c) => `${bowlersOf(c)} ${c.complete ? "took" : "have taken"} ${n(c.score.wickets, "wicket")}: ${teamOf(c)} ${c.complete ? "finished on" : "are"} ${scoreOf(c)}`).join(". ") + ".";
    case "runs_conceded":
      if (!one) return notBatted();
      return batted.map((c) => `${bowlersOf(c)} ${c.complete ? "conceded" : "have conceded"} ${n(c.score.runs, "run")}: ${teamOf(c)} ${c.complete ? "finished on" : "are"} ${scoreOf(c)}`).join(". ") + ".";
    case "run_rate":
      if (!one) return notBatted();
      return `${ownerOf(one)} run rate is ${one.score.runRate.toFixed(2)} (${scoreOf(one)}).`;
    case "target": {
      if (!first!.complete) return "There is no target yet: the first innings is still being played.";
      const target = first!.score.runs + 1;
      if (last.result) return `The target was ${target}. ${last.result}.`;
      const runs = target - (second?.score.runs ?? 0);
      const left = match.maxOvers * 6 - (second?.score.legalBalls ?? 0);
      const chasing = teams[first!.battingTeam === "A" ? "B" : "A"].name;
      return `The target is ${target}. ${chasing} need ${n(runs, "run")} from ${n(left, "ball")}, a required rate of ${(Math.round((runs * 600) / left) / 100).toFixed(2)}.`;
    }
    case "top_scorer": {
      if (!battingLines.length) return notBatted();
      const top = leaders(battingLines, (l) => l.runs);
      if (top.max === 0) return `Nobody has scored a run off the bat yet${scope}.`;
      return `The top scorer${scope} is ${top.lines.length > 1 ? "shared: " : ""}${list(top.lines.map(batText))}${top.lines.length === 1 ? rate(top.lines[0]!) : ""}.`;
    }
    case "most_sixes": case "most_fours": {
      if (!battingLines.length) return notBatted();
      const six = q.intent === "most_sixes";
      const top = leaders(battingLines, (l) => (six ? l.sixes : l.fours));
      const unit = six ? n(top.max, "six", "sixes") : n(top.max, "four");
      return top.max === 0 ? `Nobody has hit a ${six ? "six" : "four"} yet${scope}.` : `${list(top.lines.map((l) => l.name))} ${top.lines.length > 1 ? "have hit" : "has hit"} the most${scope}: ${unit}${top.lines.length > 1 ? " each" : ""}.`;
    }
    case "top_wicket_taker": {
      if (!bowlingLines.length) return notBatted();
      const top = leaders(bowlingLines, (l) => l.wickets);
      if (top.max === 0) return `No bowler has taken a wicket yet${scope}.`;
      return `The leading wicket-taker${top.lines.length > 1 ? "s" : ""}${scope} ${top.lines.length > 1 ? "are" : "is"} ${list(top.lines.map(bowlText))}.`;
    }
    case "best_economy": case "worst_economy": {
      if (!bowlingLines.length) return notBatted();
      const lines = bowlingLines.filter((l) => l.legalBalls >= 6);
      if (!lines.length) return `No bowler has finished an over yet${scope}.`;
      const best = q.intent === "best_economy";
      const pick = (best ? Math.min : Math.max)(...lines.map((l) => l.economy));
      return `${best ? "Best" : "Worst"} economy${scope}: ${list(lines.filter((l) => l.economy === pick).map((l) => `${l.name} at ${l.economy.toFixed(2)} an over (${l.wickets}/${l.runs} in ${l.overs})`))}.${best ? "" : ` Most runs conceded${scope}: ${list(leaders(bowlingLines, (l) => l.runs).lines.map(bowlText))}.`}`;
    }
    case "boundaries": {
      if (!one) return notBatted();
      return batted.map((c) => `${teamOf(c)} have hit ${n(c.fours, "four")} and ${n(c.sixes, "six", "sixes")}`).join("; ") + ".";
    }
    case "player": {
      const bat = cards.flatMap((c) => c.batting).find((l) => l.name === q.player);
      const bowl = cards.flatMap((c) => c.bowling).find((l) => l.name === q.player);
      const parts: string[] = [];
      if (bat) parts.push(`${bat.name} ${bat.out ? "made" : "has"} ${n(bat.runs, "run")} off ${n(bat.balls, "ball")} (${n(bat.fours, "four")}, ${n(bat.sixes, "six", "sixes")})${rate(bat)}, ${bat.out ? `out: ${bat.out}` : "not out"}`);
      if (bowl) parts.push(`${bowl.name} has taken ${n(bowl.wickets, "wicket")} for ${n(bowl.runs, "run")} in ${bowl.overs} overs`);
      return parts.length ? `${parts.join(". ")}.` : `${q.player} hasn't batted or bowled yet in this match.`;
    }
    case "at_crease": {
      if (current.complete) return last.result ? "Nobody: the match is over." : "Nobody right now: it is the innings break.";
      const lines = creaseAfter(last).map((id) => current.batting.find((l) => l.id === id)!);
      return `${q.team && q.team !== current.battingTeam ? `${teams[q.team].name} aren't batting right now. ` : ""}${list(lines.map((l) => `${l.name} (${l.runs} off ${l.balls})`))} ${lines.length > 1 ? "are" : "is"} batting for ${teamOf(current)}${last.wicket ? "; a new batter is coming in" : `, with ${lines[0]!.name} on strike`}.`;
    }
    case "current_bowler": {
      if (current.complete) return last.result ? "Nobody: the match is over." : "Nobody right now: it is the innings break.";
      const l = current.bowling.find((x) => x.id === last.bowlerId)!;
      return `${q.team && q.team === current.battingTeam ? `${teams[q.team].name} aren't bowling right now. ` : ""}${last.overComplete ? "The last over was bowled by" : "The bowler is"} ${l.name}: ${l.wickets}/${l.runs} in ${l.overs} overs.`;
    }
    case "last_ball": return `Ball ${last.over - 1}.${last.ball}: ${describeBall(last)} ${teamOf(current)} are ${last.score.runs}/${last.score.wickets}.`;
    case "last_over": case "over": {
      let c: InningsCard | undefined = one;
      if (q.intent === "over" && !q.team && !q.innings) c = current;
      if (!c) return notBatted();
      const o = q.intent === "over" ? c.overs.find((x) => x.over === q.over) : c.overs.at(-1);
      if (!o) return `Over ${q.over} hasn't been bowled in ${ownerOf(c)} innings.`;
      return `Over ${o.over} of ${ownerOf(c)} innings, bowled by ${o.bowler}, ${o.complete ? "went for" : "has gone for"} ${n(o.runs, "run")}${o.wickets ? ` with ${n(o.wickets, "wicket")}` : ""}${o.complete ? "" : " so far"}.`;
    }
    case "best_over": {
      if (!one) return notBatted();
      const top = leaders(batted.flatMap((c) => c.overs.map((o) => ({ o, c }))), (x) => x.o.runs);
      return `The most expensive over${q.team ? inInnings : scope} went for ${n(top.max, "run")}: ${list(top.lines.map(({ o, c }) => `over ${o.over} of ${ownerOf(c)} innings, bowled by ${o.bowler}`))}.`;
    }
    case "last_wicket": {
      if (!one) return notBatted();
      const b = balls.findLast((x) => x.wicket && batted.some((c) => c.innings === x.innings));
      if (!b && q.team && sideMeant === "bowling") return `${teams[q.team].name} haven't taken a wicket${inInnings || " yet"}.`;
      if (!b) return `No wicket has fallen yet${scope}.`;
      const line = cards.find((c) => c.innings === b.innings)!.batting.find((l) => l.id === b.wicket!.playerOutId)!;
      return `The last wicket was ${line.name}, ${line.out}, for ${line.runs} off ${line.balls}. ${teams[b.battingTeam].name} were ${b.score.runs}/${b.score.wickets} after ${b.score.overs} overs.`;
    }
    case "wickets": {
      const c = one;
      if (!c) return notBatted();
      if (!c.fallOfWickets.length) return `${teamOf(c)} haven't lost a wicket.`;
      return `${teamOf(c)} have lost ${n(c.score.wickets, "wicket")}: ${c.fallOfWickets.map((f) => `${f.player} at ${f.runs}/${f.wicket} (${f.overs})`).join(", ")}.`;
    }
    case "partnership":
      if (current.complete) return "There is no partnership right now: the innings is over.";
      return `The current partnership is ${n(current.partnership.runs, "run")} off ${n(current.partnership.balls, "ball")}.`;
    case "extras": {
      if (!one) return notBatted();
      const e = one.extras;
      return `${teamOf(one)} have received ${n(e.total, "extra")}: ${n(e.wides, "run")} from wides, ${e.noballs} from no-balls, ${e.byes} from byes and ${e.legbyes} from leg byes.`;
    }
    case "dots":
      if (!one) return notBatted();
      return `There have been ${n(one.dots, "dot ball")} in ${ownerOf(one)} innings (${oversText(one.score.legalBalls)} overs).`;
    case "result":
      if (q.innings && one) return `Only the match has a winner, not an innings. ${teamOf(one)} ${one.complete ? "finished on" : "are"} ${scoreOf(one)}${inInnings}.${last.result ? ` ${last.result}.` : ""}`;
      return last.result ? `${last.result}.` : `The match is still going on, so there is no result yet. ${teamOf(current)} ${current.complete ? "finished on" : "are"} ${scoreOf(current)}.`;
  }
}
