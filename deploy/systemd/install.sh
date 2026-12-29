#!/usr/bin/env bash
# Install the four AI-group gateway units into systemd (idempotent).
#
# The gateways are long-running local services; systemd supervises them
# (Restart=always) so a watchdog script only has to probe health and run
# `systemctl restart <unit>` — it must never spawn the gateway itself.
# See docs/guardian-and-systemd.md for the failure story behind this.
#
# Usage:
#   bash deploy/systemd/install.sh           # install + enable
#   bash deploy/systemd/install.sh --start   # install + enable + start now
#
# Templates use __HOME__ as a placeholder for your home directory and expect
# each gateway checked out under ~/ai-group/<name>/ (adjust the templates
# first if your layout differs). Gateways must bind 127.0.0.1 only.
set -euo pipefail
cd "$(dirname "$0")"

UNITS=(ai-gateway ai-gpt ai-doubao ai-gemini)
DEST=/etc/systemd/system
SUDO=""
[ -w "$DEST" ] || SUDO="sudo"

for unit in "${UNITS[@]}"; do
  tmp="$(mktemp)"
  sed "s|__HOME__|$HOME|g" "$unit.service" > "$tmp"
  $SUDO install -m 0644 "$tmp" "$DEST/$unit.service"
  rm -f "$tmp"
  echo "installed $DEST/$unit.service"
done

$SUDO systemctl daemon-reload
$SUDO systemctl enable "${UNITS[@]}"

if [ "${1:-}" = "--start" ]; then
  $SUDO systemctl start "${UNITS[@]}"
  $SUDO systemctl --no-pager --lines=0 status "${UNITS[@]}" || true
fi

echo "done. Verify with: systemctl is-active ${UNITS[*]}"
