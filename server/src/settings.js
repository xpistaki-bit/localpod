// Settings that administrators can change in the web app (Settings page).
// Precedence: value set in the web app (stored in the database) > .env > built-in default.
// Changes are applied to the running server immediately – no restart needed.
import { db } from './db.js';
import { config } from './config.js';

const env = process.env;

/** Values as they come from .env / defaults, captured once at startup. */
const base = {
  PUBLIC_BASE_URL: config.publicBaseUrl,
  ALEXA_SKILL_ID: config.skillId,
  SKILL_NAME: config.skillName,
  ANNOUNCE_PLAYBACK: config.announcePlayback,
  STREAM_TTL_HOURS: config.streamTtlHours,
  SCAN_INTERVAL_MIN: config.scanIntervalMin,
  UPLOAD_SUBDIR: config.uploadDir,
  REGISTRATION: config.registration,
  SESSION_DAYS: config.sessionDays,
  LOG_ALEXA: config.logAlexa,
  APP_URL: (env.APP_URL || '').replace(/\/+$/, ''),
  SMTP_HOST: config.smtp.host,
  SMTP_PORT: config.smtp.port,
  SMTP_SECURE: config.smtp.secure,
  SMTP_USER: config.smtp.user,
  SMTP_PASS: config.smtp.pass,
  SMTP_FROM: env.SMTP_FROM || '',
};

const httpsUrl = (v) => (v === '' || /^https:\/\/[^\s/]+[^\s]*$/.test(v) ? null : 'Must start with https:// (or be empty)');
const anyUrl = (v) => (v === '' || /^https?:\/\/[^\s/]+[^\s]*$/.test(v) ? null : 'Must start with http:// or https:// (or be empty)');

export const DEFINITIONS = [
  // ---- Alexa & network
  { key: 'PUBLIC_BASE_URL', group: 'Alexa & network', type: 'string', label: 'Public HTTPS URL',
    help: 'Address of LocalPod on the internet, e.g. https://localpod.example.com. Alexa downloads the music from here.',
    validate: httpsUrl, normalize: (v) => v.trim().replace(/\/+$/, '') },
  { key: 'ALEXA_SKILL_ID', group: 'Alexa & network', type: 'string', label: 'Alexa Skill ID',
    help: 'amzn1.ask.skill.… – when set, only your skill may use this server. Empty = accept any skill.',
    validate: (v) => (v === '' || /^amzn1\.ask\.skill\.[0-9a-f-]{20,}$/i.test(v) ? null : 'Expected amzn1.ask.skill.…'),
    normalize: (v) => v.trim() },
  { key: 'SKILL_NAME', group: 'Alexa & network', type: 'string', label: 'Name in the greeting',
    help: 'Alexa says "Willkommen bei …" with this name.', validate: (v) => (v.trim() ? null : 'Must not be empty'),
    normalize: (v) => v.trim() },
  { key: 'ANNOUNCE_PLAYBACK', group: 'Alexa & network', type: 'bool', label: 'Announce what is played',
    help: 'Alexa says "Ich spiele die Playlist …" before the music starts. Off = music starts right away (also for Home Assistant automations).' },
  { key: 'STREAM_TTL_HOURS', group: 'Alexa & network', type: 'int', min: 1, max: 720, label: 'Stream link validity (hours)',
    help: 'How long the signed music links handed to Alexa stay valid.' },

  // ---- Library
  { key: 'SCAN_INTERVAL_MIN', group: 'Library', type: 'int', min: 0, max: 10080, label: 'Automatic rescan (minutes)',
    help: 'Rescan the music folder every N minutes. 0 = only on start, upload and the Rescan button.' },
  { key: 'UPLOAD_SUBDIR', group: 'Library', type: 'string', label: 'Upload folder',
    help: 'Sub-folder of the music folder for uploads from the web app and other tools.',
    validate: (v) => (/^[^/\\.][^\\]*$/.test(v) && !v.split('/').includes('..') ? null : 'Relative folder name, e.g. uploads'),
    normalize: (v) => v.trim().replace(/^\/+|\/+$/g, '') },

  // ---- Accounts
  { key: 'REGISTRATION', group: 'Accounts', type: 'enum', options: ['first', 'open', 'closed'], label: 'Self-registration',
    help: 'first = only the very first account · open = anyone who can reach the web app · closed = nobody (admins add users).' },
  { key: 'SESSION_DAYS', group: 'Accounts', type: 'int', min: 1, max: 365, label: 'Stay signed in (days)',
    help: 'Applies to new sign-ins.' },

  // ---- E-mail
  { key: 'SMTP_HOST', group: 'E-mail (forgot password)', type: 'string', label: 'SMTP server',
    help: 'Empty = no e-mail; passwords are then reset on the shell (localpod reset-password).', normalize: (v) => v.trim() },
  { key: 'SMTP_PORT', group: 'E-mail (forgot password)', type: 'int', min: 1, max: 65535, label: 'SMTP port' },
  { key: 'SMTP_SECURE', group: 'E-mail (forgot password)', type: 'bool', label: 'TLS from the start (port 465)',
    help: 'Off for port 587 (STARTTLS).' },
  { key: 'SMTP_USER', group: 'E-mail (forgot password)', type: 'string', label: 'SMTP user', normalize: (v) => v.trim() },
  { key: 'SMTP_PASS', group: 'E-mail (forgot password)', type: 'secret', label: 'SMTP password' },
  { key: 'SMTP_FROM', group: 'E-mail (forgot password)', type: 'string', label: 'Sender address',
    help: 'Defaults to the SMTP user.', normalize: (v) => v.trim() },
  { key: 'APP_URL', group: 'E-mail (forgot password)', type: 'string', label: 'Address in reset links',
    help: 'Defaults to the public HTTPS URL.', validate: anyUrl, normalize: (v) => v.trim().replace(/\/+$/, '') },

  // ---- Diagnostics
  { key: 'LOG_ALEXA', group: 'Diagnostics', type: 'bool', label: 'Log Alexa requests',
    help: 'Writes every request from Alexa to the log (see below). Useful for troubleshooting, otherwise leave off.' },
];

const byKey = Object.fromEntries(DEFINITIONS.map((d) => [d.key, d]));
const listeners = [];

/** Register a callback that runs after settings changed: fn(changedKeys). */
export const onSettingsChange = (fn) => listeners.push(fn);

const loadOverrides = () => Object.fromEntries(
  db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, JSON.parse(r.value)]),
);

function effective(overrides) {
  const out = {};
  for (const d of DEFINITIONS) out[d.key] = d.key in overrides ? overrides[d.key] : base[d.key];
  return out;
}

/** Writes the effective values into the shared config object used everywhere. */
function apply() {
  const v = effective(loadOverrides());
  config.publicBaseUrl = v.PUBLIC_BASE_URL;
  config.skillId = v.ALEXA_SKILL_ID;
  config.skillName = v.SKILL_NAME;
  config.announcePlayback = v.ANNOUNCE_PLAYBACK;
  config.streamTtlHours = v.STREAM_TTL_HOURS;
  config.scanIntervalMin = v.SCAN_INTERVAL_MIN;
  config.uploadDir = v.UPLOAD_SUBDIR;
  config.registration = v.REGISTRATION;
  config.sessionDays = v.SESSION_DAYS;
  config.logAlexa = v.LOG_ALEXA;
  config.appUrl = v.APP_URL || v.PUBLIC_BASE_URL;
  config.smtp = {
    host: v.SMTP_HOST,
    port: v.SMTP_PORT,
    secure: v.SMTP_SECURE,
    user: v.SMTP_USER,
    pass: v.SMTP_PASS,
    from: v.SMTP_FROM || v.SMTP_USER || 'localpod@localhost',
  };
}

export function initSettings() {
  apply();
  const keys = Object.keys(loadOverrides());
  if (keys.length) console.log(`[settings] values from the web app override .env: ${keys.join(', ')}`);
}

function coerce(d, raw) {
  switch (d.type) {
    case 'bool': return raw === true || raw === 'true' || raw === 1 || raw === '1';
    case 'int': {
      const n = Number(raw);
      if (!Number.isInteger(n)) throw Object.assign(new Error(`${d.label}: whole number expected`), { status: 400 });
      if ((d.min != null && n < d.min) || (d.max != null && n > d.max)) {
        throw Object.assign(new Error(`${d.label}: allowed range ${d.min}–${d.max}`), { status: 400 });
      }
      return n;
    }
    case 'enum':
      if (!d.options.includes(raw)) throw Object.assign(new Error(`${d.label}: one of ${d.options.join(', ')}`), { status: 400 });
      return raw;
    default: {
      let s = String(raw ?? '');
      if (d.normalize) s = d.normalize(s);
      const err = d.validate?.(s);
      if (err) throw Object.assign(new Error(`${d.label}: ${err}`), { status: 400 });
      return s;
    }
  }
}

/** Saves several settings at once (all validated before anything is written). */
export function updateSettings(values) {
  const entries = Object.entries(values || {}).map(([key, raw]) => {
    const d = byKey[key];
    if (!d) throw Object.assign(new Error(`Unknown setting ${key}`), { status: 400 });
    return [key, coerce(d, raw)];
  });
  const ins = db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
                          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  db.transaction(() => entries.forEach(([k, v]) => ins.run(k, JSON.stringify(v), Date.now())))();
  apply();
  const changed = entries.map(([k]) => k);
  if (changed.length) console.log(`[settings] changed: ${changed.join(', ')}`);
  listeners.forEach((fn) => fn(changed));
}

/** Removes the web-app value, so the .env value (or default) applies again. */
export function resetSetting(key) {
  if (!byKey[key]) throw Object.assign(new Error(`Unknown setting ${key}`), { status: 400 });
  db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  apply();
  console.log(`[settings] reset to .env: ${key}`);
  listeners.forEach((fn) => fn([key]));
}

/** For the web app. Secret values are never sent, only whether they are set. */
export function listSettings() {
  const overrides = loadOverrides();
  const eff = effective(overrides);
  return DEFINITIONS.map((d) => {
    const fromEnv = base[d.key] !== '' && base[d.key] != null && env[d.key] != null;
    const item = {
      key: d.key, group: d.group, type: d.type, label: d.label, help: d.help || '',
      options: d.options, min: d.min, max: d.max,
      source: d.key in overrides ? 'web' : (fromEnv ? 'env' : 'default'),
    };
    if (d.type === 'secret') {
      item.isSet = Boolean(eff[d.key]);
      item.envIsSet = Boolean(base[d.key]);
    } else {
      item.value = eff[d.key];
      item.envValue = base[d.key];
    }
    return item;
  });
}
