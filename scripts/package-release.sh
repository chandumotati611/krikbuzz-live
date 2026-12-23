#!/bin/sh
set -eu
npm run build
tar -czf krikbuzz-release.tar.gz Dockerfile Caddyfile compose.prod.yaml .dockerignore \
  package.json package-lock.json tsconfig.json server client migrations scripts/production-env.sh scripts/load.mjs scripts/update.sh DEPLOY.md
