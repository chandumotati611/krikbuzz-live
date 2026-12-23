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

Every delivery stores a fallback line. An asynchronous worker validates generated wording against the outcome before saving and broadcasting a replacement. Ask maps common questions directly or asks Gemini for a supported intent. Only application code computes statistics and formats answers from the current innings up to the snapshot sequence. Chat moderation precedes storage and broadcast. Redis shares rate windows across production processes. The local demo uses process memory. Commentary caches are per process.

At innings end the worker ranks stored facts using three model-selected indices. Invalid responses fall back to deterministic selections. Only the latest recap is persisted. The live feed never waits for generation.

The VM, Postgres, Redis and simulator each remain single points of failure. At 100,000 fans, monitor socket memory, outbound bandwidth, event-loop delay and simultaneous replay reads. Add independent gateways, cache a recent ball window and use jittered reconnects before increasing database capacity.
