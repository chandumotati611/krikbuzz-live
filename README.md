# Krikbuzz Live

Day 1 includes the Express API, Postgres schema, demo match seed and bearer authentication.

## Local setup

Use Node 24+ and Docker Compose. Run these commands once from the project root.

```sh
npm ci
cp .env.example .env
sed -i "s/^JWT_SECRET=$/JWT_SECRET=$(openssl rand -hex 32)/" .env
docker compose up -d db
npm run dev
```

Wait for Postgres to accept connections before starting the API. Startup applies the initial schema and seeds demo. For hosted Postgres set DATABASE_URL to the provider connection string. Supply a unique JWT_SECRET per environment.

Check GET /api/health on port 4000. POST /api/auth/signup with email, name and password (8–128 characters). POST /api/auth/login with email and password. Both return user and token. Use Authorization: Bearer TOKEN.

For local testing register fan@example.org with your own password. Optional ADMIN_EMAIL and ADMIN_PASSWORD seed a new admin on startup. Changing these values does not rotate an existing password or promote a fan.

Run npm test for the isolated embedded Postgres test and npm run build for TypeScript compilation. The Dockerfile runs the compiled API against an external Postgres database.

## AI usage log

Day 1 — Codex scaffolded the API, schema, auth and integration test. No runtime model calls yet.

## Live match

The demo advances every 2.5 seconds. GET /api/matches returns a matches array with the current innings, score and seq. Connect to /ws?matchId=demo&since=SEQ using the snapshot sequence. Reconnect from the last contiguous sequence. GET /api/matches/demo/balls?since=SEQ returns all later balls. POST /api/matches/demo/simulate advances one delivery with an admin bearer token.

Run `npm run test:ws-load` locally or set BASE_URL to the deployment origin. The test uses 50 fans, disconnects 10 for two deliveries and checks ordered replay and REST history. Remote latency measurement requires synchronized clocks.

Day 2 — Codex implemented simulated deliveries, scoring, HTTP and WebSocket replay and load testing. Players are numbered by team. Simulated wickets are bowled and extras award one extra run.

## Predictions, chat and Ask

Under `/api/matches/demo` the authenticated POST routes are:

- `/predictions` accepts `{"innings":1,"over":2,"bucket":"6-10"}` for the next unstarted over. Overs start at 1. Duplicates and closed overs return 409. GET `/leaderboard` returns current-loop rankings.
- `/chat` accepts `{"text":"Great ball!"}`. Five attempts per user per rolling ten seconds, including blocked messages. Abuse returns 422. GET `/chat` returns the last 50 messages.

Public POST `/ask` accepts `{"question":"Who is the top scorer?"}`. Answers cover the current innings only. Try score, run rate, leading wicket taker, sixes, last over, runs needed and required rate. WebSocket event types include chat, leaderboard and commentary. Merge commentary by seq without advancing the ball cursor.

Day 3 AI usage — Codex implemented and tested the integration with local doubles. Set GEMINI_API_KEY in .env for live model calls. Without it, chat uses a limited local filter, commentary uses delivery templates and Ask supports recognized phrases. With a configured key, unavailable moderation returns 503. Commentary uses a process-local cache by outcome and a default cap of 150 requests per UTC day per process. Restarting clears both. Live provider access remains unverified.

## Day 4 mobile walkthrough

Use Node 24+ and run `npm ci` then `npm run demo`. Open http://localhost:4000. This builds the UI and runs PGlite in .demo-db without Docker. Accounts persist, but sign in again after restarting. Demo mode uses local commentary, question rules and basic chat filtering. To exercise Gemini instead, set GEMINI_API_KEY in .env and start with `DEMO_AI=live npm run demo`. For normal Postgres mode build before starting the API.

1. In Chrome DevTools toggle the device toolbar and choose 375 × 700. Check the score and over dots every 2.5 seconds. Wides and no-balls do not advance the legal count.
2. Click Sign in, create an account, then test signing out and back in.
3. Pick a bucket under Predict. It locks immediately. Wait for the predicted over to finish and check the leaderboard.
4. Open Chat in another window. Send a message and check both windows. Try “idiot” for a block. After a 10-second pause submit six messages within 10 seconds to trigger the limit.
5. In Ask, select a question and press Send. Try tomorrow's weather for a refusal. In supported browsers allow microphone access, dictate a question, then send.
6. Switch DevTools Network to Offline for ten seconds, then restore it. Compare the recovered feed with a second window. After the first live delivery, reload while offline and open Scorecard. The saved innings should appear with the reconnecting label.

Day 4 AI usage — Codex built the React client and exercised the main flow in mobile Chromium.

## Offline scorecard

Use localhost or HTTPS. After a successful online load, the service worker caches the app shell and bundled fonts. The most recent public demo score and up to 340 deliveries are saved locally. Chat, account data and API responses are excluded from the service worker cache. A fresh connection resumes from the saved sequence within the same loop. A new loop loads recent history.

Run `npm run build`, `npx playwright install chromium` and `npm run test:offline` for the mobile Chromium reload and recovery check. Run `npm test` and `npm run test:ws-load` separately.

Day 5 AI usage — Codex added offline recovery and isolated Gemini cooldowns by task. A synthetic friendly message passed through the live Gemini moderation adapter. The demo uses offline rules unless DEMO_AI=live.

## Production

Run `sh scripts/package-release.sh` to build and package the current working tree without Git history or local environment files. Follow [DEPLOY.md](DEPLOY.md). Use `TEST_REDIS_URL=redis://127.0.0.1:6379 npm run test:ws-load` with an isolated test Redis to split 50 clients across two local gateways.

Day 5 continued — Codex prepared Caddy and Compose, shared Redis events and rate limits, and added three grounded highlights for the latest completed innings. Wicket push notifications are not implemented.
