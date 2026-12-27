# Architecture

```
 browser (React, PWA) ── HTTP ──► Express API ──┐
        │                                       ├──► Postgres (users, matches, balls, predictions, chat, summaries)
        └──── WebSocket ──► Hub ◄── Simulator ──┘
                             ▲          │
                             │          └─ after the ball is sent: commentary, scoring news, push, summary ──► LLM
                             └── Redis pub/sub ──► Hub on the other instance
```

| Part | File |
|---|---|
| Rules of the match, pure functions | `server/engine.ts` |
| Statistics rebuilt from balls, used by browser and server | `shared/scorecard.ts` |
| Transactions: bowl a ball | `server/matches.ts` |
| Predictions, scoring and leaderboard | `server/predictions.ts` |
| Innings summaries and chat | `server/summaries.ts`, `server/chat.ts` |
| HTTP API, one router per area | `server/routes/` |
| Ask: choose the query, then write the answer | `server/ai/ask/` |
| Browser connection and reconnect | `web/src/connection.ts` |
| Simulator clock and follow-up work | `server/simulator.ts` |
| WebSocket fan-out and replay | `server/hub.ts` |
| Redis pub/sub | `server/bus.ts` |
| Commentary, Ask, moderation, summaries | `server/ai/` |

## One ball, from bowled to seen

1. One transaction locks the match row, stores the ball as `last_seq + 1`, moves the match on and, if the over ended, scores its predictions. The primary key `(match_id, seq)` makes a duplicate impossible.
2. The ball goes to every connected fan.
3. Only then do commentary, push alerts and summaries start. None of them can hold up a ball.

Every instance runs the simulator clock. The first to lock the row bowls; the others see that `next_ball_at` has moved and wait. There is no leader to elect, and if one instance dies the other carries on.

## How does a reconnecting fan get missed balls?

The browser remembers the `seq` of the last ball it received and reconnects with `since=<seq>`.

On the server each connection has a **cursor**, the last `seq` sent to it. A ball is sent only when it is `cursor + 1`. A new connection starts in replay mode: it is given the balls after its cursor, from memory when they are recent and from Postgres when not. When the cursor reaches the newest ball, the connection turns live in the same tick, so no ball can slip in between. Live balls that arrive during the replay are not sent separately; the replay reaches them in order.

The same rule covers other failures:

- **An instance misses a Redis message.** The next ball does not follow the newest one it has, so it reads the gap from Postgres first.
- **Redis is down.** Instances check Postgres every 500 ms until it returns.
- **A phone is too slow.** Replay waits for it to drain. A live connection more than 1 MB behind is closed, and it reconnects with its `seq`.
- **The connection dies silently.** The browser reconnects after 15 s without a message, with random back-off so a restart does not bring everyone back at once.

## How is the AI stopped from inventing stats?

By not letting it write any. Each feature has a check in code; the prompt is not the safeguard.

- **Ask the match.** The model only picks a query from a fixed list, such as `top_scorer`. The query also says whether a named team was batting or bowling, so "wickets Chennai took" is not answered with the wickets it lost. The server runs it on the stored balls and writes the sentence. Eleven common questions, such as "Who is the top scorer?", are known word for word and skip the model, so they work even when it is down. Any other wording goes to the model; nothing is guessed from single words. A name that is not in this match, or a number that cannot be an over, leads to a refusal. The model is asked to list the names, and the question itself is checked too, in case it forgets one: for well-known cricketers, for capitals, and for an unknown word where a name would stand, as in "did steve score". If the model cannot be reached, the fan is told to try again, not that the data has no answer.
- **Commentary.** The model gets the facts of one ball and never the score. A line is thrown away if it contains a digit, a milestone, a wicket that did not fall or the wrong runs. So is one that counts or orders events ("his third", "again", "in a row"), says "duck", or says which over it is. Every other word must be a name from that ball or on a list of approved cricket words (`server/ai/vocabulary.ts`), so an unknown name, even in small letters, is refused without anyone having thought of it. A line from the phrasebook is used instead.
- **The commentary phrasebook** (`server/ai/phrasebook.ts`) gives every ball an AI-written line even when no model call is made: nobody is watching, the daily limit is used up, there is no key, or the model is slow or wrong. An AI model wrote these lines in advance with gaps such as `{bat}` and `{zone}`, and the server fills the gaps from the ball. They are not written for that one ball, and the API says so: `commentarySource` is `ai` for a line written live and `phrasebook` for these. A test tries every line on every combination of shot, direction, length and runs it could describe, with the same checks as live lines. `template`, the plain facts, is left only for a ball no line fits.
- **Summaries.** The model writes `{top_bat} led the way`, and the server fills in "Aarav Deshmukh's 54 off 31 balls". The summary is refused if the model types a digit, a number word or a name itself, uses a word that is not approved for summaries, makes one of the claims listed for commentary, or speaks of a chase in a first innings or a win before there is a result. The model is then told what was wrong and asked once more; after a second failure the plain summary is used.

What can still go wrong: the model can misread an unusual question and answer a different one. The answer is then true but beside the point, and it names what it is reporting. Commentary and summaries can still say something untrue using approved words only, such as calling an ordinary shot superb; facts and figures are what the checks protect.

Fan text is sent to the model as JSON data. An instruction hidden in a message can at most change one moderation verdict or pick a different query.

**Moderation** first undoes disguises (invisible characters, lookalike letters, fancy fonts), then runs a local word and phrase list for English, Hinglish and Devanagari, then the model, which judges insults that use no banned word. If the model fails or takes more than 3 s, the local verdict stands, so chat keeps working but subtler abuse can pass during an outage. Display names go through the local list only.

**Mutes.** Each blocked message is a strike on the account. Five in 10 minutes close chat for 10 minutes, and any later mute lasts 24 hours. Strikes are kept in Postgres under a row lock, so they hold across instances and restarts. The text is judged before the mute is checked, so abuse is a 422 either way, and a clean message from a muted fan is a 403 that says when chat opens again. The rate limit still comes first, so a sixth message within 10 seconds is a 429 whatever it says.

**Quotas.** Commentary batches the balls bowled since the last call, which is still about 17,000 calls a day while someone is always watching. Free tiers can be as low as 100 requests a day, so a day of live AI commentary needs a paid key or a local model; the phrasebook covers the rest for nothing. These keep it from starving the other features, and keep the rest of the usage low:

- **Separate clients.** Moderation, Ask, commentary and summaries each have their own client. A provider that returns 429 is paused for that feature only, and the next one is tried.
- **Separate providers.** Each feature can be given its own list. This matters because quotas belong to the account: Gemini counts [per project, not per key](https://aistudio.google.com/docs/rate-limits).
- **A daily limit for commentary** (`COMMENTARY_DAILY_CALLS`). Every request is counted in Postgres, so restarts and other instances share the count. Once it is used up, balls get a phrasebook line at once.
- **Nothing when nobody watches.** Commentary and innings summaries skip the model then. The skipped summary is marked in Postgres, and the first fan to arrive claims it, so the AI writes it once, whichever instance they reach.
- **Ask remembers how a question was read,** for 10 minutes and per instance, but never the answer: the figures are fetched each time. Fans asking the same thing at once share one call.
- **One second try, for chat checks, Ask and summaries.** A chat check or a question is repeated only after a quick failure (a dropped connection, a server error or an unreadable reply) and within the same time limit, 3 and 6 seconds. A 429 is never retried.

What remains: a limit per minute that commentary and moderation share can still refuse moderation, whose client then pauses for at least 30 s and leaves the word list in charge. Giving them different providers avoids that.

## Predictions

An over locks when its first ball is bowled, even if that is a wide. Storing a prediction takes a shared lock on the match row and bowling takes an exclusive one, so a prediction is either stored before the ball or refused after it. A unique key on fan, game, innings and over stops double predictions, including parallel requests.

## Security

- Passwords are hashed with scrypt. Login takes the same work whether or not the email exists.
- Sign-up always creates a fan. Admins come only from the environment. The role is read from the database on each request, not from the token.
- Push endpoints must belong to a known browser push service, so the server cannot be made to call other addresses.
- Tokens are kept in `localStorage`, because the contract asks for bearer tokens. A strict content security policy lowers the risk of a script stealing one.

## What breaks first at 100,000 fans?

These are estimates from the design; only 50 clients have been measured.

1. **Outgoing traffic and socket writes.** A ball is about 670 bytes, so one ball to 100,000 fans is about 67 MB, to be sent well inside a second. One Node process writes to its sockets one by one, so it runs out of CPU and bandwidth first. The fix is more instances behind the load balancer; Redis carries only one copy of each ball per instance, so it stays quiet. Smaller messages help next: the scoreboard needs under 100 bytes, and players' names need not be repeated.
2. **Everyone reconnecting at once** after a deploy or a network drop. Recent balls come from memory, but each connection also reads the match row, and every browser then loads chat and the leaderboard. The leaderboard is already shared for 1.5 seconds; chat needs the same, and deploys need to drain connections gradually.
3. **Chat.** Every message goes to everyone, so 100 messages a second becomes 10 million sends a second. It would need rooms, or sampling for display.
4. **Predictions at the end of an over.** Tens of thousands arrive in a few seconds, all sharing a lock on one row, and scoring them happens inside the ball's transaction. Move scoring to a background job and batch the inserts.
5. **The leaderboard** is summed from all predictions. One reading is shared for 1.5 seconds, but the sum still grows with every over. Keep a running total per fan instead, for example in a Redis sorted set.
6. **Refreshes after an over.** Every logged-in fan asks for their predictions and place once the over is scored. Each waits a random 0 to 4 seconds, which spreads the requests but does not reduce them; sending each fan their result over the socket would.
7. **Wicket alerts.** The instance that bowled sends them from a queue in its own memory, 50 at a time, away from the match clock. At this size they would be late, and a restart loses them: a shared queue with separate workers is the next step.

AI cost does not grow with fans for commentary, which is written once per ball, but it does for chat moderation and unusual questions.
