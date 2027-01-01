import { isUuid, newId, now, one, query, randomAvatarColor, tx } from './db.js';
import crypto from 'node:crypto';
import { isOnline } from './presence.js';

// ---------- users ----------

/** The columns publicUser() reads: never loads password hashes or admin flags. */
const USER_COLUMNS = (alias = '') =>
  ['id', 'username', 'display_name', 'bio', 'title', 'avatar_color', 'avatar_path', 'last_seen']
    .map((c) => (alias ? `${alias}.${c}` : c))
    .join(', ');

export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    bio: row.bio,
    title: row.title,
    avatarColor: row.avatar_color,
    avatarUrl: row.avatar_path ? `/api/avatars/${row.avatar_path}` : null,
    online: isOnline(row.id),
    lastSeen: row.last_seen,
  };
}

/** The signed-in user's own view of their account (adds what only they should know). */
export const selfUser = (row) =>
  row
    ? { ...publicUser(row), isAdmin: !!row.is_admin, mustChangePassword: !!row.must_change_password, accent: row.accent ?? null }
    : null;

export const getUserRow = (id) => (isUuid(id) ? one('SELECT * FROM users WHERE id = $1', [id]) : null);
export const getUserByUsername = (username) =>
  one('SELECT * FROM users WHERE lower(username) = lower($1)', [username]);

export async function createUser({ username, displayName, passwordHash, mustChangePassword = false }) {
  const user = await one(
    `INSERT INTO users (id, username, display_name, password_hash, avatar_color, created_at, must_change_password)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [newId(), username, displayName, passwordHash, randomAvatarColor(), now(), !!mustChangePassword],
  );
  setMustChangeCache(user.id, !!user.must_change_password);
  return user;
}

/** A new password; clears the "change it after first sign-in" flag. */
export const setPassword = async (id, passwordHash) => {
  const user = await one('UPDATE users SET password_hash = $2, must_change_password = FALSE WHERE id = $1 RETURNING *', [id, passwordHash]);
  setMustChangeCache(id, false);
  return user;
};

// Checked on every signed-in request; cached per user so it costs no query each time.
const MUST_CHANGE_TTL = 5 * 60_000;
const mustChangeCache = new Map();
const setMustChangeCache = (id, value) => {
  if (mustChangeCache.size > 10_000) mustChangeCache.clear();
  mustChangeCache.set(id, { value, expires: Date.now() + MUST_CHANGE_TTL });
};
export async function mustChangePassword(id) {
  const hit = mustChangeCache.get(id);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = !!(await one('SELECT must_change_password FROM users WHERE id = $1', [id]))?.must_change_password;
  setMustChangeCache(id, value);
  return value;
}

export async function updateUser(id, { displayName, bio, title, username, accent }) {
  return one(
    `UPDATE users SET display_name = COALESCE($2, display_name), bio = COALESCE($3, bio), title = COALESCE($4, title),
       username = COALESCE($5, username), accent = COALESCE($6, accent)
     WHERE id = $1 RETURNING *`,
    [id, displayName ?? null, bio ?? null, title ?? null, username ?? null, accent ?? null],
  );
}

export const touchLastSeen = (id) => query('UPDATE users SET last_seen = $2 WHERE id = $1', [id, now()]);

// Escape LIKE wildcards so "_" and "%" in a query match literally.
const likeEscape = (text) => text.replace(/[\\%_]/g, '\\$&');

/** Directory search: only by a query of 3+ characters, so the user list can't be browsed. */
export const MIN_SEARCH = 3;
export async function searchUsers(meId, q) {
  const term = String(q || '').trim().replace(/^@/, '');
  if (term.length < MIN_SEARCH) return [];
  const rows = await query(
    `SELECT ${USER_COLUMNS()} FROM users WHERE id != $1 AND (username ILIKE $2 OR display_name ILIKE $2)
     ORDER BY (lower(username) = lower($3)) DESC, lower(display_name) LIMIT 50`,
    [meId, `%${likeEscape(term)}%`, term],
  );
  return rows.map(publicUser);
}

/** People I share a chat with (direct or group) — every call happens inside one of those chats. */
export async function contactUsers(meId, q) {
  const term = String(q || '').trim().replace(/^@/, '');
  const rows = await query(
    `SELECT ${USER_COLUMNS('u')} FROM users u
     WHERE u.id IN (
         SELECT other.user_id FROM members mine
         JOIN members other ON other.conversation_id = mine.conversation_id AND other.user_id != mine.user_id
         JOIN conversations c ON c.id = mine.conversation_id
         -- Channel subscribers don't see each other (same rule as the member list).
         WHERE mine.user_id = $1 AND (c.type <> 'channel' OR mine.role <> 'member' OR other.role <> 'member'))
       AND ($2 = '' OR u.username ILIKE $3 OR u.display_name ILIKE $3)
     ORDER BY lower(u.display_name) LIMIT 300`,
    [meId, term, `%${likeEscape(term)}%`],
  );
  return rows.map(publicUser);
}

export async function getPublicUsers(ids) {
  const valid = [...new Set(ids)].filter(isUuid);
  if (!valid.length) return [];
  return (await query(`SELECT ${USER_COLUMNS()} FROM users WHERE id = ANY($1::uuid[])`, [valid])).map(publicUser);
}

/** Ids of everyone who shares a chat with me (presence fan-out, no conversation payloads). */
export async function contactIds(meId) {
  const rows = await query(
    `SELECT DISTINCT other.user_id
     FROM members mine
     JOIN members other ON other.conversation_id = mine.conversation_id AND other.user_id <> mine.user_id
     JOIN conversations c ON c.id = mine.conversation_id
     -- Channel subscribers don't see each other (same rule as the member list).
     WHERE mine.user_id = $1 AND (c.type <> 'channel' OR mine.role <> 'member' OR other.role <> 'member')`,
    [meId],
  );
  return rows.map((r) => r.user_id);
}

// ---------- conversations ----------

export const memberIds = async (conversationId) =>
  (await query('SELECT user_id FROM members WHERE conversation_id = $1', [conversationId])).map((r) => r.user_id);

export const isMember = async (conversationId, userId) =>
  isUuid(conversationId) &&
  !!(await one('SELECT 1 FROM members WHERE conversation_id = $1 AND user_id = $2', [conversationId, userId]));

export async function createConversation(meId, userIds, name, description = '', kind = 'group') {
  const candidates = [...new Set(userIds)].filter((id) => id !== meId && isUuid(id));
  const others = candidates.length
    ? (await query('SELECT id FROM users WHERE id = ANY($1::uuid[])', [candidates])).map((r) => r.id)
    : [];
  // A channel can start with just its owner; subscribers are added later.
  if (others.length === 0 && kind !== 'channel') throw new Error('Pick at least one person');
  if (kind === 'channel' && !name) throw new Error('Give the channel a name');
  const type = kind === 'channel' ? 'channel' : others.length === 1 && !name ? 'direct' : 'group';
  if (type === 'direct') {
    const existing = await one(
      `SELECT c.id FROM conversations c
       JOIN members m1 ON m1.conversation_id = c.id AND m1.user_id = $1
       JOIN members m2 ON m2.conversation_id = c.id AND m2.user_id = $2
       WHERE c.type = 'direct' AND NOT c.secret`,
      [meId, others[0]],
    );
    if (existing) return { id: existing.id, created: false };
  }
  const id = newId();
  const t = now();
  await tx(async (client) => {
    await client.query(
      'INSERT INTO conversations (id, type, name, description, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [id, type, type !== 'direct' ? name || null : null, type !== 'direct' ? description.slice(0, type === 'channel' ? 256 : 128) : '', meId, t],
    );
    for (const uid of [meId, ...others]) {
      await client.query(
        'INSERT INTO members (conversation_id, user_id, joined_at, last_read_at, role) VALUES ($1, $2, $3, $3, $4)',
        [id, uid, t, type !== 'direct' && uid === meId ? 'owner' : 'member'],
      );
    }
  });
  return { id, created: true };
}

const MESSAGE_SELECT = `
  SELECT m.*, r.id AS reply_found, r.body AS reply_body, r.kind AS reply_kind, r.sender_id AS reply_sender_id, ru.display_name AS reply_sender_name,
         r.attachment_name AS reply_attachment_name, r.attachment_mime AS reply_attachment_mime,
         r.attachment_path AS reply_attachment_path, r.attachment_expires_at AS reply_attachment_expires_at,
         su.display_name AS sender_name
  FROM messages m
  LEFT JOIN messages r ON r.id = m.reply_to_id
  LEFT JOIN users ru ON ru.id = r.sender_id
  LEFT JOIN users su ON su.id = m.sender_id`;

function itemLive(item, row) {
  const exp = item?.expiresAt ?? row?.attachment_expires_at;
  return !!item?.path && (exp == null || Number(exp) > now());
}

function serializeMessage(row) {
  if (!row) return null;
  const items = Array.isArray(row.attachment_items) && row.attachment_items.length > 0 ? row.attachment_items : null;
  return {
    id: row.id,
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    senderName: row.sender_name ?? null,
    kind: row.kind,
    body: row.body,
    attachment: row.attachment_name
      ? {
          name: row.attachment_name,
          mimeType: row.attachment_mime || 'application/octet-stream',
          size: Number(row.attachment_size || 0),
          expiresAt: row.attachment_expires_at,
          expired: !fileLive(row),
          url: fileLive(row) ? `/api/files/${row.id}` : null,
          ...(row.attachment_waveform ? { waveform: row.attachment_waveform } : {}),
          ...(row.attachment_duration_ms ? { duration: row.attachment_duration_ms / 1000 } : {}),
        }
      : null,
    ...(items
      ? {
          attachments: items.map((item, idx) => {
            const live = itemLive(item, row);
            return {
              name: item.name,
              mimeType: item.mimeType || 'application/octet-stream',
              size: Number(item.size || 0),
              expiresAt: item.expiresAt ?? row.attachment_expires_at,
              expired: !live,
              url: live ? (idx === 0 ? `/api/files/${row.id}` : `/api/files/${row.id}?i=${idx}`) : null,
            };
          }),
        }
      : null),
    replyTo: row.reply_to_id && !row.reply_found
      ? // The quoted message was deleted. The words are for apps that don't know `deleted` yet.
        { id: row.reply_to_id, body: 'Deleted message', kind: 'text', senderId: '', senderName: '', deleted: true }
      : row.reply_to_id
      ? {
          id: row.reply_to_id,
          body: row.reply_body,
          kind: row.reply_kind ?? 'text',
          senderId: row.reply_sender_id,
          senderName: row.reply_sender_name,
          ...(row.reply_quote ? { quote: row.reply_quote } : {}),
          // The quoted message's file, so a reply to a photo or video shows a thumbnail (like Telegram).
          ...(row.reply_attachment_name ? { attachment: replyAttachment(row) } : {}),
        }
      : null,
    forwardedFrom: row.forwarded_from ?? null,
    reactions: [],
    editedAt: row.edited_at ?? null,
    pinnedAt: row.pinned_at ?? null,
    createdAt: row.created_at,
  };
}

/** Conversations for `meId`, optionally restricted to one id. One round trip per query, no N+1. */
async function loadConversations(meId, onlyId) {
  const convs = await query(
    `SELECT c.*, me.last_read_at, me.pinned, me.pin_rank, me.muted, me.role AS my_role, me.cleared_at,
       ki.public_key AS secret_initiator_key, ki.user_id AS secret_initiator_user, kr.public_key AS secret_recipient_key,
       (SELECT COUNT(*) FROM messages x
          WHERE x.conversation_id = c.id AND x.created_at > me.last_read_at AND x.created_at > me.cleared_at AND x.sender_id != $1) AS unread,
       EXISTS (SELECT 1 FROM messages x JOIN users viewer ON viewer.id = me.user_id
         WHERE x.conversation_id = c.id AND x.created_at > GREATEST(me.last_read_at, me.cleared_at)
           AND x.sender_id <> me.user_id AND x.kind IN ('text','file') AND c.type <> 'direct'
           AND x.body ~* ('(^|[^a-zA-Z0-9_.])@' || replace(viewer.username, '.', '[.]') || '([^a-zA-Z0-9_.]|$)')) AS unread_mention
     FROM conversations c
     JOIN members me ON me.conversation_id = c.id AND me.user_id = $1
     LEFT JOIN device_keys ki ON ki.id = c.secret_initiator_device
     LEFT JOIN device_keys kr ON kr.id = c.secret_recipient_device
     WHERE ($2::uuid IS NULL OR c.id = $2::uuid)`,
    [meId, onlyId ?? null],
  );
  if (convs.length === 0) return [];
  const ids = convs.map((c) => c.id);
  const [memberRows, lastRows, blockRows, blockedRows] = await Promise.all([
    query(
      `SELECT m.conversation_id, m.last_read_at AS member_read_at, m.role AS member_role, m.joined_at AS member_joined_at,
         ${USER_COLUMNS('u')}
       FROM members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ANY($1::uuid[])
       ORDER BY m.joined_at`,
      [ids],
    ),
    query(
      `SELECT DISTINCT ON (m.conversation_id) m.*, r.id AS reply_found, r.body AS reply_body, r.kind AS reply_kind, r.sender_id AS reply_sender_id,
         ru.display_name AS reply_sender_name, r.attachment_name AS reply_attachment_name, r.attachment_mime AS reply_attachment_mime,
         r.attachment_path AS reply_attachment_path, r.attachment_expires_at AS reply_attachment_expires_at
       FROM messages m
       JOIN members mine ON mine.conversation_id = m.conversation_id AND mine.user_id = $2
       LEFT JOIN messages r ON r.id = m.reply_to_id
       LEFT JOIN users ru ON ru.id = r.sender_id
       WHERE m.conversation_id = ANY($1::uuid[]) AND m.created_at > mine.cleared_at
       ORDER BY m.conversation_id, m.created_at DESC`,
      [ids, meId],
    ),
    query('SELECT blocked_id FROM user_blocks WHERE blocker_id = $1', [meId]),
    query('SELECT blocker_id FROM user_blocks WHERE blocked_id = $1', [meId]),
  ]);
  const blockedByMe = new Set(blockRows.map((r) => r.blocked_id));
  const blockedByThem = new Set(blockedRows.map((r) => r.blocker_id));
  return convs.map((c) => {
    const members = memberRows.filter((m) => m.conversation_id === c.id);
    const others = members.filter((m) => m.id !== meId);
    const last = lastRows.find((m) => m.conversation_id === c.id);
    return {
      id: c.id,
      type: c.type,
      isSaved: !!c.saved,
      name:
        c.saved
          ? 'Saved Messages'
          : c.type === 'direct'
          ? others[0]?.display_name ?? 'Unknown'
          : c.name || others.map((o) => o.display_name).join(', '),
      // Channel subscribers only see the channel's owner and admins (and themselves), never each other.
      // A block hides presence both ways, in every shared chat: someone who is blocked doesn't get to
      // watch when the blocker was last online (user request), and the blocker doesn't need it either.
      // Presence events skip blocked pairs too (realtime.js), so a group never shows a stale "online".
      members: members
        .filter((m) => c.type !== 'channel' || c.my_role !== 'member' || m.member_role !== 'member' || m.id === meId)
        .map((m) => ({
          ...publicUser(m),
          ...(m.id !== meId && (blockedByMe.has(m.id) || blockedByThem.has(m.id))
            ? { online: false, lastSeen: null }
            : null),
          role: m.member_role,
          readAt: m.member_read_at,
        })),
      memberCount: members.length,
      description: c.description ?? '',
      // Secret chats: the two device keys messages are encrypted between (recipient set once accepted).
      // v2 chats are on all devices of both people; the ids are there for older apps, which then say that
      // the chat is on another device instead of offering to accept it.
      secret: c.secret
        ? {
            version: c.secret_version,
            initiatorUserId: c.secret_initiator_user ?? c.created_by,
            initiatorDeviceId: c.secret_initiator_device,
            initiatorKey: c.secret_initiator_key,
            recipientDeviceId: c.secret_version === 2 ? c.id : c.secret_recipient_device,
            recipientKey: c.secret_recipient_key,
          }
        : null,
      avatarUrl: c.avatar_path ? `/api/avatars/${c.avatar_path}` : null,
      myRole: c.my_role,
      // Direct chats: I blocked the other person, and whether they blocked me. The blocked side is told
      // plainly (user request), so the chat says so instead of pretending everything is normal.
      blocked: c.type === 'direct' && !c.saved && !!others[0] && blockedByMe.has(others[0].id),
      blockedByPeer: c.type === 'direct' && !c.saved && !!others[0] && blockedByThem.has(others[0].id),
      lastMessage: serializeMessage(last),
      unreadCount: Number(c.unread),
      unreadMention: c.unread_mention,
      pinned: c.pinned,
      // Position among my pinned chats (smaller first); null when not pinned or never reordered.
      pinRank: c.pinned && c.pin_rank != null ? Number(c.pin_rank) : null,
      muted: c.muted,
      // Read receipts: in a direct chat, how far the other person read; in a group or channel, the
      // furthest any other member read (a message counts as seen once anyone saw it, like Telegram).
      othersReadAt: others.length ? Math.max(...others.map((m) => m.member_read_at)) : 0,
      createdAt: c.created_at,
      updatedAt: last?.created_at ?? c.created_at,
      // Deleted "for me": hidden from my list until a newer message arrives.
      clearedAt: Number(c.cleared_at) || 0,
    };
  });
}

export const getConversation = async (id, meId) => (isUuid(id) ? (await loadConversations(meId, id))[0] ?? null : null);

/** Pinned first, in my chosen order (ranked ones before unranked); then the rest by last activity. */
export function compareConversations(a, b) {
  if (a.pinned !== b.pinned) return b.pinned - a.pinned;
  if (a.pinned) {
    const ra = a.pinRank ?? Number.MAX_SAFE_INTEGER;
    const rb = b.pinRank ?? Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
  }
  return b.updatedAt - a.updatedAt;
}

export async function listConversations(meId) {
  const list = (await loadConversations(meId)).filter((c) => !c.clearedAt || c.lastMessage);
  return list.sort(compareConversations);
}

export async function updateMembership(conversationId, meId, { pinned, muted }) {
  // Pinning puts the chat on top of my pins; unpinning forgets its place.
  await query(
    `UPDATE members SET
       pin_rank = CASE
         WHEN $3::boolean IS TRUE AND NOT pinned
           THEN (SELECT COALESCE(MIN(o.pin_rank), 0) - 1 FROM members o WHERE o.user_id = $2 AND o.pinned)
         WHEN $3::boolean IS FALSE THEN NULL
         ELSE pin_rank END,
       pinned = COALESCE($3, pinned),
       muted = COALESCE($4, muted)
     WHERE conversation_id = $1 AND user_id = $2`,
    [conversationId, meId, pinned ?? null, muted ?? null],
  );
}

/** Saves the order of my pinned chats (ids top to bottom); ids that aren't my pins are ignored. */
export async function setPinOrder(meId, ids) {
  const list = (Array.isArray(ids) ? ids : []).filter(isUuid).slice(0, 500);
  if (!list.length) return [];
  const rows = await query(
    `UPDATE members m SET pin_rank = o.ord
     FROM unnest($2::uuid[]) WITH ORDINALITY AS o(id, ord)
     WHERE m.user_id = $1 AND m.conversation_id = o.id AND m.pinned
     RETURNING m.conversation_id`,
    [meId, list],
  );
  return rows.map((r) => r.conversation_id);
}

export async function markRead(conversationId, meId) {
  const t = now();
  // One round trip: read the previous mark, move it forward, and add a read mark only when
  // something new was there to read (so the history stays small).
  await query(
    `WITH prev AS (
       SELECT last_read_at FROM members WHERE conversation_id = $1 AND user_id = $2
     ), upd AS (
       UPDATE members SET last_read_at = GREATEST($3, last_read_at)
       WHERE conversation_id = $1 AND user_id = $2
     )
     INSERT INTO read_marks (conversation_id, user_id, read_at)
     SELECT $1, $2, $3 FROM prev p
     WHERE EXISTS (
       SELECT 1 FROM messages x
       WHERE x.conversation_id = $1 AND x.sender_id <> $2 AND x.created_at > p.last_read_at
       LIMIT 1
     )`,
    [conversationId, meId, t],
  );
  return t;
}

const READ_MARKS_KEPT_MS = 90 * 24 * 60 * 60 * 1000;

/** Drops old read times; the newest one per member and chat is kept so "seen" still works. */
export async function cleanupOldReadMarks() {
  const before = now() - READ_MARKS_KEPT_MS;
  await query(
    `DELETE FROM read_marks r
     WHERE r.read_at < $1
       AND r.read_at < (SELECT max(n.read_at) FROM read_marks n
                         WHERE n.conversation_id = r.conversation_id AND n.user_id = r.user_id)`,
    [before],
  );
}

/**
 * Who has seen a message and when, and who reacted with what and when. A member who read past the
 * message before read times were recorded is listed with `at: null`; so is everyone for a message
 * older than the kept read times, where the first one left may be from a much later visit.
 */
export async function messageInfo(message) {
  const timesKept = message.created_at >= now() - READ_MARKS_KEPT_MS;
  const reads = await query(
    `SELECT m.user_id, m.last_read_at,
       (SELECT min(r.read_at) FROM read_marks r
         WHERE r.conversation_id = m.conversation_id AND r.user_id = m.user_id AND r.read_at >= $2) AS seen_at
     FROM members m
     WHERE m.conversation_id = $1 AND m.user_id <> $3 AND m.last_read_at >= $2`,
    [message.conversation_id, message.created_at, message.sender_id],
  );
  const reactions = await query(
    'SELECT user_id, emoji, created_at FROM message_reactions WHERE message_id = $1 ORDER BY created_at',
    [message.id],
  );
  return {
    seen: reads.map((r) => ({ userId: r.user_id, at: timesKept ? r.seen_at ?? null : null })).sort((a, b) => (a.at ?? 0) - (b.at ?? 0)),
    reactions: reactions.map((r) => ({ userId: r.user_id, emoji: r.emoji, at: r.created_at })),
  };
}

// ---------- per-user markers (shared across the user's devices) ----------

export async function getMarks(userId) {
  const rows = await query('SELECT key, value FROM user_marks WHERE user_id = $1', [userId]);
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

/** Moves a marker forward (never back); returns its stored value. */
export async function setMark(userId, key, value) {
  const row = await one(
    `INSERT INTO user_marks (user_id, key, value) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, key) DO UPDATE SET value = GREATEST(user_marks.value, EXCLUDED.value)
     RETURNING value`,
    [userId, key, value],
  );
  return row.value;
}

// ---------- drafts (unsent text, shared across the user's devices) ----------

const draftView = (row) => ({ conversationId: row.conversation_id, text: row.body, startedAt: row.started_at });

export const listDrafts = async (userId) =>
  (await query(
    `SELECT d.* FROM drafts d JOIN members m ON m.conversation_id = d.conversation_id AND m.user_id = d.user_id
      WHERE d.user_id = $1`,
    [userId],
  )).map(draftView);

/** Stores the draft (the time it was started is kept while it is edited), or removes it when empty. */
export async function saveDraft(userId, conversationId, text) {
  if (!text) {
    await query('DELETE FROM drafts WHERE user_id = $1 AND conversation_id = $2', [userId, conversationId]);
    return { conversationId, text: '', startedAt: 0 };
  }
  return draftView(await one(
    `INSERT INTO drafts (user_id, conversation_id, body, started_at) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, conversation_id) DO UPDATE SET body = EXCLUDED.body
     RETURNING *`,
    [userId, conversationId, text, now()],
  ));
}

// ---------- blocks ----------

/** Blocks (`on` true) or unblocks `blockedId` for `blockerId`. */
export async function setBlocked(blockerId, blockedId, on) {
  if (on) {
    await query(
      'INSERT INTO user_blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [blockerId, blockedId, now()],
    );
  } else {
    await query('DELETE FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2', [blockerId, blockedId]);
  }
}

/** True when `blockerId` has blocked `blockedId` (one direction only). */
export async function blockedBy(blockerId, blockedId) {
  return !!(await one('SELECT 1 FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2 LIMIT 1', [blockerId, blockedId]));
}

/** Everyone in a block with `userId`, whichever side blocked: they don't see each other's presence. */
export async function blockPeers(userId) {
  const rows = await query(
    `SELECT blocked_id AS id FROM user_blocks WHERE blocker_id = $1
     UNION SELECT blocker_id AS id FROM user_blocks WHERE blocked_id = $1`,
    [userId],
  );
  return new Set(rows.map((r) => r.id));
}

/** True when either of the two users has blocked the other. */
export async function eitherBlocked(a, b) {
  return !!(await one(
    'SELECT 1 FROM user_blocks WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1) LIMIT 1',
    [a, b],
  ));
}

/** In a one-to-one chat, true when `userId` and the other person are blocked either way. */
export async function directBlocked(conversationId, userId) {
  const row = await one(
    `SELECT 1 FROM conversations c
     JOIN members o ON o.conversation_id = c.id AND o.user_id <> $2
     JOIN user_blocks b ON (b.blocker_id = $2 AND b.blocked_id = o.user_id) OR (b.blocker_id = o.user_id AND b.blocked_id = $2)
     WHERE c.id = $1 AND c.type = 'direct'
     LIMIT 1`,
    [conversationId, userId],
  );
  return !!row;
}

/** The one-to-one conversation between two users, if there is one. */
export async function directConversationId(a, b) {
  const row = await one(
    `SELECT c.id FROM conversations c
     JOIN members ma ON ma.conversation_id = c.id AND ma.user_id = $1
     JOIN members mb ON mb.conversation_id = c.id AND mb.user_id = $2
     WHERE c.type = 'direct' AND NOT COALESCE(c.saved, FALSE)
     LIMIT 1`,
    [a, b],
  );
  return row?.id ?? null;
}

/** A stored file is still there: it has a path and either no expiry (kept forever) or a future one. */
function replyAttachment(row) {
  const live = fileLive({ attachment_path: row.reply_attachment_path, attachment_expires_at: row.reply_attachment_expires_at });
  return { name: row.reply_attachment_name, mimeType: row.reply_attachment_mime || 'application/octet-stream', url: live ? `/api/files/${row.reply_to_id}` : null };
}

export const fileLive = (row) => !!row?.attachment_path && (row.attachment_expires_at == null || Number(row.attachment_expires_at) > now());

// ---------- messages ----------

/** A client-given page size as a whole number in 1..max (junk, zero or negative → the default). */
const pageSize = (value, fallback, max) => {
  const n = Math.trunc(Number(value));
  return n > 0 ? Math.min(n, max) : fallback;
};

/** When this member deleted the chat for themself (0: never); their reads start after it. */
export async function clearedAt(conversationId, userId) {
  const row = await one('SELECT cleared_at FROM members WHERE conversation_id = $1 AND user_id = $2', [conversationId, userId]);
  return Number(row?.cleared_at) || 0;
}

/** Delete chat for me: everything so far is gone for this member; the chat leaves their list. */
export const clearForMember = (conversationId, userId) =>
  query('UPDATE members SET cleared_at = $3, pinned = FALSE, pin_rank = NULL WHERE conversation_id = $1 AND user_id = $2', [conversationId, userId, now()]);

/** Delete chat for everyone: the conversation, its messages and calls go; returns its stored files' paths. */
export async function deleteConversation(conversationId) {
  const rows = await query('SELECT attachment_path, attachment_items FROM messages WHERE conversation_id = $1', [conversationId]);
  await query('DELETE FROM conversations WHERE id = $1', [conversationId]);
  const paths = new Set();
  for (const row of rows) {
    if (row.attachment_path) paths.add(row.attachment_path);
    if (Array.isArray(row.attachment_items)) for (const item of row.attachment_items) if (item?.path) paths.add(item.path);
  }
  return [...paths];
}

export async function listMessages(conversationId, { before, limit = 50, since = 0 } = {}) {
  const rows = await query(
    `${MESSAGE_SELECT}
     WHERE m.conversation_id = $1 AND m.created_at < $2 AND m.created_at > $4
     ORDER BY m.created_at DESC LIMIT $3`,
    [conversationId, Number(before) > 0 ? Number(before) : Number.MAX_SAFE_INTEGER, pageSize(limit, 50, 200), since],
  );
  return withReactions(rows.reverse().map(serializeMessage));
}

/** One message in the normal client shape (reactions included), or null. */
export async function getMessage(messageId) {
  if (!isUuid(messageId)) return null;
  const row = await one(`${MESSAGE_SELECT} WHERE m.id = $1`, [messageId]);
  if (!row) return null;
  return (await withReactions([serializeMessage(row)]))[0];
}

/** The sender changed the text: stores the new body and marks the message edited. */
export async function updateMessageBody(messageId, body) {
  const updated = await one('UPDATE messages SET body = $2, edited_at = $3 WHERE id = $1 RETURNING id', [messageId, body, now()]);
  return updated ? getMessage(updated.id) : null;
}

/** Removes a message; the caller deletes its stored file, if any. Returns the deleted row. */
export const deleteMessage = (messageId) => one('DELETE FROM messages WHERE id = $1 RETURNING *', [messageId]);

/** Pins (`on` true), unpins (false) or toggles (omitted) a message; returns its new pinnedAt. */
export async function setPinned(messageId, on) {
  const row = await one('SELECT pinned_at FROM messages WHERE id = $1', [messageId]);
  if (!row) return null;
  const want = on === undefined ? row.pinned_at == null : !!on;
  const pinnedAt = want ? now() : null;
  await query('UPDATE messages SET pinned_at = $2 WHERE id = $1', [messageId, pinnedAt]);
  // `newlyPinned` is for the server only (the "X pinned …" note): it isn't sent to clients.
  return { messageId, pinnedAt, newlyPinned: want && row.pinned_at == null };
}

/** Messages whose text or file name contains `q` (newest first). Excludes system/call noise. */
export async function searchMessages(conversationId, { q, before, limit = 50, since = 0 } = {}) {
  const term = String(q || '').trim().slice(0, 200);
  if (!term) return [];
  const beforeMs = Number(before);
  const rows = await query(
    `${MESSAGE_SELECT}
     WHERE m.conversation_id = $1 AND m.created_at < $2 AND m.created_at > $5 AND m.kind IN ('text', 'file')
       AND (m.body ILIKE $3 OR m.attachment_name ILIKE $3)
     ORDER BY m.created_at DESC LIMIT $4`,
    [conversationId, Number.isFinite(beforeMs) && beforeMs > 0 ? beforeMs : Number.MAX_SAFE_INTEGER, `%${likeEscape(term)}%`, pageSize(limit, 50, 50), since],
  );
  return withReactions(rows.map(serializeMessage));
}

// What the info panel's Media / Files / Links / Audio tabs list. Expired files stay listed (the client
// shows them as expired), voice messages count as audio.
const SHARED_WHERE = {
  media: `m.attachment_name IS NOT NULL AND (m.attachment_mime LIKE 'image/%' OR m.attachment_mime LIKE 'video/%')`,
  audio: `m.attachment_name IS NOT NULL AND m.attachment_mime LIKE 'audio/%'`,
  files: `m.attachment_name IS NOT NULL AND COALESCE(m.attachment_mime, '') NOT LIKE 'image/%' AND COALESCE(m.attachment_mime, '') NOT LIKE 'video/%' AND COALESCE(m.attachment_mime, '') NOT LIKE 'audio/%'`,
  links: `m.kind = 'text' AND m.body ~* 'https?://'`,
};

/** How many files one message carries. */
const ITEMS_IN = `CASE WHEN jsonb_typeof(m.attachment_items) = 'array' THEN GREATEST(jsonb_array_length(m.attachment_items), 1) ELSE 1 END`;

/** How many of each shared kind a conversation has: { media, files, links, audio }. */
export async function sharedCounts(conversationId, since = 0) {
  const row = await one(
    // An album is one message with several photos: each one counts.
    `SELECT ${Object.entries(SHARED_WHERE).map(([k, w]) => `COALESCE(SUM(${k === 'media' ? ITEMS_IN : 1}) FILTER (WHERE ${w}), 0) AS ${k}`).join(', ')}
     FROM messages m WHERE m.conversation_id = $1 AND m.created_at > $2`,
    [conversationId, since],
  );
  return Object.fromEntries(Object.keys(SHARED_WHERE).map((k) => [k, Number(row?.[k] ?? 0)]));
}

/** One shared kind of a conversation, newest first; `before` pages back. */
export async function listShared(conversationId, type, { before, limit = 60, since = 0 } = {}) {
  const where = SHARED_WHERE[type];
  if (!where) return [];
  const beforeMs = Number(before);
  const rows = await query(
    `${MESSAGE_SELECT}
     WHERE m.conversation_id = $1 AND m.created_at < $2 AND m.created_at > $4 AND ${where}
     ORDER BY m.created_at DESC LIMIT $3`,
    [conversationId, Number.isFinite(beforeMs) && beforeMs > 0 ? beforeMs : Number.MAX_SAFE_INTEGER, pageSize(limit, 60, 100), since],
  );
  return rows.map(serializeMessage);
}

/** Pinned messages of a conversation in chat order (oldest first), not pin order. */
export async function listPinnedMessages(conversationId, since = 0) {
  const rows = await query(
    `${MESSAGE_SELECT}
     WHERE m.conversation_id = $1 AND m.pinned_at IS NOT NULL AND m.created_at > $2
     ORDER BY m.created_at ASC, m.id LIMIT 200`,
    [conversationId, since],
  );
  return withReactions(rows.map(serializeMessage));
}

// ---------- reactions ----------

/** Fills in `reactions` ([{ emoji, userIds }], oldest first) for a batch of serialized messages. */
async function withReactions(messages) {
  if (!messages.length) return messages;
  const rows = await query(
    'SELECT message_id, user_id, emoji FROM message_reactions WHERE message_id = ANY($1::uuid[]) ORDER BY created_at',
    [messages.map((m) => m.id)],
  );
  const byMessage = new Map();
  for (const r of rows) {
    const list = byMessage.get(r.message_id) ?? [];
    let entry = list.find((x) => x.emoji === r.emoji);
    if (!entry) list.push((entry = { emoji: r.emoji, userIds: [] }));
    entry.userIds.push(r.user_id);
    byMessage.set(r.message_id, list);
  }
  return messages.map((m) => ({ ...m, reactions: byMessage.get(m.id) ?? [] }));
}

export const getMessageRow = (id) => (isUuid(id) ? one('SELECT * FROM messages WHERE id = $1', [id]) : null);

/** Adds (`on`), removes, or toggles (`on` undefined) one reaction; returns the message's reactions. */
export async function setReaction(messageId, userId, emoji, on) {
  const had = !!(await one('SELECT 1 FROM message_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3', [messageId, userId, emoji]));
  const want = on === undefined ? !had : !!on;
  if (want && !had)
    await query('INSERT INTO message_reactions (message_id, user_id, emoji, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [messageId, userId, emoji, now()]);
  else if (!want && had)
    await query('DELETE FROM message_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3', [messageId, userId, emoji]);
  return (await withReactions([{ id: messageId }]))[0].reactions;
}

// ---------- saved messages ----------

/** The user's "Saved Messages" conversation id, created on first use. */
export async function getOrCreateSaved(meId) {
  const find = () => one('SELECT id FROM conversations WHERE saved AND created_by = $1', [meId]);
  const existing = await find();
  if (existing) return { id: existing.id, created: false };
  const id = newId();
  const t = now();
  try {
    await tx(async (client) => {
      await client.query(
        "INSERT INTO conversations (id, type, name, description, created_by, created_at, saved) VALUES ($1, 'direct', NULL, '', $2, $3, TRUE)",
        [id, meId, t],
      );
      await client.query("INSERT INTO members (conversation_id, user_id, joined_at, last_read_at, role) VALUES ($1, $2, $3, $3, 'member')", [id, meId, t]);
    });
    return { id, created: true };
  } catch (e) {
    // Lost a race against another request creating it (unique index on saved owner).
    if (e?.code !== '23505') throw e;
    return { id: (await find()).id, created: false };
  }
}

export async function addMessage(conversationId, senderId, { body, replyToId, replyQuote = null, kind = 'text', attachment = null, attachments = null, forwardedFrom = null, seen = true }) {
  const id = newId();
  const t = now();
  const replied = isUuid(replyToId) ? await one('SELECT id, kind, body FROM messages WHERE id = $1 AND conversation_id = $2', [replyToId, conversationId]) : null;
  const reply = replied?.id;
  // A quote must be a piece of the replied-to text, so a reply can't put words in someone's mouth.
  const quote = reply && replyQuote && replied.kind === 'text' && replied.body.includes(replyQuote) ? replyQuote : null;
  const primary = attachment ?? attachments?.[0] ?? null;
  const itemsJson = Array.isArray(attachments) && attachments.length > 1 ? JSON.stringify(attachments) : null;
  await query(
    `INSERT INTO messages
       (id, conversation_id, sender_id, kind, body, reply_to_id, created_at,
        attachment_name, attachment_mime, attachment_size, attachment_path, attachment_expires_at, attachment_items, forwarded_from, attachment_waveform, attachment_duration_ms,
        reply_quote)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15, $16, $17)`,
    [
      id,
      conversationId,
      senderId,
      kind,
      body,
      reply || null,
      t,
      primary?.name ?? null,
      primary?.mimeType ?? null,
      primary?.size ?? null,
      primary?.path ?? null,
      primary?.expiresAt ?? null,
      itemsJson,
      forwardedFrom,
      primary?.waveform ?? null,
      primary?.durationMs ?? null,
      quote,
    ],
  );
  // Whoever writes has read what came before; a scheduled message goes out with nobody looking (`seen` false).
  if (seen) await query('UPDATE members SET last_read_at = $3 WHERE conversation_id = $1 AND user_id = $2', [conversationId, senderId, t]);
  return serializeMessage(await one(`${MESSAGE_SELECT} WHERE m.id = $1`, [id]));
}

function pickAttachmentRow(row, index = 0) {
  if (!row) return null;
  if (index > 0 && Array.isArray(row.attachment_items)) {
    const item = row.attachment_items[index];
    if (!item) return null;
    return {
      attachment_name: item.name,
      attachment_mime: item.mimeType || 'application/octet-stream',
      attachment_size: item.size,
      attachment_path: item.path,
      attachment_expires_at: item.expiresAt ?? row.attachment_expires_at,
    };
  }
  return row.attachment_name ? row : null;
}

/** Returns an attachment only when the requesting user can read its conversation. */
export async function getAttachment(messageId, userId, index = 0) {
  if (!isUuid(messageId)) return null;
  const row = await one(
    `SELECT m.attachment_name, m.attachment_mime, m.attachment_size, m.attachment_path, m.attachment_expires_at, m.attachment_items
     FROM messages m
     JOIN members x ON x.conversation_id = m.conversation_id AND x.user_id = $2
     WHERE m.id = $1 AND m.attachment_name IS NOT NULL`,
    [messageId, userId],
  );
  return pickAttachmentRow(row, index);
}

/** Same as getAttachment but without a user check; only for links that were signed after one. */
export async function getAttachmentById(messageId, index = 0) {
  if (!isUuid(messageId)) return null;
  const row = await one(
    'SELECT attachment_name, attachment_mime, attachment_size, attachment_path, attachment_expires_at, attachment_items FROM messages WHERE id = $1 AND attachment_name IS NOT NULL',
    [messageId],
  );
  return pickAttachmentRow(row, index);
}

/** Detaches expired files atomically; the caller removes the returned paths from disk. */
export async function detachExpiredFiles(at = now()) {
  const rows = await query(
    `WITH expired AS (
       SELECT id, attachment_path, attachment_items
       FROM messages
       WHERE attachment_path IS NOT NULL AND attachment_expires_at <= $1
       FOR UPDATE
     )
     UPDATE messages m SET attachment_path = NULL,
       attachment_items = CASE
         WHEN m.attachment_items IS NULL THEN NULL
         ELSE (SELECT jsonb_agg(elem - 'path') FROM jsonb_array_elements(m.attachment_items) AS elem)
       END
     FROM expired e
     WHERE m.id = e.id
     RETURNING e.attachment_path, e.attachment_items`,
    [at],
  );
  const paths = [];
  for (const row of rows) {
    if (row.attachment_path) paths.push(row.attachment_path);
    if (Array.isArray(row.attachment_items)) {
      for (const item of row.attachment_items) {
        if (item?.path && item.path !== row.attachment_path) paths.push(item.path);
      }
    }
  }
  return paths;
}

// ---------- calls ----------

export const createCall = (conversationId, callerId, video) =>
  one('INSERT INTO calls (id, conversation_id, caller_id, video, started_at) VALUES ($1, $2, $3, $4, $5) RETURNING *', [
    newId(),
    conversationId,
    callerId,
    !!video,
    now(),
  ]);

export const getCall = (id) => (isUuid(id) ? one('SELECT * FROM calls WHERE id = $1', [id]) : null);

export function setCallStatus(id, status) {
  if (status === 'active')
    return one("UPDATE calls SET status = 'active', answered_at = $2 WHERE id = $1 RETURNING *", [id, now()]);
  return one('UPDATE calls SET status = $2, ended_at = $3 WHERE id = $1 RETURNING *', [id, status, now()]);
}

/**
 * At startup: calls live only in memory, so any call still 'ringing' or 'active' was cut by the
 * restart. Close them so they show up in the call history.
 */
export const closeInterruptedCalls = () =>
  query(
    `UPDATE calls SET status = CASE WHEN status = 'active' THEN 'completed' ELSE 'missed' END,
       ended_at = COALESCE(ended_at, $1)
     WHERE status IN ('ringing', 'active')`,
    [now()],
  );

export async function listCalls(meId) {
  const rows = await query(
    `SELECT c.* FROM calls c JOIN members m ON m.conversation_id = c.conversation_id AND m.user_id = $1
     WHERE c.status NOT IN ('ringing', 'active')
       AND NOT EXISTS (SELECT 1 FROM call_log_hidden h WHERE h.call_id = c.id AND h.user_id = $1)
     ORDER BY c.started_at DESC LIMIT 100`,
    [meId],
  );
  const convs = new Map((await loadConversations(meId)).map((c) => [c.id, c]));
  return rows.map((c) => {
    const conv = convs.get(c.conversation_id);
    const outgoing = c.caller_id === meId;
    return {
      id: c.id,
      conversationId: c.conversation_id,
      title: conv?.name ?? 'Call',
      conversationType: conv?.type,
      peer: conv?.members.find((m) => m.id !== meId) ?? null,
      memberCount: conv?.members.length ?? 0,
      video: c.video,
      direction: outgoing ? 'outgoing' : 'incoming',
      missed: !outgoing && (c.status === 'missed' || c.status === 'declined'),
      status: c.status,
      startedAt: c.started_at,
      durationSec: c.answered_at && c.ended_at ? Math.round((c.ended_at - c.answered_at) / 1000) : 0,
    };
  });
}

/**
 * Removes calls from one person's history. The calls themselves stay: the other side of a shared
 * conversation keeps its own history.
 */
export async function hideCalls(userId, ids) {
  const list = (Array.isArray(ids) ? ids : []).filter(isUuid);
  if (!list.length) return 0;
  const rows = await query(
    `INSERT INTO call_log_hidden (user_id, call_id, hidden_at)
     SELECT $1, c.id, $2 FROM calls c
       JOIN members m ON m.conversation_id = c.conversation_id AND m.user_id = $1
      WHERE c.id = ANY($3::uuid[])
     ON CONFLICT DO NOTHING
     RETURNING call_id`,
    [userId, now(), list],
  );
  return rows.length;
}

export const setAvatarPath = (id, avatarPath) =>
  one('UPDATE users SET avatar_path = $2 WHERE id = $1 RETURNING *', [id, avatarPath]);

// ---------- groups ----------

export const ROLE_RANK = { member: 0, admin: 1, owner: 2 };

export const getRole = async (conversationId, userId) =>
  (await one('SELECT role FROM members WHERE conversation_id = $1 AND user_id = $2', [conversationId, userId]))?.role ?? null;

// ---------- invite links ----------

const INVITE_RE = /^[A-Za-z0-9_-]{8,40}$/;
export const newInviteCode = () => crypto.randomBytes(12).toString('base64url');

/** Sets (or, with null, revokes) the conversation's invite code. */
export const setInviteCode = (conversationId, code) =>
  query('UPDATE conversations SET invite_code = $2 WHERE id = $1', [conversationId, code]);

/** The group or channel an invite code points at, or null when it never existed or was revoked. */
export const getConversationByInvite = (code) =>
  typeof code === 'string' && INVITE_RE.test(code)
    ? one("SELECT * FROM conversations WHERE invite_code = $1 AND type IN ('group', 'channel')", [code])
    : null;

export const memberCount = async (conversationId) =>
  Number((await one('SELECT COUNT(*) AS n FROM members WHERE conversation_id = $1', [conversationId]))?.n ?? 0);

export const getConversationRow = (id) => (isUuid(id) ? one('SELECT * FROM conversations WHERE id = $1', [id]) : null);

export const updateGroupInfo = (id, { name, description }) =>
  one('UPDATE conversations SET name = COALESCE($2, name), description = COALESCE($3, description) WHERE id = $1 RETURNING *', [
    id,
    name ?? null,
    description ?? null,
  ]);

export const setGroupAvatar = (id, avatarPath) =>
  one('UPDATE conversations SET avatar_path = $2 WHERE id = $1 RETURNING *', [id, avatarPath]);

/** Adds users that exist and aren't members yet; returns the added user rows. */
export async function addMembers(conversationId, userIds) {
  const ids = [...new Set(userIds)].filter(isUuid);
  if (!ids.length) return [];
  // One statement: insert every new member, and return their user rows.
  return query(
    `WITH added AS (
       INSERT INTO members (conversation_id, user_id, joined_at, last_read_at, role)
       SELECT $2, u.id, $3, $3, 'member' FROM users u
       WHERE u.id = ANY($1::uuid[])
         AND NOT EXISTS (SELECT 1 FROM members m WHERE m.conversation_id = $2 AND m.user_id = u.id)
       ON CONFLICT DO NOTHING
       RETURNING user_id
     )
     SELECT ${USER_COLUMNS('u')} FROM users u JOIN added a ON a.user_id = u.id`,
    [ids, conversationId, now()],
  );
}

export async function removeMember(conversationId, userId) {
  await query('DELETE FROM members WHERE conversation_id = $1 AND user_id = $2', [conversationId, userId]);
  // Their read times only served "seen by" for this chat.
  await query('DELETE FROM read_marks WHERE conversation_id = $1 AND user_id = $2', [conversationId, userId]);
}

export const setRole = (conversationId, userId, role) =>
  query('UPDATE members SET role = $3 WHERE conversation_id = $1 AND user_id = $2', [conversationId, userId, role]);

/**
 * After the owner leaves: the earliest admin (else earliest member) becomes owner.
 * Deletes the conversation when nobody is left, and its files through `removeFile`. Returns the new owner's user row, if any.
 */
export async function ensureOwner(conversationId, removeFile) {
  const owner = await one("SELECT 1 FROM members WHERE conversation_id = $1 AND role = 'owner'", [conversationId]);
  if (owner) return null;
  const next = await one(
    `SELECT user_id FROM members WHERE conversation_id = $1
     ORDER BY (role = 'admin') DESC, joined_at, user_id LIMIT 1`,
    [conversationId],
  );
  if (!next) {
    for (const file of await deleteConversation(conversationId)) await removeFile(file);
    return null;
  }
  await setRole(conversationId, next.user_id, 'owner');
  return getUserRow(next.user_id);
}

// ---------- meeting rooms ----------

const ROOM_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
const roomCode = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join('');

export function publicRoom(row) {
  if (!row) return null;
  return {
    id: row.id,
    code: row.code,
    ownerId: row.owner_id,
    title: row.title,
    createdAt: Number(row.created_at),
    expiresAt: row.expires_at == null ? null : Number(row.expires_at),
    closedAt: row.closed_at == null ? null : Number(row.closed_at),
  };
}

/** How a meeting guest appears to the others in the call. */
export const guestUser = (id, name) => ({
  id,
  username: '',
  displayName: name,
  bio: '',
  title: '',
  avatarColor: '#94A3B8',
  avatarUrl: null,
  online: true,
  lastSeen: null,
  guest: true,
});

/** Open = not closed by its owner and not past its expiry. */
export const roomIsOpen = (room) => !!room && !room.closedAt && (room.expiresAt == null || room.expiresAt > now());

export async function createRoom(ownerId, { title, expiresAt }) {
  return publicRoom(
    await one(
      `INSERT INTO rooms (id, code, owner_id, title, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [newId(), roomCode(), ownerId, title, now(), expiresAt],
    ),
  );
}

export const getRoomByCode = async (code) => publicRoom(await one('SELECT * FROM rooms WHERE code = $1', [String(code)]));
export const getRoom = async (id) => (isUuid(id) ? publicRoom(await one('SELECT * FROM rooms WHERE id = $1', [id])) : null);

export async function listOpenRooms(ownerId) {
  const rows = await query(
    `SELECT * FROM rooms WHERE owner_id = $1 AND closed_at IS NULL AND (expires_at IS NULL OR expires_at > $2) ORDER BY created_at DESC`,
    [ownerId, now()],
  );
  return rows.map(publicRoom);
}

export async function closeRoom(id, ownerId) {
  if (!isUuid(id)) return null;
  return publicRoom(await one('UPDATE rooms SET closed_at = $3 WHERE id = $1 AND owner_id = $2 AND closed_at IS NULL RETURNING *', [id, ownerId, now()]));
}

// ---------- end-to-end encrypted ("secret") chats ----------

/** A Curve25519 public key, base64 (32 bytes). */
const isPublicKey = (k) => typeof k === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(k);

export async function registerDevice(userId, publicKey) {
  if (!isPublicKey(publicKey)) throw new Error('Invalid device key');
  const row = await one('INSERT INTO device_keys (id, user_id, public_key, created_at) VALUES ($1, $2, $3, $4) RETURNING id', [newId(), userId, publicKey, now()]);
  return row.id;
}

const ownsDevice = async (userId, deviceId) =>
  isUuid(deviceId) && !!(await one('SELECT 1 FROM device_keys WHERE id = $1 AND user_id = $2', [deviceId, userId]));

// Secret chats v2: each device's bundle, which others use to start a session with it. The server looks at
// the keys' form and number only; whose they are and whether the signatures hold, the devices check.

const MAX_BUNDLE_DEVICES = 20; // per person, signed in
const MAX_ONE_TIME_PREKEYS = 200; // waiting, per device
const keyError = (status, message) => Object.assign(new Error(message), { status });
/**
 * A v2 device others encrypt to: it has an identity, and the session it is used with is still signed in.
 * So signing a device out (there, from another one, or with a new password) takes it out of secret chats.
 */
const IN_USE = `d.identity_key IS NOT NULL AND EXISTS (
  SELECT 1 FROM sessions s WHERE s.token_hash = d.session_hash AND s.expires_at > extract(epoch FROM now()))`;
/** An Ed25519 signature, base64 (64 bytes). */
const isSignature = (s) => typeof s === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(s);
const isKeyId = (n) => Number.isInteger(n) && n >= 0 && n <= 0x7fffffff;

function checkOneTimePrekeys(list) {
  if (!Array.isArray(list) || list.length > MAX_ONE_TIME_PREKEYS || !list.every((k) => isKeyId(k?.id) && isPublicKey(k.publicKey)) || new Set(list.map((k) => k.id)).size !== list.length)
    throw keyError(400, 'Invalid one-time keys');
  return list;
}

/** My device's row, held until the transaction ends, so its keys are changed by one request at a time. */
async function lockOwnDevice(client, userId, deviceId) {
  const device = isUuid(deviceId) && (await client.query('SELECT * FROM device_keys WHERE id = $1 AND user_id = $2 FOR UPDATE', [deviceId, userId])).rows[0];
  if (!device) throw keyError(404, 'Device not found');
  return device;
}

async function insertOneTimePrekeys(client, deviceId, list) {
  // A key sent twice (the answer to the first try got lost) stays as it is.
  await client.query(
    `INSERT INTO device_prekeys (device_id, kind, key_id, public_key, created_at)
     SELECT $1, 'once', k.id, k.key, $4 FROM unnest($2::int[], $3::text[]) AS k(id, key)
     ON CONFLICT DO NOTHING`,
    [deviceId, list.map((k) => k.id), list.map((k) => k.publicKey), now()],
  );
  const { rows } = await client.query("SELECT count(*) AS n FROM device_prekeys WHERE device_id = $1 AND kind = 'once'", [deviceId]);
  if (rows[0].n > MAX_ONE_TIME_PREKEYS) throw keyError(409, 'This device has enough one-time keys');
  return rows[0].n;
}

/** Sets a device's identity (once) and its signed prekey (again each time it is rotated). */
export async function saveDeviceBundle(userId, deviceId, bundle, sessionHash) {
  const identity = bundle?.identity;
  const signed = bundle?.signedPrekey;
  if (!isPublicKey(identity?.sign) || !isPublicKey(identity.agree) || !isSignature(identity.agreeSignature)) throw keyError(400, 'Invalid device identity');
  if (!isKeyId(signed?.id) || !isPublicKey(signed.publicKey) || !isSignature(signed.signature)) throw keyError(400, 'Invalid signed key');
  const once = checkOneTimePrekeys(bundle.oneTimePrekeys ?? []);
  return tx(async (client) => {
    // The person's row first: two devices registering together are counted one after the other.
    await client.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
    const device = await lockOwnDevice(client, userId, deviceId);
    const { rows } = await client.query(`SELECT count(*) AS n FROM device_keys d WHERE user_id = $1 AND id <> $2 AND ${IN_USE}`, [userId, deviceId]);
    if (rows[0].n >= MAX_BUNDLE_DEVICES) throw keyError(409, 'Too many devices: remove one first');
    if (!device.identity_key) {
      await client.query('UPDATE device_keys SET identity_key = $2, agree_key = $3, agree_signature = $4 WHERE id = $1', [deviceId, identity.sign, identity.agree, identity.agreeSignature]);
    } else if (device.identity_key !== identity.sign || device.agree_key !== identity.agree || device.agree_signature !== identity.agreeSignature) {
      // What people compared must not change under them: a new identity is a new device.
      throw keyError(409, 'This device already has another identity');
    }
    await client.query('UPDATE device_keys SET session_hash = $2 WHERE id = $1', [deviceId, sessionHash]);
    await client.query("DELETE FROM device_prekeys WHERE device_id = $1 AND kind = 'signed'", [deviceId]);
    await client.query("INSERT INTO device_prekeys (device_id, kind, key_id, public_key, signature, created_at) VALUES ($1, 'signed', $2, $3, $4, $5)", [
      deviceId,
      signed.id,
      signed.publicKey,
      signed.signature,
      now(),
    ]);
    return { oneTimePrekeys: await insertOneTimePrekeys(client, deviceId, once) };
  });
}

export async function addOneTimePrekeys(userId, deviceId, list) {
  checkOneTimePrekeys(list);
  return tx(async (client) => {
    if (!(await lockOwnDevice(client, userId, deviceId)).identity_key) throw keyError(409, 'This device has no identity yet');
    return { oneTimePrekeys: await insertOneTimePrekeys(client, deviceId, list) };
  });
}

/** This device is used with this session from now on. Says whether others see a change. */
export async function useDeviceWith(userId, deviceId, sessionHash) {
  if (!isUuid(deviceId)) throw keyError(404, 'Device not found');
  const row = await one('SELECT session_hash FROM device_keys WHERE id = $1 AND user_id = $2 AND identity_key IS NOT NULL', [deviceId, userId]);
  if (!row) throw keyError(404, 'Device not found');
  if (row.session_hash === sessionHash) return false;
  await query('UPDATE device_keys SET session_hash = $2 WHERE id = $1', [deviceId, sessionHash]);
  return true;
}

/** What my device needs to know to keep its keys fresh: how many are left, and how old the signed one is. */
export async function prekeyState(userId, deviceId) {
  if (!(await ownsDevice(userId, deviceId))) throw keyError(404, 'Device not found');
  const row = await one(
    `SELECT (SELECT count(*) FROM device_prekeys WHERE device_id = $1 AND kind = 'once') AS left,
            s.key_id, s.created_at
     FROM (SELECT 1) AS x LEFT JOIN device_prekeys s ON s.device_id = $1 AND s.kind = 'signed'`,
    [deviceId],
  );
  return { oneTimePrekeys: row.left, signedPrekey: row.key_id === null ? null : { id: row.key_id, createdAt: row.created_at } };
}

const publicIdentity = (d) => ({ sign: d.identity_key, agree: d.agree_key, agreeSignature: d.agree_signature });

export async function listBundleDevices(userId) {
  const rows = await query(`SELECT * FROM device_keys d WHERE user_id = $1 AND ${IN_USE} ORDER BY created_at`, [userId]);
  return rows.map((d) => ({ id: d.id, identity: publicIdentity(d), createdAt: d.created_at }));
}

export const getBundleDevice = async (deviceId) =>
  isUuid(deviceId) ? one(`SELECT * FROM device_keys d WHERE id = $1 AND ${IN_USE}`, [deviceId]) : null;

/** A device's bundle with one of its one-time keys, which is gone from here on: no two people get the same. */
export async function takeBundle(deviceId) {
  return tx(async (client) => {
    const device = (await client.query('SELECT * FROM device_keys WHERE id = $1 AND identity_key IS NOT NULL', [deviceId])).rows[0];
    const signed = (await client.query("SELECT * FROM device_prekeys WHERE device_id = $1 AND kind = 'signed'", [deviceId])).rows[0];
    if (!device || !signed) return null;
    const once = (
      await client.query(
        `DELETE FROM device_prekeys WHERE device_id = $1 AND kind = 'once' AND key_id = (
           SELECT key_id FROM device_prekeys WHERE device_id = $1 AND kind = 'once' ORDER BY key_id LIMIT 1 FOR UPDATE SKIP LOCKED
         ) RETURNING key_id, public_key`,
        [deviceId],
      )
    ).rows[0];
    return {
      deviceId,
      userId: device.user_id,
      identity: publicIdentity(device),
      signedPrekey: { id: signed.key_id, publicKey: signed.public_key, signature: signed.signature },
      ...(once ? { oneTimePrekey: { id: once.key_id, publicKey: once.public_key } } : {}),
    };
  });
}

/** Takes my device out of v2. Its v1 key stays while a secret chat is bound to it, or that chat couldn't be read. */
export async function removeDevice(userId, deviceId) {
  await tx(async (client) => {
    await lockOwnDevice(client, userId, deviceId);
    const { rowCount } = await client.query(
      'DELETE FROM device_keys d WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.secret_initiator_device = d.id OR c.secret_recipient_device = d.id)',
      [deviceId],
    );
    if (rowCount) return;
    await client.query('DELETE FROM device_prekeys WHERE device_id = $1', [deviceId]);
    await client.query('UPDATE device_keys SET identity_key = NULL, agree_key = NULL, agree_signature = NULL WHERE id = $1', [deviceId]);
  });
}

/** The devices a v2 secret chat is on: every one its two people are signed in on. */
export const secretDevices = (conversationId) =>
  query(`SELECT d.id, d.user_id FROM device_keys d JOIN members m ON m.user_id = d.user_id WHERE m.conversation_id = $1 AND ${IN_USE}`, [conversationId]);

/** Which of my sessions are on a device that reads my v2 secret chats. */
export const secretSessions = async (userId) =>
  new Set((await query(`SELECT session_hash FROM device_keys d WHERE user_id = $1 AND ${IN_USE}`, [userId])).map((r) => r.session_hash));

/** Me, and everyone I share a v2 secret chat with: who must know that my devices changed. */
export const secretContacts = async (userId) =>
  (
    await query(
      `SELECT DISTINCT o.user_id FROM members m JOIN conversations c ON c.id = m.conversation_id AND c.secret AND c.secret_version = 2
       JOIN members o ON o.conversation_id = c.id WHERE m.user_id = $1`,
      [userId],
    )
  ).map((r) => r.user_id);

/**
 * v1: always a new conversation, as several with the same person can exist (one per device pair).
 * v2: one per two people, on all their devices.
 */
export async function createSecretConversation(meId, otherId, deviceId, version = 1) {
  if (!isUuid(otherId) || otherId === meId || !(await getUserRow(otherId))) throw new Error('Pick someone to chat with');
  if (!(await ownsDevice(meId, deviceId))) throw new Error('Invalid device key');
  if (version === 2 && (!(await listBundleDevices(otherId)).length || !(await listBundleDevices(meId)).some((d) => d.id === deviceId)))
    throw keyError(409, 'This person has no device for the new secret chats yet');
  // One secret chat per pair of people on this device: starting it again opens the existing one
  // (mine from this device, or theirs that I accepted here) instead of piling up copies.
  const existing = await one(
    `SELECT c.id FROM conversations c
     JOIN members a ON a.conversation_id = c.id AND a.user_id = $1
     JOIN members b ON b.conversation_id = c.id AND b.user_id = $2
     WHERE c.secret AND c.type = 'direct' AND c.secret_version = $4
       AND ($4 = 2 OR (c.created_by = $1 AND c.secret_initiator_device = $3) OR (c.created_by = $2 AND c.secret_recipient_device = $3))
     ORDER BY c.created_at DESC LIMIT 1`,
    [meId, otherId, deviceId, version],
  );
  if (existing) return existing.id;
  const id = newId();
  const t = now();
  await tx(async (client) => {
    await client.query(
      `INSERT INTO conversations (id, type, name, description, created_by, created_at, secret, secret_initiator_device, secret_version)
       VALUES ($1, 'direct', NULL, '', $2, $3, TRUE, $4, $5)`,
      [id, meId, t, deviceId, version],
    );
    for (const uid of [meId, otherId]) {
      await client.query("INSERT INTO members (conversation_id, user_id, joined_at, last_read_at, role) VALUES ($1, $2, $3, $3, 'member')", [id, uid, t]);
    }
  });
  return id;
}

export const getSecretState = async (conversationId) =>
  isUuid(conversationId)
    ? one('SELECT secret, secret_version, created_by, secret_initiator_device, secret_recipient_device FROM conversations WHERE id = $1', [conversationId])
    : null;

/** The other person picks the device this secret chat lives on. Only once. */
export async function acceptSecret(conversationId, meId, deviceId) {
  const state = await getSecretState(conversationId);
  if (!state?.secret || state.created_by === meId) throw new Error('Not a secret chat request');
  // Only apps from before v2 ask to accept one.
  if (state.secret_version === 2) throw new Error('Update Flock to open this secret chat');
  if (state.secret_recipient_device) throw new Error('This secret chat was accepted on another device');
  if (!(await ownsDevice(meId, deviceId))) throw new Error('Invalid device key');
  await query('UPDATE conversations SET secret_recipient_device = $2 WHERE id = $1 AND secret_recipient_device IS NULL', [conversationId, deviceId]);
}
