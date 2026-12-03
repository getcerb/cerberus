#!/usr/bin/env bash
# Adds an HTTPS route  https://cerberus-relay.78-141-217-23.sslip.io/{info,relay}  ->  127.0.0.1:8797  to the running Caddy
# through its local admin API (no sudo). Saves the current Caddy config first. NOT persistent: a Caddy restart reloads
# /etc/caddy/Caddyfile, which only root can edit. For a permanent route, root adds the block printed by --caddyfile.
#   ops/caddy-route.sh [--dry | --caddyfile | --remove]
set -euo pipefail
HOST=cerberus-relay.78-141-217-23.sslip.io; UP=127.0.0.1:8797; API=localhost:2019
route="{\"@id\":\"cerberus-relay\",\"match\":[{\"host\":[\"$HOST\"]}],\"handle\":[{\"handler\":\"subroute\",\"routes\":[{\"match\":[{\"path\":[\"/info\",\"/relay\"]}],\"handle\":[{\"handler\":\"request_body\",\"max_size\":65536},{\"handler\":\"reverse_proxy\",\"upstreams\":[{\"dial\":\"$UP\"}]}]},{\"handle\":[{\"handler\":\"static_response\",\"status_code\":404}]}]}],\"terminal\":true}"
case "${1:-}" in
  --dry) echo "$route"; exit 0 ;;
  --caddyfile) printf '%s {\n    request_body {\n        max_size 64KB\n    }\n    @relay path /info /relay\n    handle @relay {\n        reverse_proxy %s\n    }\n    handle {\n        respond 404\n    }\n}\n' "$HOST" "$UP"; exit 0 ;;
  --remove) curl -sf -X DELETE "$API/id/cerberus-relay" && echo removed; exit 0 ;;
esac
curl -sf "$API/id/cerberus-relay" >/dev/null 2>&1 && { echo "route already present"; exit 0; }
B="$HOME/.config/cerberus/caddy-config-backup-$(date +%Y%m%d-%H%M%S).json"; curl -sf "$API/config/" > "$B"; echo "saved $B"
curl -sf -X POST -H 'content-type: application/json' --data "$route" "$API/config/apps/http/servers/srv0/routes" && echo "route added: https://$HOST"
