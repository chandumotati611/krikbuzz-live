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
