#!/usr/bin/env bash
# =============================================================================
#  LocalPod helper – installed as /usr/local/bin/localpod by install.sh
#  Lives in the repository so that "localpod update" also updates this helper.
# =============================================================================
set -Eeuo pipefail

DIR="${LOCALPOD_DIR:-$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)}"
cd "$DIR"

version() { sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' server/package.json | head -1; }
port() { sed -n 's/^HOST_PORT=//p' .env 2>/dev/null | head -1; }

wait_healthy() {
  local p; p="$(port)"; p="${p:-3000}"
  for _ in $(seq 1 60); do
    curl -fsS "http://127.0.0.1:${p}/health" >/dev/null 2>&1 && return 0
    sleep 2
  done
  echo "LocalPod did not come up – check: localpod logs" >&2
  return 1
}

# (Re)install the /usr/local/bin/localpod shim pointing to this file.
# Also linked into /usr/bin: "pct exec <CTID> -- localpod" runs without PATH, and then
# only /bin and /usr/bin are searched.
install_shim() {
  cat > /usr/local/bin/localpod <<EOF
#!/usr/bin/env bash
# LocalPod helper shim – the real script is part of the repository
exec bash "$DIR/install/localpod.sh" "\$@"
EOF
  chmod +x /usr/local/bin/localpod
  ln -sf /usr/local/bin/localpod /usr/bin/localpod
}

case "${1:-help}" in
  update)
    old="$(version)"
    echo "Current version: v${old}"
    git fetch -q origin
    if [[ "$(git rev-parse HEAD)" == "$(git rev-parse '@{u}')" && "${2:-}" != "--force" ]]; then
      echo "Already up to date (use 'localpod update --force' to rebuild anyway)."
      exit 0
    fi
    git pull --ff-only -q
    echo "Building v$(version) …"
    docker compose up -d --build
    docker image prune -f >/dev/null
    install_shim
    wait_healthy && echo "LocalPod updated: v${old} → v$(version)"
    ;;
  version)  echo "LocalPod v$(version) ($(git log -1 --format='%h, %cd' --date=short 2>/dev/null || echo 'no git'))" ;;
  logs)     docker compose logs -f --tail=200 localpod ;;
  restart)  docker compose restart localpod && wait_healthy && echo "Restarted." ;;
  start)    docker compose up -d ;;
  stop)     docker compose stop ;;
  status)   docker compose ps; echo; bash "$0" version ;;
  config)   ${EDITOR:-nano} .env && docker compose up -d && wait_healthy && echo "Configuration applied." ;;
  reset-password|list-users|create-user|set-admin|delete-user)
            docker compose exec localpod node src/cli.js "$@" ;;
  self-install) install_shim; echo "Helper installed: /usr/local/bin/localpod → $DIR/install/localpod.sh" ;;
  *) cat <<'USAGE'
LocalPod helper

  localpod update [--force]               pull the latest version from GitHub and rebuild
  localpod version                        show the installed version
  localpod logs | status | restart | start | stop
  localpod config                         edit .env and apply it
  localpod reset-password <email> [pw]    reset a password (prints a random one if omitted)
  localpod list-users
  localpod create-user <email> [pw] [--admin]
  localpod set-admin <email> on|off
  localpod delete-user <email>
USAGE
  ;;
esac
