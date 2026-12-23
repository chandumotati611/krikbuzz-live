#!/bin/sh
# Installed outside the release tree. SSH only accepts a tarball on stdin.
set -eu
umask 077
test "${SSH_ORIGINAL_COMMAND:-}" = deploy
cd "$HOME/krikbuzz"
test -s .env.production
exec 9>"$HOME/.krikbuzz-deploy.lock"
flock -n 9
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
cat > "$archive"
tar -tzf "$archive" >/dev/null
(umask 022 && tar -xzf "$archive")
sh scripts/update.sh </dev/null
