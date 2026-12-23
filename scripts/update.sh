#!/bin/sh
# Run from the extracted project directory on the existing VM.
set -eu
umask 077
test -s .env.production || { echo 'Missing existing .env.production'; exit 1; }
dc() { sudo -n docker compose --env-file .env.production -f compose.prod.yaml "$@"; }
dc config --quiet
dc build
dump="$HOME/krikbuzz-$(date +%Y%m%d-%H%M%S).dump"
dc exec -T db pg_dump -U krik -Fc krikbuzz > "$dump"
test -s "$dump"
echo "Database backup: $dump"
dc up -d --no-build --wait --wait-timeout 180
dc ps
echo 'Testing internal gateway and Redis'
dc exec -T -e BASE_URL=http://primary:4000 replica node scripts/load.mjs
echo 'Testing public hostname from VM'
domain=$(sed -n 's/^DOMAIN=//p' .env.production)
dc exec -T -e BASE_URL="https://$domain" replica node scripts/load.mjs
