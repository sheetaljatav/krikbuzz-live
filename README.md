# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed, over predictions, leaderboard, fan chat and "Ask the match". A built-in simulator plays the `demo` match for ever, one ball every 2.5 seconds. Teams and players are fictional.

**Live site:** https://krikbuzz-live-kg0e.onrender.com (the website, API and WebSocket are all served from this one address)

## Run it

You need Node 22.18 or later. No database or Redis is needed: the app falls back to an embedded Postgres in `./data`.

```
npm install
npm run build
npm start
```

Open http://localhost:3000. For an admin account and AI, copy `.env.example` to `.env`, set `ADMIN_EMAIL` and `ADMIN_PASSWORD`, and add at least one model key (Groq, Gemini, OpenRouter, or any OpenAI-compatible server). Without a key everything still works, with commentary lines an AI wrote in advance in place of live ones, and only the common questions answered.

For client development run `npm run dev` and `npm run dev:web`, then open the address Vite prints.

## Test it

| Command | What it checks |
|---|---|
| `npm test` | Everything below except load |
| `npm run test:contract` | The brief's API and WebSocket contract, over real connections |
| `npm run test:load -- <url> 50 30` | 50 fans for 30 s: every ball to every fan within 1 s, plus a reconnect |
| `npm run typecheck` | Types |
| `npm run lint` | ESLint |

Set `TEST_DATABASE_URL` (an empty database) to run against a Postgres server and `TEST_REDIS_URL` to use a real Redis. Without the second, the two-instance test uses a small stand-in that speaks the Redis protocol. CI runs both ways.

## API

Send `Authorization: Bearer <token>` where a login is needed. Errors are `{ "error": "<message>", "code": "<code>" }`.

| Endpoint | Access | Notes |
|---|---|---|
| `GET /api/health` | anyone | `{ "status": "ok" }` |
| `POST /api/auth/signup` | anyone | `{email, password, name}`; password of 8 or more characters. 201; 409 if the email is taken, 422 if the name is abusive |
| `POST /api/auth/login` | anyone | `{email, password}` → `{token, user}` |
| `GET /api/auth/me` | fan | |
| `GET /api/matches`, `GET /api/matches/:id` | anyone | Score, status, next over; one match also has summaries |
| `GET /api/matches/:id/balls?since=<seq>` | anyone | Every ball after `seq`, in order |
| `POST /api/matches/:id/predictions` | fan | `{innings, over, bucket}`, bucket `0-5`, `6-10` or `11+`. 409 if locked or already predicted |
| `GET /api/matches/:id/predictions` | fan | Your own |
| `GET /api/matches/:id/leaderboard` | anyone | All games of the match; `?scope=game` for the current one |
| `GET`, `POST /api/matches/:id/chat` | anyone / fan | `{text}`. 422 if abusive, 429 over 5 messages in 10 s, 403 `chat_muted` while muted. A mute adds `mutedUntil` and `mutedFor` (seconds) to the reply |
| `GET /api/chat/status` | fan | `{mutedUntil, mutedFor}`: whether, and until when, chat is closed for you |
| `POST /api/matches/:id/ask` | anyone | `{question}` → `{answer, answered, intent, via, asOfSeq}` |
| `POST /api/matches/:id/simulate` | admin | `{action: "ball", count, outcome}`, or `{action: "start"}` / `{action: "stop"}`. The demo cannot be stopped |
| `GET /api/push/key`, `POST /api/push/subscribe`, `POST /api/push/unsubscribe` | anyone / fan | Wicket alerts |

`WS /ws?matchId=<id>&since=<seq>` sends `hello`, then every ball after `since`, then live balls. Without `since` it sends live balls only. Message types: `hello`, `ball`, `commentary`, `chat`, `leaderboard`, `summary`, `presence`.

In a ball, `over` counts from 1, `ball` is the legal ball number in that over, and `seq` never resets. `game` goes up by one each time the demo loops.

## Choices worth knowing

- **Predictions** are open for any over that has not started, not only the very next one; the app offers the next one. An over that ends early (all out, or target reached) is scored on the runs made. Overs never bowled are void.
- **"3 for the next one"** is read as one bucket away, in either direction.
- **The leaderboard** adds up every loop of the demo, so points do not vanish when a game ends.
- **Chat mutes**: 5 blocked messages in 10 minutes close chat for that account for 10 minutes, and every later mute lasts 24 hours. An abusive message still gets a 422 during a mute, but does not lengthen it.
- **Every ball has AI-written commentary.** While someone is watching, a model writes it live from the ball (`commentarySource: "ai"`). At other times, or when the daily limit is used up, the server fills in one of about 180 lines an AI wrote in advance (`"phrasebook"`), which costs nothing. Innings summaries are also written live only while someone is watching; the AI writes the latest summary as soon as a fan arrives. Set `COMMENTARY_WHEN_IDLE=true` to change that.
- **Each AI feature has its own client**, so commentary being refused never pauses moderation or Ask. `MODERATION_PROVIDERS`, `ASK_PROVIDERS`, `COMMENTARY_PROVIDERS` and `SUMMARY_PROVIDERS` choose providers, for example commentary on `groq` and moderation on `gemini`. If they share one, commentary can still use up its quota, which the next setting prevents.
- **Commentary has a daily limit**, `COMMENTARY_DAILY_CALLS`, then uses the lines written in advance until midnight Pacific time. The default of 50 is deliberately low: about 4 minutes of live AI commentary. Set it from your provider's real limit ([Gemini](https://aistudio.google.com/rate-limit), [Groq](https://console.groq.com/settings/limits)).
- **History** grows by roughly 35,000 balls (about 23 MB of JSON, 41 MB in Postgres) a day, and `since=0` returns all of it. `KEEP_GAMES` limits it, at the cost of `since=0` no longer starting at ball 1. The Render blueprint keeps 500 games, about 3.5 days, because the free database holds 1 GB. Sequence numbers never restart, and accounts, points and chat are not deleted.
- **Simplified cricket**: a run out always takes the striker with no run completed, a tie has no super over, and there are no retirements or penalty runs.

## Deploy

The app is one Docker image (`Dockerfile`). `docker-compose.yml` runs two instances with nginx, Postgres and Redis. `render.yaml` describes one instance and a database on Render.

On Render's free plans, a free web service sleeps after 15 minutes without traffic, which pauses the demo, and a free Postgres expires after 30 days ([Render docs](https://render.com/docs/free)). The blueprint uses the free plans: the first visit after a sleep takes about a minute, then the match carries on from the last stored ball. To keep it awake, have an uptime pinger request `/api/health` every 5 to 10 minutes (one app awake all month uses nearly all of the 750 free hours a workspace gets), or set the web service's `plan` to `0.5c-512mb`.

Set `JWT_SECRET` in production, and set `TRUST_PROXY` to the number of proxies in front of the app. If it is wrong, every fan appears to share one address and `MAX_SOCKETS_PER_IP` will turn them away.

The design, the guardrails and the scaling limits are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
