# Krikbuzz Live architecture

```text
HTTP client -> Express -> Drizzle -> PostgreSQL
```

One API instance applies the initial SQL migration at startup. Tests use ephemeral PGlite. Signup ignores role input. Login verifies salted scrypt hashes. Signed tokens expire after 24 hours. Role changes take effect on token renewal.

Users own predictions and chat messages. Matches track the next sequence and loop. Balls use a per-match sequence key across loops. Prediction uniqueness includes fan, match, loop, innings and over.

Planned WebSocket replay will buffer incoming deliveries while reading persisted history. One process simplifies ordering but limits fan-out capacity.
