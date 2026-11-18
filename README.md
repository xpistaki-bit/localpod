# Local Pod – play your own MP3s on Alexa

**Local Pod** is a self-hosted Alexa skill plus a small web app. It streams MP3, M4A and AAC files from **your own storage** (NAS, Proxmox container, any mounted folder – even Google Drive via rclone) to your Echo devices. You manage playlists in the browser and start them by voice:

> „Alexa, sage Local Pod, spiele die Playlist Sommer“

No subscription, no cloud storage, no limits on playlists or files.

![Landing page](docs/images/landing.png)

| Playlists | Playlist editor | Recently played |
|---|---|---|
| ![Playlists](docs/images/playlists.png) | ![Editor](docs/images/editor.png) | ![Recent](docs/images/recent.png) |

## Features

- **Playlists by voice** – plus automatic fallback to album, artist or folder names
- **Folder playlists** that update themselves when you add files
- **Resume where you left off**, per Echo device
- Next / previous / shuffle / repeat, Echo buttons and Echo Show cover art
- **Recently played** history
- Browser **uploads**, library search, preview player
- **Accounts** with e-mail + password, first account becomes admin, user management
- **Password reset** via e-mail (optional SMTP) or on the server shell
- Secure by default: Amazon request signatures are verified, stream links are signed and expire

> The Alexa skill itself speaks **German** (`de-DE`). The web app is in English.

## How it works

```
 "Alexa, sage Local Pod,              ┌──────────── Docker host (e.g. Proxmox LXC/VM) ───────────┐
  spiele die Playlist Sommer"         │  localpod container (port 3000)                          │
        │                             │   ├─ /alexa        skill backend (Amazon-signed requests)│
        ▼                             │   ├─ /stream/:id   MP3 stream (signed, expiring URLs)    │
  Amazon Alexa cloud ──HTTPS──► Cloudflare Tunnel ──►  ├─ /cover/:id    album art              │
        ▲                             │   └─ /, /api       web app (sign-in required)            │
        │ fetches MP3 over HTTPS      │  /music  ◄── your music folder (NFS/SMB/disk/rclone)     │
  Echo ◄┘                             │  /data   ◄── SQLite: accounts, playlists, playback state │
                                      └──────────────────────────────────────────────────────────┘
```

**Important:** Alexa never reads files from your home network directly. Amazon's cloud downloads the audio over the internet, so the server **must be reachable via HTTPS with a valid certificate**. A Cloudflare Tunnel does this without opening ports on your router.

---

## Quick install

### Proxmox VE (one command)

Run this in the **Proxmox host shell** (Datacenter → your node → Shell):

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/xpistaki-bit/localpod/master/install/install-proxmox.sh)"
```

The script

- creates an **unprivileged Debian LXC container** (2 cores, 1 GB RAM, 8 GB disk, DHCP – all adjustable, or accept the defaults),
- optionally passes a **music folder of the Proxmox host** into the container (e.g. a NAS share added under *Datacenter → Storage*, mounted at `/mnt/pve/<name>`),
- installs Docker and LocalPod inside the container and starts it,
- prints the address of the web app.

Settings can be preset for unattended installs:

```bash
CTID=120 MUSIC_HOST_PATH=/mnt/pve/nas/music PUBLIC_URL=https://localpod.example.com UNATTENDED=1 \
  bash -c "$(curl -fsSL https://raw.githubusercontent.com/xpistaki-bit/localpod/master/install/install-proxmox.sh)"
```

| Variable | Default | |
|---|---|---|
| `CTID` | next free ID | container ID |
| `CT_HOSTNAME` | `localpod` | |
| `CORES` / `RAM` / `DISK` | `2` / `1024` / `8` | MB RAM, GB disk |
| `STORAGE` | `local-lvm` (or first available) | container disk storage |
| `BRIDGE` / `VLAN` | `vmbr0` / – | |
| `NET_IP` / `NET_GW` | `dhcp` / – | e.g. `192.168.1.50/24` and `192.168.1.1` |
| `MUSIC_HOST_PATH` | – | host folder mounted to `/mnt/music` |
| `MUSIC_WRITABLE` | `0` | `1` = allow browser uploads into that folder |
| `PUBLIC_URL` | – | public HTTPS address (can be set later) |
| `UNATTENDED` | `0` | `1` = no questions |

> The music folder is mounted into an *unprivileged* container. Files must be readable for "others" on the host (`chmod -R o+rX /path`); for uploads the folder must be writable for host UID 100000.

After the install: continue with [Cloudflare Tunnel](#4-make-it-reachable-over-https-cloudflare-tunnel) and [Create the Alexa skill](#5-create-the-alexa-skill).

### Any Debian / Ubuntu machine or VM

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/xpistaki-bit/localpod/master/install/install.sh)"
```

Installs Docker (if needed), clones LocalPod to `/opt/localpod`, writes `.env`, starts the container and installs the `localpod` helper command. Options: `--music /path --url https://… --port 3000 --dir /opt/localpod --yes`.

### The `localpod` helper

Both installers add a small helper (inside the LXC: `pct enter <CTID>` or `pct exec <CTID> -- localpod …`):

```bash
localpod update                         # pull the latest version and rebuild
localpod config                         # edit .env (PUBLIC_BASE_URL, ALEXA_SKILL_ID, …) and apply
localpod logs | status | restart
localpod reset-password you@example.com # forgot your password
localpod list-users | create-user | set-admin | delete-user
```

---

## Manual installation from GitHub

### Requirements

- A Linux host with **Docker** and the **Docker Compose plugin** (a Proxmox LXC or VM works great)
- Your music in a folder the host can read (local disk, NFS/SMB mount, rclone mount)
- A domain on **Cloudflare** (free plan is fine) – or any other way to expose HTTPS with a valid certificate
- An **Amazon developer account** (free) using the **same Amazon account as your Echo devices**

### 1. Prepare the host (Proxmox example)

Create a Debian 12 LXC (enable *Options → Features → nesting* and *keyctl*) or a VM, then:

```bash
apt update && apt install -y git curl
curl -fsSL https://get.docker.com | sh
```

Mount your music, for example at `/mnt/music`:

- **VM:** add an NFS or CIFS mount to `/etc/fstab`.
- **Unprivileged LXC:** mount the share on the Proxmox **host** and pass it through:
  ```bash
  # on the Proxmox host – 105 is your container ID
  pct set 105 -mp0 /mnt/pve/nas-music,mp=/mnt/music
  ```
  Files must be readable inside the container (world-readable is enough for playback).
- **Google Drive:** `rclone mount gdrive:Music /mnt/music --vfs-cache-mode full --allow-other`

### 2. Clone and configure (manual)

```bash
git clone https://github.com/xpistaki-bit/localpod.git
cd localpod
cp .env.example .env
nano .env
```

Set at least:

| Variable | Example | Purpose |
|---|---|---|
| `MUSIC_PATH` | `/mnt/music` | Music folder on the host |
| `PUBLIC_BASE_URL` | `https://localpod.example.com` | Public HTTPS address (step 4) |
| `ALEXA_SKILL_ID` | `amzn1.ask.skill.…` | Fill in after step 5 |

All other options are documented in [`.env.example`](.env.example).

### 3. Start

```bash
docker compose up -d --build
docker compose logs -f localpod
```

Open `http://<host-ip>:3000`. On the very first visit you are asked to **register** – this first account becomes the **administrator**. Afterwards self-registration is closed (change with `REGISTRATION=open|closed`); add more people under **My Account → Users**.

### 4. Make it reachable over HTTPS (Cloudflare Tunnel)

Create a public hostname, e.g. `localpod.example.com` → `http://<host-ip>:3000`.

- **Reuse an existing tunnel** – e.g. the Home Assistant *Cloudflared* add-on:
  ```yaml
  additional_hosts:
    - hostname: localpod.example.com
      service: http://192.168.1.50:3000
  ```
  For dashboard-managed tunnels add it under *Zero Trust → Networks → Tunnels → Public Hostnames*.
- **Dedicated tunnel:** create a tunnel in the Zero Trust dashboard, put its token into `CLOUDFLARE_TUNNEL_TOKEN` and run `docker compose --profile tunnel up -d` (service URL: `http://localpod:3000`).

Check from outside your network (e.g. phone on mobile data): `https://localpod.example.com/health` must return `{"ok":true}`.

Pitfalls:
- Do **not** put Cloudflare Access (login wall) in front of `/alexa`, `/stream/*` and `/cover/*` – Alexa cannot log in. If you want Access for the web app, add a *Bypass* policy for these paths.
- *Bot Fight Mode* can block Amazon's requests – add a WAF skip rule for these paths if playback fails.

### 5. Create the Alexa skill

1. Go to <https://developer.amazon.com/alexa/console/ask> (same Amazon account as your Echos) → **Create Skill**
   - Name: *Local Pod*, primary locale: **German (DE)**
   - Experience: *Other* → model **Custom** → hosting **Provision your own** → template **Start from scratch**
2. **Interaction Model → JSON Editor:** paste [`skill-package/interactionModels/custom/de-DE.json`](skill-package/interactionModels/custom/de-DE.json) → *Save* → *Build skill*
3. **Interfaces:** enable **Audio Player** → *Save* → *Build skill* again
4. **Endpoint:** *HTTPS*, default region `https://localpod.example.com/alexa`, certificate option *"My development endpoint is a sub-domain of a domain that has a wildcard certificate from a certificate authority"* → *Save*
5. Copy the **Skill ID** into `ALEXA_SKILL_ID` in `.env` and restart: `docker compose up -d`
6. **Test** tab → set *Skill testing is enabled in* to **Development**. Type `öffne local pod` in the simulator – you should hear the greeting.

That's it – the skill is now available on every Echo linked to that Amazon account (Alexa app → *More → Skills & Games → Your Skills → Dev*). There is no need to publish it. To give other Amazon accounts access, invite them as beta testers under *Distribution → Availability*.

Tip: if Alexa mishears "local pod", change `invocationName` in the JSON (e.g. `meine musikbox`) and rebuild.

### 6. Add music and playlists

- Copy files into your music folder and press **Rescan** in the *Library* (it also rescans hourly) – or upload in the browser.
- **Playlists → Create new Playlist**, then add tracks from the library and/or include a whole folder.
- Add **voice aliases** if Alexa understands a name differently (e.g. "Achtziger" for "80er").

---

## Voice commands (German)

| Say | Result |
|---|---|
| „Alexa, öffne Local Pod“ | Greeting, lists playlists, asks what to play |
| „Alexa, sage Local Pod, spiele die Playlist Sommer“ | Play a playlist |
| „Alexa, sage Local Pod, spiele AC DC“ | Album / artist / folder if no playlist matches |
| „Alexa, sage Local Pod, spiele alles“ | Whole library, shuffled |
| „Alexa, frage Local Pod, welche Playlists es gibt“ | List playlists |
| „Alexa, frage Local Pod, was läuft“ | Current track |
| „Alexa, Pause“ / „Alexa, weiter“ | Pause / resume at the same position |
| „Alexa, nächster Titel“ / „Alexa, zurück“ | Skip |
| „Alexa, Zufallswiedergabe an/aus“ | Shuffle |
| „Alexa, Wiederholung an/aus“ | Loop |

Playback commands work without the skill name while Local Pod is playing.

## Accounts and password reset

- The first registered account is the administrator. Admins can add users, grant admin rights and delete users under **My Account**.
- **Forgot password with e-mail:** configure `SMTP_*` in `.env`. "Forgot password?" then sends a reset link that is valid for one hour.
- **Forgot password without e-mail** (always works) – installed with a script: `localpod reset-password you@example.com`. Manual installation – use the CLI on the server:

```bash
docker compose exec localpod node src/cli.js reset-password you@example.com            # prints a random password
docker compose exec localpod node src/cli.js reset-password you@example.com NewPass123  # sets this one
docker compose exec localpod node src/cli.js list-users
docker compose exec localpod node src/cli.js create-user friend@example.com --admin
docker compose exec localpod node src/cli.js set-admin friend@example.com off
docker compose exec localpod node src/cli.js delete-user friend@example.com
```

Resetting a password signs that account out on all devices.

## Updating

Installed with one of the scripts:

```bash
localpod update                    # inside the container / on the host
pct exec <CTID> -- localpod update # from the Proxmox host
```

Manual installation:

```bash
cd localpod
git pull
docker compose up -d --build
```

Your accounts, playlists and playback state live in `./data` – back up this folder. The music folder is never modified except by browser uploads (into `uploads/`).

## Limitations

- The skill name is required to start playback ("Alexa, spiele Sommer" alone won't work). Hooking into Alexa's native music commands requires Amazon's Music Skill API, which is only available to music providers.
- Alexa does not support multi-room speaker groups for custom skills – playback is always on one Echo.
- Formats: MP3, AAC/M4A, 16–384 kbit/s. Convert FLAC/WAV first.

## Troubleshooting

| Symptom | Check |
|---|---|
| "There was a problem with the requested skill's response" | Tunnel/endpoint reachable? `ALEXA_SKILL_ID` correct? |
| Alexa says "Ich spiele …" but nothing plays | `PUBLIC_BASE_URL` wrong, or `/stream` blocked by Cloudflare Access/WAF. Logs show `Wiedergabe fehlgeschlagen`. |
| HTTP 400 on `/alexa` for real requests | Container clock is off (timestamps may differ by max. 150 s). |
| Want to see what happens | `LOG_ALEXA=true`, then `docker compose logs -f localpod` |

## Development

```bash
cd server
npm install
MUSIC_DIR=~/Musik DATA_DIR=./data PUBLIC_BASE_URL=https://example.com ALEXA_VERIFY_SIGNATURE=false npm start
```

Node.js ≥ 20. No build step – the web app is plain HTML/CSS/JS in `server/public`.

```
localpod/
├─ docker-compose.yml, .env.example
├─ server/
│  ├─ src/index.js        routes
│  ├─ src/skill.js        Alexa intents + AudioPlayer events
│  ├─ src/player.js       queue, shuffle/loop, play directives, history
│  ├─ src/playlists.js    playlists + fuzzy voice matching
│  ├─ src/library.js      library scan (ID3 tags)
│  ├─ src/users.js        accounts, sessions, reset tokens
│  ├─ src/auth.js         auth API, CSRF and rate limiting
│  ├─ src/cli.js          command line (password reset, users)
│  └─ public/             web app (images in public/img)
├─ install/
│  ├─ install-proxmox.sh  Proxmox VE: creates the LXC container and installs everything
│  └─ install.sh          Debian/Ubuntu installer (also used inside the container)
├─ skill-package/         skill manifest + German interaction model
└─ docs/                  screenshots, German guide
```


Local Pod is not affiliated with or endorsed by Amazon. Alexa and Echo are trademarks of Amazon.com, Inc.
