# Changelog

The version is shown at the bottom of the sidebar in the web app and by `localpod version`.

## v1.3.1 – 2026-11-30

- New setting **Announce what is played** (`ANNOUNCE_PLAYBACK`, Settings page or `.env`): off = the music starts without „Ich spiele die Playlist …“

## v1.3.0 – 2026-11-29

- **Settings page** for administrators: public URL, Skill ID, greeting name, stream link validity, rescan interval, upload folder, registration, session length, SMTP (with test e-mail) and Alexa request logging can be changed in the web app – effective immediately, without restart. Values set there override `.env`; *Reset* returns to the `.env` value
- **Live log** and system information on the Settings page – no shell needed for troubleshooting
- The Skill ID is now checked per request, so it can be changed at runtime; requests for other skills are logged
- **Docs:** known limitation with Alexa+ (Early Access) – skill rejected on Alexa+ devices; no playback on another device via „… auf Echo X“

## v1.2.0 – 2026-11-28

- **Accounts:** e-mail addresses without a dot in the domain are accepted, so service accounts such as `tubepod@local` can be created (web app and CLI)
- **Library:** an upload or rescan during a running scan is no longer skipped – LocalPod scans once more right after the current scan, so uploaded files appear within seconds
- **Docs:** uploading from other tools (e.g. tubepod): writable music folder (incl. switching a read-only Proxmox mount), dedicated account, configuration and the API calls used

## v1.1.4 – 2026-11-28

- **Docs:** changing the container's IP from DHCP to static – router reservation or `pct set … -net0` on the Proxmox CLI (keeping the MAC address), and what must be updated afterwards (Cloudflare Tunnel route)

## v1.1.3 – 2026-11-28

- **Docs:** new section on Cloudflare country restrictions – symptoms, how to recognise blocked Amazon requests (Ireland) and the exact rule expression to exempt `/alexa`, `/stream/`, `/cover/`
- **Docs:** Home Assistant example – start a playlist automatically via Alexa Media Player (`media_content_type: custom`)

## v1.1.2 – 2026-11-28

- **Docs:** the Skill ID is only displayed on the Alexa *Endpoint* page while *AWS Lambda ARN* is selected – documented how to copy it and then switch to HTTPS; exact field-by-field endpoint settings

## v1.1.1 – 2026-11-28

- **Fix:** `pct exec <CTID> -- localpod …` failed with *Failed to exec "localpod"* because `pct exec` runs without `PATH`. The helper is now also linked to `/usr/bin/localpod`.

## v1.1.0 – 2026-11-28

- **Installers:** one-command Proxmox LXC installer (`install/install-proxmox.sh`) and Debian/Ubuntu installer (`install/install.sh`)
- **`localpod` helper:** `update` now shows the version before/after and skips the rebuild when nothing changed; new `version` command; the helper lives in the repository and updates itself
- **Library:** administrators can delete songs via the ⋮ menu (file, playlist entries and history are removed)
- **Web app:** new logo, landing image and play buttons; version with link to GitHub in the sidebar and on the landing page
- **Security:** login rate limiting now uses the real client IP from Cloudflare (`CF-Connecting-IP`) instead of the spoofable `X-Forwarded-For`, plus an additional per-account limit
- **Fixes:** menus in the Library opened twice / view jumped to *Recent* after an action; false error message in the Proxmox installer when `/mnt/pve` is empty
- **Docs:** setup guide with exact Alexa console menu paths, Skill ID, Cloudflare Tunnel (incl. dashboard-managed tunnels), security overview

## v1.0.0 – 2026-11-18

- First release: Alexa skill backend (German), playlists by voice, resume, shuffle/repeat, web app with accounts and password reset, Docker setup
