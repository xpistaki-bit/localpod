import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseFile } from 'music-metadata';
import { db } from './db.js';
import { config } from './config.js';

// formats the Alexa AudioPlayer can play
export const AUDIO_TYPES = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
};

const status = {
  scanning: false,
  lastScanAt: null,
  lastScanDurationMs: null,
  lastError: null,
  updated: 0,
  removed: 0,
};

export function scanStatus() {
  const { c } = db.prepare('SELECT COUNT(*) AS c FROM tracks').get();
  return { ...status, trackCount: c };
}

export const trackIdFor = (rel) => crypto.createHash('sha1').update(rel).digest('hex').slice(0, 16);
const toPosix = (p) => p.split(path.sep).join('/');

async function* walk(dir) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    console.warn(`[scan] cannot read ${dir}: ${e.message}`);
    return;
  }
  for (const e of entries) {
    // skip hidden files and Synology system folders (@eaDir)
    if (e.name.startsWith('.') || e.name.startsWith('@') || e.name === '#recycle') continue;
    const full = path.join(dir, e.name);
    let isDir = e.isDirectory();
    let isFile = e.isFile();
    if (e.isSymbolicLink()) {
      try {
        const st = await fs.stat(full);
        isDir = st.isDirectory();
        isFile = st.isFile();
      } catch { continue; }
    }
    if (isDir) yield* walk(full);
    else if (isFile && AUDIO_TYPES[path.extname(e.name).toLowerCase()]) yield full;
  }
}

async function readMeta(full, rel) {
  const dir = path.posix.dirname(rel);
  const base = path.posix.basename(rel, path.posix.extname(rel));
  const meta = {
    folder: dir === '.' ? '' : dir,
    title: base,
    artist: null,
    album: null,
    track_no: null,
    duration: null,
    has_cover: 0,
  };
  try {
    const m = await parseFile(full, { duration: false });
    const c = m.common;
    meta.title = c.title || base;
    meta.artist = c.artist || c.albumartist || null;
    meta.album = c.album || null;
    meta.track_no = c.track?.no ?? null;
    meta.duration = m.format.duration ?? null;
    meta.has_cover = c.picture?.length ? 1 : 0;
  } catch (e) {
    console.warn(`[scan] cannot read tags of ${rel}: ${e.message}`);
  }
  return meta;
}

let rescanRequested = false;

export async function scanLibrary() {
  // A scan is already running (e.g. two uploads in a row): run once more right after it,
  // so files that arrived during the current scan are not missed.
  if (status.scanning) {
    rescanRequested = true;
    return scanStatus();
  }
  status.scanning = true;
  status.lastError = null;
  const started = Date.now();
  const scanId = started;
  let updated = 0;

  const getRow = db.prepare('SELECT mtime, size FROM tracks WHERE id = ?');
  const touch = db.prepare('UPDATE tracks SET seen = ? WHERE id = ?');
  const upsert = db.prepare(`
    INSERT INTO tracks (id, path, folder, title, artist, album, track_no, duration, has_cover, mtime, size, seen)
    VALUES (@id, @path, @folder, @title, @artist, @album, @track_no, @duration, @has_cover, @mtime, @size, @seen)
    ON CONFLICT(id) DO UPDATE SET
      path=excluded.path, folder=excluded.folder, title=excluded.title, artist=excluded.artist,
      album=excluded.album, track_no=excluded.track_no, duration=excluded.duration,
      has_cover=excluded.has_cover, mtime=excluded.mtime, size=excluded.size, seen=excluded.seen`);

  try {
    await fs.access(config.musicDir);
    for await (const full of walk(config.musicDir)) {
      const rel = toPosix(path.relative(config.musicDir, full));
      const id = trackIdFor(rel);
      let st;
      try { st = await fs.stat(full); } catch { continue; }
      const mtime = Math.floor(st.mtimeMs);
      const row = getRow.get(id);
      if (row && row.mtime === mtime && row.size === st.size) {
        touch.run(scanId, id);
        continue;
      }
      upsert.run({ id, path: rel, ...(await readMeta(full, rel)), mtime, size: st.size, seen: scanId });
      updated++;
    }
    const removed = db.prepare('DELETE FROM tracks WHERE seen IS NULL OR seen <> ?').run(scanId).changes;
    Object.assign(status, { updated, removed });
    console.log(`[scan] done in ${Date.now() - started} ms – ${updated} new/changed, ${removed} removed`);
  } catch (e) {
    status.lastError = e.message;
    console.error('[scan] error:', e.message);
  } finally {
    status.scanning = false;
    status.lastScanAt = Date.now();
    status.lastScanDurationMs = Date.now() - started;
  }
  if (rescanRequested) {
    rescanRequested = false;
    return scanLibrary();
  }
  return scanStatus();
}

let scanTimer = null;

/** (Re)starts the periodic rescan with the current SCAN_INTERVAL_MIN. */
export function startScanScheduler() {
  if (scanTimer) clearInterval(scanTimer);
  scanTimer = null;
  if (config.scanIntervalMin > 0) {
    scanTimer = setInterval(() => scanLibrary().catch(() => {}), config.scanIntervalMin * 60_000);
    scanTimer.unref();
  }
}

export const getTrack = (id) => db.prepare('SELECT * FROM tracks WHERE id = ?').get(id);

export function getTracksByIds(ids) {
  const stmt = db.prepare('SELECT * FROM tracks WHERE id = ?');
  return ids.map((id) => stmt.get(id)).filter(Boolean);
}

const ORDER = 'ORDER BY folder COLLATE NOCASE, track_no, path COLLATE NOCASE';
const FOLDER_WHERE = "(folder = @folder OR substr(folder, 1, length(@folder) + 1) = @folder || '/')";

export function searchTracks({ q = '', folder = '', limit = 200, offset = 0 } = {}) {
  const where = [];
  const params = { limit: Math.min(Number(limit) || 200, 1000), offset: Number(offset) || 0 };
  if (q) {
    where.push('(title LIKE @q OR artist LIKE @q OR album LIKE @q OR path LIKE @q)');
    params.q = `%${q}%`;
  }
  if (folder) {
    where.push(FOLDER_WHERE);
    params.folder = folder;
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) AS c FROM tracks ${w}`).get(params).c;
  const items = db.prepare(`SELECT * FROM tracks ${w} ${ORDER} LIMIT @limit OFFSET @offset`).all(params);
  return { total, items };
}

export function trackIdsInFolder(folder) {
  return db.prepare(`SELECT id FROM tracks WHERE ${FOLDER_WHERE} ${ORDER}`).all({ folder }).map((r) => r.id);
}

export const allTrackIds = () => db.prepare(`SELECT id FROM tracks ${ORDER}`).all().map((r) => r.id);

export function listFolders() {
  const set = new Set();
  for (const { folder } of db.prepare('SELECT DISTINCT folder FROM tracks').all()) {
    if (!folder) continue;
    const parts = folder.split('/');
    for (let i = 1; i <= parts.length; i++) set.add(parts.slice(0, i).join('/'));
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'de'));
}

/**
 * Deletes a track's file from the music folder and removes it from the library,
 * all playlists and the play history. Returns the deleted track or null.
 */
export async function deleteTrackFile(id) {
  const t = getTrack(id);
  if (!t) return null;
  const abs = path.resolve(config.musicDir, t.path);
  if (!abs.startsWith(config.musicDir + path.sep)) {
    throw Object.assign(new Error('Invalid file path'), { status: 400 });
  }
  try {
    await fs.unlink(abs);
  } catch (e) {
    if (['EROFS', 'EACCES', 'EPERM'].includes(e.code)) {
      throw Object.assign(new Error('The music folder is read-only for LocalPod, so the file could not be deleted. '
        + 'Mount the folder writable to delete songs from the web app.'), { status: 409 });
    }
    if (e.code !== 'ENOENT') throw e; // already gone: just clean up the database
  }
  db.transaction(() => {
    db.prepare('DELETE FROM tracks WHERE id = ?').run(id);
    db.prepare('DELETE FROM playlist_tracks WHERE track_id = ?').run(id);
    db.prepare('DELETE FROM play_history WHERE track_id = ?').run(id);
  })();
  console.log(`[library] deleted ${t.path}`);
  return t;
}

export async function readCover(track) {
  try {
    const m = await parseFile(path.join(config.musicDir, track.path), { duration: false });
    const pic = m.common.picture?.[0];
    return pic ? { data: Buffer.from(pic.data), format: pic.format } : null;
  } catch {
    return null;
  }
}
