# Krikbuzz Live architecture

```text
Browser -> Caddy -> primary or replica -> PostgreSQL
                         |       |
                         Redis pub/sub
```

One API instance applies the initial SQL migration at startup. Tests use ephemeral PGlite. Signup ignores role input. Login verifies salted scrypt hashes. Signed tokens expire after 24 hours. Role changes take effect on token renewal.

Users own predictions and chat messages. Matches track the next sequence and loop. Balls use a per-match sequence key across loops. Prediction uniqueness includes fan, match, loop, innings and over.

WebSocket replay buffers incoming deliveries while reading persisted history. One process simplifies ordering but limits fan-out capacity.

The timer and admin steps share a queue. Each transaction locks its match, inserts a ball with its score and advances the saved state. An innings ends at the configured over limit, ten wickets or a successful chase. The final ball retains the closing score while the match snapshot moves to the next innings or loop.

Sockets register before reading the latest committed sequence. Replay reads 256 rows at a time through that sequence, then drains buffered broadcasts and skips duplicates. Slow sockets exceeding 4 MB of queued output disconnect and can resume from their last contiguous sequence. Production uses a primary for simulation and admin steps. Redis fans out to both gateways. Lost subscriptions disconnect sockets so clients can replay.

Prediction writes lock the same match row as deliveries. A completed over settles outstanding predictions in the delivery transaction, including extras. Incomplete overs remain unscored and excluded from rankings. Exact, adjacent and distant buckets earn 10, 3 and 0 points. The committed delivery broadcasts before leaderboard and commentary updates.

Every delivery stores an immediate template line and atomically enqueues a durable job in `commentary_jobs` inside the simulator transaction. A bounded background worker (`FOR UPDATE SKIP LOCKED`, single slot, stale-lock recovery, queue-overflow expiry, and per-job deadline) claims pending jobs once per `(match_id, seq)`, invokes the sequential provider router (`local` -> `groq` by default, keeping commentary outside Gemini's budget), validates factual grounding (outcome match, contradicting-outcome rejection, wicket-type guard, decimal guard, `"bowls/bowled <batter>"` non-wicket guard, no invented numbers, no unknown names, no speculative shot/crowd/history claims), persists provenance (`commentary_source`: `model` | `cached_model` | `template`, `commentary_provider`, `commentary_model`, `commentary_status`, `commentary_generated_at`), and broadcasts a keyed WS patch that never advances the client's ball cursor. The commentary prompt uses a single natural-English delivery fact sentence (omitting team score to avoid batter/team score confusion) and passes `cache_prompt: true` to local `llama.cpp` (`Qwen2.5-1.5B-Instruct Q4_K_M`, `-t 2 -np 1 -c 256 -b 128 -ub 128`).

Provider clients (`server/ai/providers.ts`) return structured results (`outcome`, `provider`, `model`, `usage`, `latencyMs`, `retryAfterMs`). Atomic Redis Lua budgets (`server/ai/budget.ts`) enforce rolling RPM, RPD, TPM, and TPD by provider + model scope, isolate interactive (`chat`, `ask`) reserves from background (`commentary`, `summary`) work, give summaries a separate daily cap, reconcile actual token usage without refunding requests that may have reached the provider, and honor `Retry-After` backoff across restarts via Redis AOF. Privacy-safe operational counters track outcomes, latencies, and queue depth without prompts, chat text, keys, or user IDs.

Ask maps direct patterns deterministically or extracts a strict Zod-validated intent label for the current innings only, using one consistent match snapshot and sequence bound. Unsupported scopes (other innings, historical matches, predictions, prompt-injection attempts) are refused rather than silently answered. Bounded caches store intents and answers. Chat moderation normalizes Unicode/obfuscations carefully without substring false positives, runs an explicit English/Hindi/Hinglish policy with bounded TTL caching and at most one fallback provider, and fails closed (`503`) when no approved moderation path is available.

At innings end the worker ranks stored facts using three model-selected indices with a separate daily budget. Invalid responses fall back to deterministic selections explicitly labeled `template`. Only the latest recap is persisted. The live feed never waits for generation.

The VM, Postgres, Redis and simulator each remain single points of failure. At 100,000 fans, monitor socket memory, outbound bandwidth, event-loop delay and simultaneous replay reads. Add independent gateways, cache a recent ball window and use jittered reconnects before increasing database capacity.
