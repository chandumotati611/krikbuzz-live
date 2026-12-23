#!/bin/sh
set -eu
umask 077
set -C
: "${1:?Pass the public hostname as the first argument}"
: "${2:?Pass the admin email as the second argument}"
command -v openssl >/dev/null
cat > .env.production <<VARS
DOMAIN=$1
ADMIN_EMAIL=$2
ADMIN_PASSWORD=$(openssl rand -hex 20)
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 40)
GEMINI_API_KEY=
GEMINI_MODEL=gemini-3.5-flash-lite
AI_RPD=100
AI_RPM=5
MAX_DAILY_COMMENTARY_CALLS=150
VARS
echo 'Set GEMINI_API_KEY in .env.production before starting Compose.'
