#!/bin/sh
set -eu
umask 077
cd "$HOME/krikbuzz"
test -s .env.production
sudo -n docker compose version
mkdir -p "$HOME/.ssh"
chmod 700 "$HOME/.ssh"
install -m 700 scripts/receive-release.sh "$HOME/.krikbuzz-receive"
auth="$HOME/.ssh/authorized_keys"
touch "$auth"
chmod 600 "$auth"
entry="restrict,command=\"$HOME/.krikbuzz-receive\" $(cat scripts/deploy.pub)"
grep -qxF "$entry" "$auth" || printf '\n%s\n' "$entry" >> "$auth"
echo "VM_HOST_KEY (public):"
cat /etc/ssh/ssh_host_ed25519_key.pub
