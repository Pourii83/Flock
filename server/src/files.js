import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';

import { UPLOAD_DIR } from './avatars.js';

export const FILE_DIR = path.join(UPLOAD_DIR, 'files');
import { getSettings } from './settings.js';
export const safeMimeType = (value) => (/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(String(value || '')) ? value : 'application/octet-stream');

await fs.mkdir(FILE_DIR, { recursive: true });

const safeExtension = (name) => {
  const ext = path.extname(String(name || '')).toLowerCase();
  return /^\.[a-z0-9]{1,12}$/.test(ext) ? ext : '';
};

/**
 * Multer/busboy parses multipart filename params as Latin-1 by default, which scrambles UTF-8
 * names (e.g. Persian filenames) into mojibake. Recover UTF-8 when high Latin-1 bytes form valid UTF-8.
 */
export function decodeFilename(name) {
  const raw = String(name || '');
  if (!raw) return 'File';
  if (!/[^\u0000-\u00ff]/.test(raw) && /[\u0080-\u00ff]/.test(raw)) {
    const decoded = Buffer.from(raw, 'latin1').toString('utf8');
    if (!decoded.includes('\uFFFD')) return decoded;
  }
  return raw;
}

const storage = multer.diskStorage({
  destination: (_req, _file, done) => done(null, FILE_DIR),
  // Keep the original bytes, but never trust a client-provided path or file name on disk.
  filename: (_req, file, done) => done(null, `${crypto.randomUUID()}${safeExtension(decodeFilename(file.originalname))}`),
});

// The limit is the admin's current setting, read for every upload.
// The limits are the admin's current settings (size per file, files per message), read for every upload.
const uploadMany = (req, res, done) => {
  const { maxUploadMb, maxUploadFiles } = getSettings();
  multer({ storage, limits: { fileSize: maxUploadMb * 1024 * 1024, files: maxUploadFiles, fields: 20, fieldSize: 256 * 1024, parts: maxUploadFiles + 20 } }).fields([
    { name: 'file', maxCount: 1 },
    { name: 'files', maxCount: maxUploadFiles },
  ])(req, res, done);
};

/** Multer middleware accepting single ('file') or multi-image ('files') uploads with stable user-facing errors. */
export function receiveFile(req, res, next) {
  uploadMany(req, res, (error) => {
    if (!error) {
      const byField = req.files || {};
      const list = [...(byField.file || []), ...(byField.files || [])];
      req.filesList = list;
      if (!req.file && list[0]) req.file = list[0];
      return next();
    }
    const tooLarge = error.code === 'LIMIT_FILE_SIZE';
    const tooMany = error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE';
    res
      .status(tooLarge ? 413 : 400)
      .json({ error: tooLarge ? 'File is too large' : tooMany ? `Up to ${getSettings().maxUploadFiles} files in one message` : 'File upload failed' });
  });
}

/** One GIF for the person's own collection: `limit()` bytes at most, whatever the admin allows for messages. */
export const receiveGif = (limit) => (req, res, next) =>
  multer({ storage, limits: { fileSize: limit(), files: 1, fields: 2, parts: 4 } }).single('file')(req, res, (error) => {
    if (!error) return next();
    const tooLarge = error.code === 'LIMIT_FILE_SIZE';
    res.status(tooLarge ? 413 : 400).json({ error: tooLarge ? 'File is too large' : 'File upload failed' });
  });

export async function deleteStoredFile(file) {
  if (!file || path.basename(file) !== file) return;
  await fs.rm(path.join(FILE_DIR, file), { force: true });
}

export const storedFilePath = (file) => (file && path.basename(file) === file ? path.join(FILE_DIR, file) : null);

/** Copies a stored upload to a new file (so a saved copy has its own lifetime); returns the new name, or null. */
export async function copyStoredFile(file) {
  const from = storedFilePath(file);
  if (!from) return null;
  const name = `${crypto.randomUUID()}${safeExtension(file)}`;
  try {
    await fs.copyFile(from, path.join(FILE_DIR, name));
    return name;
  } catch {
    return null;
  }
}

