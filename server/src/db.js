import pg from 'pg';
import crypto from 'node:crypto';
import { log } from './logger.js';

// BIGINT (epoch ms timestamps, counts) -> JS number
pg.types.setTypeParser(20, (v) => Number(v));

const poolSize = Number.parseInt(process.env.PG_POOL_SIZE || '', 10);
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number.isFinite(poolSize) ? Math.min(100, Math.max(1, poolSize)) : 10,
});
// A resting connection the database closes (a restart, a network cut) reports it here. Without a
// listener Node treats it as an uncaught error and stops the server; the pool just opens a new one.
pool.on('error', (error) => log.error('database connection lost', { error }));

// The health check has one connection of its own, with real limits on both connecting and answering:
// a database that hangs can't take the app's connections away through its health checks.
const pingPool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 1000,
  query_timeout: 1000,
  idleTimeoutMillis: 60_000,
});
pingPool.on('error', () => {});

/** Whether the database answers a trivial query in time. */
export const databaseAnswers = () => pingPool.query('SELECT 1').then(() => true, () => false);

export const query = async (text, params) => (await pool.query(text, params)).rows;
export const one = async (text, params) => (await pool.query(text, params)).rows[0];

// Schema is applied once per migration and recorded in schema_migrations, so DDL and backfills do
// not run again on every boot. A schema change is a new entry at the end of MIGRATIONS: an edit to
// one that already ran never reaches existing servers.
const BASE_SCHEMA = `
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY,
      username TEXT NOT NULL,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      bio TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      avatar_color TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      last_seen BIGINT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower ON users (lower(username));

    CREATE TABLE IF NOT EXISTS conversations (
      id UUID PRIMARY KEY,
      type TEXT NOT NULL CHECK (type IN ('direct', 'group')),
      name TEXT,
      created_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS members (
      conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      joined_at BIGINT NOT NULL,
      last_read_at BIGINT NOT NULL DEFAULT 0,
      pinned BOOLEAN NOT NULL DEFAULT FALSE,
      muted BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (conversation_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS members_user ON members (user_id);

    CREATE TABLE IF NOT EXISTS messages (
      id UUID PRIMARY KEY,
      conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      sender_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'text',
      body TEXT NOT NULL,
      reply_to_id UUID REFERENCES messages(id) ON DELETE SET NULL,
      created_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS messages_conv_time ON messages (conversation_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS calls (
      id UUID PRIMARY KEY,
      conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      caller_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      video BOOLEAN NOT NULL DEFAULT TRUE,
      status TEXT NOT NULL DEFAULT 'ringing',
      started_at BIGINT NOT NULL,
      answered_at BIGINT,
      ended_at BIGINT
    );
    CREATE INDEX IF NOT EXISTS calls_conv ON calls (conversation_id, started_at DESC);
    -- Calls a person deleted from their own history (a shared call stays in the other side's list).
    CREATE TABLE IF NOT EXISTS call_log_hidden (
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      call_id UUID NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
      hidden_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, call_id)
    );

    -- Meeting rooms: a link anyone can open, even without an account, until it expires or its owner closes it.
    CREATE TABLE IF NOT EXISTS rooms (
      id UUID PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT '',
      created_at BIGINT NOT NULL,
      expires_at BIGINT,
      closed_at BIGINT
    );
    CREATE INDEX IF NOT EXISTS rooms_owner ON rooms (owner_id, created_at DESC);

    -- The server's admin account(s), created by the installer (create-admin.js).
    ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE;
    -- Accounts the admin made with "change password after first sign-in": nothing else works until they do.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
    -- Tokens issued before this time (unix seconds) are refused: a password change signs other devices out.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS sessions_valid_after BIGINT NOT NULL DEFAULT 0;
    -- Tokens signed out before they expired (a hash of the token, never the token itself).
    CREATE TABLE IF NOT EXISTS ended_sessions (
      token_hash TEXT PRIMARY KEY,
      expires_at BIGINT NOT NULL
    );
    -- Server-wide settings changed by the admin in the app (see settings.js).
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL
    );

    -- End-to-end encrypted ("secret") direct chats. Each device makes its own key pair and only the
    -- public half is stored here. A secret chat is bound to one device on each side.
    CREATE TABLE IF NOT EXISTS device_keys (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      public_key TEXT NOT NULL,
      created_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS device_keys_user ON device_keys (user_id);
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS secret BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS secret_initiator_device UUID REFERENCES device_keys(id) ON DELETE SET NULL;
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS secret_recipient_device UUID REFERENCES device_keys(id) ON DELETE SET NULL;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_path TEXT;
    -- The accent colour picked in Settings lives on the account, so every device of the user shows the
    -- same one instead of each browser keeping its own copy.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS accent TEXT;

    -- Groups: profile and roles (owner = "mother admin", admin, member)
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS avatar_path TEXT;
    ALTER TABLE members ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'member';
    -- Delete chat "for me": messages up to this time are gone for this member only (0: none).
    ALTER TABLE members ADD COLUMN IF NOT EXISTS cleared_at BIGINT NOT NULL DEFAULT 0;

    -- Original, temporary chat attachments. The message remains after the bytes expire.
    ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachment_name TEXT;
    ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachment_mime TEXT;
    ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachment_size BIGINT;
    ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachment_path TEXT;
    ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachment_expires_at BIGINT;
    -- Multi-image messages: full ordered list of { name, mimeType, size, path, expiresAt } when >1 item.
    ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachment_items JSONB;
    CREATE INDEX IF NOT EXISTS messages_attachment_expiry
      ON messages (attachment_expires_at) WHERE attachment_path IS NOT NULL;
    -- Saved Messages: a personal conversation with a single member (lazily created, one per user).
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS saved BOOLEAN NOT NULL DEFAULT FALSE;
    CREATE UNIQUE INDEX IF NOT EXISTS conversations_saved_owner ON conversations (created_by) WHERE saved;
    -- Display name of the original sender, set on messages copied into Saved Messages or forwarded.
    ALTER TABLE messages ADD COLUMN IF NOT EXISTS forwarded_from TEXT;
    -- Channels (Telegram-style broadcast): like groups, but only admins and the owner post.
    DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'conversations_type_check' AND pg_get_constraintdef(oid) LIKE '%channel%'
      ) THEN
        ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_type_check;
        ALTER TABLE conversations ADD CONSTRAINT conversations_type_check CHECK (type IN ('direct', 'group', 'channel'));
      END IF;
    END $$;
    -- Invite links: one revocable code per group/channel (NULL = no active link).
    ALTER TABLE conversations ADD COLUMN IF NOT EXISTS invite_code TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS conversations_invite_code ON conversations (invite_code) WHERE invite_code IS NOT NULL;
    -- Editing: when the sender last changed the text (NULL = never edited).
    ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited_at BIGINT;
    -- Pinning: when the message was pinned in its conversation (NULL = not pinned).
    ALTER TABLE messages ADD COLUMN IF NOT EXISTS pinned_at BIGINT;
    -- Quoting: the part of the replied-to message the reply quotes (NULL = the whole message).
    ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_quote TEXT;
    CREATE INDEX IF NOT EXISTS messages_pinned
      ON messages (conversation_id, pinned_at DESC) WHERE pinned_at IS NOT NULL;
    -- Emoji reactions (plaintext metadata, so they work in end-to-end encrypted chats too).
    CREATE TABLE IF NOT EXISTS message_reactions (
      message_id UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (message_id, user_id, emoji)
    );
    -- Voice messages: loudness bars for the timeline, one base-32 digit (0-v = 0-31) per bar.
    ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachment_waveform TEXT;
    -- Voice messages: length in milliseconds (browser recordings don't carry it in the file).
    ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachment_duration_ms INTEGER;
    -- Every time someone reads a conversation: tells when each member saw a given message.
    CREATE TABLE IF NOT EXISTS read_marks (
      conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      read_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS read_marks_conv_user ON read_marks (conversation_id, user_id, read_at);
    -- Order of a member's pinned chats: smaller first; a new pin goes on top. NULL when not pinned
    -- (and for pins made before ordering existed, which then sort by last activity after the ranked ones).
    ALTER TABLE members ADD COLUMN IF NOT EXISTS pin_rank BIGINT;
    -- Blocks: the blocker no longer gets messages, files or calls from the blocked user in their
    -- one-to-one chat (and can't send any there either until they unblock). Groups are unaffected.
    CREATE TABLE IF NOT EXISTS user_blocks (
      blocker_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      blocked_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (blocker_id, blocked_id)
    );
    CREATE INDEX IF NOT EXISTS user_blocks_blocked ON user_blocks (blocked_id);
    -- Per-user markers shared by all of a user's devices (e.g. the newest missed call they looked at).
    CREATE TABLE IF NOT EXISTS user_marks (
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      value BIGINT NOT NULL,
      PRIMARY KEY (user_id, key)
    );
`;

// One-time cleanups of data older servers left behind.
const BACKFILLS = `
  -- Read times of people no longer in the chat (left or removed before this was cleaned up on removal).
  DELETE FROM read_marks r
   WHERE NOT EXISTS (SELECT 1 FROM members m WHERE m.conversation_id = r.conversation_id AND m.user_id = r.user_id);
  -- Channels don't announce membership changes (joins, adds, removals, admins); drop the notices
  -- older servers wrote.
  DELETE FROM messages m USING conversations c
  WHERE m.conversation_id = c.id AND c.type = 'channel' AND m.kind = 'system'
    AND m.body ~ '^[{]"e":"(joined-link|added|removed|left|promoted|demoted|transferred|owner)"';
  -- Existing groups: the creator (or, if they left, the earliest member) becomes the owner.
  UPDATE members m SET role = 'owner'
  FROM (
    SELECT DISTINCT ON (c.id) c.id AS conversation_id, mm.user_id
    FROM conversations c JOIN members mm ON mm.conversation_id = c.id
    WHERE c.type IN ('group', 'channel') AND NOT EXISTS (SELECT 1 FROM members o WHERE o.conversation_id = c.id AND o.role = 'owner')
    ORDER BY c.id, (mm.user_id = c.created_by) DESC, mm.joined_at
  ) pick
  WHERE m.conversation_id = pick.conversation_id AND m.user_id = pick.user_id;
`;

// Trigram indexes for the ILIKE '%text%' searches (messages, people, group names). Skipped when the
// database user cannot install the extension; search still works, just slower on large tables.
// Returns false then, so the next start tries again (the extension may be installed by that time).
async function searchIndexes(client) {
  try {
    await client.query('SAVEPOINT trgm');
    await client.query('CREATE EXTENSION IF NOT EXISTS pg_trgm');
    await client.query('RELEASE SAVEPOINT trgm');
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT trgm');
    log.warn('pg_trgm not available; search indexes skipped', { error });
    return false;
  }
  await client.query(`
    CREATE INDEX IF NOT EXISTS messages_body_trgm ON messages USING gin (body gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS messages_attachment_name_trgm ON messages USING gin (attachment_name gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS users_username_trgm ON users USING gin (username gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS users_display_name_trgm ON users USING gin (display_name gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS conversations_name_trgm ON conversations USING gin (name gin_trgm_ops);
  `);
  return true;
}

// Where each account is signed in (Settings, Devices). A row appears when its token is first used;
// expires_at is the token's own, in unix seconds, the other times are milliseconds.
const SESSIONS = `
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_agent TEXT NOT NULL DEFAULT '',
    ip TEXT,
    created_at BIGINT NOT NULL,
    last_seen_at BIGINT NOT NULL,
    expires_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
`;

// A reply keeps pointing at a message that was deleted, so it can say so. (The reference emptied itself
// on deletion, and the reply looked like an ordinary message.)
const REPLIES_OUTLIVE = 'ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_reply_to_id_fkey';

// Unsent text, shared by all of a user's devices. Secret chats' texts never come here.
const DRAFTS = `
  CREATE TABLE IF NOT EXISTS drafts (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    started_at BIGINT NOT NULL,
    PRIMARY KEY (user_id, conversation_id)
  );
  CREATE INDEX IF NOT EXISTS drafts_conversation ON drafts (conversation_id);
`;

// Messages to be sent later. Secret chats' texts never come here either.
const SCHEDULED = `
  CREATE TABLE IF NOT EXISTS scheduled_messages (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    reply_to_id UUID,
    reply_quote TEXT,
    send_at BIGINT NOT NULL,
    created_at BIGINT NOT NULL,
    failed BOOLEAN NOT NULL DEFAULT FALSE
  );
  CREATE INDEX IF NOT EXISTS scheduled_messages_due ON scheduled_messages (send_at) WHERE NOT failed;
  CREATE INDEX IF NOT EXISTS scheduled_messages_mine ON scheduled_messages (user_id, conversation_id);
  CREATE INDEX IF NOT EXISTS scheduled_messages_conversation ON scheduled_messages (conversation_id);
`;

// Each person's own GIFs in the emoji panel; the files sit beside the uploaded ones.
const GIFS = `
  CREATE TABLE IF NOT EXISTS gifs (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    size BIGINT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    hash TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    UNIQUE (user_id, hash)
  );
`;

// The sign-out cutoff in milliseconds, so a token made in the same second as a sign-out is refused too.
// A column of its own: the one in seconds stays right for an older server put back on this database.
const SESSION_CUTOFF_MS = `
  ALTER TABLE users ADD COLUMN IF NOT EXISTS sessions_valid_after_ms BIGINT NOT NULL DEFAULT 0;
  UPDATE users SET sessions_valid_after_ms = sessions_valid_after * 1000 WHERE sessions_valid_after > 0;
`;

// Secret chats v2 (docs/security/e2ee-design.md): a device's identity and its prekeys. Public halves only.
// A device without an identity is a v1 one and keeps working as before.
const DEVICE_BUNDLES = `
  ALTER TABLE device_keys ADD COLUMN IF NOT EXISTS identity_key TEXT;
  ALTER TABLE device_keys ADD COLUMN IF NOT EXISTS agree_key TEXT;
  ALTER TABLE device_keys ADD COLUMN IF NOT EXISTS agree_signature TEXT;
  CREATE TABLE IF NOT EXISTS device_prekeys (
    device_id UUID NOT NULL REFERENCES device_keys(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('signed', 'once')),
    key_id INTEGER NOT NULL,
    public_key TEXT NOT NULL,
    signature TEXT,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (device_id, kind, key_id)
  );
`;

// A v2 device counts as in use while the session it was last used with is signed in. A v2 secret chat belongs
// to two people and all their v2 devices, a v1 one to one device each.
const SECRET_V2 = `
  ALTER TABLE device_keys ADD COLUMN IF NOT EXISTS session_hash TEXT;
  ALTER TABLE conversations ADD COLUMN IF NOT EXISTS secret_version SMALLINT NOT NULL DEFAULT 1;
`;

const MIGRATIONS = [
  { version: 1, name: 'base schema', sql: BASE_SCHEMA },
  { version: 2, name: 'data cleanups', sql: BACKFILLS },
  { version: 3, name: 'search indexes', up: searchIndexes },
  { version: 4, name: 'signed-in devices', sql: SESSIONS },
  { version: 5, name: 'replies to deleted messages', sql: REPLIES_OUTLIVE },
  { version: 6, name: 'drafts', sql: DRAFTS },
  { version: 7, name: 'scheduled messages', sql: SCHEDULED },
  { version: 8, name: 'gifs', sql: GIFS },
  { version: 9, name: 'session cutoff in milliseconds', sql: SESSION_CUTOFF_MS },
  { version: 10, name: 'device bundles', sql: DEVICE_BUNDLES },
  { version: 11, name: 'secret chats on all devices', sql: SECRET_V2 },
];

export async function migrate() {
  const client = await pool.connect();
  try {
    // Two server processes starting together must not apply the same migration twice.
    await client.query("SELECT pg_advisory_lock(hashtext('flock_migrate'))");
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at BIGINT NOT NULL
      )
    `);
    const applied = new Set((await client.query('SELECT version FROM schema_migrations')).rows.map((r) => Number(r.version)));
    for (const m of MIGRATIONS) {
      if (applied.has(m.version)) continue;
      await client.query('BEGIN');
      try {
        if (m.sql) await client.query(m.sql);
        else if (!(await m.up(client))) {
          await client.query('ROLLBACK');
          continue;
        }
        await client.query('INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3)', [m.version, m.name, Date.now()]);
        await client.query('COMMIT');
        log.info('migration applied', { version: m.version, name: m.name });
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('flock_migrate'))").catch(() => {});
    client.release();
  }
}

export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export const newId = () => crypto.randomUUID();
export const now = () => Date.now();

const AVATAR_COLORS = ['#FFB84D', '#4EDEA3', '#7C9CFF', '#FF8A80', '#C792EA', '#64D2FF', '#F5C26B', '#9AE6B4'];
export const randomAvatarColor = () => AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);
