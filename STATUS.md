# Krikbuzz Live

- Day 1 complete locally. Hosting undecided. Docker unavailable locally.
- Day 2 complete locally. Build, scoring, rollover, auth and 50-client test passed. Repeat on deployed URL.
- Day 3 implemented locally. Predictions, leaderboard, chat, commentary and Ask are available.
- Day 4 React UI and optional voice input implemented. See README for manual checks. Local moderation passed.
- Day 5 local checks passed. Offline scorecard reload and recovery verified, Gemini accepted a friendly test message, 50 local clients peaked at 36 ms. Hosting decision, deployment and public checks pending.
- Google Cloud VM selected. Two gateways passed the local Redis test (31 ms max). Compose config validated. Offline reload, recap and API tests passed. Docker daemon unavailable, container startup and public checks pending. See DEPLOY.md.
- First GCP release live. External 50-client latency inconsistent (diagnostic maxima 6755 ms and 3855 ms). Updated release adds server timing, shared serialization and Redis AI limits. Two-node local max 37 ms. VM update and public retest pending.
