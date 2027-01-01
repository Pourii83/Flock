import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';

import { log } from './logger.js';
import { JWT_SECRET as SECRET } from './env.js';
import { isUuid, one, query } from './db.js';

export const hashPassword = (pw) => bcrypt.hash(pw, 10);
export const checkPassword = (pw, hash) => bcrypt.compare(pw, hash);
// Compared when the username is unknown, so the answer takes as long as for a real account.
export const NO_ACCOUNT_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);
/**
 * Short-lived signed file links: a <video> element can't send an Authorization header, so the app asks
 * for one of these (after the normal membership check) and the browser then streams with Range requests.
 */
const fileSig = (messageId, exp) => crypto.createHmac('sha256', SECRET).update(`file:${messageId}:${exp}`).digest('base64url');
export function signFileLink(messageId, ttlSeconds = 600) {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  return { exp, sig: fileSig(messageId, exp) };
}
export function verifyFileLink(messageId, exp, sig) {
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum < Date.now() / 1000 || typeof sig !== 'string') return false;
  const want = Buffer.from(fileSig(messageId, expNum));
  const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

export const signToken = (userId) => jwt.sign({ sub: userId, jti: crypto.randomUUID(), ms: Date.now() }, SECRET, { expiresIn: '30d' });

/** Signed-in users only; guest tokens are refused everywhere except meeting-room signaling. */
export function verifyToken(token) {
  try {
    const payload = jwt.verify(token, SECRET);
    return payload.guest ? null : payload.sub;
  } catch {
    return null;
  }
}

/** A guest's pass into one meeting room: a random id, the name they typed, and the room. */
export const signGuestToken = ({ guestId, name, roomId }, expiresInSeconds) =>
  jwt.sign({ sub: guestId, guest: { name, roomId } }, SECRET, { expiresIn: Math.max(60, Math.floor(expiresInSeconds)) });

export function verifyGuestToken(token) {
  try {
    const payload = jwt.verify(token, SECRET);
    return payload.guest ? { guestId: payload.sub, name: payload.guest.name, roomId: payload.guest.roomId } : null;
  } catch {
    return null;
  }
}

/**
 * Sessions are revocable: a token issued before the account's `sessions_valid_after_ms` (unix
 * milliseconds, moved forward by a password change) no longer works. Millisecond precision keeps a
 * token made in the same second as a revocation from surviving it. Cached per user; this one process
 * is the only writer of that column.
 */
const validAfter = new Map(); // userId -> milliseconds, or null for an account that doesn't exist

async function sessionsValidAfter(userId) {
  if (!validAfter.has(userId)) {
    const row = isUuid(userId) ? await one('SELECT sessions_valid_after_ms FROM users WHERE id = $1', [userId]) : null;
    validAfter.set(userId, row ? Number(row.sessions_valid_after_ms) : null);
  }
  return validAfter.get(userId);
}

/** Sessions signed out one by one: token hash -> when that token would have expired (unix seconds). */
const ended = new Map();
export const tokenHash = (token) => crypto.createHash('sha256').update(String(token).split('.').slice(0, 2).join('.')).digest('hex');

/** At startup loads the ended sessions; later calls forget those that have expired anyway. */
export async function loadEndedSessions() {
  const seconds = Math.floor(Date.now() / 1000);
  await query('DELETE FROM ended_sessions WHERE expires_at < $1', [seconds]);
  await query('DELETE FROM sessions WHERE expires_at < $1', [seconds]);
  for (const [hash, entry] of touched) if (Date.now() - entry.at > TOUCH_MS) touched.delete(hash);
  for (const row of await query('SELECT token_hash, expires_at FROM ended_sessions')) ended.set(row.token_hash, row.expires_at);
  // Never emptied first: a signed-out token must not work even for a moment.
  for (const [hash, expires] of ended) if (expires < seconds) ended.delete(hash);
}

/** Signs out the one session this (already verified) token belongs to. */
export const endSession = (token) => endSessionHash(tokenHash(token), jwt.decode(token)?.exp ?? Math.floor(Date.now() / 1000) + 30 * 86400);

async function endSessionHash(hash, expires) {
  ended.set(hash, expires);
  await query('DELETE FROM sessions WHERE token_hash = $1', [hash]);
  await query('INSERT INTO ended_sessions (token_hash, expires_at) VALUES ($1, $2) ON CONFLICT DO NOTHING', [hash, expires]);
}

// ---------- the list of devices ----------

/** A session's row is written at most this often while it is in use. */
const TOUCH_MS = 5 * 60_000;
const touched = new Map(); // token hash -> { at, ip, agent, done }

/** Notes that this (already verified) session was just used, from where and by which app. */
function touchSession(userId, token, ip, agent) {
  const hash = tokenHash(token);
  const last = touched.get(hash);
  if (last && Date.now() - last.at < TOUCH_MS && last.ip === ip && last.agent === agent) return last.done;
  const { iat, exp, ms } = jwt.decode(token);
  const at = Date.now();
  const createdAt = Number.isFinite(ms) ? ms : (iat ?? 0) * 1000;
  const done = query(
    `INSERT INTO sessions (token_hash, user_id, user_agent, ip, created_at, last_seen_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (token_hash) DO UPDATE SET user_agent = $3, ip = $4, last_seen_at = $6`,
    [hash, userId, agent, ip, createdAt, at, exp],
  ).catch((error) => {
    touched.delete(hash);
    log.error('session not noted', { error });
  });
  touched.set(hash, { at, ip, agent, done });
  return done;
}

/** A session's live connection closed: that is when it was last seen. */
export const sessionLeft = (hash) => query('UPDATE sessions SET last_seen_at = $2 WHERE token_hash = $1', [hash, Date.now()]);

/** The account's signed-in devices, the most recently used first. */
export async function listSessions(userId, currentHash) {
  await touched.get(currentHash)?.done;
  const after = (await sessionsValidAfter(userId)) ?? 0;
  const rows = await query('SELECT * FROM sessions WHERE user_id = $1 AND expires_at > $2 ORDER BY last_seen_at DESC', [userId, Math.floor(Date.now() / 1000)]);
  return rows.filter((row) => !ended.has(row.token_hash) && Number(row.created_at) >= after);
}

/** Signs out one of the account's own sessions from another; false when there is no such session. */
export async function endOwnSession(userId, hash) {
  const row = await one('SELECT expires_at FROM sessions WHERE token_hash = $1 AND user_id = $2', [hash, userId]);
  if (!row) return false;
  await endSessionHash(hash, Number(row.expires_at));
  return true;
}

/** The app, system and kind of device behind a User-Agent, in the words the Devices list shows. */
export function describeAgent(agent) {
  const ua = String(agent ?? '');
  // The Android app's own requests carry its HTTP library's name.
  if (/^okhttp\//i.test(ua)) return { app: 'Flock', os: 'Android', kind: 'phone' };
  const os = /iPhone|iPod/.test(ua) ? 'iOS' : /iPad/.test(ua) ? 'iPadOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'ChromeOS' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  // Most browsers also call themselves Chrome or Safari, so their own names are looked for first.
  const app = /Electron\//.test(ua) ? 'Flock' : /Edg(A|iOS)?\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /SamsungBrowser\//.test(ua) ? 'Samsung Internet' : /(Firefox|FxiOS)\//.test(ua) ? 'Firefox' : /(Chrome|CriOS)\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  const kind = os === 'iPadOS' || (os === 'Android' && !/Mobile/.test(ua)) ? 'tablet' : os === 'iOS' || os === 'Android' ? 'phone' : os ? 'computer' : 'unknown';
  return { app, os, kind };
}

/** The signed-in user a token belongs to, if it is still a live session. */
export async function verifySession(token) {
  let payload;
  try {
    payload = jwt.verify(token, SECRET);
  } catch {
    return null;
  }
  if (payload.guest || !payload.sub || ended.has(tokenHash(token))) return null;
  const after = await sessionsValidAfter(payload.sub);
  if (after == null) return null;
  const issued = Number.isFinite(payload.ms) ? payload.ms : (payload.iat ?? 0) * 1000;
  return issued >= after ? payload.sub : null;
}

/** Signs out every device of this account (a token made afterwards, in the same request, still works). */
export async function revokeSessions(userId) {
  const now = Date.now();
  await query('UPDATE users SET sessions_valid_after = $2, sessions_valid_after_ms = $3 WHERE id = $1', [userId, Math.floor(now / 1000), now]);
  validAfter.set(userId, now);
  await query('DELETE FROM sessions WHERE user_id = $1', [userId]);
}

export async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.replace(/^Bearer /, '');
  const userId = await verifySession(token).catch(() => null);
  if (!userId) return res.status(401).json({ error: 'Not signed in' });
  req.userId = userId;
  req.token = token;
  void touchSession(userId, token, req.ip ?? null, String(req.headers['user-agent'] ?? '').slice(0, 300));
  next();
}
