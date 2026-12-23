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

## Existing VM update

Upload the latest archive under a new filename. Preserve the old archive for rollback. From ~/krikbuzz extract the update and run `sh scripts/update.sh`. This keeps the existing environment, builds before restarting, backs up Postgres to the VM home directory, then tests internal and public routes. A failed latency test leaves the update running. Allow a short interruption during container replacement. Keep the backup private.

AI_RPD and AI_RPM default to 100 requests per rolling day and 5 per minute across the Compose services. Set them within your actual AI Studio allowance. Background commentary and summaries together receive at most 20% of daily requests and require recent viewers. Chat returns 503 if moderation cannot run. Ask retains deterministic questions. Redis stores reservations in an append-only volume. Inspect the last day's reservations with `dc exec -T redis redis-cli ZCOUNT krikbuzz:ai "$(( $(date +%s) * 1000 - 86400000 ))" +inf`. These controls exclude other apps using the same project and do not cap token usage.

Use synchronized clocks. The updated test reports handshake time, catch-up time, live end-to-end latency and server time from database creation to gateway serialization. Compare the VM and external runs before attributing delays to any one layer.

## GitHub Actions deployment

The Deploy Krikbuzz workflow runs only on a push to main, including a merged pull request. The production environment also limits deployments to main. It needs an encrypted DEPLOY_KEY secret and VM_HOST_KEY environment variable containing the server's public Ed25519 host key. The VM hostname and SSH user are set in .github/workflows/deploy.yml.

One-time setup for the existing VM:

1. Upload krikbuzz-actions.tar.gz with browser SSH. It contains only the public deployment key and two scripts. Recreate it locally with `tar czf krikbuzz-actions.tar.gz scripts/install-actions.sh scripts/receive-release.sh scripts/deploy.pub`.
2. In VM SSH run `cd ~/krikbuzz && tar xzf ~/krikbuzz-actions.tar.gz && sh scripts/install-actions.sh`.
3. Verify the displayed public host key matches VM_HOST_KEY in GitHub Settings → Environments → production. Never copy the private host key. If OS Login or GCE key management disables or replaces authorized_keys, the SSH step will fail. Check the VM's SSH policy before retrying.
4. Push the reviewed changes to main. Check Actions → Deploy Krikbuzz. No manual dispatch or pull-request trigger is configured.

The runner tests and builds the pushed revision, skips superseded commits, transfers the allowlisted archive over pinned SSH, and calls the existing backup and update script. The VM needs noninteractive sudo for Docker and SSH reachability from the runner. Keep .env.production on the VM. The deployment key only accepts the receiver command, but deploying arbitrary source is privileged. Protect main and review workflow, Compose and script changes. Revoke the deployment key by removing the krikbuzz-actions entry from the VM's authorized_keys and deleting DEPLOY_KEY on GitHub.

The update performs internal and public hostname checks from the VM. The runner checks HTTPS health. A failed post-deploy check does not roll back the containers. Review logs and push a revert to main when needed.
