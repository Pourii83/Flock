// Notifications that reach a device even when Flock isn't open. For every new message (or ringing
// call) the server writes a small notification once and sends it to each of the recipients' devices
// by the way that device asked for:
// - Web Push: a browser or installed PWA, through the browser's push service (VAPID keys below).
// - Android "fcm": Google's push service (Firebase Cloud Messaging). The admin gives the server two
//   files from their own Firebase project (FCM_GOOGLE_SERVICES_FILE, FCM_SERVICE_ACCOUNT_FILE); the
//   app gets the project's public settings from /api/push/key, so one APK works with every server.
// - Android "direct": no Google at all. The app keeps one long-lived HTTP stream open to the server
//   (GET /api/push/stream, Server-Sent Events) from a background service, and notifications go down it.
import { createHash, createSign, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

import webpush from 'web-push';
import { plainPreview } from './preview.js';

import { one, query, now } from './db.js';
import { MAIN_REPO_URL } from './settings.js';

let ready = false;
let publicKey = '';

/** Loads the server's VAPID key pair, creating it on first start (kept in the database). */
export async function initPush() {
  await query(`
    CREATE TABLE IF NOT EXISTS push_keys (
      id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      public_key TEXT NOT NULL,
      private_key TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      -- Show the message text (off: only who wrote) and the language the notification is written in.
      preview BOOLEAN NOT NULL DEFAULT TRUE,
      lang TEXT NOT NULL DEFAULT 'en',
      created_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS push_subscriptions_user ON push_subscriptions (user_id);
    -- Android devices. id: the FCM registration token, or for "direct" the SHA-256 of the device's
    -- stream key (the key itself stays on the phone).
    CREATE TABLE IF NOT EXISTS push_devices (
      id TEXT PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      preview BOOLEAN NOT NULL DEFAULT TRUE,
      lang TEXT NOT NULL DEFAULT 'en',
      created_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS push_devices_user ON push_devices (user_id);
    -- The session that registered it: signing that device out from another one stops its notifications.
    ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS session_hash TEXT;
    ALTER TABLE push_devices ADD COLUMN IF NOT EXISTS session_hash TEXT;
    -- Apps that ring for calls themselves hear when a call is over; older ones would show that as a message.
    ALTER TABLE push_devices ADD COLUMN IF NOT EXISTS rings BOOLEAN NOT NULL DEFAULT FALSE;
  `);
  try {
    fcm = loadFcm();
    if (fcm) console.log(`[flock] Android notifications through Firebase project ${fcm.projectId}`);
  } catch (error) {
    fcm = null;
    console.warn('[flock] Firebase (FCM) not used:', error?.message ?? error);
  }
  let keys = await one('SELECT public_key, private_key FROM push_keys WHERE id = 1');
  if (!keys) {
    const made = webpush.generateVAPIDKeys();
    await query('INSERT INTO push_keys (id, public_key, private_key) VALUES (1, $1, $2) ON CONFLICT (id) DO NOTHING', [made.publicKey, made.privateKey]);
    keys = await one('SELECT public_key, private_key FROM push_keys WHERE id = 1');
  }
  // The contact push services may use about this sender: the project's public page.
  webpush.setVapidDetails(MAIN_REPO_URL, keys.public_key, keys.private_key);
  publicKey = keys.public_key;
  ready = true;
}

export const pushPublicKey = () => publicKey;

const ENDPOINT_RE = /^https:\/\/[^\s]{10,1000}$/;
// The browsers' push services. The server posts to this address, so it can't be just any host.
const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|(.+\.)?push\.services\.mozilla\.com|(.+\.)?notify\.windows\.com|(.+\.)?push\.apple\.com)$/;
const MAX_SUBSCRIPTIONS = 10;
function knownPushService(endpoint) {
  try {
    const url = new URL(endpoint);
    return ENDPOINT_RE.test(endpoint) && !url.port && PUSH_HOSTS.test(url.hostname);
  } catch {
    return false;
  }
}

export async function subscribe(userId, sub, { preview = true, lang = 'en', session = null } = {}) {
  const endpoint = String(sub?.endpoint ?? '');
  const p256dh = String(sub?.keys?.p256dh ?? '');
  const auth = String(sub?.keys?.auth ?? '');
  if (!knownPushService(endpoint) || !p256dh || !auth || p256dh.length > 200 || auth.length > 100) throw new Error('Invalid push subscription');
  await query(
    `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, preview, lang, created_at, session_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = $2, p256dh = $3, auth = $4, preview = $5, lang = $6, created_at = $7, session_hash = $8`,
    [endpoint, userId, p256dh, auth, !!preview, lang === 'fa' ? 'fa' : 'en', now(), session],
  );
  // The most recently used browsers are kept.
  await query(
    `DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint NOT IN
       (SELECT endpoint FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at DESC LIMIT ${MAX_SUBSCRIPTIONS})`,
    [userId],
  );
}

export const unsubscribe = (userId, endpoint) =>
  query('DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2', [String(endpoint ?? ''), userId]);

const WORDS = {
  en: { photo: 'Photo', video: 'Video', voice: 'Voice message', file: 'File', encrypted: 'Encrypted message', newMessage: 'New message', call: 'Incoming call', videoCall: 'Incoming video call', invite: 'Group call invitation' },
  fa: { photo: 'عکس', video: 'ویدیو', voice: 'پیام صوتی', file: 'فایل', encrypted: 'پیام رمزنگاری‌شده', newMessage: 'پیام تازه', call: 'تماس ورودی', videoCall: 'تماس تصویری ورودی', invite: 'دعوت به تماس گروهی' },
};

// Sends in small groups, so a big conversation doesn't fire hundreds of requests at once.
const DELIVER_BATCH = 100;
async function deliver(rows, build) {
  for (let i = 0; i < rows.length; i += DELIVER_BATCH) {
    await Promise.all(
      rows.slice(i, i + DELIVER_BATCH).map(async (row) => {
        const payload = build(row);
        if (!payload) return;
        try {
          if (row.provider === 'direct') return sendDirect(row.id, payload);
          if (row.provider === 'fcm') {
            if (fcm && (await sendFcm(row.id, payload)) === 'gone') await query('DELETE FROM push_devices WHERE id = $1', [row.id]);
            return;
          }
          if (!ready || !knownPushService(row.endpoint)) return;
          await webpush.sendNotification(
            { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
            JSON.stringify(payload),
            { TTL: 60 * 60, timeout: 15_000, urgency: payload.kind === 'call' ? 'high' : 'normal', topic: payload.topic },
          );
        } catch (error) {
          if (row.provider) return console.warn(`[flock] ${row.provider} push failed`, error?.message ?? error);
          // The browser dropped this subscription (uninstalled, cleared, signed out): forget it.
          if (error?.statusCode === 404 || error?.statusCode === 410) await query('DELETE FROM push_subscriptions WHERE endpoint = $1', [row.endpoint]);
          else console.warn('[flock] push failed', error?.statusCode ?? '', error?.body ?? error?.message ?? error);
        }
      }),
    );
  }
}

/** A new message: everyone else in the conversation who hasn't muted it gets a notification. */
export async function pushMessage(message) {
  if (!message) return;
  if (message.kind === 'system' || message.kind === 'call') return;
  const conv = await one('SELECT id, type, name, saved, secret FROM conversations WHERE id = $1', [message.conversationId]);
  if (!conv || conv.saved) return;
  const sender = await one('SELECT display_name FROM users WHERE id = $1', [message.senderId]);
  const rows = [
    ...(await query(
      `SELECT s.* FROM push_subscriptions s
       JOIN members m ON m.user_id = s.user_id AND m.conversation_id = $1
       WHERE s.user_id <> $2 AND NOT m.muted`,
      [conv.id, message.senderId],
    )),
    ...(await query(
      `SELECT d.* FROM push_devices d
       JOIN members m ON m.user_id = d.user_id AND m.conversation_id = $1
       WHERE d.user_id <> $2 AND NOT m.muted`,
      [conv.id, message.senderId],
    )),
  ];
  if (!rows.length) return;
  const who = sender?.display_name ?? '';
  await deliver(rows, (row) => {
    const w = WORDS[row.lang] ?? WORDS.en;
    const mime = message.attachment?.mimeType ?? '';
    let text;
    if (conv.secret) text = w.encrypted;
    else if (message.kind === 'call_invite') text = w.invite;
    else if (message.kind === 'file')
      text = mime.startsWith('audio/') ? `🎤 ${w.voice}` : `${mime.startsWith('image/') ? `🖼 ${w.photo}` : mime.startsWith('video/') ? `🎬 ${w.video}` : `📎 ${w.file}`}${message.body && message.body !== message.attachment?.name ? `: ${plainPreview(message.body)}` : ''}`;
    else text = plainPreview(message.body);
    const direct = conv.type === 'direct';
    const title = direct ? who : conv.name || who;
    const body = row.preview ? `${direct ? '' : `${who}: `}${text}` : direct ? w.newMessage : who;
    return { kind: 'message', conversationId: conv.id, title, body: String(body).slice(0, 180), tag: `chat-${conv.id}`, topic: `c${conv.id.replace(/-/g, '').slice(0, 30)}` };
  });
}

/**
 * A call is ringing: the people it rings get a notification that opens the app. Android apps ring
 * with it for `ringMs`, and can decline this one call with `declineKey(userId)` while Flock is closed.
 */
export async function pushCall({ callId, conversationId, userIds, callerName, video, title, ringMs, stillRinging, declineKey }) {
  if (!userIds?.length) return;
  const rows = [
    ...(await query('SELECT * FROM push_subscriptions WHERE user_id = ANY($1::uuid[])', [userIds])),
    ...(await query('SELECT * FROM push_devices WHERE user_id = ANY($1::uuid[])', [userIds])),
  ];
  await deliver(rows, (row) => {
    // Answered or hung up while the devices were being looked up.
    if (!stillRinging(row.user_id)) return null;
    const w = WORDS[row.lang] ?? WORDS.en;
    const payload = { kind: 'call', conversationId, callId, title: title || callerName, body: video ? w.videoCall : w.call, tag: `call-${callId}` };
    return row.rings ? { ...payload, video, ringMs, declineKey: declineKey(row.user_id) } : payload;
  });
}

/** The call no longer rings for these people (answered, declined, hung up): their phones go quiet. */
export async function pushCallEnd({ callId, userIds }) {
  if (!userIds?.length) return;
  const rows = await query('SELECT * FROM push_devices WHERE rings AND user_id = ANY($1::uuid[])', [userIds]);
  await deliver(rows, () => ({ kind: 'call-end', callId }));
}

// ---------- Android ----------

/** The Android app's package name: the Firebase project needs an Android app registered under it. */
const ANDROID_PACKAGE = 'app.flock.messenger';

/** { projectId, clientEmail, privateKey, client: the public settings the app starts Firebase with } */
let fcm = null;

function loadFcm() {
  const servicesFile = process.env.FCM_GOOGLE_SERVICES_FILE?.trim();
  const accountFile = process.env.FCM_SERVICE_ACCOUNT_FILE?.trim();
  if (!servicesFile && !accountFile) return null;
  if (!servicesFile || !accountFile) throw new Error('set both FCM_GOOGLE_SERVICES_FILE and FCM_SERVICE_ACCOUNT_FILE');
  const services = JSON.parse(readFileSync(servicesFile, 'utf8'));
  const account = JSON.parse(readFileSync(accountFile, 'utf8'));
  const app = services.client?.find((c) => c.client_info?.android_client_info?.package_name === ANDROID_PACKAGE);
  if (!app) throw new Error(`google-services.json has no Android app named ${ANDROID_PACKAGE}`);
  const projectId = services.project_info?.project_id;
  if (!projectId || projectId !== account.project_id) throw new Error('the two Firebase files are from different projects');
  if (!account.client_email || !account.private_key) throw new Error('the service account file has no private key');
  return {
    projectId,
    clientEmail: account.client_email,
    privateKey: account.private_key,
    client: {
      projectId,
      senderId: String(services.project_info.project_number ?? ''),
      appId: String(app.client_info.mobilesdk_app_id ?? ''),
      apiKey: String(app.api_key?.[0]?.current_key ?? ''),
    },
  };
}

/** What the Android app needs to start Firebase for this server, or null when it isn't set up. */
export const fcmClientConfig = () => fcm?.client ?? null;

let access = { token: '', expires: 0 };

/** An OAuth access token for FCM, signed with the service account's key (cached for its hour). */
async function fcmAccessToken() {
  if (access.token && Date.now() < access.expires - 60_000) return access.token;
  const iat = Math.floor(Date.now() / 1000);
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({
    iss: fcm.clientEmail,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat,
    exp: iat + 3600,
  })}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(fcm.privateKey).toString('base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Google sign-in failed (${res.status})`);
  const body = await res.json();
  access = { token: body.access_token, expires: Date.now() + Number(body.expires_in || 3600) * 1000 };
  return access.token;
}

/** Sends one data message; 'gone' means the token is dead (app uninstalled, data cleared). */
async function sendFcm(token, payload) {
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${fcm.projectId}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await fcmAccessToken()}`, 'Content-Type': 'application/json' },
    // Data only, high priority: the app draws the notification itself, as for the direct stream.
    body: JSON.stringify({
      message: { token, data: { flock: JSON.stringify(payload) }, android: { priority: 'HIGH', ttl: payload.kind === 'call' || payload.kind === 'call-end' ? '35s' : '3600s' } },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.ok) return 'ok';
  const text = await res.text().catch(() => '');
  if (res.status === 401) access = { token: '', expires: 0 };
  if (res.status === 404 || /UNREGISTERED/.test(text)) return 'gone';
  if (res.status === 400 && /registration token/i.test(text)) return 'gone';
  throw new Error(`FCM ${res.status} ${text.slice(0, 200)}`);
}

// Direct streams: one open response per device, and the last few notifications of each device so a
// phone that reconnects after a short drop (Last-Event-ID) still gets what it missed.
const streams = new Map();
const backlog = new Map();
const BACKLOG_MS = 10 * 60_000;
let lastEventId = Date.now();

const directId = (key) => `direct:${createHash('sha256').update(key).digest('hex')}`;
const KEY_RE = /^[A-Za-z0-9_-]{43}$/;

function sendDirect(deviceId, payload) {
  // A ring that comes late is for a call that is over.
  const keep = payload.kind === 'call' || payload.kind === 'call-end' ? 35_000 : BACKLOG_MS;
  const entry = { id: String(++lastEventId), at: Date.now(), keep, data: JSON.stringify(payload) };
  const kept = (backlog.get(deviceId) ?? []).filter((e) => entry.at - e.at < e.keep).slice(-19);
  kept.push(entry);
  backlog.set(deviceId, kept);
  streams.get(deviceId)?.write(`id: ${entry.id}\ndata: ${entry.data}\n\n`);
}

setInterval(() => {
  const now = Date.now();
  for (const [id, list] of backlog) {
    const kept = list.filter((e) => now - e.at < e.keep);
    if (kept.length) backlog.set(id, kept);
    else backlog.delete(id);
  }
}, BACKLOG_MS).unref();

/** GET /api/push/stream: the Android background service's connection (its stream key, not a session). */
export async function openStream(req, res) {
  const key = String(req.get('x-flock-push-key') ?? '');
  const row = KEY_RE.test(key) ? await one("SELECT id FROM push_devices WHERE id = $1 AND provider = 'direct'", [directId(key)]) : null;
  if (!row) return res.status(401).json({ error: 'This device is not registered for notifications' });
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    // Nginx would otherwise hold the events back in its buffer.
    'X-Accel-Buffering': 'no',
    Connection: 'keep-alive',
  });
  res.write(': connected\n\n');
  const previous = streams.get(row.id);
  streams.set(row.id, res);
  previous?.end();
  const since = Number(req.get('last-event-id'));
  if (Number.isFinite(since) && since > 0) {
    for (const e of backlog.get(row.id) ?? []) if (Number(e.id) > since && Date.now() - e.at < e.keep) res.write(`id: ${e.id}\ndata: ${e.data}\n\n`);
  }
  // A comment line every 25 s keeps mobile networks and proxies from closing an idle connection, and
  // lets the phone notice a dead one.
  const beat = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(beat);
    if (streams.get(row.id) === res) streams.delete(row.id);
  });
}

/**
 * Registers (or updates) this Android device. fcm: { token }; direct: { key } of an earlier
 * registration, or none for a new key, which is returned once and kept only on the phone.
 */
export async function registerDevice(userId, { provider, token, key, preview = true, lang = 'en', rings = false, session = null }) {
  const values = (id) => [id, userId, provider, !!preview, lang === 'fa' ? 'fa' : 'en', now(), session, !!rings];
  const upsert = `INSERT INTO push_devices (id, user_id, provider, preview, lang, created_at, session_hash, rings) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (id) DO UPDATE SET user_id = $2, preview = $4, lang = $5, created_at = $6, session_hash = $7, rings = $8`;
  if (provider === 'fcm') {
    if (!fcm) throw new Error('Google notifications are not set up on this server');
    const t = String(token ?? '');
    if (t.length < 20 || t.length > 4096 || !/^[\w:.-]+$/.test(t)) throw new Error('Invalid device token');
    await query(upsert, values(t));
    await capDevices(userId, provider);
    return {};
  }
  if (provider === 'direct') {
    const raw = typeof key === 'string' && KEY_RE.test(key) ? key : randomBytes(32).toString('base64url');
    // Someone else's key is never taken over: the row keeps its owner and a new key is made instead.
    const owner = await one('SELECT user_id FROM push_devices WHERE id = $1', [directId(raw)]);
    if (owner && owner.user_id !== userId) return registerDevice(userId, { provider, preview, lang, rings, session });
    await query(upsert, values(directId(raw)));
    await capDevices(userId, provider);
    return { key: raw };
  }
  throw new Error('Unknown notification provider');
}

/** Keeps the MAX_SUBSCRIPTIONS most recently registered devices of one provider per account. */
async function capDevices(userId, provider) {
  await query(
    `DELETE FROM push_devices WHERE user_id = $1 AND provider = $2 AND id NOT IN
       (SELECT id FROM push_devices WHERE user_id = $1 AND provider = $2 ORDER BY created_at DESC LIMIT ${MAX_SUBSCRIPTIONS})`,
    [userId, provider],
  );
}

/** Every device of this account stops getting notifications (the password was changed). */
export const removeAllDevices = (userId) => dropDevices(userId, 'TRUE', []);

/**
 * One signed-out session stops getting notifications. So do registrations from before sessions were
 * noted: they could be that device's, and every other one registers again when Flock opens there.
 */
export const removeSessionDevices = (userId, session) => dropDevices(userId, '(session_hash = $2 OR session_hash IS NULL)', [session]);

async function dropDevices(userId, which, values) {
  await query(`DELETE FROM push_subscriptions WHERE user_id = $1 AND ${which}`, [userId, ...values]);
  const devices = await query(`DELETE FROM push_devices WHERE user_id = $1 AND ${which} RETURNING id`, [userId, ...values]);
  for (const { id } of devices) {
    streams.get(id)?.end();
    streams.delete(id);
    backlog.delete(id);
  }
}

/** This device stops getting notifications (signed out, or switched to the other way). */
export async function removeDevice(userId, { provider, token, key }) {
  const id = provider === 'fcm' ? String(token ?? '') : KEY_RE.test(String(key ?? '')) ? directId(String(key)) : '';
  if (!id) return;
  await query('DELETE FROM push_devices WHERE id = $1 AND user_id = $2', [id, userId]);
  streams.get(id)?.end();
  streams.delete(id);
  backlog.delete(id);
}
