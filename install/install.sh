#!/usr/bin/env bash
# =============================================================================
#  LocalPod installer for Debian / Ubuntu (bare metal, VM or LXC container)
#
#  bash -c "$(curl -fsSL https://raw.githubusercontent.com/xpistaki-bit/localpod/master/install/install.sh)"
#
#  Options (all optional – you are asked interactively otherwise):
#    --dir PATH        install directory           (default /opt/localpod)
#    --music PATH      music folder on this host   (default <dir>/music)
#    --url URL         public HTTPS address, e.g. https://localpod.example.com
#    --port N          web port on this host       (default 3000)
#    --branch NAME     git branch                  (default master)
#    --yes             no questions, use defaults / given options
# =============================================================================
set -Eeuo pipefail

REPO="${LOCALPOD_REPO:-https://github.com/xpistaki-bit/localpod.git}"
BRANCH="${LOCALPOD_BRANCH:-master}"
DIR="/opt/localpod"
MUSIC=""
URL=""
PORT="3000"
YES=0

C_OK=$'\e[32m'; C_INFO=$'\e[36m'; C_WARN=$'\e[33m'; C_ERR=$'\e[31m'; C_B=$'\e[1m'; C_0=$'\e[0m'
info() { echo -e "${C_INFO} ➜ ${C_0}$*"; }
ok()   { echo -e "${C_OK} ✔ ${C_0}$*"; }
warn() { echo -e "${C_WARN} ⚠ ${C_0}$*"; }
die()  { echo -e "${C_ERR} ✖ $*${C_0}" >&2; exit 1; }
trap 'die "Installation failed in line $LINENO (command: $BASH_COMMAND)"' ERR

usage() {
  cat <<'USAGE'
LocalPod installer for Debian / Ubuntu

Options:
  --dir PATH      install directory           (default /opt/localpod)
  --music PATH    music folder on this host   (default <dir>/music)
  --url URL       public HTTPS address, e.g. https://localpod.example.com
  --port N        web port on this host       (default 3000)
  --branch NAME   git branch                  (default master)
  --yes           no questions, use defaults / given options
USAGE
  exit 0
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) DIR="$2"; shift 2 ;;
    --music) MUSIC="$2"; shift 2 ;;
    --url) URL="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    --yes|-y) YES=1; shift ;;
    -h|--help) usage ;;
    *) die "Unknown option: $1" ;;
  esac
done

# ask VAR "Question" DEFAULT  – keeps a value already given on the command line
ask() {
  local __var="$1" __q="$2" __def="$3" __ans=""
  local __cur="${!__var:-}"
  [[ -n "$__cur" ]] && __def="$__cur"
  if [[ $YES -eq 1 || ! -t 0 ]]; then
    printf -v "$__var" '%s' "$__def"
    return
  fi
  read -r -p "  ${__q} [${__def}]: " __ans
  printf -v "$__var" '%s' "${__ans:-$__def}"
}

echo -e "\n${C_B}${C_INFO}  LocalPod – self-hosted MP3 player for Alexa${C_0}\n"

[[ $EUID -eq 0 ]] || die "Please run as root (e.g. sudo -i)."
command -v apt-get >/dev/null || die "This installer supports Debian/Ubuntu (apt) only."

if [[ $YES -eq 0 && -t 0 ]]; then
  echo "  Press Enter to accept the defaults in brackets."
  ask DIR   "Install directory" "$DIR"
  ask MUSIC "Music folder on this machine" "${MUSIC:-$DIR/music}"
  ask URL   "Public HTTPS URL (leave empty to set later)" "${URL:-}"
  ask PORT  "Web port" "$PORT"
  echo
fi
MUSIC="${MUSIC:-$DIR/music}"

# --------------------------------------------------------------------- packages
info "Installing base packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates git >/dev/null
ok "Base packages installed"

if ! command -v docker >/dev/null 2>&1; then
  info "Installing Docker (get.docker.com)"
  curl -fsSL https://get.docker.com | sh >/dev/null
  systemctl enable --now docker >/dev/null 2>&1 || true
  ok "Docker installed"
else
  ok "Docker already installed ($(docker --version | cut -d, -f1))"
fi
docker compose version >/dev/null 2>&1 || die "Docker Compose plugin missing (apt-get install docker-compose-plugin)."

# --------------------------------------------------------------------- source
if [[ -d "$DIR/.git" ]]; then
  info "Updating existing installation in $DIR"
  git -C "$DIR" pull --ff-only -q
else
  [[ -e "$DIR" && -n "$(ls -A "$DIR" 2>/dev/null)" ]] && die "$DIR exists and is not empty."
  info "Downloading LocalPod ($BRANCH) to $DIR"
  git clone -q --depth 1 -b "$BRANCH" "$REPO" "$DIR" \
    || die "git clone failed. Is the repository public? ($REPO)"
fi
ok "Source ready"

# --------------------------------------------------------------------- config
cd "$DIR"
[[ -f .env ]] || cp .env.example .env

set_env() {   # set_env KEY VALUE
  local key="$1" val="$2" esc
  esc=$(printf '%s' "$val" | sed -e 's/[\/&|]/\\&/g')
  if grep -q "^${key}=" .env; then
    sed -i "s|^${key}=.*|${key}=${esc}|" .env
  else
    printf '%s=%s\n' "$key" "$val" >> .env
  fi
}
mkdir -p "$MUSIC"
set_env MUSIC_PATH "$MUSIC"
set_env HOST_PORT "$PORT"
[[ -n "$URL" ]] && set_env PUBLIC_BASE_URL "${URL%/}"
chmod 600 .env
ok "Configuration written to $DIR/.env"

# --------------------------------------------------------------------- helper
cat > /usr/local/bin/localpod <<EOF
#!/usr/bin/env bash
# LocalPod helper – installed by install.sh
set -e
cd "$DIR"
case "\${1:-help}" in
  update)   git pull --ff-only && docker compose up -d --build && docker image prune -f >/dev/null && echo "LocalPod updated." ;;
  logs)     docker compose logs -f --tail=200 localpod ;;
  restart)  docker compose restart localpod ;;
  start)    docker compose up -d ;;
  stop)     docker compose stop ;;
  status)   docker compose ps ;;
  config)   \${EDITOR:-nano} .env && docker compose up -d ;;
  rescan)   docker compose restart localpod ;;
  reset-password|list-users|create-user|set-admin|delete-user)
            docker compose exec localpod node src/cli.js "\$@" ;;
  *) cat <<'USAGE'
LocalPod helper

  localpod update                         pull the latest version and rebuild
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
EOF
chmod +x /usr/local/bin/localpod
ok "Helper command 'localpod' installed"

# --------------------------------------------------------------------- start
info "Building and starting the container (first build takes a few minutes)"
docker compose up -d --build
for _ in $(seq 1 60); do
  curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1 && break
  sleep 2
done
curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1 || die "LocalPod did not come up – check 'localpod logs'."
ok "LocalPod is running"

IP=$(hostname -I 2>/dev/null | awk '{print $1}')
cat <<EOF

${C_B}${C_OK}  LocalPod is installed!${C_0}

  Web app:       ${C_B}http://${IP:-<this-host>}:${PORT}${C_0}   → register; the first account becomes admin
  Music folder:  ${MUSIC}
  Config:        ${DIR}/.env      (edit with: localpod config)

  Next steps (see README):
    1. Expose port ${PORT} via HTTPS, e.g. Cloudflare Tunnel  → set PUBLIC_BASE_URL
    2. Create the Alexa skill and put its ID into ALEXA_SKILL_ID
    3. localpod config   (apply changes)

  Update later with:  localpod update
EOF
[[ -z "$URL" ]] && warn "PUBLIC_BASE_URL is not set yet – Alexa can't play anything until it is."
exit 0
