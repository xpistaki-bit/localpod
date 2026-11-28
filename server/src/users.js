import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { db } from './db.js';
import { config } from './config.js';

const scrypt = promisify(crypto.scrypt);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const now = () => Date.now();

export const MIN_PASSWORD_LENGTH = 8;

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// --------------------------------------------------------------------------- passwords

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  const [algo, saltHex, keyHex] = String(stored || '').split('$');
  if (algo !== 'scrypt' || !saltHex || !keyHex) return false;
  const key = await scrypt(String(password), Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(keyHex, 'hex');
  return expected.length === key.length && crypto.timingSafeEqual(key, expected);
}

function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD_LENGTH) {
    throw new HttpError(400, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
}

function normalizeEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  // A dot in the domain is not required, so service accounts like "tubepod@local" work.
  if (!/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*$/.test(e)) throw new HttpError(400, 'Please enter a valid e-mail address');
  return e;
}

export const generatePassword = () => crypto.randomBytes(9).toString('base64url');

// --------------------------------------------------------------------------- users

const publicUser = (u) => u && ({
  id: u.id, email: u.email, isAdmin: !!u.is_admin, createdAt: u.created_at, lastLoginAt: u.last_login_at,
});

export const userCount = () => db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
export const findUserByEmail = (email) => db.prepare('SELECT * FROM users WHERE email = ?').get(String(email || '').trim());
export const findUserById = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
export const listUsers = () => db.prepare('SELECT * FROM users ORDER BY email').all().map(publicUser);

export function registrationOpen() {
  if (config.registration === 'open') return true;
  if (config.registration === 'first') return userCount() === 0;
  return false;
}

export async function createUser(email, password, { isAdmin = false } = {}) {
  const e = normalizeEmail(email);
  checkPassword(password);
  if (findUserByEmail(e)) throw new HttpError(409, 'An account with this e-mail already exists');
  const hash = await hashPassword(password);
  const { lastInsertRowid } = db.prepare(
    'INSERT INTO users (email, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?)'
  ).run(e, hash, isAdmin ? 1 : 0, now());
  return publicUser(findUserById(lastInsertRowid));
}

/** Self-registration from the web UI. The very first account becomes admin. */
export async function registerUser(email, password) {
  if (!registrationOpen()) throw new HttpError(403, 'Registration is closed. Ask the administrator for an account.');
  return createUser(email, password, { isAdmin: userCount() === 0 });
}

export async function setPassword(userId, password) {
  checkPassword(password);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await hashPassword(password), userId);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId); // log out everywhere
}

export async function changePassword(userId, current, next) {
  const u = findUserById(userId);
  if (!u || !(await verifyPassword(current, u.password_hash))) throw new HttpError(400, 'Current password is wrong');
  await setPassword(userId, next);
}

export function setAdmin(userId, isAdmin) {
  if (!isAdmin && db.prepare('SELECT COUNT(*) AS c FROM users WHERE is_admin = 1 AND id <> ?').get(userId).c === 0) {
    throw new HttpError(400, 'There must be at least one administrator');
  }
  db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(isAdmin ? 1 : 0, userId);
}

export function deleteUser(userId) {
  const u = findUserById(userId);
  if (!u) return false;
  if (u.is_admin) setAdmin(userId, false); // throws if last admin
  return db.prepare('DELETE FROM users WHERE id = ?').run(userId).changes > 0;
}

export async function authenticate(email, password) {
  const u = findUserByEmail(String(email || '').trim().toLowerCase());
  // always run a hash to keep timing similar for unknown users
  const ok = await verifyPassword(password, u?.password_hash || 'scrypt$00$00');
  if (!u || !ok) throw new HttpError(401, 'E-mail or password is wrong');
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now(), u.id);
  return publicUser(u);
}

/** Creates the admin from ADMIN_EMAIL / ADMIN_PASSWORD on first start (optional). */
export async function bootstrapAdmin() {
  if (userCount() > 0 || !config.bootstrapAdminEmail || !config.bootstrapAdminPassword) return;
  await createUser(config.bootstrapAdminEmail, config.bootstrapAdminPassword, { isAdmin: true });
  console.log(`[auth] Admin account ${config.bootstrapAdminEmail} created from environment`);
}

// --------------------------------------------------------------------------- sessions

export function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = now() + config.sessionDays * 86_400_000;
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(sha256(token), userId, now(), expires);
  return { token, expires };
}

export function userForSession(token) {
  if (!token) return null;
  const row = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
                          WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha256(token), now());
  return publicUser(row);
}

export const destroySession = (token) => token && db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));

export function cleanupExpired() {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
  db.prepare('DELETE FROM password_resets WHERE expires_at < ? OR used = 1').run(now());
}

// --------------------------------------------------------------------------- password reset

export function createResetToken(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .run(sha256(token), userId, now() + 60 * 60_000); // valid for 1 hour
  return token;
}

export async function resetWithToken(token, password) {
  const row = db.prepare('SELECT * FROM password_resets WHERE token_hash = ? AND used = 0 AND expires_at > ?')
    .get(sha256(String(token || '')), now());
  if (!row) throw new HttpError(400, 'This reset link is invalid or has expired. Please request a new one.');
  await setPassword(row.user_id, password);
  db.prepare('UPDATE password_resets SET used = 1 WHERE user_id = ?').run(row.user_id);
}
