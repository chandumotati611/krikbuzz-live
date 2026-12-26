# Krikbuzz Live Status

**Live URL:** `https://34.100.216.46.sslip.io`
**Latest deployed commit:** `b9c2f7e` (`main`)

## Requirement Status

| Area | Status | Notes |
| :--- | :--- | :--- |
| M1 — Auth & roles | Complete & live | Salted `scrypt`, 24 h HS256 JWT, server-enforced `fan`/`admin` (`403` on `/simulate` for fans) |
| M2 — Live feed & data model | Complete & live | Looping `demo` match (India vs Australia), ~2.9 s cadence, sequential `seq`, legal-ball overs and run rate |
| M3 — Realtime & reconnect replay | Complete & live | `/ws?matchId=demo&since=<seq>`, ordered chunked replay (256/batch), buffer & dedupe, jittered reconnect |
| M4 — Predictions & leaderboard | Complete & live | Pre-over locking (incl. wide/no-ball), composite PK uniqueness, `10`/`3`/`0` scoring, live leaderboard |
| M5 — Fan chat | Complete & live | Realtime chat, `5 / 10 s` Redis rate limit (`429`), local filter + OpenAI Moderation + Gemini fallback (`422` / fail-closed `503`) |
| M6 — AI commentary & Ask | Complete & live | Local `Qwen2.5-1.5B-Instruct` commentary (`10 s` deadline, grounding validator, `template-v1` fallback, inline dots + lead/append UI); grounded Ask supporting current and 1st innings with strict refusals |
| M7 — Product quality | Complete & live | Mobile-first React + shadcn UI, light/dark themes, swipeable tabs, crease card, commentary filters, dual-innings scorecard, accessibility basics |
| G1 — 2-node Redis hub | Complete & live | `primary` + `replica` behind Caddy round-robin with Redis pub/sub and shared limits |
| G2 — AI innings summary | Complete & live | 3 grounded prose highlights via Gemini (team-name allowlist + `template-v1` fallback) |
| Bonus — Wicket Web Push | Complete & live | `web-push` + VAPID, `push_subscriptions` table, SW `push`/`notificationclick`, header bell toggle |
| Bonus — Offline PWA scorecard | Complete & live | Versioned SW shell cache + `localStorage` snapshot (up to 340 balls) |
| Bonus — Voice Ask | Complete & live | `SpeechRecognition` / `webkitSpeechRecognition` on supported browsers over HTTPS/`localhost` |

## Latest Verification

- **Unit & integration tests (`npm test`):** `11 / 11` passed (auth/RBAC, scoring, predictions, moderation, Ask incl. 1st innings & paraphrases, summaries incl. team names, durable commentary worker, grounding guards, Web Push subscribe/cleanup).
- **Production 50-client WS load test (`BASE_URL=https://34.100.216.46.sslip.io npm run test:ws-load`):** `50` clients, `10` ordered reconnects, `380` live deliveries, `serverMaxMs: 16 ms`, `p95Ms: 212 ms`, `maxMs: 215 ms` (`< 1,000 ms` target).
- **Production API checks:** `/api/health` OK, `/api/push/public-key` enabled (`b9c2f7e`), fan `/simulate` → `403`, English chat benign → `201` / abuse → `422`, Ask 5/5 verified (direct, paraphrased, 1st-innings scope, refusal), `local` Qwen commentary active with expired-job WS patches.

## Known Operational Notes

- `GET /api/matches/:id/balls?since=0` has no pagination cap or automatic `balls` pruning yet (relevant for multi-month retention and 100k-fan scaling).
- Voice input depends on browser support for `SpeechRecognition` / `webkitSpeechRecognition` (works on Chrome/Edge over HTTPS or `localhost`).
- Web Push on iOS Safari requires installing the PWA to the Home Screen.
- Local `qwen` runs on shared `e2-medium` vCPUs alongside the app containers, so busy periods mix fresh `model` lines with grounded `template-v1` fallbacks while keeping WebSocket score delivery unaffected.
