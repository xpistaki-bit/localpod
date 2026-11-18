import path from 'node:path';
import { config } from './config.js';
import { AUDIO_TYPES, getTrack, readCover } from './library.js';

export function sendTrack(req, res) {
  const t = getTrack(req.params.id);
  if (!t) return res.status(404).end();
  const type = AUDIO_TYPES[path.extname(t.path).toLowerCase()] || 'application/octet-stream';
  res.sendFile(t.path, {
    root: config.musicDir,
    acceptRanges: true,
    headers: { 'Content-Type': type, 'Cache-Control': 'private, max-age=86400' },
  }, (err) => {
    if (err && !res.headersSent) res.status(err.status || 500).end();
  });
}

export async function sendCover(req, res) {
  const t = getTrack(req.params.id);
  if (!t || !t.has_cover) return res.status(404).end();
  const pic = await readCover(t);
  if (!pic) return res.status(404).end();
  res.set('Content-Type', pic.format).set('Cache-Control', 'private, max-age=86400').send(pic.data);
}
