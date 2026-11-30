import Database from 'better-sqlite3';
import path from 'node:path';
import { config } from './config.js';

export const db = new Database(path.join(config.dataDir, 'localpod.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS tracks (
  id         TEXT PRIMARY KEY,          -- sha1(relativer Pfad), stabil über Rescans
  path       TEXT NOT NULL UNIQUE,      -- relativ zu MUSIC_DIR, mit "/"
  folder     TEXT NOT NULL DEFAULT '',
  title      TEXT,
  artist     TEXT,
  album      TEXT,
  track_no   INTEGER,
  duration   REAL,
  has_cover  INTEGER NOT NULL DEFAULT 0,
  mtime      INTEGER,
  size       INTEGER,
  seen       INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tracks_folder ON tracks(folder);
CREATE INDEX IF NOT EXISTS idx_tracks_album  ON tracks(album);
CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist);

CREATE TABLE IF NOT EXISTS playlists (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  aliases    TEXT NOT NULL DEFAULT '',  -- kommagetrennte Sprach-Aliase
  folder     TEXT NOT NULL DEFAULT '',  -- optional: alle Titel dieses Ordners (dynamisch)
  shuffle    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER,
  updated_at INTEGER
);

-- track_id absichtlich ohne Fremdschlüssel: fehlt eine Datei kurz (z. B. NAS offline),
-- bleibt die Playlist erhalten und der Titel taucht nach dem nächsten Scan wieder auf.
CREATE TABLE IF NOT EXISTS playlist_tracks (
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  track_id    TEXT NOT NULL,
  PRIMARY KEY (playlist_id, position)
);

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  is_admin      INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER,
  last_login_at INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER,
  expires_at INTEGER
);

CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER,
  used       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS play_history (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  track_id  TEXT NOT NULL,
  device_id TEXT,
  label     TEXT,
  played_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_history_time ON play_history(played_at);

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,           -- e.g. LOG_ALEXA, see settings.js
  value      TEXT NOT NULL,              -- JSON
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS device_state (
  device_id  TEXT PRIMARY KEY,
  state      TEXT NOT NULL,
  updated_at INTEGER
);
`);
