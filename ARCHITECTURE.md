# Krikbuzz Live Architecture

## High-Level Topology

```text
Browser / PWA (React + Service Worker)
        │  HTTPS / WSS
        ▼
     Caddy (TLS, reverse proxy, round-robin)
      ├──► primary (Node.js: API + WS Hub + Simulator + Commentary Worker + Web Push)
      └──► replica (Node.js: API + WS Hub)
                │               │
                ▼               ▼
          PostgreSQL 16      Redis 7 (AOF)
        (source of truth)  (pub/sub, rate limits,
                            AI quotas & presence)

primary ──(HTTP private network)──► qwen (optional llama.cpp server, --profile local-llm)
primary / replica ──(HTTPS)──► OpenAI Moderation API / Gemini API
```

- **Exactly one `primary`** runs schema migrations, optional admin seeding, the continuous ball simulator (`2900 ms` interval), admin `/simulate` steps, the durable commentary worker, innings summary generation, and wicket Web Push dispatch.
- **`replica`** serves read/write REST APIs and WebSocket connections identically, with `ENABLE_SIMULATOR=false`.
- **Redis 7** fans out realtime events (`ball`, `commentary`, `chat`, `leaderboard`, `summary`) across both gateways, shares rolling rate limits (`chat`, `ask`, `push`), stores viewer presence (`krikbuzz:viewer`), and enforces atomic AI quota budgets across restarts via AOF.
- **Graceful shutdown:** `SIGTERM` / `SIGINT` handlers in `server/index.ts` stop new connections, clear the simulator timer, stop the commentary worker, and close Redis clients (with an `8 s` safety exit).

---

## Authentication & Authorization

- Passwords are hashed with Node `scrypt` and per-user random 16-byte salts; verified with `timingSafeEqual`.
- Signup validates inputs with Zod and ignores any client-supplied role (always persists `'fan'`).
- Login and signup issue signed HS256 JWTs expiring after 24 hours (`{ sub, role }`).
- Optional `ADMIN_EMAIL` / `ADMIN_PASSWORD` seed an admin account on startup without overwriting existing passwords or promoting fans.
- Server middleware verifies `Authorization: Bearer <token>` and enforces `role === 'admin'` on `POST /api/matches/:id/simulate`.

---

## Data Model

Defined in `migrations/001_init.sql` (applied idempotently on `primary` startup; ephemeral PGlite in tests):

- **`users`:** `id` (UUID), `email` (unique), `name`, `password_hash`, `role` (`'fan' | 'admin'`).
- **`matches`:** `id` (`'demo'`), `team_a`, `team_b`, `overs_per_innings`, `current_loop`, `current_innings`, `next_seq`, `target`, `state` (JSONB batting/bowler snapshot), `recap` (JSONB latest innings summary).
- **`balls`:** PK `(match_id, seq)`, `loop_number`, `innings`, `over_number`, `ball_in_over`, `is_legal`, `runs_batter`, `runs_extra`, `extra_type`, `is_wicket`, `wicket_type`, `batter`, `bowler`, `score` (JSONB), `commentary`, plus provenance columns (`commentary_source`, `commentary_provider`, `commentary_model`, `commentary_status`, `commentary_generated_at`). Indexed on `(match_id, loop_number, innings, seq)`.
- **`commentary_jobs`:** Durable queue PK `(match_id, seq)` with `status` (`pending`, `processing`, `done`, `fallback`, `expired`), `attempts`, `locked_at`, `available_at`, `last_error`. FK cascades on `balls`.
- **`predictions`:** PK `(user_id, match_id, loop_number, innings, over_number)`, `bucket` (`'0-5' | '6-10' | '11+'`), `points_awarded`, `scored_at`.
- **`chat_messages`:** `id` (identity), `match_id`, `user_id`, `text`, `created_at`.
- **`push_subscriptions`:** PK `endpoint`, `match_id`, `p256dh`, `auth`, `created_at`. Indexed on `match_id`.

---

## Realtime Delivery & Ordered Reconnect Replay

1. **Serialized state transitions (`server/live.ts`):** The simulator timer and admin step route share an in-process promise queue and lock the `matches` row (`FOR UPDATE`). Each transaction inserts the ball with its closing `score`, atomically enqueues a `commentary_jobs` row, settles any predictions if the over ended, and advances `matches.state` / `current_innings` / `current_loop`.
2. **Subscribe-before-snapshot (`server/hub.ts`):** On `/ws?matchId=<id>&since=<seq>`, the server registers the socket's receiver in `fans` **before** reading the committed head `match.seq`. Live broadcasts arriving during replay are buffered in `pending`.
3. **Chunked replay & deduplication:** Missed rows are read from Postgres in ascending batches of `256`, enforcing `ball.seq === cursor + 1`. After catching up to the snapshot `seq`, `pending` is drained while skipping duplicates (`seq <= cursor`). Non-ball events (`commentary`, `chat`, `leaderboard`, `summary`) never advance `cursor`.
4. **Backpressure & Redis drop safety:** Sockets with `> 4 MB` buffered output disconnect cleanly to resume via `since`. If the Redis pub/sub connection drops (`server/bus.ts`), sockets disconnect so clients reconnect and replay from Postgres instead of silently missing deliveries.
5. **Client cursor (`client/main.jsx`):** Tracks the last contiguous `seq`, closes on any sequence gap, reconnects with exponential backoff and random jitter (`≤ 8 s`), and stores the latest match snapshot plus up to 340 balls in `localStorage` for offline reloads and resume within the same loop.

---

## Predictions & Leaderboard

- Prediction writes lock the same `matches` row (`FOR UPDATE`) used by the simulator, preventing race conditions when an over starts (including a first-ball wide or no-ball).
- Composite primary key prevents duplicate predictions per fan per over (`409`).
- When the 6th legal delivery completes an over, all predictions for `(match_id, loop_number, innings, over_number)` are settled in the same transaction (`10` exact, `3` adjacent, `0` distant). Incomplete overs are excluded from rankings.
- The committed ball broadcasts before leaderboard and commentary patches.

---

## AI Pipeline & Grounding Guardrails

Located in `server/ai/`:

- **Router & provider clients (`router.ts`, `providers.ts`):** Sequential bounded routing (no parallel fan-out, max 2 attempts) across `local` (`llama.cpp` OpenAI-compatible HTTP endpoint with `cache_prompt: true`), `openai` (`/v1/moderations`), and `gemini`. Honors `Retry-After` on HTTP `429` and applies shorter timeout backoff for `local` (`2 s`) than hosted APIs (`15 s`).
- **Atomic budgets (`budget.ts`):** Redis Lua scripts (with in-memory mirror for tests/demo) enforce rolling RPM, RPD, TPM, and TPD per provider/model, isolate interactive reserves (`chat`, `ask`) from background tasks (`commentary`, `summary`), reconcile actual token usage without refunding requests, persist backoff via Redis AOF, and log Redis errors without exposing secrets or user content. `MAX_DAILY_COMMENTARY_CALLS` caps hosted APIs only; `local` uses `LOCAL_LLM_RPM` / `LOCAL_LLM_RPD`.
- **Viewer presence:** When `AI_REQUIRE_VIEWER=true`, gateways refresh `krikbuzz:viewer` in Redis every 3 s (`8 s` TTL), pausing background commentary and summaries when no fans are connected.
- **Durable commentary worker (`commentary.ts`):** Single-slot worker (`FOR UPDATE SKIP LOCKED`, `ORDER BY seq DESC`, `COMMENTARY_DEADLINE_MS=10000`, `maxOutputTokens=22`, stale-lock recovery, bounded queue `COMMENTARY_MAX_QUEUE=20`). Expired/overflow jobs update Postgres and broadcast fallback WS patches so clients stop waiting immediately.
  - Validation checks exact outcome presence, rejects contradicting outcomes (e.g., wicket words on non-wickets, `dot` on non-dots, `boundary`/`rope` on non-boundaries, stray `"ending innings"` before over 20 / 10 wickets, `"dropped"`), checks decimal values and integer allowlists, blocks ungrounded names, and bans speculative shot/crowd/history claims. Failures fall back cleanly to `template-v1`.
  - Provenance (`model`, `template`, provider, model, status) is persisted and broadcast on a keyed `commentary` WS patch without advancing `cursor`.
- **Fan chat moderation (`moderation.ts`):** Normalizes Unicode (NFKC), strips invisible marks, maps leetspeak, preserves word boundaries, strips benign sports idioms, checks local abuse patterns, checks a bounded TTL cache, then calls `openai` (`omni-moderation-latest`) with `gemini` fallback. Fails closed (`503`) if no moderation provider is available.
- **Ask the match (`ask.ts`):** Resolves direct patterns deterministically (including paraphrased top-scorer/wicket queries) or extracts a Zod-validated intent label via Gemini. Supports both the active innings and completed 1st innings while in innings 2 from the current match loop's stored balls. Refuses `2nd innings` during innings 1, chase queries in innings 1, predictions, weather, historical matches, and prompt injection. Bounded intent and answer caches reduce repeat calls.
- **Innings summaries (`summary.ts`):** Computes full stored innings stats (top batter, best bowler, biggest over, boundary runs, extras) and requests 3 grounded prose highlights as JSON (`AI_SUMMARY_RPD` separate daily cap). Validates every emitted number and capitalized name against stored stats **plus** dynamic `team_a`/`team_b` tokens from `matches`; invalid or unavailable responses fall back to descriptive `template-v1` highlights.
- **Metrics (`metrics.ts`):** Privacy-safe counters track outcomes, latencies, cache hits, and queue depth without storing prompts, chat text, keys, or user IDs.

---

## Bonus Features

- **Web Push wicket alerts (`server/push.ts`, `client/sw.js`):** Public VAPID key exposed at `GET /api/push/public-key`. Subscriptions are validated (`https://` only, Zod length bounds), rate-limited, stored in `push_subscriptions`, and triggered non-blockingly via `Promise.allSettled` on every `ball.isWicket`. Endpoints returning HTTP `404`/`410` are automatically deleted.
- **Offline PWA scorecard (`client/vite.config.js`, `client/sw.js`):** Build step injects the exact asset manifest and revision hash into `sw.js`. App shell uses cache-first for immutable assets and network-first with cache fallback for `/`. API responses, auth, and chat are excluded from the SW cache; the latest demo state and up to 340 balls persist in `localStorage`.
- **Voice "Ask the match" (`client/main.jsx`):** Uses `window.SpeechRecognition || window.webkitSpeechRecognition` (`en-IN`) when exposed by the browser over HTTPS/`localhost`.

---

## Scaling Notes (Toward 100,000 Fans)

Current deployment runs on a single GCP `e2-medium` VM (`2` shared vCPUs, `3.8 GiB` RAM) with `primary`, `replica`, Postgres, Redis, Caddy, and optional `qwen`. At 100,000 concurrent fans, the first bottlenecks would be:

1. **Single-VM egress, memory, and CPU** (especially when co-hosting local LLM inference).
2. **Simultaneous reconnect replay storms** querying Postgres (`SELECT ... FROM balls WHERE seq > ?`).
3. **Unbounded `GET /api/matches/:id/balls?since=0` scans** (no pagination limit or `balls` retention pruning yet; `~29,800` balls/day at `2.9 s`).
4. **Single points of failure** in Postgres, Redis, and the simulator process.

Scale-out path: place multiple stateless WS gateways behind a load balancer with Redis pub/sub fan-out, cache a hot recent-ball window in Redis/memory, add pagination and rolling DB retention pruning, keep client jittered reconnect backoff, isolate LLM inference onto dedicated hardware, and add Postgres read replicas for historical queries.
