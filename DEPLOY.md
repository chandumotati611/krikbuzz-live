# Deploying Krikbuzz Live

Target environment: a single Ubuntu VM with Docker Engine, Docker Compose v2+, OpenSSL, and a public HTTPS hostname (ports `80` and `443` open; `4000`, `5432`, `6379`, and `8080` private).

---

## First-Time Setup

```sh
mkdir -p ~/krikbuzz && cd ~/krikbuzz
tar xzf ~/krikbuzz-release.tar.gz
sh scripts/production-env.sh cricket.example.org admin@example.org
nano .env.production
```

Configure the following in `~/krikbuzz/.env.production` (do **not** overwrite existing `DOMAIN`, `POSTGRES_PASSWORD`, `JWT_SECRET`, `ADMIN_EMAIL`, or `ADMIN_PASSWORD`):

```dotenv
# Provider routing
COMMENTARY_PROVIDERS=local
MODERATION_PROVIDERS=openai,gemini
ASK_PROVIDERS=gemini
SUMMARY_PROVIDERS=gemini
COMMENTARY_DEADLINE_MS=10000
AI_REQUIRE_VIEWER=true

# Hosted AI keys (set limits within your account allowance)
GEMINI_API_KEY=<your Gemini key>
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_RPM=5
GEMINI_RPD=100
AI_SUMMARY_RPD=20

OPENAI_API_KEY=<your OpenAI key>
OPENAI_MODERATION_MODEL=omni-moderation-latest

# Web Push for wicket alerts (generate a unique pair per environment)
VAPID_PUBLIC_KEY=<Public Key>
VAPID_PRIVATE_KEY=<Private Key>
VAPID_SUBJECT=mailto:you@example.com

# Optional local commentary server (only after loading the GGUF model below)
LOCAL_LLM_URL=http://qwen:8080/v1
LOCAL_LLM_MODEL=qwen2.5-1.5b-instruct-q4_k_m
```

Generate VAPID keys from any environment with `web-push` installed:

```sh
npx web-push generate-vapid-keys
```

Or inside the running `primary` container:

```sh
sudo docker compose --env-file .env.production -f compose.prod.yaml exec -T primary \
  node -e "import('web-push').then(m => console.log(m.generateVAPIDKeys()))"
```

Start the stack:

```sh
dc() { sudo docker compose --env-file .env.production -f compose.prod.yaml "$@"; }
dc config --quiet
dc up -d --build --wait
dc ps
curl -fsS https://cricket.example.org/api/health
```

Caddy terminates TLS and load-balances across `primary` and `replica`. Only `primary` runs schema migrations, the ball simulator, the commentary worker, summary generation, and wicket push dispatch.

---

## Optional Local Commentary Service (`--profile local-llm`)

`qwen` runs `ghcr.io/ggml-org/llama.cpp:server` with `Qwen2.5-1.5B-Instruct Q4_K_M` (`-t 2 -np 1 -c 256 -b 128 -ub 128`, `mem_limit: 2000m`, `cpus: 2.0`). Keep weights outside Git and release archives.

On a 4 GB RAM VM, add a 2 GB swapfile first if none exists:

```sh
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

Download the pinned model, verify SHA-256, and copy into the `krikbuzz-live_models` volume:

```sh
curl -fL -o /tmp/qwen2.5-1.5b-instruct-q4_k_m.gguf \
  https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/91cad51170dc346986eccefdc2dd33a9da36ead9/qwen2.5-1.5b-instruct-q4_k_m.gguf

echo "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e  /tmp/qwen2.5-1.5b-instruct-q4_k_m.gguf" | sha256sum -c -

sudo docker volume create krikbuzz-live_models
sudo docker run --rm \
  -v krikbuzz-live_models:/models \
  -v /tmp/qwen2.5-1.5b-instruct-q4_k_m.gguf:/src.gguf:ro \
  alpine sh -c 'cp /src.gguf /models/qwen2.5-1.5b-instruct-q4_k_m.gguf && chmod 644 /models/qwen2.5-1.5b-instruct-q4_k_m.gguf'
rm -f /tmp/qwen2.5-1.5b-instruct-q4_k_m.gguf

sudo docker compose --env-file .env.production -f compose.prod.yaml --profile local-llm up -d --no-build --wait qwen
sudo docker compose --env-file .env.production -f compose.prod.yaml up -d --no-build --force-recreate primary replica
```

---

## Updating Environment Variables on the VM

`.env.production` lives only on the VM and is never overwritten by deploys. After editing it:

```sh
cd ~/krikbuzz
sudo docker compose --env-file .env.production -f compose.prod.yaml config --quiet
sudo docker compose --env-file .env.production -f compose.prod.yaml up -d --no-build --force-recreate primary replica
```

---

## Automated Deployment (GitHub Actions)

`.github/workflows/deploy.yml` triggers on push to `main`:

1. Runs `npm test` and `npm run build`.
2. Skips superseded commits.
3. Uploads an allowlisted release tarball over pinned SSH (`DEPLOY_KEY` secret + `VM_HOST_KEY` variable in the `production` GitHub environment).
4. Runs `scripts/update.sh`, which validates Compose config, builds images, backs up Postgres with `pg_dump` to `~/krikbuzz-<timestamp>.dump`, replaces containers, and runs internal + public `scripts/load.mjs` checks.
5. Verifies `https://$HOST.sslip.io/api/health` returns `{ "status": "ok" }`.

---

## Acceptance & Monitoring

```sh
BASE_URL=https://cricket.example.org npm run test:ws-load
curl -fsS https://cricket.example.org/api/health
curl -fsS https://cricket.example.org/api/push/public-key
```

Expect 50 clients, 10 ordered reconnect replays, and `maxMs < 1000 ms`. On the VM, monitor disk and memory with `df -h /`, `free -h`, and `sudo docker stats --no-stream`. Never run `docker compose down -v` on live data.

To inspect rolling AI quota counts in Redis:

```sh
sudo docker compose --env-file .env.production -f compose.prod.yaml exec -T redis \
  redis-cli ZCOUNT krikbuzz:ai:v2:gemini:gemini-3.5-flash-lite:req "$(( $(date +%s) * 1000 - 86400000 ))" +inf
```

To roll back an application deploy, revert the commit on `main` (or re-extract a previous release archive) while keeping the database volume and `.env.production`.
