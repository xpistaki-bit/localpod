import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { config } from './config.js';
import {
  AUDIO_TYPES, scanLibrary, scanStatus, searchTracks, listFolders, getTrack, deleteTrackFile,
} from './library.js';
import {
  listPlaylists, getPlaylist, createPlaylist, updatePlaylist, deletePlaylist, findBestMatch,
} from './playlists.js';
import { sendTrack, sendCover } from './media.js';
import { db } from './db.js';

const safeSegments = (p) => String(p || '')
  .split(/[\\/]+/)
  .map((s) => s.trim())
  .filter((s) => s && s !== '.' && s !== '..' && !s.startsWith('.'))
  .map((s) => s.replace(/[<>:"|?*\x00-\x1f]/g, '_'));

const upload = multer({
  storage: multer.diskStorage({
    destination(req, file, cb) {
      const dir = path.join(config.musicDir, ...safeSegments(config.uploadDir), ...safeSegments(req.query.folder));
      fs.mkdir(dir, { recursive: true }, (err) => cb(err, dir));
    },
    filename(req, file, cb) {
      // browsers send file names as latin1 – convert to UTF-8
      const name = Buffer.from(file.originalname, 'latin1').toString('utf8');
      cb(null, path.basename(name).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_'));
    },
  }),
  fileFilter(req, file, cb) {
    cb(null, !!AUDIO_TYPES[path.extname(file.originalname).toLowerCase()]);
  },
  limits: { fileSize: 500 * 1024 * 1024 },
});

const wrap = (fn) => (req, res, next) => {
  try {
    const out = fn(req, res);
    if (out instanceof Promise) out.catch(next);
  } catch (e) { next(e); }
};

export function adminRouter() {
  const r = express.Router();

  r.get('/status', (req, res) => res.json({
    ...scanStatus(),
    publicBaseUrl: config.publicBaseUrl,
    skillIdConfigured: !!config.skillId,
    musicDir: config.musicDir,
  }));

  r.post('/rescan', (req, res) => {
    scanLibrary().catch(() => {});
    res.status(202).json({ started: true });
  });

  r.get('/folders', (req, res) => res.json(listFolders()));
  r.get('/tracks', (req, res) => res.json(searchTracks(req.query)));
  r.get('/tracks/:id', (req, res) => {
    const t = getTrack(req.params.id);
    return t ? res.json(t) : res.status(404).json({ error: 'Not found' });
  });
  r.get('/tracks/:id/stream', sendTrack);
  r.get('/tracks/:id/cover', wrap(sendCover));
  // Delete a song: removes the file from the music folder (administrators only)
  r.delete('/tracks/:id', wrap(async (req, res) => {
    if (!req.user?.isAdmin) return res.status(403).json({ error: 'Only administrators can delete songs' });
    const t = await deleteTrackFile(req.params.id);
    return t ? res.status(204).end() : res.status(404).json({ error: 'Not found' });
  }));

  r.get('/playlists', (req, res) => res.json(listPlaylists()));
  r.post('/playlists', wrap((req, res) => res.status(201).json(createPlaylist(req.body || {}))));
  r.get('/playlists/:id', (req, res) => {
    const p = getPlaylist(Number(req.params.id));
    return p ? res.json(p) : res.status(404).json({ error: 'Not found' });
  });
  r.put('/playlists/:id', wrap((req, res) => {
    const p = updatePlaylist(Number(req.params.id), req.body || {});
    return p ? res.json(p) : res.status(404).json({ error: 'Not found' });
  }));
  r.delete('/playlists/:id', (req, res) => (deletePlaylist(Number(req.params.id))
    ? res.status(204).end() : res.status(404).json({ error: 'Not found' })));

  // Recently played on Alexa (newest first)
  r.get('/recent', (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 50, 500);
    res.json(db.prepare(`SELECT h.played_at AS playedAt, h.label, h.device_id AS deviceId, t.*
                         FROM play_history h JOIN tracks t ON t.id = h.track_id
                         ORDER BY h.played_at DESC LIMIT ?`).all(limit));
  });

  // What would Alexa play for this phrase?
  r.get('/match', (req, res) => {
    const m = findBestMatch(String(req.query.q || ''));
    res.json(m ? { type: m.type, label: m.label, score: Number(m.score.toFixed(2)), trackCount: m.trackIds.length } : null);
  });

  r.post('/upload', upload.array('files', 200), (req, res) => {
    scanLibrary().catch(() => {});
    res.json({ uploaded: (req.files || []).map((f) => path.relative(config.musicDir, f.path)) });
  });

  r.use((err, req, res, next) => {
    console.error('[api]', err.message);
    res.status(err.status || 500).json({ error: err.message });
  });
  return r;
}
