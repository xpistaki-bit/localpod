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
- Browser **uploads**, library search, preview player, **delete songs** (admins)
- **Accounts** with e-mail + password, first account becomes admin, user management
- **Password reset** via e-mail (optional SMTP) or on the server shell
- Secure by default: Amazon request signatures are verified, stream links are signed and expire

> The Alexa skill itself speaks **German** (`de-DE`). The web app is in English.

## How it works


<img width="1377" height="768" alt="localpod_architecture" src="https://github.com/user-attachments/assets/67feb160-bc17-4b72-a45b-719fb61a671e" />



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
| `MUSIC_WRITABLE` | `0` | `1` = allow browser uploads and deleting songs in that folder |
| `PUBLIC_URL` | – | public HTTPS address (can be set later) |
| `UNATTENDED` | `0` | `1` = no questions |

> The music folder is mounted into an *unprivileged* container. Files must be readable for "others" on the host (`chmod -R o+rX /path`); for uploads the folder must be writable for host UID 100000.

After the install: continue with **[Setup after installation](#setup-after-installation)** (Cloudflare Tunnel, Alexa skill, Skill ID).

### Any Debian / Ubuntu machine or VM

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/xpistaki-bit/localpod/master/install/install.sh)"
```

Installs Docker (if needed), clones LocalPod to `/opt/localpod`, writes `.env`, starts the container and installs the `localpod` helper command. Options: `--music /path --url https://… --port 3000 --dir /opt/localpod --yes`.

### The `localpod` helper

Both installers add a small helper (inside the LXC: `pct enter <CTID>` or `pct exec <CTID> -- localpod …`):

```bash
localpod update                         # pull the latest version from GitHub and rebuild
localpod version                        # installed version (also shown at the bottom of the sidebar)
localpod config                         # edit .env (PUBLIC_BASE_URL, ALEXA_SKILL_ID, …) and apply
localpod logs | status | restart
localpod reset-password you@example.com # forgot your password
localpod list-users | create-user | set-admin | delete-user
```

---

## Setup after installation

These steps are the same for every installation method. You need about 15 minutes.

### Why LocalPod must be reachable from the internet – even if your Echos are at home

Your Echo does not talk to LocalPod directly. When you say *„Alexa, sage Local Pod, spiele …“*:

1. The Echo sends your voice to **Amazon's cloud**.
2. Amazon's cloud calls your server at `https://<your-domain>/alexa` to ask what to do. **This request comes from the internet**, so your server must be reachable there with a valid HTTPS certificate.
3. Your server answers with a signed link to the MP3, and the Echo then downloads the music from that HTTPS link.

There is no way around step 2 for a custom skill, so a public HTTPS address is required. A **Cloudflare Tunnel** provides this without opening ports on your router. Only the skill endpoint and the signed, expiring music links are usable without a login; the web app is protected by your account.

### Step 1 – Publish LocalPod with a Cloudflare Tunnel

You need: a domain in your Cloudflare account and the **IP of the LocalPod container/host** (printed by the installer, or `pct exec <CTID> -- hostname -I` on the Proxmox host). Below, `192.168.50.168` and `localpod.example.com` are examples.

**Way A – you already run the Home Assistant *Cloudflared* add-on** (tunnel managed by the add-on):

1. Home Assistant → **Settings → Add-ons → Cloudflared → Configuration**.
2. Add the hostname under *Additional hosts* (YAML mode: ⋮ → *Edit in YAML*):
   ```yaml
   additional_hosts:
     - hostname: localpod.example.com
       service: http://192.168.50.168:3000
   ```
3. **Save** and **restart** the add-on. It creates the DNS record in Cloudflare automatically.

> If the add-on configuration contains a `tunnel_token`, the tunnel is managed in the Cloudflare dashboard and `additional_hosts` is ignored – use Way B with that tunnel.

**Way B – Cloudflare dashboard** (existing or new tunnel):

1. <https://dash.cloudflare.com> → **Zero Trust → Networks → Tunnels** → select your tunnel (or *Create a tunnel* → *Cloudflared*, and install the connector it shows).
2. **Routes** tab (older dashboards: *Public Hostname*) → **Add route → Published application**.
3. *Subdomain* `localpod`, *Domain* `example.com`, *Service type* **HTTP**, *URL* `192.168.50.168:3000` → **Save**. Cloudflare creates the DNS record automatically.

**Way C – dedicated tunnel next to LocalPod** (manual Docker install only): create a tunnel in the dashboard, copy its token into `CLOUDFLARE_TUNNEL_TOKEN` in `.env`, run `docker compose --profile tunnel up -d` and use the service URL `http://localpod:3000`.

**Test:** on your phone with Wi-Fi switched off, open `https://localpod.example.com/health` → it must show `{"ok":true}`.

Pitfalls:
- Do **not** put Cloudflare Access (login wall) in front of `/alexa`, `/stream/*` and `/cover/*` – Amazon cannot log in. If you protect the web app with Access, add a *Bypass* policy for these paths.
- **Country restrictions / WAF rules** block Amazon – see the next section.

#### Country restrictions (Cloudflare WAF) – important

Many people restrict their domain to a few countries with a Cloudflare custom rule (action *Managed Challenge* or *Block*). **Amazon's servers are in other countries** – for German skills the requests to `/alexa` come from Amazon data centres in **Ireland** (in tests: `54.239.x.x`, `54.240.x.x`), partly from the US. Amazon cannot solve a challenge, so the skill fails:

- the Alexa simulator shows *„Bei der Antwort des angeforderten Skill ist ein Problem aufgetreten“*,
- the *JSON Output* column stays empty,
- `localpod logs` shows nothing,
- Cloudflare → **Security → Analytics → Events** lists *Managed Challenge* / *Block* for `localpod.example.com` from Ireland.

**Fix:** exempt only the three paths Amazon needs – the web app keeps the country check.

1. Cloudflare → your domain → **Security → Security rules** (older dashboards: *Security → WAF → Custom rules*) – works on the Free plan.
2. Open your country rule → **Edit expression**.
3. Keep your existing expression in parentheses and append:
   ```
   and not (http.host eq "localpod.example.com" and (starts_with(http.request.uri.path, "/alexa") or starts_with(http.request.uri.path, "/stream/") or starts_with(http.request.uri.path, "/cover/")))
   ```
   Example – a rule that only allows Germany and Greece:
   ```
   (not ip.src.country in {"DE" "GR"}) and not (http.host eq "localpod.example.com" and (starts_with(http.request.uri.path, "/alexa") or starts_with(http.request.uri.path, "/stream/") or starts_with(http.request.uri.path, "/cover/")))
   ```
4. **Save / Deploy**, then test again with `öffne local pod`.

This is safe: `/alexa` only accepts requests signed by Amazon, and `/stream/` and `/cover/` only serve signed, expiring links. The Echo devices download the music themselves; at home they come from your own (allowed) IP anyway.

### Step 2 – Create the Alexa skill

Open <https://developer.amazon.com/alexa/console/ask> and sign in with the **same Amazon account as your Echo devices**.

**2.1 Create the skill** – **Create Skill**:
- Name: `Local Pod`, primary locale: **German (DE)**
- Type of experience: *Other* → model **Custom** → hosting **Provision your own** → **Start from scratch** → **Create Skill**

You are now on the **Build** tab. All following settings are in the **left menu under CUSTOM**:

| What | Left menu path | What to do |
|---|---|---|
| Interaction model | **Interaction Model → JSON Editor** | Delete the content, paste [`skill-package/interactionModels/custom/de-DE.json`](skill-package/interactionModels/custom/de-DE.json), click **Save** |
| Invocation name (check only) | **Invocations → Skill Invocation Name** | Shows `local pod` after the JSON import. Change it here if Alexa mishears it, e.g. `meine musikbox` |
| Audio playback | **Interfaces** | Switch on **Audio Player**, click **Save** |
| Skill ID | **Endpoint** | The ID is only shown while **AWS Lambda ARN** is selected: click *AWS Lambda ARN* (don't save), next to *Your Skill ID* click **Copy to Clipboard** – needed in step 3 |
| Your server | **Endpoint** | Now select **HTTPS**. Only fill in the first row: *Default Region* `https://localpod.example.com/alexa`, *Select SSL certificate type*: *"My development endpoint is a sub-domain of a domain that has a wildcard certificate from a certificate authority"*. Leave *North America*, *Europe and India* and *Far East* empty. Click **Save Endpoints** (top right) |

Then click **Build skill** (button at the top of the Build page, or under *Interaction Model*). Wait until *Build Successful* appears. Build again whenever you change the JSON, the invocation name or the interfaces.

> **Where is the Skill ID?** It belongs to the skill, not to the endpoint type. On the **Endpoint** page it is only displayed while *AWS Lambda ARN* is selected – select it just to copy the ID, then switch back to *HTTPS*. Alternatively: **Your Skills** at the top of the console → **Copy Skill ID** below the skill name. It looks like `amzn1.ask.skill.1a2b3c4d-…`.

**2.2 Enable testing** – top menu **Test** → set *Skill testing is enabled in* from *Off* to **Development**.

### Step 3 – Tell LocalPod its public URL and the Skill ID

LocalPod reads its settings from the file **`.env`**. Two values are needed:

| Setting | Example | Why |
|---|---|---|
| `PUBLIC_BASE_URL` | `https://localpod.example.com` | LocalPod builds the music links for the Echo from it |
| `ALEXA_SKILL_ID` | `amzn1.ask.skill.1a2b…` | LocalPod then only accepts requests from **your** skill |

**Installed with the Proxmox or Debian installer** – use the helper, you never have to touch Docker yourself:

```bash
# on the Proxmox host
pct enter 109          # 109 = your container ID
localpod config        # opens .env in the editor
```

Change the two lines, save with **Ctrl+O, Enter**, quit with **Ctrl+X**. `localpod config` restarts LocalPod with the new settings automatically. Leave the container with `exit`.

> **Why Docker inside an LXC?** The LXC container is just the small Linux machine. Inside it, LocalPod runs as a Docker container – that makes installing and updating the same everywhere (`localpod update` pulls the new version and rebuilds it). The installer set up both; the `localpod` command is a shortcut for the Docker commands, so you don't need to use `docker compose` directly. The files are in `/opt/localpod` inside the LXC.

**Manual installation:** edit `.env` in the project folder and run `docker compose up -d`.

### Step 4 – Test

1. Developer console → **Test** tab → type or say `öffne local pod` → you should hear the greeting.
2. Create a playlist in the web app, then say to your Echo: *„Alexa, sage Local Pod, spiele die Playlist …“*.

The skill is now available on every Echo linked to this Amazon account (Alexa app → *More → Skills & Games → Your Skills → Dev*). There is no need to publish it. Other Amazon accounts can be invited as beta testers under **Distribution → Availability**.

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
| `PUBLIC_BASE_URL` | `https://localpod.example.com` | Public HTTPS address (see [Setup](#setup-after-installation)) |
| `ALEXA_SKILL_ID` | `amzn1.ask.skill.…` | Fill in after creating the skill ([Setup](#setup-after-installation)) |

All other options are documented in [`.env.example`](.env.example).

### 3. Start

```bash
docker compose up -d --build
docker compose logs -f localpod
```

Open `http://<host-ip>:3000`. On the very first visit you are asked to **register** – this first account becomes the **administrator**. Afterwards self-registration is closed (change with `REGISTRATION=open|closed`); add more people under **My Account → Users**.

### 4. Cloudflare Tunnel, Alexa skill and Skill ID

Follow **[Setup after installation](#setup-after-installation)** – it is the same for all installation methods.

### 5. Add music and playlists

- Copy files into your music folder and press **Rescan** in the *Library* (it also rescans hourly) – or upload in the browser.
- Administrators can delete a song via the **⋮** menu in the *Library*. This removes the file from the music folder and from all playlists (the folder must be writable for LocalPod).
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

## Home Assistant: start a playlist automatically

With the [Alexa Media Player](https://github.com/alandtse/alexa_media_player) integration, Home Assistant can send a text command to an Echo as if it had been spoken. Example action – e.g. in a presence automation for the guest toilet:

```yaml
action: media_player.play_media
target:
  entity_id: media_player.echo_gwc
data:
  media:
    media_content_type: custom
    media_content_id: sage local pod spiele die playlist GWC
```

Stop it again with `media_content_id: pause`. To start the music without Alexa saying „Ich spiele die Playlist …“, switch off **Settings → Announce what is played**. Use the playlist name exactly as in the web app (text commands are not misheard, so no voice alias is needed).

## Uploading from other tools (e.g. tubepod)

Other programs in your network can put MP3s into LocalPod through the same web API the browser uses – for example **tubepod**, a self-hosted converter that uploads its results directly into a LocalPod playlist.

**1. Music folder must be writable.** Uploads are written to `uploads/<sub-folder>/` inside the music folder.
- Music inside the container (installer default, no host folder): nothing to do.
- Host folder mounted read-only (`MUSIC_WRITABLE=0` in the Proxmox installer): remount it writable on the Proxmox host and restart the container:
  ```bash
  pct config 109 | grep ^mp0                       # e.g. mp0: /mnt/pve/nas/music,mp=/mnt/music,ro=1
  pct set 109 -mp0 /mnt/pve/nas/music,mp=/mnt/music # same line without ro=1
  pct reboot 109
  ```
  In an unprivileged container the folder must also be writable for host UID 100000 (container root).
- Manual Docker install: remove `:ro` from the music volume in `docker-compose.yml`.

**2. Create a dedicated account** for the tool – a normal (non-admin) account is enough; addresses without a dot such as `tubepod@local` are allowed:
- Web app: **My Account → Add user** (as administrator), or
- CLI: `pct exec 109 -- localpod create-user tubepod@local 'a-long-password'`

**3. Configure the tool** with the LAN address of LocalPod and that account, e.g. for tubepod in `/etc/tubepod.env`:
```ini
LOCALPOD_URL=http://192.168.50.168:3000   # LocalPod as reachable from the tool
LOCALPOD_EMAIL=tubepod@local
LOCALPOD_PASSWORD=a-long-password
LOCALPOD_FOLDER=youtube                   # → uploads/youtube/
```
Tip: a *folder playlist* on `uploads/youtube` automatically contains everything the tool uploads.

**API used** (all requests need the header `X-Requested-With: localpod`; the session cookie comes from the login):

| Request | Purpose |
|---|---|
| `POST /api/auth/login` `{"email","password"}` | sign in, returns the session cookie |
| `POST /api/upload?folder=<sub-folder>` (multipart field `files`) | upload MP3/M4A/AAC, returns `{"uploaded":["uploads/<sub-folder>/<file>"]}` and starts a library scan |
| `GET /api/tracks/<id>` | check whether the scan has picked up the file; `id` = first 16 hex characters of SHA-1 of the relative path |
| `POST /api/rescan` | start a scan manually |
| `GET/POST /api/playlists`, `GET/PUT /api/playlists/<id>` | list, create and update playlists (`trackIds` = manual track list) |

## Settings in the web app (administrators)

**Settings** in the sidebar (visible for administrators only) shows the options that make sense to change at runtime. Changes take effect **immediately, without a restart**:

| Group | Settings |
|---|---|
| Alexa & network | `PUBLIC_BASE_URL`, `ALEXA_SKILL_ID`, `SKILL_NAME`, `ANNOUNCE_PLAYBACK` (switch off *Announce what is played* to start the music without „Ich spiele …“), `STREAM_TTL_HOURS` |
| Library | `SCAN_INTERVAL_MIN`, `UPLOAD_SUBDIR` |
| Accounts | `REGISTRATION`, `SESSION_DAYS` |
| E-mail | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `APP_URL` – with a *Send test e-mail* button |
| Diagnostics | `LOG_ALEXA` |

- **Precedence:** a value set in the web app overrides `.env`. Each setting shows where its value comes from (*set here*, *from .env*, *default*); **Reset** removes the web value so `.env` applies again. If a change in `.env` (`localpod config`) seems to have no effect, check whether the setting is marked *set here*.
- The page also shows a **live log** (the same output as `localpod logs`) and system information (version, folders, number of tracks, whether the Amazon signature check is on). Turn on *Log Alexa requests* to watch requests from your Echo devices.
- Not changeable in the web app (stay in `.env`, need a restart): `PORT`/`HOST_PORT`, `MUSIC_PATH`/`MUSIC_DIR`, `DATA_DIR`, `ALEXA_VERIFY_SIGNATURE`, `STREAM_SECRET`, `ADMIN_EMAIL`/`ADMIN_PASSWORD`.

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

## Changing the container's IP address (DHCP → static)

The Proxmox installer uses DHCP by default. A fixed address is recommended, because the Cloudflare Tunnel route points to the IP.

**Option A – DHCP reservation in the router (simplest).** Keep DHCP and let the router always give the container the same address (FRITZ!Box: *Home Network → Network → container → Edit → "Always assign this network device the same IPv4 address"*). Nothing has to change in Proxmox.

**Option B – static IP in Proxmox (CLI on the Proxmox host).** Example for container `109`, new address `192.168.50.20`, gateway `192.168.50.1`:

1. Show the current network settings and note the `hwaddr` (MAC address) and any other options such as `firewall=1`:
   ```bash
   pct config 109 | grep ^net0
   # net0: name=eth0,bridge=vmbr0,firewall=1,hwaddr=BC:24:11:D4:BA:AC,ip=dhcp,type=veth
   ```
2. Set the static address – **repeat `hwaddr` and the other options**, otherwise Proxmox generates a new MAC address:
   ```bash
   pct set 109 -net0 name=eth0,bridge=vmbr0,firewall=1,hwaddr=BC:24:11:D4:BA:AC,ip=192.168.50.20/24,gw=192.168.50.1,type=veth
   ```
   Pick an address **outside the DHCP range** of your router so it is never handed out twice. `/24` is the subnet (255.255.255.0).
3. Optional – DNS server (without this setting the container uses the Proxmox host's DNS):
   ```bash
   pct set 109 -nameserver 192.168.50.1
   ```
4. Restart the container and check the address:
   ```bash
   pct reboot 109
   pct exec 109 -- hostname -I
   curl -s http://192.168.50.20:3000/health      # → {"ok":true,...}
   ```

In the web UI the same is possible under *Container → Network → eth0 → Edit → IPv4: Static*.

**After the change – what has to be updated:**

| Where | What |
|---|---|
| **Cloudflare Tunnel route** | Service URL `http://<new-IP>:3000` (dashboard: *Zero Trust → Networks → Tunnels → your tunnel → Routes → edit*; HA add-on: `additional_hosts` → `service`) |
| Bookmarks for the web app in the LAN | `http://<new-IP>:3000` |
| LocalPod `.env`, Alexa skill, Home Assistant automations | **nothing** – they use the domain name / the Echo, not the IP |

Test: `https://localpod.example.com/health` from outside must return `{"ok":true}` again.

## Updating

Installed with one of the scripts:

```bash
pct exec <CTID> -- localpod update # from the Proxmox host
localpod update                    # or inside the container
```

`localpod update` checks GitHub for a new version, pulls it, rebuilds the Docker container and prints e.g. `LocalPod updated: v1.0.0 → v1.1.0`. Your accounts, playlists and settings (`.env`, `data/`) are kept. The installed version is shown at the bottom of the sidebar in the web app (click it to open the GitHub repository); see [CHANGELOG.md](CHANGELOG.md) for what changed.

> **Installed before v1.1.0?** Run `pct exec <CTID> -- localpod update` once, then `pct exec <CTID> -- bash /opt/localpod/install/localpod.sh self-install`. This switches the `localpod` command to the version in the repository, so future helper improvements arrive with `localpod update` as well.

Manual installation:

```bash
cd localpod
git pull
docker compose up -d --build
```

Your accounts, playlists and playback state live in `./data` – back up this folder. The music folder is never modified except by browser uploads (into `uploads/`).

## Security

Only these paths are usable without signing in – everything else (web app, `/api`) requires an account:

| Path | Protection |
|---|---|
| `/alexa` | Amazon's request signature and timestamp are verified; with `ALEXA_SKILL_ID` set only your skill is accepted |
| `/stream/…`, `/cover/…` | HMAC-signed links that expire after `STREAM_TTL_HOURS` (48 h); only Alexa receives them |
| `/health` | Returns only `{"ok":true}` and the version |

Accounts: passwords hashed with scrypt, HttpOnly/SameSite session cookies, CSRF protection, login attempts limited per client IP (Cloudflare's `CF-Connecting-IP`) and per account. The first registered account becomes admin and registration then closes – **register right after installing**. For an extra layer, put Cloudflare Access in front of the web app with a *Bypass* policy for `/alexa`, `/stream/*`, `/cover/*` and `/health`, or restrict the web app with WAF rules while exempting those paths.

## Limitations

- **Alexa+ (Early Access, Germany, as of November 2026):** on devices running Alexa+ the skill is rejected with *„Das wird auf diesem Gerät leider nicht unterstützt“* – the request never reaches LocalPod (nothing in the log), and „spiele …“ is often sent to Spotify/Amazon Music instead. On Echo devices with the classic Alexa the skill works. Options: use LocalPod on devices without Alexa+, switch back with „Alexa, beende Alexa+“, or wait for Amazon to fix it (give feedback with thumbs down in the Alexa app). Renaming the skill does not help.
- **Starting on another device** („… auf Echo Küche“) is not possible with custom skills – a skill always plays on the device you speak to. Use Home Assistant to send the command to a specific Echo (see above).
- The skill name is required to start playback ("Alexa, spiele Sommer" alone won't work). Hooking into Alexa's native music commands requires Amazon's Music Skill API, which is only available to music providers.
- Alexa does not support multi-room speaker groups for custom skills – playback is always on one Echo.
- Formats: MP3, AAC/M4A, 16–384 kbit/s. Convert FLAC/WAV first.

## Troubleshooting

| Symptom | Check |
|---|---|
| "There was a problem with the requested skill's response" | Tunnel/endpoint reachable? `ALEXA_SKILL_ID` correct? |
| Alexa says "Ich spiele …" but nothing plays | `PUBLIC_BASE_URL` wrong, or `/stream` blocked by Cloudflare Access/WAF. Logs show `Wiedergabe fehlgeschlagen`. |
| HTTP 400 on `/alexa` for real requests | Container clock is off (timestamps may differ by max. 150 s). |
| Want to see what happens | **Settings → Log Alexa requests**, then watch the log on the same page (or `localpod logs`) |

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
│  ├─ src/settings.js     settings changeable in the web app (Settings page)
│  ├─ src/logbuffer.js    in-memory log for the Settings page
│  ├─ src/cli.js          command line (password reset, users)
│  └─ public/             web app (images in public/img)
├─ install/
│  ├─ install-proxmox.sh  Proxmox VE: creates the LXC container and installs everything
│  ├─ install.sh          Debian/Ubuntu installer (also used inside the container)
│  └─ localpod.sh         the `localpod` helper command (update, config, logs, …)
├─ skill-package/         skill manifest + German interaction model
└─ docs/                  screenshots, German guide
```


Local Pod is not affiliated with or endorsed by Amazon. Alexa and Echo are trademarks of Amazon.com, Inc.
