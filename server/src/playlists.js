import { db } from './db.js';
import { getTrack, trackIdsInFolder } from './library.js';

const now = () => Date.now();

function rowToPlaylist(r) {
  return {
    id: r.id,
    name: r.name,
    aliases: r.aliases ? r.aliases.split(',').map((s) => s.trim()).filter(Boolean) : [],
    folder: r.folder || '',
    shuffle: !!r.shuffle,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const manualIds = (playlistId) =>
  db.prepare('SELECT track_id FROM playlist_tracks WHERE playlist_id = ? ORDER BY position')
    .all(playlistId).map((r) => r.track_id);

/** Alle abspielbaren Titel einer Playlist: zuerst Ordner-Inhalt, dann manuell hinzugefügte. */
export function resolveTrackIds(row) {
  const ids = [];
  const seen = new Set();
  const push = (id) => { if (!seen.has(id)) { seen.add(id); ids.push(id); } };
  if (row.folder) trackIdsInFolder(row.folder).forEach(push);
  for (const id of manualIds(row.id)) if (getTrack(id)) push(id);
  return ids;
}

export function listPlaylists() {
  return db.prepare('SELECT * FROM playlists ORDER BY name COLLATE NOCASE').all()
    .map((r) => ({ ...rowToPlaylist(r), trackCount: resolveTrackIds(r).length }));
}

export function getPlaylistRow(id) {
  return db.prepare('SELECT * FROM playlists WHERE id = ?').get(id);
}

export function getPlaylist(id) {
  const r = getPlaylistRow(id);
  if (!r) return null;
  const manual = manualIds(id).map((tid) => {
    const t = getTrack(tid);
    return t ? { ...t, missing: false } : { id: tid, title: '(file missing)', missing: true };
  });
  return {
    ...rowToPlaylist(r),
    manualTracks: manual,
    folderTrackCount: r.folder ? trackIdsInFolder(r.folder).length : 0,
    trackCount: resolveTrackIds(r).length,
  };
}

function cleanInput(input) {
  const name = String(input.name ?? '').trim();
  if (!name) throw Object.assign(new Error('Name must not be empty'), { status: 400 });
  const aliases = (Array.isArray(input.aliases) ? input.aliases : String(input.aliases ?? '').split(','))
    .map((s) => String(s).replace(/,/g, ' ').trim()).filter(Boolean).join(',');
  return {
    name,
    aliases,
    folder: String(input.folder ?? '').replace(/^\/+|\/+$/g, ''),
    shuffle: input.shuffle ? 1 : 0,
  };
}

const setTracks = db.transaction((playlistId, trackIds) => {
  db.prepare('DELETE FROM playlist_tracks WHERE playlist_id = ?').run(playlistId);
  const ins = db.prepare('INSERT INTO playlist_tracks (playlist_id, position, track_id) VALUES (?, ?, ?)');
  trackIds.forEach((tid, i) => ins.run(playlistId, i, String(tid)));
});

function wrapUnique(fn) {
  try {
    return fn();
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) {
      throw Object.assign(new Error('A playlist with this name already exists'), { status: 409 });
    }
    throw e;
  }
}

export function createPlaylist(input) {
  const p = cleanInput(input);
  return wrapUnique(() => {
    const { lastInsertRowid } = db.prepare(
      'INSERT INTO playlists (name, aliases, folder, shuffle, created_at, updated_at) VALUES (@name, @aliases, @folder, @shuffle, @t, @t)'
    ).run({ ...p, t: now() });
    if (Array.isArray(input.trackIds)) setTracks(lastInsertRowid, input.trackIds);
    return getPlaylist(lastInsertRowid);
  });
}

export function updatePlaylist(id, input) {
  if (!getPlaylistRow(id)) return null;
  const p = cleanInput(input);
  return wrapUnique(() => {
    db.prepare('UPDATE playlists SET name=@name, aliases=@aliases, folder=@folder, shuffle=@shuffle, updated_at=@t WHERE id=@id')
      .run({ ...p, t: now(), id });
    if (Array.isArray(input.trackIds)) setTracks(id, input.trackIds);
    return getPlaylist(id);
  });
}

export function deletePlaylist(id) {
  return db.prepare('DELETE FROM playlists WHERE id = ?').run(id).changes > 0;
}

// ---------------------------------------------------------------------------
// Sprach-Matching: findet zur gesprochenen Eingabe die passende Playlist
// (oder ersatzweise Album / Interpret / Ordner).
// ---------------------------------------------------------------------------

const STOPWORDS = new Set([
  'die', 'der', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'meine', 'mein', 'meinen', 'meiner',
  'playlist', 'playliste', 'liste', 'wiedergabeliste', 'album', 'ordner', 'musik', 'songs', 'lieder',
  'von', 'bitte', 'mal',
]);

function baseNormalize(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' und ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalize(s) {
  const base = baseNormalize(s);
  const stripped = base.split(' ').filter((w) => w && !STOPWORDS.has(w)).join(' ');
  return stripped || base;
}

function bigrams(s) {
  const m = new Map();
  for (let i = 0; i < s.length - 1; i++) {
    const b = s.slice(i, i + 2);
    m.set(b, (m.get(b) || 0) + 1);
  }
  return m;
}

export function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ca = a.replace(/ /g, '');
  const cb = b.replace(/ /g, '');
  if (ca === cb) return 0.98;
  if (ca.length >= 3 && cb.length >= 3 && (ca.includes(cb) || cb.includes(ca))) {
    return 0.7 + 0.25 * (Math.min(ca.length, cb.length) / Math.max(ca.length, cb.length));
  }
  if (ca.length < 2 || cb.length < 2) return 0;
  const A = bigrams(ca);
  const B = bigrams(cb);
  let inter = 0;
  for (const [k, v] of A) inter += Math.min(v, B.get(k) || 0);
  return (2 * inter) / (ca.length - 1 + cb.length - 1);
}

const MATCH_THRESHOLD = 0.55;

export function findBestMatch(spoken) {
  const q = normalize(spoken);
  if (!q) return null;
  let best = null;
  const consider = (score, cand) => {
    if (!best || score > best.score) best = { ...cand, score };
  };

  for (const r of db.prepare('SELECT * FROM playlists').all()) {
    const names = [r.name, ...(r.aliases ? r.aliases.split(',') : [])];
    const s = Math.max(...names.map((n) => similarity(q, normalize(n))));
    consider(s, { type: 'playlist', id: r.id, label: r.name, shuffle: !!r.shuffle });
  }
  // Ersatz: Album, Interpret, Ordner – leicht abgewertet, damit Playlists gewinnen
  for (const { album } of db.prepare('SELECT DISTINCT album FROM tracks WHERE album IS NOT NULL').all()) {
    consider(similarity(q, normalize(album)) * 0.95, { type: 'album', label: album });
  }
  for (const { artist } of db.prepare('SELECT DISTINCT artist FROM tracks WHERE artist IS NOT NULL').all()) {
    consider(similarity(q, normalize(artist)) * 0.95, { type: 'artist', label: artist });
  }
  for (const { folder } of db.prepare("SELECT DISTINCT folder FROM tracks WHERE folder <> ''").all()) {
    const last = folder.split('/').pop();
    consider(similarity(q, normalize(last)) * 0.9, { type: 'folder', label: folder, spokenLabel: last });
  }

  if (!best || best.score < MATCH_THRESHOLD) return null;

  let trackIds = [];
  switch (best.type) {
    case 'playlist': trackIds = resolveTrackIds(getPlaylistRow(best.id)); break;
    case 'album':
      trackIds = db.prepare('SELECT id FROM tracks WHERE album = ? ORDER BY track_no, path').all(best.label).map((r) => r.id);
      break;
    case 'artist':
      trackIds = db.prepare('SELECT id FROM tracks WHERE artist = ? ORDER BY album, track_no, path').all(best.label).map((r) => r.id);
      break;
    case 'folder': trackIds = trackIdsInFolder(best.label); break;
  }
  return { ...best, trackIds };
}
