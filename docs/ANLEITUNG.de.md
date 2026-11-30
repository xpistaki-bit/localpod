# Local Pod – Kurzanleitung (Deutsch)

Ausführliche Doku: [README.md](../README.md) (Englisch). Hier die Schritte in Kurzform.

## Installation auf Proxmox (ein Befehl)

In der Shell des Proxmox-Hosts:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/xpistaki-bit/localpod/master/install/install-proxmox.sh)"
```

Das Skript legt einen unprivilegierten Debian-LXC-Container an, bindet auf Wunsch einen Musikordner des Hosts ein (z. B. `/mnt/pve/nas-musik`), installiert Docker und LocalPod und zeigt am Ende die Adresse der Weboberfläche. Danach weiter mit **[Einrichtung nach der Installation](#einrichtung-nach-der-installation)** (Cloudflare Tunnel, Alexa-Skill, Skill-ID).

Hilfsbefehl im Container (`pct enter <CTID>` oder `pct exec <CTID> -- localpod …`):

```bash
localpod update                          # neue Version von GitHub holen und neu bauen
localpod version                         # installierte Version anzeigen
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
nano .env          # MUSIC_PATH; PUBLIC_BASE_URL und ALEXA_SKILL_ID siehe Einrichtung
docker compose up -d --build
```

Weboberfläche: `http://<IP>:3000`. Beim ersten Aufruf registrierst du dich – **das erste Konto wird Administrator**. Danach ist die Selbstregistrierung zu; weitere Personen legst du unter **My Account → Users** an (oder `REGISTRATION=open` in `.env`).

## Musik einbinden

- **VM:** NFS/CIFS per `/etc/fstab` nach `/mnt/music`.
- **Unprivilegierter LXC:** Freigabe auf dem Proxmox-Host mounten und durchreichen: `pct set <CT-ID> -mp0 /mnt/pve/nas-music,mp=/mnt/music`
- **Google Drive:** `rclone mount gdrive:Musik /mnt/music --vfs-cache-mode full --allow-other`

## Einrichtung nach der Installation

Gilt für alle Installationswege. Dauer etwa 15 Minuten.

### Warum LocalPod aus dem Internet erreichbar sein muss – auch wenn die Echos im LAN sind

Der Echo spricht nicht direkt mit LocalPod. Bei *„Alexa, sage Local Pod, spiele …“* passiert Folgendes:

1. Der Echo schickt deine Sprache an die **Amazon-Cloud**.
2. Die Amazon-Cloud ruft deinen Server unter `https://<deine-domain>/alexa` auf und fragt, was zu tun ist. **Diese Anfrage kommt aus dem Internet.** Dein Server muss dort also mit gültigem HTTPS-Zertifikat erreichbar sein.
3. Dein Server antwortet mit einem signierten Link zur MP3, und der Echo lädt die Musik über diesen HTTPS-Link.

Um Schritt 2 kommt man bei einem eigenen Skill nicht herum. Der **Cloudflare Tunnel** macht das ohne Portfreigabe am Router. Ohne Anmeldung nutzbar sind nur der Skill-Endpunkt und die signierten, ablaufenden Musik-Links; die Weboberfläche ist durch dein Konto geschützt.

### Schritt 1 – LocalPod über Cloudflare Tunnel veröffentlichen

Du brauchst eine Domain in deinem Cloudflare-Konto und die **IP des LocalPod-Containers** (zeigt der Installer an, oder auf dem Proxmox-Host: `pct exec <CTID> -- hostname -I`). Im Beispiel: `192.168.50.168` und `localpod.deine-domain.de`.

**Weg A – Home-Assistant-Add-on *Cloudflared*** (Tunnel wird vom Add-on verwaltet):

1. Home Assistant → **Einstellungen → Add-ons → Cloudflared → Konfiguration**.
2. Bei *Additional hosts* eintragen (YAML-Modus: ⋮ → *Als YAML bearbeiten*):
   ```yaml
   additional_hosts:
     - hostname: localpod.deine-domain.de
       service: http://192.168.50.168:3000
   ```
3. **Speichern** und das Add-on **neu starten**. Den DNS-Eintrag legt das Add-on selbst an.

> Steht in der Add-on-Konfiguration ein `tunnel_token`, wird der Tunnel im Cloudflare-Dashboard verwaltet und `additional_hosts` ignoriert – dann Weg B mit diesem Tunnel.

**Weg B – Cloudflare-Dashboard:**

1. <https://dash.cloudflare.com> → **Zero Trust → Networks → Tunnels** → deinen Tunnel auswählen.
2. Reiter **Routes** (ältere Oberfläche: *Public Hostname*) → **Add route → Published application**.
3. *Subdomain* `localpod`, *Domain* `deine-domain.de`, *Service type* **HTTP**, *URL* `192.168.50.168:3000` → **Save**. Der DNS-Eintrag wird automatisch angelegt.

**Test:** Am Handy WLAN aus, dann `https://localpod.deine-domain.de/health` öffnen → muss `{"ok":true}` zeigen.

Stolperfallen:
- **Kein Cloudflare Access** (Login-Seite) vor `/alexa`, `/stream/*`, `/cover/*` – Amazon kann sich nicht anmelden.
- **Länderregeln / WAF-Regeln** blockieren Amazon – siehe nächster Abschnitt.

#### Länderbeschränkung (Cloudflare WAF) – wichtig

Viele beschränken ihre Domain per Cloudflare-Regel auf wenige Länder (Aktion *Managed Challenge* oder *Block*). **Die Amazon-Server stehen in anderen Ländern** – bei deutschen Skills kommen die Anfragen an `/alexa` aus Amazon-Rechenzentren in **Irland** (im Test: `54.239.x.x`, `54.240.x.x`), teils aus den USA. Amazon kann keine Challenge lösen, der Skill scheitert:

- der Alexa-Simulator meldet *„Bei der Antwort des angeforderten Skill ist ein Problem aufgetreten“*,
- die Spalte *JSON Output* bleibt leer,
- `localpod logs` zeigt nichts,
- in Cloudflare unter **Security → Analytics → Events** steht *Managed Challenge* / *Block* für `localpod.deine-domain.de` aus Irland.

**Lösung:** nur die drei Pfade ausnehmen, die Amazon braucht – die Weboberfläche bleibt länderbeschränkt.

1. Cloudflare → deine Domain → **Security → Security rules** (ältere Oberfläche: *Security → WAF → Custom rules*) – geht auch im Free-Plan.
2. Deine Länderregel öffnen → **Edit expression**.
3. Den bisherigen Ausdruck in Klammern lassen und anhängen:
   ```
   and not (http.host eq "localpod.deine-domain.de" and (starts_with(http.request.uri.path, "/alexa") or starts_with(http.request.uri.path, "/stream/") or starts_with(http.request.uri.path, "/cover/")))
   ```
   Beispiel – Regel, die nur Deutschland und Griechenland erlaubt:
   ```
   (not ip.src.country in {"DE" "GR"}) and not (http.host eq "localpod.deine-domain.de" and (starts_with(http.request.uri.path, "/alexa") or starts_with(http.request.uri.path, "/stream/") or starts_with(http.request.uri.path, "/cover/")))
   ```
4. **Save / Deploy**, dann erneut mit `öffne local pod` testen.

Das ist sicher: `/alexa` nimmt nur von Amazon signierte Anfragen an, `/stream/` und `/cover/` liefern nur signierte, ablaufende Links. Die Musik laden die Echos selbst – zu Hause also von deiner eigenen (erlaubten) IP.

### Schritt 2 – Alexa-Skill anlegen

<https://developer.amazon.com/alexa/console/ask> öffnen, mit **demselben Amazon-Konto wie die Echos** anmelden.

**2.1 Skill erstellen** – **Create Skill**: Name `Local Pod`, Sprache **German (DE)**, *Other* → **Custom** → **Provision your own** → **Start from scratch** → **Create Skill**.

Du bist jetzt im Reiter **Build**. Alles Weitere findest du im **linken Menü unter CUSTOM**:

| Was | Linkes Menü | Was tun |
|---|---|---|
| Sprachmodell | **Interaction Model → JSON Editor** | Inhalt löschen, [`de-DE.json`](../skill-package/interactionModels/custom/de-DE.json) einfügen, **Save** |
| Aufrufname (nur prüfen) | **Invocations → Skill Invocation Name** | Zeigt nach dem Import `local pod`. Hier ändern, falls Alexa es schlecht versteht |
| Audio-Wiedergabe | **Interfaces** | **Audio Player** einschalten, **Save** |
| Skill-ID | **Endpoint** | Die ID wird nur angezeigt, solange **AWS Lambda ARN** ausgewählt ist: *AWS Lambda ARN* anklicken (nicht speichern), neben *Your Skill ID* **Copy to Clipboard** – brauchst du in Schritt 3 |
| Dein Server | **Endpoint** | Jetzt **HTTPS** wählen. Nur die erste Zeile ausfüllen: *Default Region* `https://localpod.deine-domain.de/alexa`, *Select SSL certificate type*: „My development endpoint is a sub-domain of a domain that has a wildcard certificate from a certificate authority“. *North America*, *Europe and India*, *Far East* leer lassen. Oben rechts **Save Endpoints** |

Danach **Build skill** klicken (Button oben auf der Build-Seite) und auf *Build Successful* warten. Nach jeder Änderung an JSON, Aufrufname oder Interfaces erneut bauen.

> **Wo ist die Skill-ID?** Sie gehört zum Skill, nicht zum Endpunkt-Typ. Auf der Seite **Endpoint** wird sie nur angezeigt, solange *AWS Lambda ARN* ausgewählt ist – kurz anklicken, ID kopieren, dann wieder *HTTPS* wählen. Alternativ: oben **Your Skills** → unter dem Skill-Namen **Copy Skill ID**. Sie sieht aus wie `amzn1.ask.skill.1a2b3c4d-…`.

**2.2 Testen freischalten** – oben Reiter **Test** → *Skill testing is enabled in* von *Off* auf **Development**.

### Schritt 3 – LocalPod die Adresse und die Skill-ID mitteilen

LocalPod liest seine Einstellungen aus der Datei **`.env`**. Zwei Werte trägst du ein:

| Einstellung | Beispiel | Wozu |
|---|---|---|
| `PUBLIC_BASE_URL` | `https://localpod.deine-domain.de` | daraus baut LocalPod die Musik-Links für den Echo |
| `ALEXA_SKILL_ID` | `amzn1.ask.skill.1a2b…` | LocalPod nimmt dann nur Anfragen von **deinem** Skill an |

**Mit dem Proxmox-Installer installiert** – du musst nichts mit Docker machen:

```bash
# auf dem Proxmox-Host
pct enter 109          # 109 = deine Container-ID
localpod config        # öffnet die .env im Editor
```

Die zwei Zeilen anpassen, mit **Strg+O, Enter** speichern, mit **Strg+X** beenden. `localpod config` startet LocalPod danach automatisch mit den neuen Werten neu. Mit `exit` verlässt du den Container.

> **Warum Docker, wenn ich ein LXC habe?** Der LXC-Container ist nur der kleine Linux-Rechner. Darin läuft LocalPod als Docker-Container – so funktionieren Installation und Updates überall gleich (`localpod update` holt die neue Version und baut sie neu). Der Installer hat beides eingerichtet; der Befehl `localpod` erledigt die Docker-Befehle für dich, `docker compose` brauchst du nicht direkt. Die Dateien liegen im LXC unter `/opt/localpod`.

**Manuelle Installation:** `.env` im Projektordner bearbeiten, dann `docker compose up -d`.

### Schritt 4 – Testen

1. Developer Console → Reiter **Test** → `öffne local pod` eintippen oder sprechen → die Begrüßung muss kommen.
2. In der Weboberfläche eine Playlist anlegen und zum Echo sagen: *„Alexa, sage Local Pod, spiele die Playlist …“*.

Der Skill steht dann auf allen Echos dieses Amazon-Kontos bereit (Alexa-App → Mehr → Skills und Spiele → Deine Skills → Dev). Veröffentlichen ist nicht nötig. Andere Amazon-Konten lädst du unter **Distribution → Availability** als Beta-Tester ein.

## Home Assistant: Playlist automatisch starten

Mit der Integration [Alexa Media Player](https://github.com/alandtse/alexa_media_player) kann Home Assistant einem Echo einen Textbefehl schicken, als wäre er gesprochen. Beispiel-Aktion, z. B. in einer Präsenz-Automation fürs Gäste-WC:

```yaml
action: media_player.play_media
target:
  entity_id: media_player.echo_gwc
data:
  media:
    media_content_type: custom
    media_content_id: sage local pod spiele die playlist GWC
```

Stoppen mit `media_content_id: pause`. Den Playlist-Namen genau wie in der Weboberfläche schreiben (Textbefehle werden nicht verhört, ein Sprach-Alias ist nicht nötig).

## Hochladen aus anderen Programmen (z. B. tubepod)

Andere Programme im Heimnetz können MP3s über dieselbe Web-Schnittstelle wie der Browser in LocalPod ablegen – zum Beispiel **tubepod**, ein selbst gehosteter Konverter, der seine Ergebnisse direkt in eine LocalPod-Playlist hochlädt.

**1. Musikordner muss beschreibbar sein.** Uploads landen in `uploads/<Unterordner>/` im Musikordner.
- Musik liegt im Container (Installer-Standard, kein Host-Ordner): nichts zu tun.
- Host-Ordner nur lesbar eingebunden (`MUSIC_WRITABLE=0` im Proxmox-Installer): auf dem Proxmox-Host beschreibbar neu einbinden und Container neu starten:
  ```bash
  pct config 109 | grep ^mp0                       # z. B. mp0: /mnt/pve/nas/musik,mp=/mnt/music,ro=1
  pct set 109 -mp0 /mnt/pve/nas/musik,mp=/mnt/music # dieselbe Zeile ohne ro=1
  pct reboot 109
  ```
  Im unprivilegierten Container muss der Ordner zusätzlich für Host-UID 100000 (Container-root) beschreibbar sein.
- Manuelle Docker-Installation: in `docker-compose.yml` beim Musik-Volume `:ro` entfernen.

**2. Eigenes Konto anlegen** – ein normales Konto (kein Admin) reicht; Adressen ohne Punkt wie `tubepod@local` sind erlaubt:
- Weboberfläche: **My Account → Add user** (als Administrator), oder
- CLI: `pct exec 109 -- localpod create-user tubepod@local 'ein-langes-passwort'`

**3. Programm konfigurieren** mit der LAN-Adresse von LocalPod und diesem Konto, z. B. für tubepod in `/etc/tubepod.env`:
```ini
LOCALPOD_URL=http://192.168.50.168:3000   # LocalPod, wie es vom Programm aus erreichbar ist
LOCALPOD_EMAIL=tubepod@local
LOCALPOD_PASSWORD=ein-langes-passwort
LOCALPOD_FOLDER=youtube                   # → uploads/youtube/
```
Tipp: Eine *Ordner-Playlist* auf `uploads/youtube` enthält automatisch alles, was das Programm hochlädt.

Die verwendeten API-Aufrufe stehen im englischen [README](../README.md#uploading-from-other-tools-eg-tubepod).

## Einstellungen in der Weboberfläche (Administratoren)

**Settings** in der Seitenleiste (nur für Administratoren sichtbar) zeigt die Optionen, die man im laufenden Betrieb sinnvoll ändern kann. Änderungen gelten **sofort, ohne Neustart**:

| Gruppe | Einstellungen |
|---|---|
| Alexa & Netzwerk | `PUBLIC_BASE_URL`, `ALEXA_SKILL_ID`, `SKILL_NAME`, `ANNOUNCE_PLAYBACK` (*Announce what is played* aus = Musik startet ohne „Ich spiele …“), `STREAM_TTL_HOURS` |
| Bibliothek | `SCAN_INTERVAL_MIN`, `UPLOAD_SUBDIR` |
| Konten | `REGISTRATION`, `SESSION_DAYS` |
| E-Mail | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `APP_URL` – mit Knopf *Send test e-mail* |
| Diagnose | `LOG_ALEXA` |

- **Vorrang:** Ein in der Weboberfläche gesetzter Wert überschreibt die `.env`. Bei jeder Einstellung steht, woher der Wert kommt (*set here*, *from .env*, *default*); **Reset** entfernt den Web-Wert, dann gilt wieder die `.env`. Wirkt eine Änderung in der `.env` (`localpod config`) scheinbar nicht, prüfen, ob die Einstellung als *set here* markiert ist.
- Die Seite zeigt außerdem ein **Live-Log** (dieselbe Ausgabe wie `localpod logs`) und Systeminfos (Version, Ordner, Anzahl Titel, ob die Amazon-Signaturprüfung aktiv ist). Mit *Log Alexa requests* siehst du jede Anfrage deiner Echos.
- Nicht in der Weboberfläche änderbar (bleiben in der `.env`, brauchen einen Neustart): `PORT`/`HOST_PORT`, `MUSIC_PATH`/`MUSIC_DIR`, `DATA_DIR`, `ALEXA_VERIFY_SIGNATURE`, `STREAM_SECRET`, `ADMIN_EMAIL`/`ADMIN_PASSWORD`.

## Bekannte Einschränkungen

- **Alexa+ (Early Access, Deutschland, Stand November 2026):** Auf Geräten mit Alexa+ wird der Skill mit *„Das wird auf diesem Gerät leider nicht unterstützt“* abgewiesen – die Anfrage kommt gar nicht bei LocalPod an (nichts im Log), und „spiele …“ landet oft bei Spotify/Amazon Music. Auf Echos mit der klassischen Alexa funktioniert der Skill. Möglichkeiten: LocalPod auf Geräten ohne Alexa+ nutzen, mit „Alexa, beende Alexa+“ zurückwechseln oder auf eine Korrektur durch Amazon warten (Feedback per Daumen nach unten in der Alexa-App). Eine Umbenennung des Skills hilft nicht.
- **Auf einem anderen Gerät starten** („… auf Echo Küche“) geht mit eigenen Skills nicht – ein Skill spielt immer auf dem Gerät, mit dem man spricht. Mit Home Assistant lässt sich der Befehl gezielt an einen Echo schicken (siehe oben).
- Der **Skill-Name** ist zum Starten nötig, **Multiroom-Gruppen** werden nicht unterstützt.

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

## IP-Adresse des Containers ändern (DHCP → feste IP)

Der Proxmox-Installer nutzt standardmäßig DHCP. Eine feste Adresse ist empfehlenswert, weil die Route im Cloudflare Tunnel auf die IP zeigt.

**Variante A – DHCP-Reservierung im Router (am einfachsten).** DHCP bleibt, der Router gibt dem Container aber immer dieselbe Adresse (FRITZ!Box: *Heimnetz → Netzwerk → Container → Bearbeiten → „Diesem Netzwerkgerät immer die gleiche IPv4-Adresse zuweisen“*). In Proxmox muss nichts geändert werden.

**Variante B – feste IP in Proxmox (CLI auf dem Proxmox-Host).** Beispiel für Container `109`, neue Adresse `192.168.50.20`, Gateway `192.168.50.1`:

1. Aktuelle Netzwerk-Einstellung anzeigen und `hwaddr` (MAC-Adresse) sowie weitere Optionen wie `firewall=1` notieren:
   ```bash
   pct config 109 | grep ^net0
   # net0: name=eth0,bridge=vmbr0,firewall=1,hwaddr=BC:24:11:D4:BA:AC,ip=dhcp,type=veth
   ```
2. Feste Adresse setzen – **`hwaddr` und die übrigen Optionen mit angeben**, sonst erzeugt Proxmox eine neue MAC-Adresse:
   ```bash
   pct set 109 -net0 name=eth0,bridge=vmbr0,firewall=1,hwaddr=BC:24:11:D4:BA:AC,ip=192.168.50.20/24,gw=192.168.50.1,type=veth
   ```
   Eine Adresse **außerhalb des DHCP-Bereichs** des Routers wählen, damit sie nie doppelt vergeben wird. `/24` ist die Subnetzmaske (255.255.255.0).
3. Optional – DNS-Server (ohne diese Angabe nutzt der Container den DNS des Proxmox-Hosts):
   ```bash
   pct set 109 -nameserver 192.168.50.1
   ```
4. Container neu starten und prüfen:
   ```bash
   pct reboot 109
   pct exec 109 -- hostname -I
   curl -s http://192.168.50.20:3000/health      # → {"ok":true,...}
   ```

In der Proxmox-Oberfläche geht das Gleiche unter *Container → Network → eth0 → Edit → IPv4: Static*.

**Danach anpassen:**

| Wo | Was |
|---|---|
| **Route im Cloudflare Tunnel** | Service-URL `http://<neue-IP>:3000` (Dashboard: *Zero Trust → Networks → Tunnels → dein Tunnel → Routes → bearbeiten*; HA-Add-on: `additional_hosts` → `service`) |
| Lesezeichen für die Weboberfläche im LAN | `http://<neue-IP>:3000` |
| LocalPod-`.env`, Alexa-Skill, Home-Assistant-Automationen | **nichts** – die nutzen den Domainnamen bzw. den Echo, nicht die IP |

Test: `https://localpod.deine-domain.de/health` muss von außen wieder `{"ok":true}` liefern.

## Update

```bash
pct exec 109 -- localpod update     # vom Proxmox-Host (109 = deine Container-ID)
```

Holt die neue Version von GitHub, baut den Container neu und zeigt z. B. `LocalPod updated: v1.0.0 → v1.1.0`. Konten, Playlists und Einstellungen bleiben erhalten. Die installierte Version steht unten in der Seitenleiste der Weboberfläche (Klick öffnet GitHub). Was sich geändert hat: [CHANGELOG.md](../CHANGELOG.md).

> **Vor v1.1.0 installiert?** Einmalig `pct exec 109 -- localpod update` und danach `pct exec 109 -- bash /opt/localpod/install/localpod.sh self-install` ausführen. Dann kommen auch Verbesserungen am `localpod`-Befehl künftig per Update mit.

Manuelle Installation: `git pull && docker compose up -d --build`.

Datensicherung: Ordner `data/` (Konten, Playlists, Wiedergabestand).
