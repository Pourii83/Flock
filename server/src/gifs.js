// Each person's own GIFs for the emoji panel (Flock Issues): starts empty, filled by them, and held to a
// total size. Sending one copies the file, so a sent GIF and the kept one live and expire apart.
// A short MP4 counts as one too, without its sound.
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { isUuid, newId, now, one, query, tx } from './db.js';
import { copyStoredFile, deleteStoredFile, storedFilePath } from './files.js';
import { silenceMp4 } from './mp4.js';
import { getSettings } from './settings.js';

/** All of one person's GIFs together; the admin sets it. */
export const gifsMaxBytes = () => getSettings().gifStorageMb * 1024 * 1024;
/** Tiny files are held to a number too, which grows with the room; this keeps the panel quick. */
const maxCount = () => Math.max(300, getSettings().gifStorageMb * 15);
const FULL = { error: 'Your GIFs are full. Delete some first.' };

/** What a kept file is shows in its name on disk, which addGif sets by what is in it. */
const isVideo = (row) => path.extname(row.path) === '.mp4';
export const gifMime = (row) => (isVideo(row) ? 'video/mp4' : 'image/gif');

const view = (row) => ({ id: row.id, url: `/api/me/gifs/${row.id}/file`, size: Number(row.size), width: row.width, height: row.height, ...(isVideo(row) ? { video: true } : {}) });

export async function listGifs(userId) {
  const rows = await query('SELECT * FROM gifs WHERE user_id = $1 ORDER BY created_at DESC, id', [userId]);
  return { items: rows.map(view), used: rows.reduce((sum, r) => sum + Number(r.size), 0), limit: gifsMaxBytes() };
}

export const getGif = (userId, id) => (isUuid(id) ? one('SELECT * FROM gifs WHERE id = $1 AND user_id = $2', [id, userId]) : null);

/** Width and height when the bytes really are a GIF; the name and type a device sends prove nothing. */
function gifSize(data) {
  if (data.length < 14 || !/^GIF8[79]a$/.test(data.toString('latin1', 0, 6))) return null;
  const width = data.readUInt16LE(6);
  const height = data.readUInt16LE(8);
  return width && height ? { width, height } : null;
}

/** Its size, dimensions and hash, without holding a big file in memory; null when it is neither kind. An MP4 loses its sound here. */
async function inspect(file) {
  const handle = await fs.open(file);
  let size;
  let bytes;
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(14), 0, 14, 0);
    size = gifSize(buffer.subarray(0, bytesRead));
    bytes = (await handle.stat()).size;
  } finally {
    await handle.close();
  }
  const ext = size ? '.gif' : '.mp4';
  size ??= await silenceMp4(file);
  if (!size) return null;
  const hash = crypto.createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return { ...size, ext, bytes, hash: hash.digest('hex') };
}

/** Keeps a stored file as one of this person's GIFs. The file is theirs from here on, or deleted. */
export async function addGif(userId, file) {
  let kept = false;
  try {
    const gif = await inspect(storedFilePath(file));
    if (!gif) return { error: 'Only GIF and MP4 files can be added' };
    if (path.extname(file) !== gif.ext) {
      const named = `${crypto.randomUUID()}${gif.ext}`;
      await fs.rename(storedFilePath(file), storedFilePath(named));
      file = named;
    }
    const result = await tx(async (client) => {
      // One at a time per person, so two uploads at once can't both slip under the limit.
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
      const { rows: same } = await client.query('UPDATE gifs SET created_at = $3 WHERE user_id = $1 AND hash = $2 RETURNING *', [userId, gif.hash, now()]);
      if (same[0]) return { gif: view(same[0]) };
      const { rows } = await client.query('SELECT COALESCE(SUM(size), 0) AS used, COUNT(*) AS n FROM gifs WHERE user_id = $1', [userId]);
      if (Number(rows[0].used) + gif.bytes > gifsMaxBytes() || Number(rows[0].n) >= maxCount()) return FULL;
      const { rows: added } = await client.query(
        'INSERT INTO gifs (id, user_id, path, size, width, height, hash, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *',
        [newId(), userId, file, gif.bytes, gif.width, gif.height, gif.hash, now()],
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
  if (Number(size) > gifsMaxBytes()) return FULL;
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
