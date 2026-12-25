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

## Modular AI routing and durable commentary

`server/ai/` splits provider clients (`gemini`, `groq`, `openai` moderation, local `llama.cpp`), atomic Redis/memory RPM/RPD/TPM/TPD budgets with token reconciliation, sequential bounded routing, durable Postgres `commentary_jobs` worker (`FOR UPDATE SKIP LOCKED`, stale-lock recovery, queue bounds, deadline expiry), English/Hindi/Hinglish moderation with fail-closed `503`, scoped `Ask`, and summary provenance.

Default routing keeps commentary outside Gemini's budget (`COMMENTARY_PROVIDERS=local,groq`, `MODERATION_PROVIDERS=openai,groq,gemini`, `ASK_PROVIDERS=gemini`, `SUMMARY_PROVIDERS=gemini`). See `.env.example` for all limit and routing variables. Run `DELIVERIES=100 node --import tsx scripts/bench-ai.mjs` (or set `BASE_URL` for a deployed origin) to measure live ball latency separately from gateway and commentary timing.

Optional `local-llm` Compose profile (`compose.prod.yaml`) defines a `llama.cpp` server backed by the persistent `models` volume (weights stay outside Git and release tarballs). It is not enabled by default and has not yet been benchmarked on the GCP VM.

Local laptop head-to-head benchmark (`llama.cpp` `b13710`, all `Q4_K_M` SHA-256 verified, 11 cricket outcomes, KV prefix cache warm):

| Model | Size | `-t 2` RSS | `-t 1` p50 / p95 | `-t 2` p50 / p95 | Validator Pass | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `Qwen2.5-0.5B-Instruct` | 469 MB | ~581 MB (`-t 1`) | `2163 / 2584 ms` | `1231 / 1370 ms` (few-shot) | `9/11` (`-t 1`) | Wrong actor/over, echoed tags |
| `gemma-3-1b-it` | 769 MB | 949 MB | `6588 / 7376 ms` | `3671 / 3962 ms` | `2/11` | Hallucinated teams (`Gujarat Titans`, `England`) & wickets |
| `LFM2.5-1.2B-Instruct` | 697 MB | 1235 MB | `4987 / 5214 ms` | `2637 / 2808 ms` | `5–6/11` | Swapped batter/bowler, wicket on dot/wide |
| `Llama-3.2-1B-Instruct` | 770 MB | 1333 MB | `3557 / 4457 ms` | `1952 / 2356 ms` | `7–8/11` | Dismissed on dot, `"six sixers"`, missed bye |
| `Qwen3-1.7B` (no-think) | 1056 MB | 1834 MB | `4668 / 6493 ms` | `2584 / 3485 ms` | `10/11` | Accurate actors, slower than 2.5 s, added `"caught"` on bowled |
| **`Qwen2.5-1.5B-Instruct`** | **1066 MB** | **1752 MB** | `3411 / 4752 ms` | **`1812 / 2195 ms`** *(final E2E)* | **`9–10/11`** | **Selected offline winner** — clean cricket English, honest template fallback on `single`/`bye` |

Winner pinned source: `Qwen/Qwen2.5-1.5B-Instruct-GGUF` commit `91cad51170dc346986eccefdc2dd33a9da36ead9`, `qwen2.5-1.5b-instruct-q4_k_m.gguf`, SHA-256 `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e`. Tuned flags (`-t 2 -np 1 -c 256 -b 128 -ub 128`) keep all 11 outcomes under `2.5 s` locally at `~1.75 GB` RSS / `~179%` CPU — tight on a 4 GB / 2-vCPU GCP `e2-medium`, so run a live VM test before keeping `local-llm` enabled in production (hosted `Groq` remains recommended if VM CPU/RAM contends with WebSocket fan-out).
