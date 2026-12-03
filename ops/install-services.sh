#!/usr/bin/env bash
# Installs and starts the relayer and the keeper as systemd services. Needs root (sudo). Run it ONLY after
# `node launch/mainnet.mjs deploy --go` has finished: the services read the deployment records in the key folder.
#   sudo ops/install-services.sh [--dry]        --dry prints the unit files it would install and changes nothing
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
RUN_USER="${SUDO_USER:-$USER}"
HOME_DIR="$(eval echo "~$RUN_USER")/.config/cerberus"
DRY=0; [ "${1:-}" = "--dry" ] && DRY=1

for f in relayer.key keeper.key relay-secret deployment.json swap.json vault.json tripwire.json launchpad.json; do
  [ -f "$HOME_DIR/$f" ] || { [ $DRY = 1 ] && echo "note: $HOME_DIR/$f is missing (expected before the deployment)" || { echo "missing $HOME_DIR/$f: deploy first" >&2; exit 1; }; }
done
if [ ! -f "$HOME_DIR/services.env" ] && [ $DRY = 0 ]; then
  LP=$(sed -n 's/.*"launchpad": *"\(0x[0-9a-fA-F]*\)".*/\1/p' "$HOME_DIR/launchpad.json" | head -1)
  printf 'CERB_LAUNCHPAD=%s\n# the coin, once it is launched on Montra (until then the zero address: the relayer then swaps launchpad coins only)\nCERB_TOKEN=0x0000000000000000000000000000000000000000\n# the site origin allowed to call the relayer directly (the site normally goes through its own /api/relay)\nRELAY_ORIGINS=\n' "$LP" > "$HOME_DIR/services.env"
  chown "$RUN_USER" "$HOME_DIR/services.env"; chmod 600 "$HOME_DIR/services.env"
  echo "wrote $HOME_DIR/services.env (edit CERB_TOKEN after the coin launches, then: systemctl restart cerberus-relayer)"
fi
for unit in cerberus-relayer cerberus-keeper; do
  out="$(sed -e "s|__USER__|$RUN_USER|g" -e "s|__REPO__|$REPO|g" -e "s|__HOME__|$HOME_DIR|g" "$REPO/ops/$unit.service")"
  if [ $DRY = 1 ]; then echo "----- /etc/systemd/system/$unit.service"; echo "$out"; else echo "$out" > "/etc/systemd/system/$unit.service"; fi
done
[ $DRY = 1 ] && { echo "dry run: nothing installed"; exit 0; }
systemctl daemon-reload
systemctl enable --now cerberus-relayer cerberus-keeper
sleep 2
systemctl --no-pager --lines=5 status cerberus-relayer cerberus-keeper || true
echo "relayer listens on 127.0.0.1:8787 (GET /info needs the x-relay-key header). Logs: journalctl -u cerberus-relayer -f"
