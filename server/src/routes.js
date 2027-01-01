import { preview } from './link-preview.js';
import { Router } from 'express';
import crypto from 'node:crypto';
import { allow, bundlesPerDevice, bundlesPerUser, icePerIdentity, loginFailsPerIp, loginFailsPerUser, messagesPerUser, previewsPerUser, publicPerIp, registerPerIp, rejectIfBlocked, roomsPerUser, SLOW_DOWN, throttle, uploadsPerUser, writesPerUser } from './ratelimit.js';
import { checkPassword, describeAgent, endOwnSession, endSession, hashPassword, listSessions, NO_ACCOUNT_HASH, requireAuth, revokeSessions, signFileLink, signGuestToken, signToken, tokenHash, verifyFileLink, verifyGuestToken, verifySession } from './auth.js';
import { deleteAvatar, saveAvatar } from './avatars.js';
import { copyStoredFile, decodeFilename, deleteStoredFile, receiveFile, receiveGif, safeMimeType, storedFilePath } from './files.js';
import { getSettings, MAIN_REPO_URL, updateSettings } from './settings.js';
import { serverUsage } from './usage.js';
import { installedVersion, releaseNotes, releaseNotesFa } from './version.js';
import { serverUpdateInfo, startSelfUpdate } from './releases.js';
import { databaseAnswers, isUuid } from './db.js';
import { addGif, addGifFrom, getGif, gifMime, gifName, gifsMaxBytes, listGifs, removeGif } from './gifs.js';
import { passwordProblem } from './password.js';
import * as repo from './repo.js';
import * as push from './push.js';
import { addScheduled, cleanSendAt, listScheduled, moveScheduled, removeScheduled, sendScheduled } from './scheduled.js';

const USERNAME_RE = /^[a-zA-Z0-9_.]{3,24}$/;

/** A system message that says someone pinned a message (it takes reactions, replies and deletion). */
function isPinNote(message) {
  if (message.kind !== 'system') return false;
  try {
    return JSON.parse(message.body)?.e === 'pinned';
  } catch {
    return false;
  }
}

export function createRouter(realtime) {
  const r = Router();

  // Public routes (no sign-in): one per-address budget for all of them, so a script can't hammer
  // meeting links, invite previews, guest passes or the version endpoints.
  const publicLimit = (req, res, next) => {
    if (allow(publicPerIp, req.ip, res)) next();
  };

  // Also tells the apps the server's limits. The database is asked too, at most once every two
  // seconds and never twice at once, so a health check sees a server that can actually answer.
  const DB_PING_INTERVAL_MS = 2000;
  let dbCheckedAt = 0;
  let dbPing = null;

  r.get('/health', async (_req, res) => {
    if (!dbPing || Date.now() - dbCheckedAt > DB_PING_INTERVAL_MS) {
      dbCheckedAt = Date.now();
      dbPing = databaseAnswers();
    }
    // `starting`: a Flock server, but not ready (the apps tell it from a wrong address).
    if (!(await dbPing)) return res.status(503).json({ ok: false, starting: true });
    const s = getSettings();
    res.json({ ok: true, maxUploadMb: s.maxUploadMb, maxUploadFiles: s.maxUploadFiles, allowRegistration: s.allowRegistration, minPasswordLength: s.minPasswordLength });
  });

  // Public branding: the admin's app name, project link and the installed version.
  r.get('/branding', publicLimit, async (_req, res) => {
    const s = getSettings();
    res.set('Cache-Control', 'no-cache');
    res.json({ appName: s.appName, repoUrl: MAIN_REPO_URL, showRepoLinks: true, version: await installedVersion() });
  });

  // Public update info: the installed version and the changelog packaged with it.
  r.get('/update', publicLimit, async (_req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.json({ version: await installedVersion(), notes: await releaseNotes(), notesFa: await releaseNotesFa() });
  });

  // ---------- auth ----------

  r.post('/auth/register', async (req, res) => {
    if (!getSettings().allowRegistration) return res.status(403).json({ error: 'Sign-up is closed on this server' });
    if (rejectIfBlocked(res, registerPerIp.blockedFor(req.ip))) return;
    registerPerIp.hit(req.ip);
    const { username = '', displayName = '', password = '' } = req.body || {};
    const name = String(displayName).trim();
    if (!USERNAME_RE.test(username))
      return res.status(400).json({ error: 'Username must be 3–24 letters, numbers, _ or .' });
    const passwordError = passwordProblem(password);
    if (passwordError) return res.status(400).json({ error: passwordError });
    if (await repo.getUserByUsername(username)) return res.status(409).json({ error: 'That username is taken' });
    const user = await repo.createUser({
      username,
      displayName: name.slice(0, 60) || username,
      passwordHash: await hashPassword(String(password)),
    });
    res.status(201).json({ token: signToken(user.id), user: repo.selfUser(user) });
  });

  r.post('/auth/login', async (req, res) => {
    const { username = '', password = '' } = req.body || {};
    const account = String(username).trim().toLowerCase();
    // Blocked before checking the password, so a locked-out guesser learns nothing.
    const wait = Math.max(loginFailsPerUser.blockedFor(account), loginFailsPerIp.blockedFor(req.ip));
    if (rejectIfBlocked(res, wait)) return;
    // Counted before the check and taken back on success: guesses sent all at once would otherwise
    // pass together, before the first failure is known.
    loginFailsPerUser.hit(account);
    loginFailsPerIp.hit(req.ip);
    const user = await repo.getUserByUsername(String(username));
    const right = await checkPassword(String(password), user?.password_hash ?? NO_ACCOUNT_HASH);
    if (!user || !right) {
      return res.status(401).json({ error: 'Wrong username or password' });
    }
    loginFailsPerUser.reset(account);
    loginFailsPerIp.undo(req.ip);
    res.json({ token: signToken(user.id), user: repo.selfUser(user) });
  });

  // ---------- meeting rooms: public side (no account needed) ----------

  const MAX_ROOM_MINUTES = 30 * 24 * 60;

  r.get('/rooms/public/:code', publicLimit, async (req, res) => {
    const room = await repo.getRoomByCode(req.params.code);
    if (!room) return res.status(404).json({ error: 'This meeting link is not valid' });
    const host = repo.publicUser(await repo.getUserRow(room.ownerId));
    res.json({ code: room.code, title: room.title, expiresAt: room.expiresAt, open: repo.roomIsOpen(room), host: host && { displayName: host.displayName, avatarUrl: host.avatarUrl, avatarColor: host.avatarColor } });
  });

  // A guest picks a name and gets a pass for this one room, valid at most until the room expires.
  r.post('/rooms/public/:code/guest', publicLimit, async (req, res) => {
    if (!getSettings().allowGuestMeetings) return res.status(403).json({ error: 'Guests can’t join meetings on this server — sign in to join' });
    const room = await repo.getRoomByCode(req.params.code);
    if (!repo.roomIsOpen(room)) return res.status(410).json({ error: 'This meeting has ended' });
    const name = String(req.body?.name ?? '').trim().slice(0, 40);
    if (name.length < 2) return res.status(400).json({ error: 'Enter your name to join' });
    const guestId = crypto.randomUUID();
    const seconds = room.expiresAt ? (room.expiresAt - Date.now()) / 1000 : 24 * 3600;
    const token = signGuestToken({ guestId, name, roomId: room.id }, seconds);
    res.json({ token, user: repo.guestUser(guestId, name) });
  });

  // ICE servers for WebRTC: open to signed-in users and to meeting guests (they need the TURN relay
  // too, otherwise two guests behind NAT or a relay-only setup can never connect). TURN credentials
  // are short-lived (TURN REST API, coturn "use-auth-secret"), so the shared secret never reaches clients.
  r.get('/ice', async (req, res) => {
    const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
    const userId = await verifySession(bearer).catch(() => null);
    const guest = userId ? null : verifyGuestToken(bearer);
    if (!userId && !guest) return res.status(401).json({ error: 'Not signed in' });
    // Guests are counted per address, not per guest pass: making new guest passes must not reset
    // their budget for TURN credentials.
    if (!allow(icePerIdentity, userId ?? `guest:${req.ip}`, res)) return;
    const identity = userId ?? guest.guestId;
    // TURN_EXTRA_URLS: other relays sharing the secret (e.g. eturnal on another server), tried first.
    const turnUrls = [process.env.TURN_EXTRA_URLS, process.env.TURN_URLS]
      .flatMap((v) => v?.split(',') ?? [])
      .map((u) => u.trim())
      .filter(Boolean);
    // STUN tells a device its public address. The server's own relay answers that too, so nothing outside
    // is asked where there is one; Google's is only for a server without a relay. STUN_URLS=none: no STUN.
    const ownStun = turnUrls.filter((u) => u.startsWith('turn:')).map((u) => u.replace(/^turn:/, 'stun:').replace(/\?.*$/, ''));
    const stun = process.env.STUN_URLS?.trim();
    const stunUrls =
      stun === 'none' ? [] : stun ? stun.split(',').map((u) => u.trim()).filter(Boolean) : ownStun.length ? [...new Set(ownStun)] : ['stun:stun.l.google.com:19302'];
    const iceServers = stunUrls.length ? [{ urls: stunUrls }] : [];
    const hasRelay = turnUrls.length > 0 && !!process.env.TURN_SECRET;
    if (hasRelay) {
      const ttl = 12 * 3600;
      const username = `${Math.floor(Date.now() / 1000) + ttl}:${identity}`;
      const credential = crypto.createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64');
      iceServers.push({ urls: turnUrls, username, credential });
    }
    // TURN_RELAY_ONLY=1 sends all call media through the relay (hides users' IPs, steadier calls).
    const relayOnly = process.env.TURN_RELAY_ONLY === '1' && hasRelay;
    res.json({ iceServers, ...(relayOnly ? { iceTransportPolicy: 'relay' } : {}) });
  });

  /** Streams a stored attachment (Range requests work). */
  async function sendAttachment(res, attachment) {
    if (!attachment) return res.status(404).json({ error: 'File not found' });
    if (!repo.fileLive(attachment)) {
      if (attachment.attachment_path) await deleteStoredFile(attachment.attachment_path);
      return res.status(410).json({ error: 'File expired' });
    }
    const file = storedFilePath(attachment.attachment_path);
    if (!file) return res.status(404).json({ error: 'File not found' });
    res.setHeader('Content-Type', attachment.attachment_mime || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Uploaded HTML/SVG must never run as the app's origin, even when opened directly.
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(attachment.attachment_name)}`);
    res.sendFile(file);
  }

  // Signed link (see POST /files/:messageId/link): lets a <video> stream with Range requests.
  r.get('/f/:messageId', async (req, res) => {
    if (!verifyFileLink(req.params.messageId, req.query.e, req.query.s)) return res.status(403).json({ error: 'This link has expired' });
    const idx = Math.max(0, Math.trunc(Number(req.query.i) || 0));
    await sendAttachment(res, await repo.getAttachmentById(req.params.messageId, idx));
  });

  // The Android app's background connection for notifications: authorised by the device's own
  // stream key (see push.registerDevice), not by a session, so it can't do anything else.
  r.get('/push/stream', (req, res, next) => push.openStream(req, res).catch(next));

  // Declining from a phone whose app is closed: the call's push carried a key for just this.
  r.post('/push/decline', async (req, res) => {
    const { callId, key } = req.body ?? {};
    res.json({ ok: await realtime.declineWithKey(String(callId ?? ''), key) });
  });

  r.use(requireAuth);

  // An account made by the admin with "change password after first sign-in" can only read itself
  // and set a new password until it does.
  r.use(async (req, res, next) => {
    const open = (req.method === 'GET' && req.path === '/me') || (req.method === 'POST' && (req.path === '/me/password' || req.path === '/auth/logout'));
    if (open || !(await repo.mustChangePassword(req.userId))) return next();
    res.status(403).json({ error: 'Choose a new password first', code: 'PASSWORD_CHANGE_REQUIRED' });
  });

  r.use((req, res, next) => (req.method === 'GET' || req.method === 'HEAD' ? next() : throttle(writesPerUser)(req, res, next)));

  // Signing out ends this session on the server too: a copy of its token stops working.
  r.post('/auth/logout', async (req, res) => {
    await endSession(req.token);
    realtime.signOutSession(req.userId, tokenHash(req.token));
    res.json({ ok: true });
  });

  // ---------- devices: where this account is signed in ----------

  r.get('/me/sessions', async (req, res) => {
    const current = tokenHash(req.token);
    const live = realtime.liveSessions(req.userId);
    const secret = await repo.secretSessions(req.userId);
    const list = (await listSessions(req.userId, current)).map((row) => ({
      id: row.token_hash,
      current: row.token_hash === current,
      online: live.has(row.token_hash),
      secretChats: secret.has(row.token_hash),
      ...describeAgent(row.user_agent),
      ip: row.ip,
      createdAt: Number(row.created_at),
      lastSeenAt: Number(row.last_seen_at),
    }));
    res.json(list.sort((a, b) => Number(b.current) - Number(a.current)));
  });

  r.delete('/me/sessions/:id', async (req, res) => {
    const id = String(req.params.id);
    if (id === tokenHash(req.token)) return res.status(400).json({ error: 'Use Sign out for this device' });
    if (!(await endOwnSession(req.userId, id))) return res.status(404).json({ error: 'This device is already signed out' });
    realtime.signOutSession(req.userId, id);
    await push.removeSessionDevices(req.userId, id);
    res.json({ ok: true });
  });

  // Every session but this one, also those that never showed up in the list: as with a new password,
  // all of the account's tokens end and this device continues with a fresh one.
  r.delete('/me/sessions', async (req, res) => {
    await revokeSessions(req.userId);
    realtime.signOutDevices(req.userId);
    await push.removeAllDevices(req.userId);
    res.json({ user: repo.selfUser(await repo.getUserRow(req.userId)), token: signToken(req.userId) });
  });

  r.post('/me/password', async (req, res) => {
    const { currentPassword = '', newPassword = '' } = req.body || {};
    const user = await repo.getUserRow(req.userId);
    if (!user) return res.status(401).json({ error: 'Account no longer exists' });
    if (!(await checkPassword(String(currentPassword), user.password_hash)))
      return res.status(400).json({ error: 'Current password is wrong' });
    const next = String(newPassword);
    const passwordError = passwordProblem(next);
    if (passwordError) return res.status(400).json({ error: passwordError });
    if (next === String(currentPassword)) return res.status(400).json({ error: 'Choose a password different from the current one' });
    const updated = await repo.setPassword(req.userId, await hashPassword(next));
    // Every other device (and any stolen token) is signed out; this one continues with a fresh token.
    await revokeSessions(req.userId);
    realtime.signOutDevices(req.userId);
    // Their notifications stop too; this device registers again with its fresh session.
    await push.removeAllDevices(req.userId);
    res.json({ user: repo.selfUser(updated), token: signToken(req.userId) });
  });

  // ---------- admin: app settings and server usage ----------

  const admin = async (req, res, next) => {
    const me = await repo.getUserRow(req.userId);
    if (!me?.is_admin) return res.status(403).json({ error: 'Only the server admin can do this' });
    next();
  };

  r.get('/admin/settings', admin, (_req, res) => res.json(getSettings()));

  r.patch('/admin/settings', admin, async (req, res) => {
    try {
      res.json(await updateSettings(req.body));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // The admin makes an account (works even when sign-up is closed); optionally the person must pick
  // their own password on first sign-in.
  r.post('/admin/users', admin, async (req, res) => {
    const { username = '', displayName = '', password = '', mustChangePassword = true } = req.body || {};
    if (typeof username !== 'string' || !USERNAME_RE.test(username))
      return res.status(400).json({ error: 'Username must be 3–24 letters, numbers, _ or .' });
    const pw = String(password);
    const passwordError = passwordProblem(pw);
    if (passwordError) return res.status(400).json({ error: passwordError });
    if (await repo.getUserByUsername(username)) return res.status(409).json({ error: 'That username is taken' });
    let user;
    try {
      user = await repo.createUser({
        username,
        displayName: String(displayName).trim().slice(0, 60) || username,
        passwordHash: await hashPassword(pw),
        mustChangePassword: !!mustChangePassword,
      });
    } catch (e) {
      if (e?.code === '23505') return res.status(409).json({ error: 'That username is taken' });
      throw e;
    }
    res.status(201).json({ user: repo.publicUser(user), mustChangePassword: !!user.must_change_password });
  });

  r.get('/admin/usage', admin, async (_req, res) => res.json(await serverUsage(realtime.liveStats())));

  // Server updates are based on GitHub Releases only (not commits): the admin panel compares the
  // installed numeric release with the latest release and can start a detached self-update.
  r.get('/admin/server-update', admin, async (_req, res) => res.json(await serverUpdateInfo()));
  r.post('/admin/server-update', admin, async (req, res) => {
    const result = await startSelfUpdate(String(req.body?.tag ?? ''));
    res.status(result.ok ? 202 : 400).json(result);
  });

  // ---------- meeting rooms: owner side ----------

  // Each link carries how many people are in it right now: closing a busy room needs a warning.
  r.get('/rooms', async (req, res) =>
    res.json((await repo.listOpenRooms(req.userId)).map((room) => ({ ...room, participants: realtime.roomOccupancy(room.id) }))),
  );

  r.post('/rooms', throttle(roomsPerUser), async (req, res) => {
    const title = String(req.body?.title ?? '').trim().slice(0, 80);
    const minutes = req.body?.expiresInMinutes;
    // null = open until the owner closes it.
    if (minutes != null && !(Number.isFinite(minutes) && minutes >= 5 && minutes <= MAX_ROOM_MINUTES))
      return res.status(400).json({ error: 'Pick how long the link stays valid' });
    const room = await repo.createRoom(req.userId, { title, expiresAt: minutes == null ? null : Date.now() + minutes * 60_000 });
    res.status(201).json(room);
  });

  r.delete('/rooms/:id', async (req, res) => {
    const room = await repo.closeRoom(req.params.id, req.userId);
    if (!room) return res.status(404).json({ error: 'Not found' });
    realtime.closeRoom(room.id);
    res.json(room);
  });

  // ---------- profile & people ----------

  r.get('/me', async (req, res) => {
    const user = await repo.getUserRow(req.userId);
    if (!user) return res.status(401).json({ error: 'Account no longer exists' });
    res.json(repo.selfUser(user));
  });

  r.patch('/me', async (req, res) => {
    const { displayName, bio, title, username } = req.body || {};
    // The accent colour is part of the account (Settings keeps every device in step).
    const rawAccent = req.body?.accent;
    const accent = typeof rawAccent === 'string' ? rawAccent.trim().toUpperCase() : undefined;
    if (accent !== undefined && !/^#[0-9A-F]{6}$/.test(accent)) return res.status(400).json({ error: 'An accent colour looks like #RRGGBB' });
    if (username !== undefined) {
      if (typeof username !== 'string' || !USERNAME_RE.test(username))
        return res.status(400).json({ error: 'Usernames are 3–24 letters, numbers, _ or .' });
      const taken = await repo.getUserByUsername(username);
      if (taken && taken.id !== req.userId) return res.status(409).json({ error: 'That username is taken' });
    }
    let row;
    try {
      row = await repo.updateUser(req.userId, {
        displayName: displayName?.trim()?.slice(0, 60) || undefined,
        bio: bio?.slice(0, 128),
        title: title?.slice(0, 60),
        username,
        accent,
      });
    } catch (e) {
      // Lost a race for the same name against another sign-up or rename.
      if (e?.code === '23505') return res.status(409).json({ error: 'That username is taken' });
      throw e;
    }
    realtime.broadcastUser(repo.publicUser(row));
    res.json(repo.selfUser(row));
  });

  r.put('/me/avatar', async (req, res) => {
    let file;
    try {
      file = await saveAvatar(req.userId, req.body?.data);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
    const previous = (await repo.getUserRow(req.userId))?.avatar_path;
    const row = await repo.setAvatarPath(req.userId, file);
    await deleteAvatar(previous);
    realtime.broadcastUser(repo.publicUser(row));
    res.json(repo.selfUser(row));
  });

  r.delete('/me/avatar', async (req, res) => {
    const previous = (await repo.getUserRow(req.userId))?.avatar_path;
    const row = await repo.setAvatarPath(req.userId, null);
    await deleteAvatar(previous);
    realtime.broadcastUser(repo.publicUser(row));
    res.json(repo.selfUser(row));
  });

  // ?scope=contacts lists people I already chat with; otherwise a 3+ character directory search.
  r.get('/users', async (req, res) =>
    res.json(req.query.scope === 'contacts' ? await repo.contactUsers(req.userId, req.query.q) : await repo.searchUsers(req.userId, req.query.q)),
  );

  r.get('/users/:id', async (req, res) => {
    const user = repo.publicUser(await repo.getUserRow(req.params.id));
    if (!user) return res.status(404).json({ error: 'Not found' });
    // A block hides presence both ways, here as in the chat list.
    if (user.id !== req.userId && (await repo.eitherBlocked(req.userId, user.id))) return res.json({ ...user, online: false, lastSeen: null });
    res.json(user);
  });

  r.post('/link-preview', throttle(previewsPerUser), async (req, res) => {
    try { res.json(await preview(req.body?.url)); }
    catch { res.json(null); }
  });

  // ---------- conversations ----------

  r.get('/conversations', async (req, res) => res.json(await repo.listConversations(req.userId)));

  r.post('/conversations', async (req, res) => {
    const { userIds = [], name, description, channel } = req.body || {};
    try {
      const groupName = typeof name === 'string' ? name.trim().slice(0, 80) : undefined;
      const kind = channel === true ? 'channel' : 'group';
      const { id, created } = await repo.createConversation(req.userId, userIds, groupName, typeof description === 'string' ? description.trim() : '', kind);
      if (created) {
        await realtime.notifyConversation(id);
        if (groupName) await systemMessage(id, req.userId, { e: kind === 'channel' ? 'created-channel' : 'created', name: groupName });
      }
      res.status(created ? 201 : 200).json(await repo.getConversation(id, req.userId));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // Saved Messages: the user's own notes conversation, created on first use. (Registered before /conversations/:id.)
  r.get('/conversations/saved', async (req, res) => {
    const { id, created } = await repo.getOrCreateSaved(req.userId);
    if (created) await realtime.notifyConversation(id);
    res.json(await repo.getConversation(id, req.userId));
  });

  const member = async (req, res, next) => {
    if (!(await repo.isMember(req.params.id, req.userId))) return res.status(404).json({ error: 'Conversation not found' });
    next();
  };

  // ---------- reactions and saving messages ----------

  /** Loads the message and checks the caller can see its conversation. */
  async function visibleMessage(req, res) {
    const message = await repo.getMessageRow(req.params.messageId);
    if (!message || !(await repo.isMember(message.conversation_id, req.userId))) {
      res.status(404).json({ error: 'Message not found' });
      return null;
    }
    return message;
  }

  // Add (`on: true`), remove (`on: false`) or toggle (no `on`) one emoji reaction of mine.
  r.post('/messages/:messageId/react', async (req, res) => {
    const emoji = String(req.body?.emoji ?? '');
    if (!emoji || emoji.length > 16 || !/\p{Extended_Pictographic}/u.test(emoji)) return res.status(400).json({ error: 'Pick an emoji' });
    const message = await visibleMessage(req, res);
    if (!message) return;
    // Call logs and "X pinned …" notes take reactions like any other message ("✅ received" on a missed
    // call); the other group notes don't.
    if (message.kind === 'system' && !isPinNote(message)) return res.status(400).json({ error: 'You can’t react to this message' });
    const on = typeof req.body?.on === 'boolean' ? req.body.on : undefined;
    // Taking a reaction back stays possible after a block; adding one doesn't.
    if (on !== false && (await refuseBlocked(message.conversation_id, req, res))) return;
    const reactions = await repo.setReaction(message.id, req.userId, emoji, on);
    await realtime.notifyReactions(message.conversation_id, { conversationId: message.conversation_id, messageId: message.id, reactions });
    res.json({ messageId: message.id, reactions });
  });

  /** Copies every attachment (single or multi-item) for forwarding/saving; cleans up on partial failure. */
  async function copyMessageAttachments(src) {
    const items = Array.isArray(src.attachment_items) && src.attachment_items.length > 0 ? src.attachment_items : null;
    if (items) {
      const copied = [];
      for (const item of items) {
        const live = repo.fileLive({ attachment_path: item.path, attachment_expires_at: item.expiresAt ?? src.attachment_expires_at });
        const pathCopy = live ? await copyStoredFile(item.path) : null;
        if (!pathCopy) {
          for (const c of copied) await deleteStoredFile(c.path);
          return null;
        }
        copied.push({ ...item, path: pathCopy });
      }
      return { attachment: { ...copied[0], waveform: src.attachment_waveform, durationMs: src.attachment_duration_ms }, attachments: copied };
    }
    if (!src.attachment_name) return { attachment: null, attachments: null };
    const live = repo.fileLive(src);
    const copy = live ? await copyStoredFile(src.attachment_path) : null;
    if (!copy) return null;
    return {
      attachment: {
        name: src.attachment_name,
        mimeType: src.attachment_mime,
        size: src.attachment_size,
        path: copy,
        expiresAt: src.attachment_expires_at,
        waveform: src.attachment_waveform,
        durationMs: src.attachment_duration_ms,
      },
      attachments: null,
    };
  }

  async function removeStoredAttachments(row) {
    const paths = new Set();
    if (row?.attachment_path) paths.add(row.attachment_path);
    if (Array.isArray(row?.attachment_items)) {
      for (const item of row.attachment_items) if (item?.path) paths.add(item.path);
    }
    for (const p of paths) await deleteStoredFile(p);
  }

  // Copies a message into my Saved Messages, noting who it came from.
  r.post('/messages/:messageId/save', async (req, res) => {
    const src = await visibleMessage(req, res);
    if (!src) return;
    const srcConv = await repo.getConversationRow(src.conversation_id);
    if (srcConv.secret) return res.status(400).json({ error: 'Messages from secret chats can’t be saved' });
    if (srcConv.saved) return res.status(400).json({ error: 'This message is already in Saved Messages' });
    if (src.kind !== 'text' && src.kind !== 'file') return res.status(400).json({ error: 'This message can’t be saved' });
    const { id, created } = await repo.getOrCreateSaved(req.userId);
    if (created) await realtime.notifyConversation(id);
    const sender = await repo.getUserRow(src.sender_id);
    // A copied file takes disk space like an uploaded one.
    if (src.kind === 'file' && !allow(uploadsPerUser, req.userId, res)) return;
    const copied = await copyMessageAttachments(src);
    if (!copied) return res.status(410).json({ error: 'File expired' });
    try {
      const message = await repo.addMessage(id, req.userId, {
        kind: src.kind,
        body: src.body,
        attachment: copied.attachment,
        attachments: copied.attachments,
        forwardedFrom: src.forwarded_from ?? sender?.display_name ?? '',
      });
      await realtime.notifyMessage(message);
      res.status(201).json(message);
    } catch (error) {
      await removeStoredAttachments({ attachment_path: copied.attachment?.path, attachment_items: copied.attachments });
      throw error;
    }
  });

  // Who saw a message (and when) and who reacted (and when).
  r.get('/messages/:messageId/info', async (req, res) => {
    const message = await visibleMessage(req, res);
    if (!message) return;
    res.json(await repo.messageInfo(message));
  });

  // Sender edits the text of their own message, or the caption of their own photo/file.
  r.patch('/messages/:messageId', async (req, res) => {
    const message = await visibleMessage(req, res);
    if (!message) return;
    if (message.sender_id !== req.userId) return res.status(403).json({ error: 'You can only edit your own messages' });
    if (message.kind !== 'text' && message.kind !== 'file') return res.status(400).json({ error: 'Only text messages can be edited' });
    if (await refuseBlocked(message.conversation_id, req, res)) return;
    let body, error;
    if (message.kind === 'file' && (await repo.getSecretState(message.conversation_id))?.secret)
      return res.status(400).json({ error: 'Captions of files in secret chats can’t be edited' });
    if (message.kind === 'file') {
      // An empty caption falls back to the file name, as when it was sent without one.
      const caption = String(req.body?.body ?? '').trim().slice(0, 4000);
      body = caption || message.attachment_name || 'File';
    } else ({ body, error } = await messageText(message.conversation_id, req.body?.body, req.userId));
    if (error) return res.status(error.status).json({ error: error.message });
    const updated = await repo.updateMessageBody(message.id, body);
    if (!updated) return res.status(404).json({ error: 'Message not found' });
    await realtime.notifyMessageUpdated(message.conversation_id, updated);
    res.json(updated);
  });

  // Sender deletes their own message; its stored file (if any) goes too.
  r.delete('/messages/:messageId', async (req, res) => {
    const message = await visibleMessage(req, res);
    if (!message) return;
    if (message.sender_id !== req.userId) {
      // The owner of a group or channel can remove anyone's message or file there (moderation);
      // everyone else only their own.
      const conv = await repo.getConversationRow(message.conversation_id);
      const owner = conv && conv.type !== 'direct' && (await repo.getRole(conv.id, req.userId)) === 'owner';
      if (!owner || !['text', 'file', 'system'].includes(message.kind))
        return res.status(403).json({ error: 'You can only delete your own messages' });
    }
    const deleted = await repo.deleteMessage(message.id);
    if (!deleted) return res.status(404).json({ error: 'Message not found' });
    await removeStoredAttachments(deleted);
    await realtime.notifyMessageDeleted(message.conversation_id, message.id);
    res.json({ ok: true, messageId: message.id });
  });

  // Copies a message into another conversation I'm in, noting the original sender.
  r.post('/messages/:messageId/forward', async (req, res) => {
    const src = await visibleMessage(req, res);
    if (!src) return;
    if (src.kind !== 'text' && src.kind !== 'file') return res.status(400).json({ error: 'This message can’t be forwarded' });
    const targetId = req.body?.conversationId;
    if (!(await repo.isMember(targetId, req.userId))) return res.status(404).json({ error: 'Conversation not found' });
    const [srcConv, targetConv] = await Promise.all([repo.getConversationRow(src.conversation_id), repo.getConversationRow(targetId)]);
    if (!targetConv) return res.status(404).json({ error: 'Conversation not found' });
    if (await postingBlocked(targetId, req.userId)) return res.status(403).json({ error: CHANNEL_READ_ONLY });
    if (await repo.directBlocked(targetId, req.userId)) return res.status(403).json({ error: await blockedError(targetId, req.userId) });
    if (srcConv?.secret || targetConv.secret) return res.status(400).json({ error: 'Forwarding is not available in secret chats' });
    if (src.kind === 'file' && !allow(uploadsPerUser, req.userId, res)) return;
    const copied = await copyMessageAttachments(src);
    if (!copied) return res.status(410).json({ error: 'File expired' });
    const sender = await repo.getUserRow(src.sender_id);
    try {
      const message = await repo.addMessage(targetId, req.userId, {
        kind: src.kind,
        body: src.body,
        attachment: copied.attachment,
        attachments: copied.attachments,
        // "Hide sender name": a plain copy, with no "Forwarded from" line.
        forwardedFrom: req.body?.hideSender === true ? null : (src.forwarded_from ?? sender?.display_name ?? ''),
      });
      await realtime.notifyMessage(message);
      res.status(201).json(message);
    } catch (error) {
      await removeStoredAttachments({ attachment_path: copied.attachment?.path, attachment_items: copied.attachments });
      throw error;
    }
  });

  // Pins, unpins (`on: false`) or toggles (no `on`) a message in its conversation.
  r.post('/messages/:messageId/pin', async (req, res) => {
    const message = await visibleMessage(req, res);
    if (!message) return;
    if (message.kind !== 'text' && message.kind !== 'file') return res.status(400).json({ error: 'You can’t pin this message' });
    if (await postingBlocked(message.conversation_id, req.userId)) return res.status(403).json({ error: 'Only channel admins can pin messages' });
    if (await refuseBlocked(message.conversation_id, req, res)) return;
    const on = typeof req.body?.on === 'boolean' ? req.body.on : undefined;
    const result = await repo.setPinned(message.id, on);
    if (!result) return res.status(404).json({ error: 'Message not found' });
    await realtime.notifyPinned(message.conversation_id, message.id, result.pinnedAt);
    // "Pourii pinned a video": a note in the chat that can be replied to, reacted to and deleted.
    if (result.newlyPinned) await systemMessage(message.conversation_id, req.userId, await pinNote(message));
    res.json({ messageId: result.messageId, pinnedAt: result.pinnedAt });
  });

  // ---------- end-to-end encrypted ("secret") chats ----------

  // Each device registers the public half of its key pair; the private half never leaves it.
  r.post('/devices', async (req, res) => {
    try {
      res.status(201).json({ id: await repo.registerDevice(req.userId, req.body?.publicKey) });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // Secret chats v2: what other devices need to start a session with one of mine. The server keeps and
  // hands out public keys; whether their signatures hold is for the device that receives them to check.
  const keyError = (res, e) => {
    if (!e.status) throw e;
    res.status(e.status).json({ error: e.message });
  };
  r.put('/devices/:id/bundle', async (req, res) => {
    try {
      const saved = await repo.saveDeviceBundle(req.userId, req.params.id, req.body, tokenHash(req.token));
      await realtime.notifySecretDevices(req.userId);
      res.json(saved);
    } catch (e) {
      keyError(res, e);
    }
  });
  // Each time the app starts: this device is used with this session, and how are its keys?
  r.put('/devices/:id/session', async (req, res) => {
    try {
      if (await repo.useDeviceWith(req.userId, req.params.id, tokenHash(req.token))) await realtime.notifySecretDevices(req.userId);
      res.json(await repo.prekeyState(req.userId, req.params.id));
    } catch (e) {
      keyError(res, e);
    }
  });
  r.get('/devices/:id/prekeys', async (req, res) => {
    try {
      res.json(await repo.prekeyState(req.userId, req.params.id));
    } catch (e) {
      keyError(res, e);
    }
  });
  r.post('/devices/:id/prekeys', async (req, res) => {
    try {
      res.status(201).json(await repo.addOneTimePrekeys(req.userId, req.params.id, req.body?.oneTimePrekeys));
    } catch (e) {
      keyError(res, e);
    }
  });
  r.delete('/devices/:id', async (req, res) => {
    try {
      await repo.removeDevice(req.userId, req.params.id);
      await realtime.notifySecretDevices(req.userId);
      res.json({ ok: true });
    } catch (e) {
      keyError(res, e);
    }
  });
  const refuseKeys = async (req, res, ownerId) => {
    if (ownerId === req.userId || !(await repo.eitherBlocked(req.userId, ownerId))) return false;
    res.status(403).json({ error: (await repo.blockedBy(ownerId, req.userId)) ? BLOCKED_BY_PEER : BLOCKED });
    return true;
  };
  // Someone's devices and who they say they are. Looking uses nothing up.
  r.get('/users/:id/devices', async (req, res) => {
    if (!isUuid(req.params.id)) return res.status(404).json({ error: 'User not found' });
    if (await refuseKeys(req, res, req.params.id)) return;
    res.json(await repo.listBundleDevices(req.params.id));
  });
  // A POST, because it takes one of the device's one-time keys.
  r.post('/devices/:id/bundle', async (req, res) => {
    const device = await repo.getBundleDevice(req.params.id);
    if (!device) return res.status(404).json({ error: 'Device not found' });
    if (await refuseKeys(req, res, device.user_id)) return;
    if (!allow(bundlesPerUser, req.userId, res) || !allow(bundlesPerDevice, `${req.userId}:${device.id}`, res)) return;
    const bundle = await repo.takeBundle(device.id);
    if (!bundle) return res.status(404).json({ error: 'Device not found' });
    res.json(bundle);
  });

  r.post('/conversations/secret', async (req, res) => {
    if (isUuid(req.body?.userId) && (await repo.eitherBlocked(req.userId, req.body.userId)))
      return res.status(403).json({ error: (await repo.blockedBy(req.body.userId, req.userId)) ? BLOCKED_BY_PEER : BLOCKED });
    // Apps from before v2 send no version. Their chats (one fixed key) stay, but no new one starts.
    if (req.body?.version !== 2) return res.status(409).json({ error: 'Update Flock to start a secret chat' });
    try {
      const id = await repo.createSecretConversation(req.userId, req.body?.userId, req.body?.deviceId);
      await realtime.notifyConversation(id);
      res.status(201).json(await repo.getConversation(id, req.userId));
    } catch (e) {
      res.status(e.status ?? 400).json({ error: e.message });
    }
  });

  r.post('/conversations/:id/secret/accept', member, async (req, res) => {
    if (await refuseBlocked(req.params.id, req, res)) return;
    try {
      await repo.acceptSecret(req.params.id, req.userId, req.body?.deviceId);
      await realtime.notifyConversation(req.params.id);
      res.json(await repo.getConversation(req.params.id, req.userId));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // Reorder my pinned chats: { ids } top to bottom. My other devices get the new places.
  r.put('/conversations/pin-order', async (req, res) => {
    const changed = await repo.setPinOrder(req.userId, req.body?.ids);
    for (const id of changed) await realtime.notifyConversationTo(id, req.userId);
    res.json({ ok: true, updated: changed.length });
  });

  r.get('/conversations/:id', member, async (req, res) => res.json(await repo.getConversation(req.params.id, req.userId)));

  r.patch('/conversations/:id', member, async (req, res) => {
    const { pinned, muted } = req.body || {};
    await repo.updateMembership(req.params.id, req.userId, {
      pinned: typeof pinned === 'boolean' ? pinned : undefined,
      muted: typeof muted === 'boolean' ? muted : undefined,
    });
    res.json(await repo.getConversation(req.params.id, req.userId));
  });

  // Every read below starts after the time I deleted the chat for myself (if I did).
  r.get('/conversations/:id/messages', member, async (req, res) =>
    res.json(
      await repo.listMessages(req.params.id, {
        before: req.query.before,
        limit: req.query.limit,
        since: await repo.clearedAt(req.params.id, req.userId),
      }),
    ),
  );

  // Search inside one conversation (newest match first); `before` limits it to older messages.
  r.get('/conversations/:id/search', member, async (req, res) =>
    res.json(
      await repo.searchMessages(req.params.id, { q: req.query.q, before: req.query.before, since: await repo.clearedAt(req.params.id, req.userId) }),
    ),
  );

  /**
   * Delete chat. Direct chats and Saved Messages: gone for me (history cleared, off my list until a
   * new message comes), or with `everyone` (direct chats) deleted for both, files included. Groups and
   * channels: I leave; the owner with `everyone` deletes it for all members.
   */
  r.delete('/conversations/:id', member, async (req, res) => {
    const conv = await repo.getConversationRow(req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });
    const everyone = req.body?.everyone === true || req.query.everyone === '1';
    const role = await repo.getRole(conv.id, req.userId);
    const removeAll = async () => {
      const ids = await repo.memberIds(conv.id);
      const paths = await repo.deleteConversation(conv.id);
      for (const uid of ids) realtime.notifyRemoved(conv.id, uid);
      for (const p of paths) await deleteStoredFile(p);
    };
    if (conv.type === 'direct') {
      if (everyone && !conv.saved) await removeAll();
      else {
        await repo.clearForMember(conv.id, req.userId);
        realtime.notifyRemoved(conv.id, req.userId);
      }
      return res.json({ ok: true });
    }
    if (everyone) {
      if (role !== 'owner') return res.status(403).json({ error: 'Only the owner can delete this for everyone' });
      await removeAll();
      return res.json({ ok: true });
    }
    // Leaving, as the members route does it.
    await repo.removeMember(conv.id, req.userId);
    realtime.notifyRemoved(conv.id, req.userId);
    if (await repo.getConversationRow(conv.id)) {
      await systemMessage(conv.id, req.userId, { e: 'left' });
      if (role === 'owner') {
        const owner = await repo.ensureOwner(conv.id, deleteStoredFile);
        if (owner) await systemMessage(conv.id, owner.id, { e: 'owner' });
      }
      await realtime.notifyConversation(conv.id);
    }
    res.json({ ok: true });
  });

  // Block (on: true) or unblock (on: false) a user; my devices get the refreshed one-to-one chat.
  r.post('/users/:id/block', async (req, res) => {
    const target = await repo.getUserRow(req.params.id);
    if (!target || target.id === req.userId) return res.status(404).json({ error: 'User not found' });
    const on = req.body?.on !== false;
    await repo.setBlocked(req.userId, target.id, on);
    const directId = await repo.directConversationId(req.userId, target.id);
    // Both sides get the refreshed chat: the blocked person is told, and both lose the presence line.
    if (directId) await realtime.notifyConversation(directId);
    res.json({ blocked: on });
  });

  // Shared media, files, links and voice/audio for the info panel: counts, or one kind's list.
  r.get('/conversations/:id/shared', member, async (req, res) => {
    const type = String(req.query.type ?? '');
    const since = await repo.clearedAt(req.params.id, req.userId);
    if (!type) return res.json(await repo.sharedCounts(req.params.id, since));
    res.json(await repo.listShared(req.params.id, type, { before: req.query.before, limit: req.query.limit, since }));
  });

  // The conversation's pinned messages, newest pin first.
  r.get('/conversations/:id/pinned', member, async (req, res) =>
    res.json(await repo.listPinnedMessages(req.params.id, await repo.clearedAt(req.params.id, req.userId))),
  );

  /** 4000 characters of three bytes each, sealed and in base64. */
  const MAX_ENVELOPE = 20_000;
  /** The same once, and its key sealed for each device of both people. */
  const MAX_ENVELOPE_V2 = 60_000;

  /** One device's copy of the key. Its form only: the server can't read more of it. */
  const isSealedKey = (e) => {
    const h = e?.h;
    return (
      typeof e?.c === 'string' && !!h && typeof h === 'object' && [h.f, h.t, h.k].every((x) => typeof x === 'string') &&
      [h.p, h.n].every((n) => Number.isInteger(n) && n >= 0) && (h.s === undefined || (!!h.s && typeof h.s === 'object'))
    );
  };

  /**
   * A v2 message: one sealed text, and its key for every device the two people are signed in on, except
   * the sending one. `devices` when the sender's list isn't (or no longer) that one: it must look again,
   * so nobody's new device is left out and no signed-out one goes on reading.
   */
  async function checkEnvelopeV2({ c, k }, conversationId, userId) {
    if (typeof c !== 'string' || !Array.isArray(k) || !k.length || k.length > 100 || !k.every(isSealedKey)) return 'bad';
    const from = k[0].h.f;
    const devices = await repo.secretDevices(conversationId);
    if (!k.every((e) => e.h.f === from)) return 'bad';
    const mine = devices.find((d) => d.id === from);
    const others = new Set(devices.filter((d) => d !== mine).map((d) => d.id));
    const named = new Set(k.map((e) => e.h.t));
    if (named.size !== k.length || (mine && mine.user_id !== userId)) return 'bad';
    return mine && named.size === others.size && [...named].every((id) => others.has(id)) ? 'ok' : 'devices';
  }

  /**
   * The text to store for a message in this conversation: plain text up to 4000 characters, or,
   * in end-to-end encrypted chats, only a ciphertext envelope of the chat's own version.
   */
  async function messageText(conversationId, rawBody, userId) {
    const body = String(rawBody ?? '').trim();
    if (!body) return { error: { status: 400, message: 'Message is empty' } };
    const secret = await repo.getSecretState(conversationId);
    if (secret?.secret) {
      const v2 = secret.secret_version === 2;
      if (!v2 && !secret.secret_recipient_device)
        return { error: { status: 409, message: 'Waiting for the other person to accept the secret chat' } };
      let envelope = null;
      try {
        envelope = JSON.parse(body);
      } catch {
        envelope = null;
      }
      const checked =
        envelope?.v !== (v2 ? 2 : 1) || body.length > (v2 ? MAX_ENVELOPE_V2 : MAX_ENVELOPE)
          ? 'bad'
          : v2
            ? await checkEnvelopeV2(envelope, conversationId, userId)
            : typeof envelope.n === 'string' && typeof envelope.c === 'string'
              ? 'ok'
              : 'bad';
      if (checked === 'devices') return { error: { status: 409, message: 'The devices in this chat changed' } };
      if (checked !== 'ok')
        return { error: { status: 400, message: 'Secret chats only accept encrypted messages' } };
    } else if (body.length > 4000) return { error: { status: 400, message: 'Message is too long' } };
    return { body };
  }

  /** Channels are broadcast-only: just the owner and admins may post, pin or forward into them. */
  async function postingBlocked(conversationId, userId) {
    const conv = await repo.getConversationRow(conversationId);
    if (conv?.type !== 'channel') return false;
    const role = await repo.getRole(conversationId, userId);
    return !role || repo.ROLE_RANK[role] < repo.ROLE_RANK.admin;
  }
  const CHANNEL_READ_ONLY = 'Only channel admins can post here';
  const BLOCKED = 'You can’t send messages to this person';
  // The blocked person is told plainly that they were blocked (user request).
  const BLOCKED_BY_PEER = 'This person blocked you';
  /** The right refusal for the side that is asking: my own block, or theirs. */
  async function blockedError(conversationId, userId) {
    const conv = await repo.getConversationRow(conversationId);
    if (conv?.type !== 'direct') return BLOCKED;
    const peer = (await repo.memberIds(conversationId)).find((id) => id !== userId);
    if (peer && (await repo.blockedBy(peer, userId))) return BLOCKED_BY_PEER;
    return BLOCKED;
  }
  /** Answers 403 (and returns true) when the two people of a one-to-one chat have a block between them. */
  async function refuseBlocked(conversationId, req, res) {
    if (!(await repo.directBlocked(conversationId, req.userId))) return false;
    res.status(403).json({ error: await blockedError(conversationId, req.userId) });
    return true;
  }
  /** Secret-chat files are encrypted and opened in memory on the devices, so they stay small. */
  const SECRET_FILE_MAX_MB = 50;

  r.post('/conversations/:id/messages', member, throttle(messagesPerUser), async (req, res) => {
    if (await postingBlocked(req.params.id, req.userId)) return res.status(403).json({ error: CHANNEL_READ_ONLY });
    if (await repo.directBlocked(req.params.id, req.userId)) return res.status(403).json({ error: await blockedError(req.params.id, req.userId) });
    const { body, error } = await messageText(req.params.id, req.body?.body, req.userId);
    if (error) return res.status(error.status).json({ error: error.message });
    // A quoted part of the replied-to message (not in secret chats: there the server only sees ciphertext).
    const rawQuote = typeof req.body?.replyQuote === 'string' ? req.body.replyQuote.trim().slice(0, 1000) : '';
    const replyQuote = rawQuote && !(await repo.getSecretState(req.params.id))?.secret ? rawQuote : null;
    const message = await repo.addMessage(req.params.id, req.userId, { body, replyToId: req.body?.replyToId, replyQuote });
    await realtime.notifyMessage(message);
    res.status(201).json(message);
  });

  // ---------- messages to be sent later ----------

  const BAD_TIME = 'Pick a time between now and a year from now';
  r.get('/conversations/:id/scheduled', member, async (req, res) => res.json(await listScheduled(req.userId, req.params.id)));
  r.post('/conversations/:id/scheduled', member, throttle(messagesPerUser), async (req, res) => {
    if ((await repo.getConversationRow(req.params.id))?.secret) return res.status(400).json({ error: 'Messages in secret chats can’t be scheduled' });
    if (await postingBlocked(req.params.id, req.userId)) return res.status(403).json({ error: CHANNEL_READ_ONLY });
    if (await repo.directBlocked(req.params.id, req.userId)) return res.status(403).json({ error: await blockedError(req.params.id, req.userId) });
    const sendAt = cleanSendAt(req.body?.sendAt);
    if (!sendAt) return res.status(400).json({ error: BAD_TIME });
    const { body, error } = await messageText(req.params.id, req.body?.body);
    if (error) return res.status(error.status).json({ error: error.message });
    const replyQuote = typeof req.body?.replyQuote === 'string' ? req.body.replyQuote.trim().slice(0, 1000) : '';
    // PostgreSQL text can't hold a NUL.
    const scheduled = await addScheduled(req.userId, req.params.id, { body: body.replaceAll('\0', ''), replyToId: req.body?.replyToId, replyQuote: replyQuote || null, sendAt });
    if (!scheduled) return res.status(400).json({ error: 'Too many scheduled messages in this chat' });
    realtime.notifyScheduled(req.userId, req.params.id);
    res.status(201).json(scheduled);
  });
  const scheduledId = (req, res, next) => (isUuid(req.params.scheduledId) ? next() : res.status(404).json({ error: 'Message not found' }));
  r.patch('/scheduled/:scheduledId', scheduledId, async (req, res) => {
    const sendAt = cleanSendAt(req.body?.sendAt);
    if (!sendAt) return res.status(400).json({ error: BAD_TIME });
    const moved = await moveScheduled(req.userId, req.params.scheduledId, sendAt);
    if (!moved) return res.status(404).json({ error: 'Message not found' });
    realtime.notifyScheduled(req.userId, moved.conversationId);
    res.json(moved);
  });
  r.delete('/scheduled/:scheduledId', scheduledId, async (req, res) => {
    const gone = await removeScheduled(req.userId, req.params.scheduledId);
    if (!gone) return res.status(404).json({ error: 'Message not found' });
    realtime.notifyScheduled(req.userId, gone.conversationId);
    res.json({ ok: true });
  });
  r.post('/scheduled/:scheduledId/send', scheduledId, throttle(messagesPerUser), async (req, res) => {
    const sent = await sendScheduled(realtime, { id: req.params.scheduledId, userId: req.userId });
    if (!sent) return res.status(404).json({ error: 'Message not found' });
    if (!sent.message) return res.status(403).json({ error: 'This message can’t be sent here any more' });
    res.status(201).json(sent.message);
  });

  r.post('/conversations/:id/files', member, throttle(messagesPerUser), throttle(uploadsPerUser), receiveFile, async (req, res) => {
    const uploaded = req.filesList?.length ? req.filesList : req.file ? [req.file] : [];
    const cleanupUploaded = async () => {
      for (const f of uploaded) await deleteStoredFile(f.filename);
    };
    if (await postingBlocked(req.params.id, req.userId)) {
      await cleanupUploaded();
      return res.status(403).json({ error: CHANNEL_READ_ONLY });
    }
    if (await repo.directBlocked(req.params.id, req.userId)) {
      await cleanupUploaded();
      return res.status(403).json({ error: await blockedError(req.params.id, req.userId) });
    }
    if (!uploaded.length) return res.status(400).json({ error: 'Choose a file to upload' });
    // The throttle above counted this request once; every further file in an album counts too, so an
    // album can't carry more uploads than sending the files one by one would.
    for (let i = 1; i < uploaded.length; i++) {
      if (uploadsPerUser.blockedFor(req.userId)) {
        await cleanupUploaded();
        return rejectIfBlocked(res, uploadsPerUser.blockedFor(req.userId), SLOW_DOWN);
      }
      uploadsPerUser.hit(req.userId);
    }
    // Secret chats: the file arrives already encrypted on the sender's device. Its name, type, size
    // and caption travel inside `sealed` (encrypted like a text message); the server stores bytes
    // it can't read and never learns what they are.
    let sealed = null;
    if ((await repo.getSecretState(req.params.id))?.secret) {
      // Each secret file carries its own sealed key and caption, so it travels as its own message.
      if (uploaded.length > 1) {
        await cleanupUploaded();
        return res.status(400).json({ error: 'Secret chats send one file per message' });
      }
      if (uploaded[0].size > SECRET_FILE_MAX_MB * 1024 * 1024) {
        await cleanupUploaded();
        return res.status(413).json({ error: 'Files in secret chats can be up to 50 MB' });
      }
      const checked = await messageText(req.params.id, req.body?.sealed, req.userId);
      if (checked.error) {
        await cleanupUploaded();
        return res.status(checked.error.status).json({ error: checked.error.message });
      }
      sealed = checked.body;
    }
    let clientNames = [];
    if (typeof req.body?.fileNames === 'string') {
      try {
        const parsed = JSON.parse(req.body.fileNames);
        if (Array.isArray(parsed)) clientNames = parsed.map((x) => (typeof x === 'string' ? x.trim() : ''));
      } catch {}
    } else if (typeof req.body?.fileName === 'string' && req.body.fileName.trim()) {
      clientNames = [req.body.fileName.trim()];
    }
    const retention = getSettings().fileRetentionDays;
    const expiresAt = retention > 0 ? Date.now() + retention * 24 * 60 * 60 * 1000 : null;
    const items = (sealed ? [uploaded[0]] : uploaded).map((f, idx) => {
      const rawName = sealed ? 'sealed.bin' : clientNames[idx] || decodeFilename(f.originalname);
      return {
        name: rawName.slice(0, 255) || 'File',
        mimeType: sealed ? 'application/octet-stream' : safeMimeType(f.mimetype),
        size: f.size,
        path: f.filename,
        expiresAt,
      };
    });
    const first = items[0];
    // An optional caption becomes the message text; without one the file name is shown.
    const caption = String(req.body?.caption ?? '').trim().slice(0, 4000);
    try {
      const message = await repo.addMessage(req.params.id, req.userId, {
        kind: 'file',
        body: sealed ?? (caption || first.name),
        replyToId: req.body?.replyToId,
        attachment: {
          ...first,
          // Voice messages: the bars the sender's device measured (secret chats keep them sealed).
          waveform: !sealed && /^[0-9a-v]{8,128}$/.test(String(req.body?.waveform ?? '')) ? req.body.waveform : null,
          durationMs: !sealed && Number.isInteger(Number(req.body?.durationMs)) && Number(req.body.durationMs) > 0 && Number(req.body.durationMs) <= 6 * 3600_000 ? Number(req.body.durationMs) : null,
        },
        attachments: items.length > 1 ? items : null,
      });
      await realtime.notifyMessage(message);
      res.status(201).json(message);
    } catch (error) {
      await cleanupUploaded();
      throw error;
    }
  });

  // ---------- my GIFs ----------

  const sendGifs = async (req, res, result) => {
    if (result.error) return res.status(400).json({ error: result.error });
    const list = await listGifs(req.userId);
    realtime.notifyGifs(req.userId);
    res.status(201).json(list);
  };
  r.get('/me/gifs', async (req, res) => res.json(await listGifs(req.userId)));
  r.post('/me/gifs', throttle(uploadsPerUser), receiveGif(gifsMaxBytes), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'Choose a file to upload' });
    await sendGifs(req, res, await addGif(req.userId, req.file.filename));
  });
  // "Add to GIFs" on a GIF someone sent.
  r.post('/messages/:messageId/gif', throttle(uploadsPerUser), async (req, res) => {
    const src = await visibleMessage(req, res);
    if (!src) return;
    if (src.kind !== 'file' || !repo.fileLive(src)) return res.status(410).json({ error: 'File expired' });
    await sendGifs(req, res, await addGifFrom(req.userId, src.attachment_path, src.attachment_size));
  });
  r.delete('/me/gifs/:gifId', async (req, res) => {
    if (!(await removeGif(req.userId, req.params.gifId))) return res.status(404).json({ error: 'File not found' });
    realtime.notifyGifs(req.userId);
    res.json(await listGifs(req.userId));
  });
  r.get('/me/gifs/:gifId/file', async (req, res) => {
    const gif = await getGif(req.userId, req.params.gifId);
    await sendAttachment(res, gif && { attachment_path: gif.path, attachment_mime: gifMime(gif), attachment_name: gifName(gif), attachment_expires_at: null });
  });
  // Sends one of mine. Secret chats don't come here: their device encrypts the file and uploads it as usual.
  r.post('/conversations/:id/gif', member, throttle(messagesPerUser), throttle(uploadsPerUser), async (req, res) => {
    if ((await repo.getConversationRow(req.params.id))?.secret) return res.status(400).json({ error: 'Files in secret chats must be encrypted first' });
    if (await postingBlocked(req.params.id, req.userId)) return res.status(403).json({ error: CHANNEL_READ_ONLY });
    if (await repo.directBlocked(req.params.id, req.userId)) return res.status(403).json({ error: await blockedError(req.params.id, req.userId) });
    const gif = await getGif(req.userId, req.body?.gifId);
    const copy = gif && (await copyStoredFile(gif.path));
    if (!copy) return res.status(404).json({ error: 'File not found' });
    const retention = getSettings().fileRetentionDays;
    const name = gifName(gif);
    try {
      const message = await repo.addMessage(req.params.id, req.userId, {
        kind: 'file',
        body: name,
        replyToId: req.body?.replyToId,
        attachment: { name, mimeType: gifMime(gif), size: Number(gif.size), path: copy, expiresAt: retention > 0 ? Date.now() + retention * 86_400_000 : null },
      });
      await realtime.notifyMessage(message);
      res.status(201).json(message);
    } catch (error) {
      await deleteStoredFile(copy);
      throw error;
    }
  });

  r.get('/files/:messageId', async (req, res) => {
    const idx = Math.max(0, Math.trunc(Number(req.query.i) || 0));
    await sendAttachment(res, await repo.getAttachment(req.params.messageId, req.userId, idx));
  });

  // A short-lived signed link to a file I can see, for streaming it in a <video>.
  r.post('/files/:messageId/link', async (req, res) => {
    const idx = Math.max(0, Math.trunc(Number(req.query.i) || 0));
    const attachment = await repo.getAttachment(req.params.messageId, req.userId, idx);
    if (!attachment) return res.status(404).json({ error: 'File not found' });
    const { exp, sig } = signFileLink(req.params.messageId);
    res.json({ url: `/api/f/${req.params.messageId}?e=${exp}&s=${sig}${idx > 0 ? `&i=${idx}` : ''}` });
  });

  // ---------- Web Push (notifications while Flock is closed) ----------

  // publicKey: Web Push. fcm: the Firebase settings the Android app starts with (null: not set up).
  r.get('/push/key', (_req, res) => res.json({ publicKey: push.pushPublicKey(), fcm: push.fcmClientConfig() }));
  r.post('/push/subscribe', async (req, res) => {
    try {
      await push.subscribe(req.userId, req.body?.subscription, { preview: req.body?.preview !== false, lang: req.body?.lang, session: tokenHash(req.token) });
      res.json({ ok: true });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  r.delete('/push/subscribe', async (req, res) => {
    await push.unsubscribe(req.userId, req.body?.endpoint);
    res.json({ ok: true });
  });
  // Android: { provider: 'fcm', token } or { provider: 'direct', key? } → { key } for direct.
  r.post('/push/devices', async (req, res) => {
    try {
      const b = req.body ?? {};
      res.json(await push.registerDevice(req.userId, { provider: b.provider, token: b.token, key: b.key, preview: b.preview !== false, lang: b.lang, rings: b.rings === true, session: tokenHash(req.token) }));
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });
  r.delete('/push/devices', async (req, res) => {
    const b = req.body ?? {};
    await push.removeDevice(req.userId, { provider: b.provider, token: b.token, key: b.key });
    res.json({ ok: true });
  });

  // Markers every device of mine shares (e.g. the newest missed call I've looked at).
  r.get('/me/marks', async (req, res) => res.json(await repo.getMarks(req.userId)));
  r.put('/me/marks/:key', async (req, res) => {
    const key = String(req.params.key);
    const value = Number(req.body?.value);
    if (!/^[a-z][a-zA-Z0-9.]{0,40}$/.test(key) || !Number.isFinite(value) || value < 0) return res.status(400).json({ error: 'Bad marker' });
    const stored = await repo.setMark(req.userId, key, Math.floor(value));
    realtime.notifyMark(req.userId, key, stored);
    res.json({ key, value: stored });
  });

  // Unsent text follows me to my other devices.
  r.get('/me/drafts', async (req, res) => res.json(await repo.listDrafts(req.userId)));
  r.put('/conversations/:id/draft', member, async (req, res) => {
    if (typeof req.body?.text !== 'string') return res.status(400).json({ error: 'Bad draft' });
    // The server must never see a secret chat's words, sent or not.
    if ((await repo.getConversationRow(req.params.id))?.secret) return res.status(400).json({ error: 'Bad draft' });
    // PostgreSQL text can't hold a NUL.
    const draft = await repo.saveDraft(req.userId, req.params.id, req.body.text.replaceAll('\0', '').slice(0, 10_000));
    realtime.notifyDraft(req.userId, { ...draft, from: String(req.body.from ?? '').slice(0, 40) });
    res.json(draft);
  });

  r.post('/conversations/:id/read', member, async (req, res) => {
    const readAt = await repo.markRead(req.params.id, req.userId);
    await realtime.notifyRead(req.params.id, req.userId, readAt);
    res.json({ readAt });
  });

  // ---------- groups: profile, members, roles ----------

  const CHANNEL_SILENT_EVENTS = new Set(['joined-link', 'added', 'removed', 'left', 'promoted', 'demoted', 'transferred', 'owner']);

  /** A "pinned" system message: what was pinned (photo, video, voice, file or text) and a short preview. */
  async function pinNote(message) {
    const mime = message.attachment_mime || '';
    const what =
      message.kind === 'file'
        ? mime.startsWith('image/') ? 'photo' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'voice' : 'file'
        : 'text';
    // A secret chat's text is ciphertext here, so its note names no content.
    const secret = (await repo.getSecretState(message.conversation_id))?.secret;
    const raw = secret ? '' : what === 'file' ? message.attachment_name || '' : what === 'text' ? message.body : '';
    const name = raw.replace(/\s+/g, ' ').trim();
    return { e: 'pinned', what, ref: message.id, ...(name ? { name: name.length > 60 ? `${name.slice(0, 60)}…` : name } : {}) };
  }

  /** Writes a system message (rendered/translated by the clients) and pushes it live. */
  async function systemMessage(conversationId, actorId, payload) {
    // Channels don't announce who came, went or became an admin: subscribers only see the channel's
    // own changes (created, renamed, description, photo).
    if (CHANNEL_SILENT_EVENTS.has(payload.e) && (await repo.getConversationRow(conversationId))?.type === 'channel') return;
    const actor = await repo.getUserRow(actorId);
    const message = await repo.addMessage(conversationId, actorId, {
      kind: 'system',
      body: JSON.stringify({ ...payload, actor: actor?.display_name ?? '' }),
    });
    await realtime.notifyMessage(message);
  }

  /** Loads the group and the caller's role; rejects DMs, non-members and too-low roles. */
  const group = (minRole) => async (req, res, next) => {
    const conv = await repo.getConversationRow(req.params.id);
    const role = conv && (await repo.getRole(conv.id, req.userId));
    if (!conv || !role) return res.status(404).json({ error: 'Conversation not found' });
    if (conv.type !== 'group' && conv.type !== 'channel') return res.status(400).json({ error: 'Only groups have members to manage' });
    if (repo.ROLE_RANK[role] < repo.ROLE_RANK[minRole]) return res.status(403).json({ error: 'Only group admins can do that' });
    req.group = conv;
    req.role = role;
    next();
  };

  // ---------- invite links ----------

  const inviteInfo = (conv) => ({ code: conv.invite_code ?? null });

  // The current link (admins and the owner can see it); code is null when there is none.
  r.get('/conversations/:id/invite', group('admin'), async (req, res) => res.json(inviteInfo(req.group)));

  // Creates the link if there is none (admins and the owner); 'reset' (owner only) swaps in a new code, which kills the old link.
  r.post('/conversations/:id/invite', group('admin'), async (req, res) => {
    const reset = req.body?.reset === true;
    if (reset && req.role !== 'owner') return res.status(403).json({ error: 'Only the owner can revoke the invite link' });
    let code = req.group.invite_code;
    if (!code || reset) {
      code = repo.newInviteCode();
      await repo.setInviteCode(req.group.id, code);
    }
    res.json({ code });
  });

  // Revokes the link for good; only the owner can.
  r.delete('/conversations/:id/invite', group('owner'), async (req, res) => {
    await repo.setInviteCode(req.group.id, null);
    res.json({ code: null });
  });

  // What a link leads to (shown before joining). Revoked or unknown codes look the same.
  r.get('/invite/:code', publicLimit, async (req, res) => {
    const conv = await repo.getConversationByInvite(req.params.code);
    if (!conv) return res.status(404).json({ error: 'This invite link is not valid anymore' });
    res.json({
      id: conv.id,
      type: conv.type,
      name: conv.name || '',
      description: conv.description ?? '',
      avatarUrl: conv.avatar_path ? `/api/avatars/${conv.avatar_path}` : null,
      memberCount: await repo.memberCount(conv.id),
      member: await repo.isMember(conv.id, req.userId),
    });
  });

  r.post('/invite/:code/join', async (req, res) => {
    const conv = await repo.getConversationByInvite(req.params.code);
    if (!conv) return res.status(404).json({ error: 'This invite link is not valid anymore' });
    const added = await repo.addMembers(conv.id, [req.userId]);
    if (added.length) {
      // Channels stay quiet about who joined; groups say it.
      if (conv.type !== 'channel') await systemMessage(conv.id, req.userId, { e: 'joined-link' });
      await realtime.notifyConversation(conv.id);
    }
    res.json(await repo.getConversation(conv.id, req.userId));
  });

  r.patch('/conversations/:id/info', group('admin'), async (req, res) => {
    const { name, description } = req.body || {};
    const nextName = typeof name === 'string' ? name.trim().slice(0, 80) : undefined;
    if (nextName === '') return res.status(400).json({ error: 'Group name cannot be empty' });
    const nextDesc = typeof description === 'string' ? description.trim().slice(0, req.group.type === 'channel' ? 256 : 128) : undefined;
    await repo.updateGroupInfo(req.group.id, { name: nextName, description: nextDesc });
    if (nextName && nextName !== req.group.name) await systemMessage(req.group.id, req.userId, { e: 'renamed', name: nextName });
    if (nextDesc !== undefined && nextDesc !== req.group.description) await systemMessage(req.group.id, req.userId, { e: 'description' });
    await realtime.notifyConversation(req.group.id);
    res.json(await repo.getConversation(req.group.id, req.userId));
  });

  r.put('/conversations/:id/avatar', group('admin'), async (req, res) => {
    let file;
    try {
      file = await saveAvatar(`g-${req.group.id}`, req.body?.data);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
    await repo.setGroupAvatar(req.group.id, file);
    await deleteAvatar(req.group.avatar_path);
    await systemMessage(req.group.id, req.userId, { e: 'photo' });
    await realtime.notifyConversation(req.group.id);
    res.json(await repo.getConversation(req.group.id, req.userId));
  });

  r.delete('/conversations/:id/avatar', group('admin'), async (req, res) => {
    await repo.setGroupAvatar(req.group.id, null);
    await deleteAvatar(req.group.avatar_path);
    await realtime.notifyConversation(req.group.id);
    res.json(await repo.getConversation(req.group.id, req.userId));
  });

  r.post('/conversations/:id/members', group('admin'), async (req, res) => {
    const added = await repo.addMembers(req.group.id, Array.isArray(req.body?.userIds) ? req.body.userIds : []);
    if (!added.length) return res.status(400).json({ error: 'Those people are already in the group' });
    await systemMessage(req.group.id, req.userId, { e: 'added', targets: added.map((u) => u.display_name) });
    await realtime.notifyConversation(req.group.id);
    res.json(await repo.getConversation(req.group.id, req.userId));
  });

  // Remove someone (admins) or leave (anyone, with your own id).
  r.delete('/conversations/:id/members/:userId', group('member'), async (req, res) => {
    const targetId = req.params.userId;
    const leaving = targetId === req.userId;
    const targetRole = await repo.getRole(req.group.id, targetId);
    if (!targetRole) return res.status(404).json({ error: 'Not a member' });
    if (!leaving) {
      // Admins remove members; only the owner removes admins; nobody removes the owner.
      if (targetRole === 'owner' || repo.ROLE_RANK[req.role] <= repo.ROLE_RANK[targetRole] || req.role === 'member')
        return res.status(403).json({ error: 'You can’t remove this member' });
    }
    const target = await repo.getUserRow(targetId);
    await repo.removeMember(req.group.id, targetId);
    realtime.notifyRemoved(req.group.id, targetId);
    const stillExists = await repo.getConversationRow(req.group.id);
    if (stillExists) {
      await systemMessage(req.group.id, req.userId, leaving ? { e: 'left' } : { e: 'removed', targets: [target?.display_name ?? ''] });
      if (targetRole === 'owner') {
        const owner = await repo.ensureOwner(req.group.id, deleteStoredFile);
        if (owner) await systemMessage(req.group.id, owner.id, { e: 'owner' });
      }
      await realtime.notifyConversation(req.group.id);
    }
    res.json({ ok: true });
  });

  // Owner only: make admin, back to member, or hand over ownership.
  r.patch('/conversations/:id/members/:userId', group('owner'), async (req, res) => {
    const { role } = req.body || {};
    const targetId = req.params.userId;
    if (!['admin', 'member', 'owner'].includes(role)) return res.status(400).json({ error: 'Unknown role' });
    if (targetId === req.userId) return res.status(400).json({ error: 'You can’t change your own role' });
    if (!(await repo.getRole(req.group.id, targetId))) return res.status(404).json({ error: 'Not a member' });
    const target = await repo.getUserRow(targetId);
    if (role === 'owner') {
      await repo.setRole(req.group.id, targetId, 'owner');
      await repo.setRole(req.group.id, req.userId, 'admin');
      await systemMessage(req.group.id, req.userId, { e: 'transferred', targets: [target.display_name] });
    } else {
      await repo.setRole(req.group.id, targetId, role);
      await systemMessage(req.group.id, req.userId, { e: role === 'admin' ? 'promoted' : 'demoted', targets: [target.display_name] });
    }
    await realtime.notifyConversation(req.group.id);
    res.json(await repo.getConversation(req.group.id, req.userId));
  });

  // ---------- calls ----------

  r.get('/calls', async (req, res) => res.json(await repo.listCalls(req.userId)));
  // Deletes calls from this person's history only; the other side keeps its own copy.
  r.post('/calls/hide', async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.slice(0, 500) : [];
    if (!ids.length) return res.status(400).json({ error: 'Pick the calls to delete' });
    res.json({ hidden: await repo.hideCalls(req.userId, ids) });
  });
  r.get('/calls/active', async (req, res) => res.json(await realtime.activeCalls(req.userId)));
  r.get('/calls/:callId/active', async (req, res) => {
    const call = await realtime.invitedCall(req.userId, req.params.callId);
    if (!call) return res.status(404).json({ error: 'Call is no longer available' });
    res.json(call);
  });

  return r;
}
