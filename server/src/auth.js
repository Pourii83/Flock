import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';

import { isUuid, one, query } from './db.js';

// The examples' placeholder is public: with it anyone could sign their own sessions.
const placeholder = /^change[-_]me/i.test(process.env.JWT_SECRET ?? '');
const SECRET = (!placeholder && process.env.JWT_SECRET) || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET || placeholder) {
  console.warn('[flock] JWT_SECRET not set — using a random secret; sessions reset on restart.');
}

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

export const signToken = (userId) => jwt.sign({ sub: userId }, SECRET, { expiresIn: '30d' });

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
 * Sessions are revocable: a token issued before the account's `sessions_valid_after` (unix seconds,
 * moved forward by a password change) no longer works. Cached per user; this one process is the only
 * writer of that column.
 */
const validAfter = new Map(); // userId -> seconds, or null for an account that doesn't exist

async function sessionsValidAfter(userId) {
  if (!validAfter.has(userId)) {
    const row = isUuid(userId) ? await one('SELECT sessions_valid_after FROM users WHERE id = $1', [userId]) : null;
    validAfter.set(userId, row ? Number(row.sessions_valid_after) : null);
  }
  return validAfter.get(userId);
}

/** The signed-in user a token belongs to, if it is still a live session. */
export async function verifySession(token) {
  let payload;
  try {
    payload = jwt.verify(token, SECRET);
  } catch {
    return null;
  }
  if (payload.guest || !payload.sub) return null;
  const after = await sessionsValidAfter(payload.sub);
  if (after == null) return null;
  return (payload.iat ?? 0) >= after ? payload.sub : null;
}

/** Signs out every device of this account (a token made afterwards, in the same request, still works). */
export async function revokeSessions(userId) {
  const seconds = Math.floor(Date.now() / 1000);
  await query('UPDATE users SET sessions_valid_after = $2 WHERE id = $1', [userId, seconds]);
  validAfter.set(userId, seconds);
}

export async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const userId = await verifySession(header.replace(/^Bearer /, '')).catch(() => null);
  if (!userId) return res.status(401).json({ error: 'Not signed in' });
  req.userId = userId;
  next();
}
