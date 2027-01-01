// Messages written now and sent later (Flock Issues), like Telegram's: kept here, so they go out with every
// device of the sender closed. Only texts, and never a secret chat's: the server must not see those.
import { log } from './logger.js';
import { isUuid, newId, now, one, query, tx } from './db.js';
import * as repo from './repo.js';

/** How many one person may have waiting in one chat, and how far ahead. */
export const MAX_SCHEDULED = 100;
export const MAX_AHEAD_MS = 366 * 86_400_000;
const CHECK_MS = 5_000;

const view = (row) => ({
  id: row.id,
  conversationId: row.conversation_id,
  body: row.body,
  sendAt: Number(row.send_at),
  createdAt: Number(row.created_at),
  failed: !!row.failed,
});

export const listScheduled = async (userId, conversationId) =>
  (await query('SELECT * FROM scheduled_messages WHERE user_id = $1 AND conversation_id = $2 ORDER BY send_at, created_at', [userId, conversationId])).map(view);

/** A time that can be scheduled for, or null. Up to a minute late is "now": phones' clocks differ. */
export function cleanSendAt(value) {
  const at = Number(value);
  return Number.isSafeInteger(at) && at > now() - 60_000 && at < now() + MAX_AHEAD_MS ? at : null;
}

export async function addScheduled(userId, conversationId, { body, replyToId, replyQuote, sendAt }) {
  const row = await one('SELECT COUNT(*) AS n FROM scheduled_messages WHERE user_id = $1 AND conversation_id = $2', [userId, conversationId]);
  if (Number(row.n) >= MAX_SCHEDULED) return null;
  return view(
    await one(
      `INSERT INTO scheduled_messages (id, user_id, conversation_id, body, reply_to_id, reply_quote, send_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [newId(), userId, conversationId, body, isUuid(replyToId) ? replyToId : null, replyQuote ?? null, sendAt, now()],
    ),
  );
}

/** Moves one of mine to another time. */
export const moveScheduled = async (userId, id, sendAt) => {
  const row = await one('UPDATE scheduled_messages SET send_at = $3, failed = FALSE WHERE id = $1 AND user_id = $2 RETURNING *', [id, userId, sendAt]);
  return row && view(row);
};

export const removeScheduled = async (userId, id) => {
  const row = await one('DELETE FROM scheduled_messages WHERE id = $1 AND user_id = $2 RETURNING *', [id, userId]);
  return row && view(row);
};

/** What was allowed when it was written may not be any more: left, blocked, no longer an admin of the channel. */
async function mayPost(row) {
  if (!(await repo.isMember(row.conversation_id, row.user_id))) return false;
  const conversation = await repo.getConversationRow(row.conversation_id);
  if (!conversation || conversation.secret) return false;
  if (conversation.type === 'channel') {
    const role = await repo.getRole(row.conversation_id, row.user_id);
    if (!role || repo.ROLE_RANK[role] < repo.ROLE_RANK.admin) return false;
  }
  return !(await repo.directBlocked(row.conversation_id, row.user_id));
}

/**
 * Sends one that is due (or the one with this id, now). The row stays locked until its message is in, so a
 * second server process, or a tap on "Send now" at the same moment, can't send it again. Returns whether there was one.
 */
export async function sendScheduled(realtime, { id = null, userId = null } = {}) {
  const sent = await tx(async (client) => {
    const { rows } = await client.query(
      id
        ? 'SELECT * FROM scheduled_messages WHERE id = $1 AND user_id = $2 FOR UPDATE SKIP LOCKED'
        : 'SELECT * FROM scheduled_messages WHERE send_at <= $1 AND NOT failed ORDER BY send_at LIMIT 1 FOR UPDATE SKIP LOCKED',
      id ? [id, userId] : [now()],
    );
    const row = rows[0];
    if (!row) return null;
    if (!(await mayPost(row))) {
      await client.query('UPDATE scheduled_messages SET failed = TRUE WHERE id = $1', [row.id]);
      return { row, message: null };
    }
    const message = await repo.addMessage(row.conversation_id, row.user_id, { body: row.body, replyToId: row.reply_to_id, replyQuote: row.reply_quote, seen: false });
    await client.query('DELETE FROM scheduled_messages WHERE id = $1', [row.id]);
    return { row, message };
  });
  if (!sent) return null;
  if (sent.message) await realtime.notifyMessage(sent.message);
  realtime.notifyScheduled(sent.row.user_id, sent.row.conversation_id);
  return sent;
}

/** Looks every few seconds for what is due. Returns what stops it. */
export function startScheduler(realtime) {
  let busy = false;
  const look = async () => {
    if (busy) return;
    busy = true;
    try {
      while (await sendScheduled(realtime));
    } catch (error) {
      log.error('scheduled messages failed', { error });
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(look, CHECK_MS);
  timer.unref();
  void look();
  return () => clearInterval(timer);
}
