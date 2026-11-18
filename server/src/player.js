import crypto from 'node:crypto';
import { db } from './db.js';
import { getTrack } from './library.js';
import { signedUrl } from './signing.js';

// Wiedergabezustand pro Echo-Gerät:
// { queueId, label, original:[ids], queue:[ids], index, offsetMs, shuffle, loop, failCount }

export function loadState(deviceId) {
  const r = db.prepare('SELECT state FROM device_state WHERE device_id = ?').get(deviceId);
  return r ? JSON.parse(r.state) : null;
}

export function saveState(deviceId, s) {
  db.prepare(`INSERT INTO device_state (device_id, state, updated_at) VALUES (?, ?, ?)
              ON CONFLICT(device_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`)
    .run(deviceId, JSON.stringify(s), Date.now());
}

export function shuffleArray(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function newQueue(trackIds, label, shuffle = false) {
  return {
    queueId: crypto.randomBytes(4).toString('hex'),
    label,
    original: [...trackIds],
    queue: shuffle ? shuffleArray(trackIds) : [...trackIds],
    index: 0,
    offsetMs: 0,
    shuffle: !!shuffle,
    loop: false,
    failCount: 0,
  };
}

export const makeToken = (s, i) => `${s.queueId}:${i}:${s.queue[i]}`;

export function parseToken(token) {
  const [queueId, idx, trackId] = String(token || '').split(':');
  if (!trackId) return null;
  return { queueId, index: Number(idx), trackId };
}

/** Position eines Tokens in der aktuellen Queue (robust auch nach Shuffle-Umschaltung). */
export function indexFromToken(s, token) {
  const t = parseToken(token);
  if (!t || !s) return -1;
  if (s.queue[t.index] === t.trackId) return t.index;
  return s.queue.indexOf(t.trackId);
}

export function nextIndex(s, from = s.index) {
  if (from + 1 < s.queue.length) return from + 1;
  return s.loop && s.queue.length ? 0 : -1;
}

export function setShuffle(s, on) {
  const current = s.queue[s.index];
  if (on) {
    const rest = [...s.original];
    const ci = rest.indexOf(current);
    if (ci >= 0) rest.splice(ci, 1);
    s.queue = current ? [current, ...shuffleArray(rest)] : shuffleArray(rest);
    s.index = 0;
  } else {
    s.queue = [...s.original];
    s.index = Math.max(0, s.queue.indexOf(current));
  }
  s.shuffle = on;
}

function metadataFor(s, track) {
  const md = {
    title: track.title || track.path,
    subtitle: [track.artist, track.album].filter(Boolean).join(' – ') || s.label || '',
  };
  if (track.has_cover) {
    const url = signedUrl('cover', track.id);
    md.art = { sources: [{ url }] };
    md.backgroundImage = { sources: [{ url }] };
  }
  return md;
}

/**
 * Hängt eine AudioPlayer.Play-Direktive an. Überspringt Titel, deren Datei fehlt.
 * Gibt den tatsächlich gespielten Index zurück oder -1.
 */
export function addPlay(rb, s, i, { behavior = 'REPLACE_ALL', offset = 0, expectedPrev } = {}) {
  for (let tries = 0; tries < s.queue.length && i >= 0; tries++) {
    const track = getTrack(s.queue[i]);
    if (track) {
      rb.addAudioPlayerPlayDirective(
        behavior,
        signedUrl('stream', track.id),
        makeToken(s, i),
        Math.max(0, Math.floor(offset)),
        behavior === 'ENQUEUE' ? expectedPrev : undefined,
        metadataFor(s, track),
      );
      return i;
    }
    i = nextIndex(s, i);
    offset = 0;
  }
  return -1;
}

/** Records a play in the history ("Recent" page). Resumes (offset > 0) are not counted. */
export function recordPlay(deviceId, s, index, offsetMs) {
  if (offsetMs > 1000 || !s.queue[index]) return;
  db.prepare('INSERT INTO play_history (track_id, device_id, label, played_at) VALUES (?, ?, ?, ?)')
    .run(s.queue[index], deviceId, s.label || null, Date.now());
  db.prepare('DELETE FROM play_history WHERE id <= (SELECT MAX(id) - 5000 FROM play_history)').run();
}
