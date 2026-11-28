#!/usr/bin/env bash
# =============================================================================
#  LocalPod – Proxmox VE installer
#  Creates an unprivileged Debian LXC container with Docker and LocalPod.
#
#  Run on the Proxmox host shell (as root):
#    bash -c "$(curl -fsSL https://raw.githubusercontent.com/xpistaki-bit/localpod/master/install/install-proxmox.sh)"
#
#  Every setting can also be preset with environment variables, e.g.
#    CTID=120 MUSIC_HOST_PATH=/mnt/pve/nas/music PUBLIC_URL=https://localpod.example.com \
#    bash -c "$(curl -fsSL .../install-proxmox.sh)"
# =============================================================================
set -Eeuo pipefail

BRANCH="${LOCALPOD_BRANCH:-master}"
RAW="${LOCALPOD_RAW:-https://raw.githubusercontent.com/xpistaki-bit/localpod/${BRANCH}}"

C_OK=$'\e[32m'; C_INFO=$'\e[36m'; C_WARN=$'\e[33m'; C_ERR=$'\e[31m'; C_B=$'\e[1m'; C_0=$'\e[0m'
info() { echo -e "${C_INFO} ➜ ${C_0}$*"; }
ok()   { echo -e "${C_OK} ✔ ${C_0}$*"; }
warn() { echo -e "${C_WARN} ⚠ ${C_0}$*"; }
die()  { echo -e "${C_ERR} ✖ $*${C_0}" >&2; exit 1; }
trap 'die "Failed in line $LINENO (command: $BASH_COMMAND)"' ERR

ask() {   # ask VAR "Question" DEFAULT
  local __var="$1" __q="$2" __def="$3" __ans=""
  if [[ "${UNATTENDED:-0}" == 1 || ! -t 0 ]]; then printf -v "$__var" '%s' "$__def"; return; fi
  read -r -p "  ${__q} [${__def}]: " __ans
  printf -v "$__var" '%s' "${__ans:-$__def}"
}
yesno() { # yesno "Question" default(y|n)
  local a def="$2"
  if [[ "${UNATTENDED:-0}" == 1 || ! -t 0 ]]; then [[ $def == y ]]; return; fi
  read -r -p "  $1 [$( [[ $def == y ]] && echo Y/n || echo y/N )]: " a
  a="${a:-$def}"; [[ ${a,,} == y* ]]
}

cat <<EOF

${C_B}${C_INFO}   _                    _ ____           _
  | |    ___   ___ __ _| |  _ \\ ___   __| |
  | |   / _ \\ / __/ _\` | | |_) / _ \\ / _\` |
  | |__| (_) | (_| (_| | |  __/ (_) | (_| |
  |_____\\___/ \\___\\__,_|_|_|   \\___/ \\__,_|${C_0}

  Self-hosted MP3 player for Alexa – Proxmox LXC installer

EOF

# ----------------------------------------------------------------------- checks
[[ $EUID -eq 0 ]] || die "Please run as root on the Proxmox host."
command -v pct >/dev/null && command -v pveversion >/dev/null || die "This script must run on a Proxmox VE host."
ok "Proxmox VE $(pveversion | awk -F/ '{print $2}')"

# ----------------------------------------------------------------------- defaults
NEXTID=$(pvesh get /cluster/nextid)
CTID="${CTID:-$NEXTID}"
CT_HOSTNAME="${CT_HOSTNAME:-localpod}"
CORES="${CORES:-2}"
RAM="${RAM:-1024}"
DISK="${DISK:-8}"
BRIDGE="${BRIDGE:-vmbr0}"
NET_IP="${NET_IP:-dhcp}"
NET_GW="${NET_GW:-}"
VLAN="${VLAN:-}"
MUSIC_HOST_PATH="${MUSIC_HOST_PATH:-}"
MUSIC_WRITABLE="${MUSIC_WRITABLE:-}"
PUBLIC_URL="${PUBLIC_URL:-}"
WEB_PORT="${WEB_PORT:-3000}"

mapfile -t ROOT_STORAGES < <(pvesm status -content rootdir -enabled 2>/dev/null | awk 'NR>1 {print $1}' || true)
mapfile -t TMPL_STORAGES < <(pvesm status -content vztmpl -enabled 2>/dev/null | awk 'NR>1 {print $1}' || true)
[[ ${#ROOT_STORAGES[@]} -gt 0 ]] || die "No storage for container disks (content 'rootdir') found."
[[ ${#TMPL_STORAGES[@]} -gt 0 ]] || die "No storage for templates (content 'vztmpl') found."
DEF_STORAGE="${ROOT_STORAGES[0]}"
for s in "${ROOT_STORAGES[@]}"; do [[ $s == local-lvm || $s == local-zfs ]] && DEF_STORAGE="$s"; done
STORAGE="${STORAGE:-$DEF_STORAGE}"
DEF_TSTORE="${TMPL_STORAGES[0]}"
for s in "${TMPL_STORAGES[@]}"; do [[ $s == local ]] && DEF_TSTORE="$s"; done
TEMPLATE_STORAGE="${TEMPLATE_STORAGE:-$DEF_TSTORE}"

show_settings() {
  cat <<EOF
  ${C_B}Container${C_0}   ID ${CTID} · hostname ${CT_HOSTNAME} · ${CORES} cores · ${RAM} MB RAM · ${DISK} GB on ${STORAGE}
  ${C_B}Network${C_0}     ${BRIDGE}${VLAN:+ (VLAN $VLAN)} · IP ${NET_IP}${NET_GW:+ · gateway $NET_GW}
  ${C_B}Music${C_0}       ${MUSIC_HOST_PATH:-(none – folder inside the container)}
  ${C_B}Public URL${C_0}  ${PUBLIC_URL:-(set later)}
EOF
}

# ----------------------------------------------------------------------- questions
echo "  Default settings:"
show_settings
echo
if ! yesno "Use these defaults?" y; then
  echo
  ask CTID        "Container ID" "$CTID"
  ask CT_HOSTNAME "Hostname" "$CT_HOSTNAME"
  ask CORES       "CPU cores" "$CORES"
  ask RAM         "RAM in MB" "$RAM"
  ask DISK        "Disk size in GB" "$DISK"
  echo "  Available storages: ${ROOT_STORAGES[*]}"
  ask STORAGE     "Storage for the container disk" "$STORAGE"
  ask BRIDGE      "Network bridge" "$BRIDGE"
  ask VLAN        "VLAN tag (empty = none)" "$VLAN"
  ask NET_IP      "IPv4 address in CIDR notation, or 'dhcp'" "$NET_IP"
  if [[ $NET_IP != dhcp ]]; then ask NET_GW "Gateway" "${NET_GW:-}"; fi
fi

echo
echo "  ${C_B}Music folder${C_0}: a folder on this Proxmox host that is passed into the container"
echo "  (e.g. a NAS share you added under Datacenter → Storage). Leave empty to keep the music"
echo "  inside the container (you can upload files in the web app)."
SUGGEST=()
for d in /mnt/pve/*/; do if [[ -d "$d" ]]; then SUGGEST+=("${d%/}"); fi; done
[[ ${#SUGGEST[@]} -gt 0 ]] && echo "  Mounted storages on this host: ${SUGGEST[*]}"
ask MUSIC_HOST_PATH "Music folder on the host" "$MUSIC_HOST_PATH"
if [[ -n "$MUSIC_HOST_PATH" ]]; then
  [[ -d "$MUSIC_HOST_PATH" ]] || die "Folder $MUSIC_HOST_PATH does not exist on this host."
  if [[ -z "$MUSIC_WRITABLE" ]]; then
    if yesno "Allow uploads and deleting songs from the web app (read/write)?" n; then MUSIC_WRITABLE=1; else MUSIC_WRITABLE=0; fi
  fi
fi
ask PUBLIC_URL "Public HTTPS URL, e.g. https://localpod.example.com (empty = later)" "$PUBLIC_URL"

# validation
[[ "$CTID" =~ ^[0-9]+$ ]] || die "Container ID must be a number."
if pct status "$CTID" >/dev/null 2>&1 || qm status "$CTID" >/dev/null 2>&1; then die "ID $CTID is already in use."; fi
printf '%s\n' "${ROOT_STORAGES[@]}" | grep -qx "$STORAGE" || die "Storage '$STORAGE' not found or not usable for containers."

echo
show_settings
echo
yesno "Create the container now?" y || die "Aborted."
echo

# ----------------------------------------------------------------------- template
info "Updating the template list"
pveam update >/dev/null 2>&1 || warn "pveam update failed – using the cached list"
TEMPLATE=$(pveam available -section system | awk '{print $2}' | grep -E '^debian-1[2-9]-standard_.*_amd64\.tar\.(zst|gz|xz)$' | sort -V | tail -1 || true)
[[ -n "$TEMPLATE" ]] || die "No Debian standard template found (pveam available)."
if ! pveam list "$TEMPLATE_STORAGE" | grep -q "$TEMPLATE"; then
  info "Downloading $TEMPLATE"
  pveam download "$TEMPLATE_STORAGE" "$TEMPLATE" >/dev/null
fi
ok "Template $TEMPLATE"

# ----------------------------------------------------------------------- create
NET="name=eth0,bridge=${BRIDGE},ip=${NET_IP}"
[[ -n "$NET_GW" ]] && NET+=",gw=${NET_GW}"
[[ -n "$VLAN" ]] && NET+=",tag=${VLAN}"

info "Creating container $CTID"
pct create "$CTID" "${TEMPLATE_STORAGE}:vztmpl/${TEMPLATE}" \
  --hostname "$CT_HOSTNAME" \
  --cores "$CORES" --memory "$RAM" --swap 512 \
  --rootfs "${STORAGE}:${DISK}" \
  --net0 "$NET" \
  --unprivileged 1 --features nesting=1,keyctl=1 \
  --onboot 1 --ostype debian --tags localpod \
  --description "LocalPod – self-hosted MP3 player for Alexa<br>Web app: http://<IP>:${WEB_PORT}<br>Helper inside the container: localpod help" \
  >/dev/null
ok "Container created"

MUSIC_IN_CT=""
if [[ -n "$MUSIC_HOST_PATH" ]]; then
  MP="${MUSIC_HOST_PATH},mp=/mnt/music"
  [[ "$MUSIC_WRITABLE" == 1 ]] || MP+=",ro=1"
  pct set "$CTID" -mp0 "$MP" >/dev/null
  MUSIC_IN_CT="/mnt/music"
  ok "Music folder $MUSIC_HOST_PATH mounted at /mnt/music$([[ "$MUSIC_WRITABLE" == 1 ]] || echo ' (read-only)')"
fi

info "Starting container"
pct start "$CTID"
for i in $(seq 1 45); do
  pct exec "$CTID" -- bash -c 'getent hosts deb.debian.org >/dev/null 2>&1' && break
  [[ $i -eq 45 ]] && die "Container has no network/DNS after 90 s – check bridge/IP settings."
  sleep 2
done
ok "Container is online"

# ----------------------------------------------------------------------- install
info "Installing Docker and LocalPod inside the container (this takes a few minutes)"
pct exec "$CTID" -- bash -c "export LANG=C.UTF-8 DEBIAN_FRONTEND=noninteractive; apt-get update -qq && apt-get install -y -qq curl ca-certificates >/dev/null"

ARGS=(--yes --port "$WEB_PORT" --branch "$BRANCH")
[[ -n "$MUSIC_IN_CT" ]] && ARGS+=(--music "$MUSIC_IN_CT")
[[ -n "$PUBLIC_URL" ]] && ARGS+=(--url "$PUBLIC_URL")
pct exec "$CTID" -- env LANG=C.UTF-8 LOCALPOD_BRANCH="$BRANCH" \
  bash -c "curl -fsSL '${RAW}/install/install.sh' -o /root/localpod-install.sh && bash /root/localpod-install.sh $(printf '%q ' "${ARGS[@]}")"

CT_IP=$(pct exec "$CTID" -- hostname -I 2>/dev/null | awk '{print $1}' || true)

cat <<EOF

${C_B}${C_OK}  LocalPod is ready in container ${CTID} (${CT_HOSTNAME})${C_0}

  Web app:     ${C_B}http://${CT_IP:-<container-ip>}:${WEB_PORT}${C_0}
               Register there – the first account becomes the administrator.

  Shell:       pct enter ${CTID}
  Helper:      pct exec ${CTID} -- localpod help
               (update, logs, config, reset-password …)

  Next steps:
    1. Cloudflare Tunnel: public hostname → http://${CT_IP:-<container-ip>}:${WEB_PORT}
    2. Create the Alexa skill (README → "Create the Alexa skill")
    3. pct exec ${CTID} -- localpod config    → set PUBLIC_BASE_URL and ALEXA_SKILL_ID
EOF
if [[ -n "$MUSIC_HOST_PATH" ]]; then
  echo
  warn "Unprivileged container: files in $MUSIC_HOST_PATH must be readable for 'others'"
  echo "     (e.g. chmod -R o+rX \"$MUSIC_HOST_PATH\"). For uploads the folder must be writable"
  echo "     for host UID 100000 (container root)."
fi
echo
