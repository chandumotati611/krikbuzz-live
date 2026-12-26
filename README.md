# Krikbuzz Live

A real-time, mobile-first cricket match centre with live ball-by-ball updates, ordered reconnect replay, over predictions, moderated fan chat, grounded AI Q&A, AI commentary, innings summaries, offline scorecard support, voice input, and Web Push wicket alerts.

**Live deployment:** `https://34.100.216.46.sslip.io`

---

## Features & Problem Statement Coverage

### Core Requirements
- **M1 — Auth & roles:** Sign up and log in with email/password (`scrypt` salted hashes, 24 h HS256 JWT bearer tokens). Server-enforced `fan` and `admin` roles (`POST /api/matches/:id/simulate` is admin-only; signup ignores client-supplied role).
- **M2 — Live feed & data model:** Always-live looping `demo` match (India vs Australia, ~2.9 s per delivery). Every ball is persisted with an increasing per-match integer `seq`, plus accurate `runs`, `wickets`, `overs` (legal deliveries only — wides/no-balls excluded), and `runRate`.
- **M3 — Realtime & reconnect replay:** WebSocket hub at `/ws?matchId=<id>&since=<seq>` fans out every delivery to all connected clients in under 1 s. Reconnecting clients send their last contiguous `seq` and receive every missed ball in strict ascending order before live deliveries resume.
- **M4 — Predictions & leaderboard:** Before an over starts, authenticated fans predict the runs bucket (`0-5`, `6-10`, `11+`). Locked once the over begins (including first wide/no-ball), strictly one prediction per fan per over (`409` on duplicate/closed over), scored atomically at over end (`10` exact, `3` adjacent, `0` otherwise), with live leaderboard updates.
- **M5 — Fan chat:** Realtime per-match chat with rolling rate limit (`5` messages per `10` seconds per user, HTTP `429`) and moderation (local normalization/abuse filter + OpenAI `omni-moderation-latest` with Gemini fallback; blocks abuse with HTTP `422` and fails closed with HTTP `503` when moderation is unavailable).
- **M6 — Grounded AI:**
  - **Commentary:** One line per ball generated asynchronously from ball data only without blocking the live feed (local `Qwen2.5-1.5B-Instruct` via `llama.cpp`, `10 s` deadline, strict grounding validator, deterministic `template-v1` fallback). The UI immediately shows the outcome lead (`1 run`, `Four`, `Six`, `Wicket`, `Dot ball`, etc.) with inline waving dots, then appends commentary smoothly once ready.
  - **Ask the match:** Answers grounded questions about the current match loop (both the active innings and completed 1st innings while in innings 2) from stored Postgres data, never inventing numbers, and refusing unsupported/out-of-scope/prompt-injection queries.
- **M7 — Product quality:** Responsive mobile-first UI (React + shadcn/ui + Tailwind), light/dark themes, swipeable tabs (`Live`, `Predict`, `Chat`, `Ask`, `Scorecard`, `Graphs`), live crease card, commentary filters, dual-innings scorecard, loading/empty/error states, keyboard navigation, and screen-reader support.

### Good to Have
- **G1 — Horizontal WebSocket scale:** Two stateless gateway containers (`primary` + `replica`) connected via Redis pub/sub with shared Redis rate limits and AI quota tracking.
- **G2 — AI innings summary:** Generates 3 grounded prose highlights at innings end via Gemini (`template-v1` fallback if unavailable or rejected by the grounding validator).

### Bonus
- **Web Push notifications for wickets:** True Web Push (`web-push` + VAPID) with service worker `push`/`notificationclick` handlers and a header bell toggle; sends alerts on every wicket even when the browser tab is closed (requires HTTPS or `localhost`).
- **Offline PWA scorecard:** Service worker caches the app shell, icons, and fonts; `localStorage` retains the latest demo score and up to 340 deliveries for offline viewing and sequence-based recovery.
- **Voice "Ask the match":** Microphone dictation via `SpeechRecognition` / `webkitSpeechRecognition` in supported browsers (e.g., Chrome/Edge on Android and desktop over HTTPS or `localhost`).

---

## API & WebSocket Contract

| Method / Protocol | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Returns `{ "status": "ok" }` |
| `POST` | `/api/auth/signup` | `{ email, password, name }` → `201 { token, user }` |
| `POST` | `/api/auth/login` | `{ email, password }` → `200 { token, user }` |
| `GET` | `/api/matches` | Lists matches with current `seq`, `loop`, `innings`, `score`, `striker`, `partner`, `recap` |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Returns `{ balls: [...] }` strictly after `seq` in ascending order |
| `WS` | `/ws?matchId=<id>&since=<seq>` | Replays missed balls in order, then streams `ball`, `commentary`, `chat`, `leaderboard`, `summary` |
| `POST` | `/api/matches/:id/predictions` | Auth required. `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`) |
| `GET` | `/api/matches/:id/leaderboard` | Current-loop ranked leaderboard |
| `GET` | `/api/matches/:id/chat` | Last 50 chat messages |
| `POST` | `/api/matches/:id/chat` | Auth required. `{ text }` (`201`, `422` blocked, `429` rate limited, `503` unavailable) |
| `POST` | `/api/matches/:id/ask` | `{ question }` → `{ "answer": "..." }` |
| `POST` | `/api/matches/:id/simulate` | Admin bearer token only (`403` for fans) |
| `GET` | `/api/push/public-key` | Returns `{ enabled, publicKey }` for Web Push |
| `POST` | `/api/matches/:id/push/subscribe` | Registers an HTTPS push subscription |
| `DELETE` | `/api/matches/:id/push/subscribe` | Removes a push subscription by `{ endpoint }` |

---

## Tech Stack

- **Client:** React 19, Vite 7, Tailwind CSS 4, shadcn/ui (Radix primitives), Service Worker PWA
- **Server:** Node.js 24+, Express 5, TypeScript, WebSocket (`ws`), Drizzle ORM, Zod, `jsonwebtoken`, `web-push`
- **Data & Realtime:** PostgreSQL 16 (PGlite for embedded tests/local demo), Redis 7 (pub/sub, shared rate limits, atomic AI quota tracking)
- **AI:** Local `llama.cpp` (`Qwen2.5-1.5B-Instruct` `Q4_K_M`, pinned commit/SHA-256 outside Git) for commentary, OpenAI `omni-moderation-latest` + Gemini fallback for chat moderation, Gemini (`gemini-3.5-flash-lite`) for Ask intent classification and innings summaries
- **Deployment:** Docker Compose, Caddy (HTTPS/WSS reverse proxy), GitHub Actions deploy to GCP VM

---

## Local Setup

### Quick demo (no Docker required)
Uses embedded PGlite (`.demo-db`) and serves the built client + API on `http://localhost:4000`:

```sh
npm ci
npm run demo
```

To enable configured providers from `.env` (Gemini, OpenAI Moderation, local `llama-server`, VAPID push keys):

```sh
DEMO_AI=live npm run demo
```

### Full Postgres mode
```sh
npm ci
cp .env.example .env
# Set JWT_SECRET (32+ chars), provider keys, and optional VAPID keys in .env
docker compose up -d db
npm run build
npm run dev
```

Generate VAPID keys once if testing Web Push locally:

```sh
npx web-push generate-vapid-keys
```

Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT=mailto:you@example.com` in `.env` (never commit `.env` or private keys). Note that Push notifications and microphone voice input require `localhost` or HTTPS.

---

## Environment Configuration

See [.env.example](.env.example) for all variables. Default routing:

```dotenv
COMMENTARY_PROVIDERS=local
MODERATION_PROVIDERS=openai,gemini
ASK_PROVIDERS=gemini
SUMMARY_PROVIDERS=gemini
COMMENTARY_DEADLINE_MS=10000
AI_REQUIRE_VIEWER=false
```

In production, set `AI_REQUIRE_VIEWER=true` to pause background commentary and innings summaries when no viewer is connected. Model weights stay outside Git and release archives (loaded into the `models` Docker volume when using `--profile local-llm`).

---

## Verification & Scripts

| Command | Purpose |
| :--- | :--- |
| `npm run build` | TypeScript compilation + Vite production bundle (`dist/web` + `sw.js`) |
| `npm test` | Unit and integration tests (auth/RBAC, extras, predictions, moderation, Ask, summaries, durable commentary worker, Web Push) |
| `npm run test:ws-load` | 50-client WebSocket fan-out + 10-client ordered reconnect replay test (supports `BASE_URL=...`) |
| `npm run test:offline` | Headless Chromium offline scorecard reload and recovery test |
| `node scripts/bench-ai.mjs` | Live ball latency vs. AI commentary latency & coverage (supports `BASE_URL=...`) |
| `npm run watch:web` | Rebuilds `dist/web` continuously on client edits |

For production deployment and operations, see [DEPLOY.md](DEPLOY.md). For system design details, see [ARCHITECTURE.md](ARCHITECTURE.md).
