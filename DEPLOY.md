# Deploying Krikbuzz Live

The intended target is a single Ubuntu VM with Docker Engine, Docker Compose v2+, OpenSSL and a public hostname. Point the hostname at the VM, permit inbound TCP 80 and 443 and restrict SSH to your own access. Keep 4000, 5432 and 6379 private. Use a stable address for the evaluation. Check trial credits and billing before creating resources.

## First start

Transfer the release archive from your machine with SCP. On the VM extract into a new directory, then replace the hostname and email below with your own.

```sh
mkdir -p ~/krikbuzz && cd ~/krikbuzz
tar xzf ~/krikbuzz-release.tar.gz
sh scripts/production-env.sh cricket.example.org admin@example.org
nano .env.production
```

Fill in GEMINI_API_KEY. Keep the generated admin password private. The script refuses to overwrite an existing configuration. Keep a separate secure copy. Changing the file later does not rotate existing database or admin passwords.

```sh
dc() { docker compose --env-file .env.production -f compose.prod.yaml "$@"; }
dc config --quiet
dc up -d --build --wait
dc ps
dc logs --tail 30 edge primary replica
curl -fsS https://cricket.example.org/api/health
```

Caddy serves HTTPS and WebSockets. The primary initializes Postgres and generates balls. Keep exactly one primary. Redis distributes events and shares chat and Ask limits. The replica starts after the primary passes its health check. An API health response alone does not verify the stream.

## Acceptance

Open the public URL in a private window. Verify signup, a predicted over, chat from two windows, Ask and an offline reload. From the development machine with a synchronized clock run:

```sh
BASE_URL=https://cricket.example.org npm run test:ws-load
```

Expect 50 clients, 10 ordered replays and maximum live latency under 1000 ms. Confirm match sequence keeps increasing after restarting primary. Check disk use periodically with `df -h`. No balls are pruned.

## Backup and updates

Run the following in the same shell as the dc function. Copy the dump to private off-host storage. Retain the previous release archive before updating.

```sh
umask 077
dc exec -T db pg_dump -U krik -Fc krikbuzz > "krikbuzz-$(date +%F-%H%M).dump"
dc up -d --build --wait
```

For application rollback extract the previous compatible source archive and rebuild. Keep the database volume and .env.production. Never use down -v on live data. After evaluation, back up first and review remaining VM, disk and address resources.
