import express from 'express';
import { config } from './config.js';
import {
  HttpError, authenticate, registerUser, registrationOpen, createSession, userForSession, destroySession,
  findUserByEmail, createResetToken, resetWithToken, changePassword, listUsers, setAdmin, deleteUser,
  userCount, createUser, generatePassword, MIN_PASSWORD_LENGTH,
} from './users.js';
import { mailEnabled, sendResetMail } from './mailer.js';

const COOKIE = 'lp_session';

function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function setSessionCookie(req, res, token, expires) {
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/', expires: new Date(expires),
  });
}

/** Attaches req.user if a valid session cookie is present. */
export function sessionMiddleware(req, res, next) {
  req.sessionToken = readCookie(req, COOKIE);
  req.user = userForSession(req.sessionToken);
  next();
}

export function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in' });
  next();
}

export function requireAdmin(req, res, next) {
  if (!req.user?.isAdmin) return res.status(403).json({ error: 'Administrators only' });
  next();
}

/**
 * CSRF protection: state-changing API calls must carry a custom header.
 * Browsers never send custom headers cross-site without a CORS preflight, which we don't allow.
 */
export function requireAjaxHeader(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'localpod') return res.status(403).json({ error: 'Missing request header' });
  next();
}

/**
 * The real client IP for rate limiting.
 * Behind Cloudflare, X-Forwarded-For can be pre-filled by the client (and req.ip with
 * 'trust proxy' takes its left-most entry), so it must not be trusted for security
 * decisions. Cloudflare sets CF-Connecting-IP itself and overwrites any value a client
 * sends. Requests from the LAN without that header fall back to the TCP peer address.
 */
export function clientIp(req) {
  const cf = req.get('CF-Connecting-IP');
  if (cf && /^[0-9a-fA-F:.]{3,45}$/.test(cf)) return cf;
  return req.socket.remoteAddress || 'unknown';
}

// Simple in-memory rate limiting for login / forgot-password
const attempts = new Map();
function rateLimit(key, max = 10, windowMs = 15 * 60_000) {
  const t = Date.now();
  const a = attempts.get(key);
  if (!a || a.reset < t) { attempts.set(key, { count: 1, reset: t + windowMs }); return; }
  a.count++;
  if (a.count > max) throw new HttpError(429, 'Too many attempts. Please wait a few minutes.');
}
setInterval(() => { const t = Date.now(); for (const [k, v] of attempts) if (v.reset < t) attempts.delete(k); }, 60_000).unref();

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

export function authRouter() {
  const r = express.Router();

  r.get('/me', (req, res) => res.json({
    user: req.user,
    registrationOpen: registrationOpen(),
    firstRun: userCount() === 0,
    mailEnabled: mailEnabled(),
    minPasswordLength: MIN_PASSWORD_LENGTH,
    skillName: config.skillName,
    version: config.version,
    repoUrl: config.repoUrl,
  }));

  r.post('/register', wrap(async (req, res) => {
    rateLimit(`reg:${clientIp(req)}`, 20);
    const user = await registerUser(req.body?.email, req.body?.password);
    const s = createSession(user.id);
    setSessionCookie(req, res, s.token, s.expires);
    res.status(201).json({ user });
  }));

  r.post('/login', wrap(async (req, res) => {
    rateLimit(`login:${clientIp(req)}`);
    // second, IP-independent limit per account: slows down guessing even across many IPs
    rateLimit(`login-account:${String(req.body?.email || '').trim().toLowerCase()}`, 20);
    const user = await authenticate(req.body?.email, req.body?.password);
    const s = createSession(user.id);
    setSessionCookie(req, res, s.token, s.expires);
    res.json({ user });
  }));

  r.post('/logout', (req, res) => {
    destroySession(req.sessionToken);
    res.clearCookie(COOKIE, { path: '/' });
    res.status(204).end();
  });

  // Always answers the same way so nobody can probe which e-mails have accounts.
  r.post('/forgot', wrap(async (req, res) => {
    rateLimit(`forgot:${clientIp(req)}`, 5);
    if (mailEnabled()) {
      const u = findUserByEmail(String(req.body?.email || '').trim().toLowerCase());
      if (u) {
        const link = `${config.appUrl || `${req.protocol}://${req.get('host')}`}/#/reset?token=${createResetToken(u.id)}`;
        sendResetMail(u.email, link).catch((e) => console.error('[mail] Sending reset mail failed:', e.message));
      }
    }
    res.json({ mailEnabled: mailEnabled() });
  }));

  r.post('/reset', wrap(async (req, res) => {
    rateLimit(`reset:${clientIp(req)}`);
    await resetWithToken(req.body?.token, req.body?.password);
    res.json({ ok: true });
  }));

  // --- signed-in user ---
  r.post('/password', requireUser, wrap(async (req, res) => {
    await changePassword(req.user.id, req.body?.current, req.body?.password);
    const s = createSession(req.user.id); // other sessions were revoked
    setSessionCookie(req, res, s.token, s.expires);
    res.json({ ok: true });
  }));

  // --- admin: user management ---
  r.get('/users', requireUser, requireAdmin, (req, res) => res.json({ users: listUsers(), registration: config.registration }));
  r.post('/users', requireUser, requireAdmin, wrap(async (req, res) => {
    const password = req.body?.password || generatePassword();
    const user = await createUser(req.body?.email, password, { isAdmin: !!req.body?.isAdmin });
    res.status(201).json({ user, password: req.body?.password ? undefined : password });
  }));
  r.put('/users/:id', requireUser, requireAdmin, wrap(async (req, res) => {
    setAdmin(Number(req.params.id), !!req.body?.isAdmin);
    res.json({ users: listUsers(), registration: config.registration });
  }));
  r.delete('/users/:id', requireUser, requireAdmin, wrap(async (req, res) => {
    if (Number(req.params.id) === req.user.id) throw new HttpError(400, 'You cannot delete your own account here');
    deleteUser(Number(req.params.id));
    res.status(204).end();
  }));

  r.use((err, req, res, next) => {
    if (!err.status) console.error('[auth]', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Internal error' });
  });
  return r;
}
