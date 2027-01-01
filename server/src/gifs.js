// Each person's own GIFs for the emoji panel (Flock Issues): starts empty, filled by them, and held to a
// total size. Sending one copies the file, so a sent GIF and the kept one live and expire apart.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { isUuid, newId, now, one, query, tx } from './db.js';
import { copyStoredFile, deleteStoredFile, storedFilePath } from './files.js';

/** All of one person's GIFs together. */
export const GIFS_MAX_BYTES = 20 * 1024 * 1024;
/** A stored GIF nobody could fit in has no use here; this also keeps the panel quick. */
const MAX_COUNT = 300;

const view = (row) => ({ id: row.id, url: `/api/me/gifs/${row.id}/file`, size: Number(row.size), width: row.width, height: row.height });

export async function listGifs(userId) {
  const rows = await query('SELECT * FROM gifs WHERE user_id = $1 ORDER BY created_at DESC, id', [userId]);
  return { items: rows.map(view), used: rows.reduce((sum, r) => sum + Number(r.size), 0), limit: GIFS_MAX_BYTES };
}

export const getGif = (userId, id) => (isUuid(id) ? one('SELECT * FROM gifs WHERE id = $1 AND user_id = $2', [id, userId]) : null);

/** Width and height when the bytes really are a GIF; the name and type a device sends prove nothing. */
function gifSize(data) {
  if (data.length < 14 || !/^GIF8[79]a$/.test(data.toString('latin1', 0, 6))) return null;
  const width = data.readUInt16LE(6);
  const height = data.readUInt16LE(8);
  return width && height ? { width, height } : null;
}

/** Keeps a stored file as one of this person's GIFs. The file is theirs from here on, or deleted. */
export async function addGif(userId, file) {
  let kept = false;
  try {
    const data = await fs.readFile(storedFilePath(file));
    const size = gifSize(data);
    if (!size) return { error: 'Only GIF files can be added' };
    const hash = crypto.createHash('sha256').update(data).digest('hex');
    const result = await tx(async (client) => {
      // One at a time per person, so two uploads at once can't both slip under the limit.
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
      const { rows: same } = await client.query('UPDATE gifs SET created_at = $3 WHERE user_id = $1 AND hash = $2 RETURNING *', [userId, hash, now()]);
      if (same[0]) return { gif: view(same[0]) };
      const { rows } = await client.query('SELECT COALESCE(SUM(size), 0) AS used, COUNT(*) AS n FROM gifs WHERE user_id = $1', [userId]);
      if (Number(rows[0].used) + data.length > GIFS_MAX_BYTES || Number(rows[0].n) >= MAX_COUNT) return { error: 'Your GIFs are full (20 MB). Delete some first.' };
      const { rows: added } = await client.query(
        'INSERT INTO gifs (id, user_id, path, size, width, height, hash, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *',
        [newId(), userId, file, data.length, size.width, size.height, hash, now()],
      );
      return { gif: view(added[0]), added: true };
    });
    kept = !!result.added;
    return result;
  } finally {
    if (!kept) await deleteStoredFile(file);
  }
}

/** The same from a file someone sent: its own copy. */
export async function addGifFrom(userId, attachmentPath, size) {
  if (Number(size) > GIFS_MAX_BYTES) return { error: 'Your GIFs are full (20 MB). Delete some first.' };
  const copy = await copyStoredFile(attachmentPath);
  return copy ? addGif(userId, copy) : { error: 'File expired' };
}

export async function removeGif(userId, id) {
  if (!isUuid(id)) return false;
  const row = await one('DELETE FROM gifs WHERE id = $1 AND user_id = $2 RETURNING path', [id, userId]);
  if (row) await deleteStoredFile(row.path);
  return !!row;
}

export const gifName = (row) => `gif-${row.id.slice(0, 8)}${path.extname(row.path) || '.gif'}`;
