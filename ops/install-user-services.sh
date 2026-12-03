#!/usr/bin/env bash
# Installs and starts the Cerberus relayer and keeper as USER systemd services (no sudo needed; the codex-dev user
# has lingering enabled, so they survive logout and reboot). Run ONLY after `node launch/mainnet.mjs deploy --go`.
#   ops/install-user-services.sh [--dry]
# The relayer listens on 127.0.0.1:8797 (8787 is taken on this box by another service, 8795 by the existing relayer).
# To reach it from the hosted site, ops/caddy-route.sh adds an HTTPS route through the running Caddy.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
HOME_DIR="$HOME/.config/cerberus"
UNIT_DIR="$HOME/.config/systemd/user"
PORT=8797
DRY=0; [ "${1:-}" = "--dry" ] && DRY=1
for f in relayer.key keeper.key relay-secret deployment.json launchpad.json; do
  [ -f "$HOME_DIR/$f" ] || { [ $DRY = 1 ] && echo "note: $HOME_DIR/$f is missing (expected before the deployment)" || { echo "missing $HOME_DIR/$f: deploy first" >&2; exit 1; }; }
done
if [ ! -f "$HOME_DIR/services.env" ] && [ $DRY = 0 ]; then
  LP=$(sed -n 's/.*"launchpad": *"\(0x[0-9a-fA-F]*\)".*/\1/p' "$HOME_DIR/launchpad.json" | head -1)
  umask 077
  printf 'CERB_LAUNCHPAD=%s\n# the coin, once launched on Montra (zero address until then: the relayer swaps launchpad coins only)\nCERB_TOKEN=0x0000000000000000000000000000000000000000\n# site origin allowed to call the relayer directly (the site normally goes through its own /api/relay)\nRELAY_ORIGINS=\n' "$LP" > "$HOME_DIR/services.env"
  echo "wrote $HOME_DIR/services.env (set CERB_TOKEN after the coin launches, then: systemctl --user restart cerberus-relayer)"
fi
relayer="[Unit]
Description=Cerberus gasless relayer (Elysium)
After=network-online.target

[Service]
WorkingDirectory=$REPO
EnvironmentFile=$HOME_DIR/services.env
ExecStart=/usr/bin/node launch/swap.mjs relayer --live --rpc https://rpc.montramarkets.xyz --keys $HOME_DIR --key $HOME_DIR/relayer.key --launchpad \${CERB_LAUNCHPAD} --allow \${CERB_TOKEN} --host 127.0.0.1 --port $PORT --secret-file $HOME_DIR/relay-secret --state $HOME_DIR/relayer-state.json --origins \${RELAY_ORIGINS}
Restart=always
RestartSec=5
MemoryMax=384M
Nice=5

[Install]
WantedBy=default.target"
keeper="[Unit]
Description=Cerberus tripwire keeper (Elysium)
After=network-online.target

[Service]
WorkingDirectory=$REPO
ExecStart=/usr/bin/node launch/tripwire.mjs keeper --live --rpc https://rpc.montramarkets.xyz --keys $HOME_DIR --key $HOME_DIR/keeper.key --interval 6
Restart=always
RestartSec=5
MemoryMax=256M
Nice=5

[Install]
WantedBy=default.target"
if [ $DRY = 1 ]; then
  echo "----- $UNIT_DIR/cerberus-relayer.service"; echo "$relayer"; echo "----- $UNIT_DIR/cerberus-keeper.service"; echo "$keeper"
  echo "dry run: nothing installed"; exit 0
fi
mkdir -p "$UNIT_DIR"
echo "$relayer" > "$UNIT_DIR/cerberus-relayer.service"
echo "$keeper" > "$UNIT_DIR/cerberus-keeper.service"
systemctl --user daemon-reload
systemctl --user enable --now cerberus-relayer cerberus-keeper
sleep 3
systemctl --user --no-pager --lines=5 status cerberus-relayer cerberus-keeper || true
echo "relayer on 127.0.0.1:$PORT. Logs: journalctl --user -u cerberus-relayer -f"
