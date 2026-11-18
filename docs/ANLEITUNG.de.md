# Local Pod – Kurzanleitung (Deutsch)

Ausführliche Doku: [README.md](../README.md) (Englisch). Hier die Schritte in Kurzform.

## Installation auf Proxmox (ein Befehl)

In der Shell des Proxmox-Hosts:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/xpistaki-bit/localpod/master/install/install-proxmox.sh)"
```

Das Skript legt einen unprivilegierten Debian-LXC-Container an, bindet auf Wunsch einen Musikordner des Hosts ein (z. B. `/mnt/pve/nas-musik`), installiert Docker und LocalPod und zeigt am Ende die Adresse der Weboberfläche. Danach weiter mit Cloudflare Tunnel und Alexa-Skill (unten).

Hilfsbefehl im Container (`pct enter <CTID>` oder `pct exec <CTID> -- localpod …`):

```bash
localpod update                          # neue Version holen und neu bauen
localpod config                          # .env bearbeiten (PUBLIC_BASE_URL, ALEXA_SKILL_ID) und anwenden
localpod logs
localpod reset-password du@example.de    # Passwort vergessen
```

Auf einem beliebigen Debian/Ubuntu-Rechner: `bash -c "$(curl -fsSL https://raw.githubusercontent.com/xpistaki-bit/localpod/master/install/install.sh)"`

## Manuelle Installation

```bash
# auf dem Docker-Host (z. B. Proxmox-LXC mit nesting=1, keyctl=1)
apt update && apt install -y git curl && curl -fsSL https://get.docker.com | sh

git clone https://github.com/xpistaki-bit/localpod.git
cd localpod
cp .env.example .env
nano .env          # MUSIC_PATH, PUBLIC_BASE_URL (später ALEXA_SKILL_ID)
docker compose up -d --build
```

Weboberfläche: `http://<IP>:3000`. Beim ersten Aufruf registrierst du dich – **das erste Konto wird Administrator**. Danach ist die Selbstregistrierung zu; weitere Personen legst du unter **My Account → Users** an (oder `REGISTRATION=open` in `.env`).

## Musik einbinden

- **VM:** NFS/CIFS per `/etc/fstab` nach `/mnt/music`.
- **Unprivilegierter LXC:** Freigabe auf dem Proxmox-Host mounten und durchreichen: `pct set <CT-ID> -mp0 /mnt/pve/nas-music,mp=/mnt/music`
- **Google Drive:** `rclone mount gdrive:Musik /mnt/music --vfs-cache-mode full --allow-other`

## Öffentlich erreichbar machen (Cloudflare Tunnel)

Alexa lädt die MP3s immer übers Internet. Public Hostname `localpod.deine-domain.de` → `http://<IP>:3000`.
Mit dem Home-Assistant-Add-on *Cloudflared*:

```yaml
additional_hosts:
  - hostname: localpod.deine-domain.de
    service: http://192.168.x.y:3000
```

Kein Cloudflare Access vor `/alexa`, `/stream/*`, `/cover/*`. Test von unterwegs: `https://localpod.deine-domain.de/health` → `{"ok":true}`.

## Alexa-Skill anlegen

1. <https://developer.amazon.com/alexa/console/ask> mit **demselben Amazon-Konto wie die Echos** → *Create Skill*: Name *Local Pod*, Deutsch (DE), *Custom*, *Provision your own*, *Start from scratch*.
2. *Interaction Model → JSON Editor*: `skill-package/interactionModels/custom/de-DE.json` einfügen → *Save* → *Build skill*.
3. *Interfaces*: **Audio Player** an → *Save* → nochmal *Build skill*.
4. *Endpoint*: HTTPS `https://localpod.deine-domain.de/alexa`, Zertifikat „…sub-domain of a domain that has a wildcard certificate…“.
5. Skill-ID in `.env` → `ALEXA_SKILL_ID=…` → `docker compose up -d`.
6. Reiter *Test* → **Development**. Im Simulator „öffne local pod“ testen.

Der Skill steht dann automatisch auf allen Echos des Kontos bereit (Alexa-App → Mehr → Skills und Spiele → Deine Skills → Dev). Veröffentlichen ist nicht nötig. Andere Amazon-Konten: als Beta-Tester einladen.

## Passwort vergessen

- **Mit E-Mail:** `SMTP_*` in `.env` eintragen → „Forgot password?“ schickt einen Link (1 Stunde gültig).
- **Ohne E-Mail (geht immer):**
  ```bash
  docker compose exec localpod node src/cli.js reset-password du@example.de          # neues Zufallspasswort
  docker compose exec localpod node src/cli.js reset-password du@example.de Neu12345 # eigenes Passwort
  ```

## Sprachbefehle

„Alexa, sage Local Pod, spiele die Playlist Sommer“ · „… spiele alles“ · „Alexa, frage Local Pod, welche Playlists es gibt“ · „… was läuft“.
Während der Wiedergabe ohne Skill-Namen: „Alexa, Pause / weiter / nächster Titel / zurück / Zufallswiedergabe an / Wiederholung an“.

## Update

`localpod update` (Skript-Installation) bzw. `git pull && docker compose up -d --build` (manuell).

Datensicherung: Ordner `data/` (Konten, Playlists, Wiedergabestand).
