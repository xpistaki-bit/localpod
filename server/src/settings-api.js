import express from 'express';
import { config } from './config.js';
import { listSettings, updateSettings, resetSetting } from './settings.js';
import { getLogLines } from './logbuffer.js';
import { mailEnabled, sendMail } from './mailer.js';
import { scanStatus } from './library.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

/** Administrator-only API behind /api/settings (mounted with requireUser + requireAdmin). */
export function settingsRouter() {
  const r = express.Router();

  const payload = () => ({
    settings: listSettings(),
    info: {
      version: config.version,
      musicDir: config.musicDir,
      dataDir: config.dataDir,
      port: config.port,
      verifyAlexaSignature: config.verifyAlexaSignature,
      trackCount: scanStatus().trackCount,
      nodeVersion: process.version,
      uptimeSec: Math.round(process.uptime()),
    },
  });

  r.get('/', (req, res) => res.json(payload()));

  r.put('/', wrap(async (req, res) => {
    updateSettings(req.body?.values || {});
    res.json(payload());
  }));

  r.delete('/:key', wrap(async (req, res) => {
    resetSetting(req.params.key);
    res.json(payload());
  }));

  r.get('/logs', (req, res) => {
    res.json({ lines: getLogLines(Number(req.query.after) || 0, Math.min(Number(req.query.limit) || 500, 1000)) });
  });

  r.post('/test-mail', wrap(async (req, res) => {
    if (!mailEnabled()) return res.status(400).json({ error: 'No SMTP server configured' });
    const to = String(req.body?.to || req.user.email);
    await sendMail({
      to,
      subject: `${config.skillName}: test e-mail`,
      text: 'This is a test e-mail from LocalPod. E-mail delivery works.',
      html: '<p>This is a test e-mail from <b>LocalPod</b>. E-mail delivery works.</p>',
    });
    res.json({ ok: true, to });
  }));

  r.use((err, req, res, next) => {
    if (!err.status) console.error('[settings]', err.message);
    res.status(err.status || 500).json({ error: err.message });
  });
  return r;
}
