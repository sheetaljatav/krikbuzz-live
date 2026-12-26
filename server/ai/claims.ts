/** Checks shared by commentary, summaries and Ask: claims the data cannot support, and names from outside the match. */

/** Words that count or order events, judge a duck, or say which over it is. The model is never told any of that. */
const CLAIMS = new RegExp([
  "first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\\d+(?:st|nd|rd|th)",
  "again|another|once more|one more|yet more|in a row|on the trot|on the bounce|back[- ]to[- ]back|consecutive|successive|streak",
  "straight (?:win|victory|defeat|loss|match|game|wicket)s?",
  "(?:golden |silver |diamond )?duck",
  "(?:the|this|that|an|his|her|final|last|opening|penultimate|previous|next|new|death|middle|powerplay) overs?(?! the\\b)|overs",
  "(?:final|last|opening|penultimate) (?:ball|delivery)|power ?play|at the death",
].map((p) => `\\b(?:${p})\\b`).join("|"), "i");

/** Returns the words that make an unsupported claim, or null. "Third man" is a fielding position. */
export const unsupportedClaim = (text: string) => text.replace(/\bthird[- ]man\b/gi, "a fielder").match(CLAIMS)?.[0] ?? null;

/** A duck in other words. On a ball without a wicket "without scoring" only means a dot ball. */
export const OUT_FOR_NONE = /\b(without (scoring|troubling)|scoreless|for (nought|nothing|zero))\b/i;

/** Real cricketers, teams and tournaments, in case one is written in small letters. Names that are also common words are left out. */
const OUTSIDERS = new Set(`virat kohli rohit sharma dhoni sachin tendulkar bumrah jasprit hardik pandya jadeja ashwin rahul pant rishabh shubman siraj shami sehwag ganguly dravid
  yuvraj raina gambhir kumble zaheer laxman gavaskar kapil jaiswal samson shreyas kuldeep chahal suryakumar mandhana harmanpreet mithali babar azam afridi shaheen rizwan
  akhtar wasim akram inzamam williamson warner cummins starc maxwell ponting mcgrath warne gilchrist labuschagne stokes buttler bairstow archer anderson broad flintoff
  pietersen devilliers villiers rabada klaasen amla steyn kallis gayle lara pollard narine bravo malinga sangakkara jayawardene muralitharan hasaranga shakib rashid boult
  bradman sobers richards botham imran waqar
  ipl csk rcb kkr srh worldcup india pakistan australia england zealand bangladesh afghanistan
  विराट कोहली रोहित शर्मा धोनी सचिन तेंदुलकर बुमराह हार्दिक जडेजा गिल सहवाग भारत पाकिस्तान आईपीएल`.split(/\s+/));

const opensSentence = (text: string, at: number) => /(^|[.!?:–—-]["'“‘ ]*\s*)$/.test(text.slice(0, at));
const wordsOf = (text: string) => text.matchAll(/[\p{L}\p{M}]+/gu);

/**
 * The first word that is neither in `allowed` nor in `vocabulary` (both lower case), or null. That stops names the server has
 * never heard of as well as unfamiliar claims. Capitals are only expected at the start of a sentence.
 */
export function strangeWord(text: string, allowed: Set<string>, vocabulary: Set<string>, shouts: RegExp = /$^/): string | null {
  for (const m of wordsOf(text)) {
    const w = m[0].toLowerCase();
    if (allowed.has(w) || shouts.test(m[0])) continue;
    if (!vocabulary.has(w)) return m[0];
    if (w !== m[0] && w.length > 1 && !opensSentence(text, m.index)) return m[0];
  }
  return null;
}

/** Words next to which a question names somebody: "did steve score", "steve ne kitne run", "steve runs". */
const BEFORE_NAME = new Set("did has have had is was were are does by for of about against from can will player batsman batter bowler".split(" "));
const AFTER_NAME = new Set("ne ka ke ki ko run runs score scored scores wicket wickets six sixes four fours strike economy figures hit made took bowled ने का के की को".split(" "));

/**
 * Someone from outside the match in a fan's question. `belongs` says which words are the match's own, exactly;
 * `ordinary` also forgives small typing mistakes, which must not turn "Virat" into "vikat".
 * Three signs: a well-known cricketer or team, a capital in the middle of a sentence (unless the fan capitalises everything),
 * and an unknown word where a name would stand. `loose` leaves out the last sign for Devanagari, where a squad's names are spelt differently.
 */
export function outsiderIn(question: string, belongs: (word: string) => boolean, ordinary: (word: string) => boolean, loose = false): string | null {
  const all = [...wordsOf(question)].filter((m) => m[0].length > 1);
  const strange = all.map((m) => !belongs(m[0].toLowerCase()) && !ordinary(m[0].toLowerCase()));
  const listed = all.filter((m) => OUTSIDERS.has(m[0].toLowerCase()) && !belongs(m[0].toLowerCase()));
  if (listed.length) return listed.map((m) => m[0]).join(" ");
  const shouty = all.filter((m) => /^\p{Lu}/u.test(m[0])).length > all.length * 0.6;
  for (let i = 0; i < all.length; i++) {
    if (!strange[i]) continue;
    const word = all[i]![0];
    if (!shouty && /^\p{Lu}\p{Ll}+$/u.test(word) && !opensSentence(question, all[i]!.index)) return word;
    if (loose && !/^[a-z]+$/i.test(word)) continue;
    let end = i; // a first name and a surname
    while (strange[end + 1]) end++;
    const near = (m: RegExpExecArray | undefined, set: Set<string>) => m !== undefined && set.has(m[0].toLowerCase());
    if (near(all[i - 1], BEFORE_NAME) || near(all[end + 1], AFTER_NAME)) return all.slice(i, end + 1).map((m) => m[0]).join(" ");
    i = end;
  }
  return null;
}
