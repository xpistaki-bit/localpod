import './logbuffer.js'; // first: capture all log output for Settings → Log
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { scanLibrary, startScanScheduler } from './library.js';
import { alexaRequestHandlers } from './skill.js';
import { adminRouter } from './admin-api.js';
import { verifySigned } from './signing.js';
import { sendTrack, sendCover } from './media.js';
import {
  sessionMiddleware, requireUser, requireAdmin, requireAjaxHeader, authRouter,
} from './auth.js';
import { initSettings, onSettingsChange } from './settings.js';
import { settingsRouter } from './settings-api.js';
import { resetMailer } from './mailer.js';
import { bootstrapAdmin, cleanupExpired, userCount } from './users.js';

// Apply values saved in the web app (Settings page) on top of .env
initSettings();
onSettingsChange((keys) => {
  if (keys.includes('SCAN_INTERVAL_MIN')) startScanScheduler();
  if (keys.some((k) => k.startsWith('SMTP_'))) resetMailer();
});

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  next();
});

// ---- public (used by Alexa) ----
app.get('/health', (req, res) => res.json({ ok: true, version: config.version }));
app.post('/alexa', ...alexaRequestHandlers()); // verifies Amazon signature + timestamp
app.get('/stream/:id', verifySigned('stream'), sendTrack);
app.get('/cover/:id', verifySigned('cover'), (req, res, next) => sendCover(req, res).catch(next));

// ---- web UI + API ----
app.use('/api', sessionMiddleware, requireAjaxHeader, express.json({ limit: '2mb' }));
app.use('/api/auth', authRouter());
app.use('/api/settings', requireUser, requireAdmin, settingsRouter());
app.use('/api', requireUser, adminRouter());
app.use(express.static(publicDir, { index: 'index.html' }));

await bootstrapAdmin();
cleanupExpired();
setInterval(cleanupExpired, 3_600_000).unref();

app.listen(config.port, () => {
  console.log(`[localpod] v${config.version} listening on port ${config.port} – music: ${config.musicDir} – data: ${config.dataDir}`);
  if (!config.publicBaseUrl) console.warn('[localpod] WARNING: PUBLIC_BASE_URL is not set – Alexa cannot play anything without a public HTTPS URL.');
  if (!config.skillId) console.warn('[localpod] Note: ALEXA_SKILL_ID is not set – requests from other skills are not rejected.');
  if (!config.verifyAlexaSignature) console.warn('[localpod] WARNING: Alexa signature check disabled (testing only!).');
  if (userCount() === 0) console.log('[localpod] No accounts yet – open the web UI and register. The first account becomes administrator.');
});

scanLibrary().catch(() => {});
startScanScheduler();
