import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const env = process.env;
const dataDir = path.resolve(env.DATA_DIR || '/data');
fs.mkdirSync(dataDir, { recursive: true });

// Secret used to sign stream URLs. Generated once and stored in the data folder
// unless STREAM_SECRET is set.
function loadSecret() {
  if (env.STREAM_SECRET) return env.STREAM_SECRET;
  const file = path.join(dataDir, '.stream-secret');
  try {
    const s = fs.readFileSync(file, 'utf8').trim();
    if (s) return s;
  } catch { /* not created yet */ }
  const s = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, s, { mode: 0o600 });
  return s;
}

const publicBaseUrl = (env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');

// Version from package.json (bumped with every release, shown in the web app)
let version = '0.0.0';
try {
  version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
} catch { /* keep default */ }

export const config = {
  version,
  repoUrl: 'https://github.com/xpistaki-bit/localpod',
  port: Number(env.PORT || 3000),
  musicDir: path.resolve(env.MUSIC_DIR || '/music'),
  dataDir,
  publicBaseUrl,
  appUrl: (env.APP_URL || publicBaseUrl).replace(/\/+$/, ''),
  skillId: env.ALEXA_SKILL_ID || '',
  verifyAlexaSignature: env.ALEXA_VERIFY_SIGNATURE !== 'false',
  logAlexa: env.LOG_ALEXA === 'true',
  announcePlayback: env.ANNOUNCE_PLAYBACK !== 'false',
  streamSecret: loadSecret(),
  streamTtlHours: Number(env.STREAM_TTL_HOURS || 48),
  scanIntervalMin: Number(env.SCAN_INTERVAL_MIN || 60),
  uploadDir: env.UPLOAD_SUBDIR || 'uploads',
  skillName: env.SKILL_NAME || 'Local Pod',

  // Accounts
  registration: ['first', 'open', 'closed'].includes(env.REGISTRATION) ? env.REGISTRATION : 'first',
  sessionDays: Number(env.SESSION_DAYS || 30),
  bootstrapAdminEmail: env.ADMIN_EMAIL || '',
  bootstrapAdminPassword: env.ADMIN_PASSWORD || '',

  // Optional e-mail for "forgot password"
  smtp: {
    host: env.SMTP_HOST || '',
    port: Number(env.SMTP_PORT || 587),
    secure: env.SMTP_SECURE === 'true',
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.SMTP_FROM || env.SMTP_USER || 'localpod@localhost',
  },
};
