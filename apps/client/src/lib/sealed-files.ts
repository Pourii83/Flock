// Files in secret (end-to-end encrypted) chats. The sender's device encrypts the file with a fresh
// random key (NaCl secretbox) and uploads only the ciphertext. The key, the real name, type, size
// and the caption go inside the message text, which is encrypted for the other device like any
// secret message. The receiving device downloads the ciphertext, opens it in memory and shows it
// from a local URL (blob: on web/desktop, file:// on Android). The server never sees the contents.
import type { DocumentPickerAsset } from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import nacl from 'tweetnacl';

import { getAuthHeaders } from './api';
import { getApiUrl } from './config';
import { fromBase64, toBase64 } from './e2e';
import { t } from './i18n';
import type { SealedKey } from './types';

/** Kept small: the whole file is encrypted and decrypted in memory. */
export const SECRET_FILE_MAX_MB = 50;

/** Plain bytes per NaCl box: big enough for speed, small enough to keep the interface responsive. */
const CHUNK_BYTES = 2 * 1024 * 1024;
const BOX_OVERHEAD = nacl.secretbox.overheadLength;
const MAX_CHUNK_BYTES = 16 * 1024 * 1024;

/**
 * On phones: the opened files, and sealed ones on their way up. Opened ones lie here as they are, for the
 * players and other apps to read, so they don't stay: gone when the app starts, and on signing out.
 */
function filesFolder() {
  const folder = new Directory(Paths.cache, 'secret-files');
  if (!folder.exists) folder.create({ intermediates: true });
  return folder;
}

/** What travels (encrypted) in a secret file message's text. `c`: chunk size, when the file is chunked. */
export type SealedFileMeta = { t: 'file'; k: string; n: string; c?: number; name: string; mime: string; size: number; caption?: string; w?: string; d?: number };

export function parseSealedMeta(text: string): SealedFileMeta | null {
  try {
    const meta = JSON.parse(text);
    return meta?.t === 'file' && typeof meta.k === 'string' && typeof meta.n === 'string' && typeof meta.name === 'string' ? meta : null;
  } catch {
    return null;
  }
}

async function assetBytes(asset: DocumentPickerAsset): Promise<Uint8Array> {
  const blob = (asset as { file?: Blob }).file;
  if (blob) return new Uint8Array(await blob.arrayBuffer());
  return new File(asset.uri).bytes();
}

/** Nonce for chunk `index`: the base nonce with its last 4 bytes changed, so every chunk has its own. */
function chunkNonce(base: Uint8Array, index: number): Uint8Array {
  const nonce = base.slice();
  const at = nonce.length - 4;
  nonce[at]! ^= index & 255;
  nonce[at + 1]! ^= (index >>> 8) & 255;
  nonce[at + 2]! ^= (index >>> 16) & 255;
  nonce[at + 3]! ^= (index >>> 24) & 255;
  return nonce;
}

/** Lets the interface paint between chunks instead of freezing during one big encryption. */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Seals the plain bytes chunk by chunk; the result is the boxes one after another. */
async function sealChunks(plain: Uint8Array, key: Uint8Array, nonce: Uint8Array, chunkBytes: number): Promise<Uint8Array> {
  const count = Math.max(1, Math.ceil(plain.length / chunkBytes));
  const out = new Uint8Array(plain.length + count * BOX_OVERHEAD);
  let at = 0;
  for (let i = 0; i < count; i++) {
    const piece = plain.subarray(i * chunkBytes, Math.min(plain.length, (i + 1) * chunkBytes));
    const sealed = nacl.secretbox(piece, chunkNonce(nonce, i), key);
    out.set(sealed, at);
    at += sealed.length;
    if (i + 1 < count) await breathe();
  }
  return out;
}

/** Opens a chunked ciphertext; null if a chunk or its size does not line up. */
async function openChunks(cipher: Uint8Array, key: Uint8Array, nonce: Uint8Array, chunkBytes: number): Promise<Uint8Array | null> {
  if (!Number.isInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > MAX_CHUNK_BYTES) return null;
  const boxed = chunkBytes + BOX_OVERHEAD;
  const count = Math.max(1, Math.ceil(cipher.length / boxed));
  const total = cipher.length - count * BOX_OVERHEAD;
  if (total < 0) return null;
  const out = new Uint8Array(total);
  let at = 0;
  for (let i = 0; i < count; i++) {
    const start = i * boxed;
    const end = Math.min(cipher.length, start + boxed);
    const sealed = cipher.subarray(start, end);
    // Every chunk but the last is full; a short one means the data was cut or changed.
    if (sealed.length < BOX_OVERHEAD || (i + 1 < count && sealed.length !== boxed)) return null;
    const opened = nacl.secretbox.open(sealed, chunkNonce(nonce, i), key);
    if (!opened || at + opened.length > out.length) return null;
    out.set(opened, at);
    at += opened.length;
    if (i + 1 < count) await breathe();
  }
  return at === out.length ? out : null;
}

/**
 * Encrypts a picked/pasted file. Returns the ciphertext as an upload-ready asset and the metadata
 * that goes (encrypted) into the message text. `chunked` in v2 chats; in v1 ones an app up to 2.0.1 may
 * be on the other side, and those open only files sealed as one box.
 */
export async function sealFile(asset: DocumentPickerAsset, caption: string | undefined, waveform: string | null | undefined, seconds: number | undefined, chunked: boolean) {
  if ((asset.size ?? 0) > SECRET_FILE_MAX_MB * 1024 * 1024) throw new Error(t('Files in secret chats can be up to 50 MB'));
  const plain = await assetBytes(asset);
  const key = nacl.randomBytes(nacl.secretbox.keyLength);
  const nonce = nacl.randomBytes(nacl.secretbox.nonceLength);
  // One chunk is exactly the one-box format.
  const cipher = await sealChunks(plain, key, nonce, chunked ? CHUNK_BYTES : Math.max(1, plain.length));
  const meta: SealedFileMeta = {
    t: 'file',
    k: toBase64(key),
    n: toBase64(nonce),
    ...(chunked ? { c: CHUNK_BYTES } : {}),
    name: asset.name || 'file',
    mime: asset.mimeType || 'application/octet-stream',
    size: plain.length,
    ...(caption?.trim() ? { caption: caption.trim() } : {}),
    ...(waveform ? { w: waveform } : {}),
    ...(seconds ? { d: Math.round(seconds * 10) / 10 } : {}),
  };
  let upload: DocumentPickerAsset;
  if (Platform.OS === 'web') {
    const file = new globalThis.File([cipher as BlobPart], 'sealed.bin', { type: 'application/octet-stream' });
    upload = { uri: '', name: 'sealed.bin', size: file.size, mimeType: 'application/octet-stream', lastModified: Date.now(), file } as DocumentPickerAsset;
  } else {
    const out = new File(filesFolder(), `sealed-${Date.now()}.bin`);
    out.create({ overwrite: true });
    out.writeSync(cipher);
    upload = { uri: out.uri, name: 'sealed.bin', size: cipher.length, mimeType: 'application/octet-stream', lastModified: Date.now() } as DocumentPickerAsset;
  }
  return { upload, meta };
}

/** A URL this device made itself (decrypted file): use it as is, without the server or auth. */
export const isLocalUrl = (url: string) => /^(blob:|file:|data:|content:)/.test(url);

const opened = new Map<string, Promise<string>>();
const openedMeta = new Map<string, { category: 'image' | 'video' | 'audio' | 'file'; urlPromise: Promise<string>; size?: number }>();

/** Bytes of opened secret-chat files kept on this device, by category. */
export function sealedCacheSizes() {
  const out = { image: 0, video: 0, audio: 0, file: 0 };
  for (const entry of openedMeta.values()) out[entry.category] += entry.size ?? 0;
  return out;
}

function mimeCategory(mime: string): 'image' | 'video' | 'audio' | 'file' {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'file';
}

/** Deletes the opened files of messages that are gone. */
export const forgetSealed = (messageIds: string[]) => dropOpened((id) => messageIds.includes(id));

/** Clears cached decrypted secret-chat files by category (or all when omitted). */
export const clearSealedCache = (category?: 'image' | 'video' | 'audio' | 'file') => dropOpened((_, kind) => !category || kind === category);

/** Every opened file of this device, also ones an earlier run (or an older version) left behind. */
export function wipeSealedFiles() {
  void clearSealedCache();
  if (Platform.OS === 'web') return;
  try {
    const folder = new Directory(Paths.cache, 'secret-files');
    if (folder.exists) folder.delete();
    // Up to 2.0.1 they lay among the other cached files.
    for (const entry of new Directory(Paths.cache).list()) {
      if (entry instanceof File && /^([0-9a-f]{8}-.+|sealed-\d+\.bin)$/.test(entry.name)) entry.delete();
    }
  } catch {
    // What can't be deleted now goes at the next start.
  }
}
if (Platform.OS !== 'web') wipeSealedFiles();

async function dropOpened(which: (messageId: string, category: string) => boolean) {
  for (const [id, entry] of [...openedMeta.entries()]) {
    if (!which(id, entry.category)) continue;
    opened.delete(id);
    openedMeta.delete(id);
    try {
      const url = await entry.urlPromise;
      if (Platform.OS === 'web' && url.startsWith('blob:')) URL.revokeObjectURL(url);
      else if (Platform.OS !== 'web' && url.startsWith('file:')) new File(url).delete();
    } catch {
      // Ignore already-removed or failed entries.
    }
  }
}

/** Downloads, decrypts and caches a sealed attachment; resolves to a local URL. */
export function openSealed(messageId: string, url: string, key: SealedKey, name: string, mime: string): Promise<string> {
  let job = opened.get(messageId);
  if (!job) {
    job = (async () => {
      const res = await fetch(`${getApiUrl()}${url}`, { headers: getAuthHeaders() });
      if (!res.ok) throw new Error(res.status === 410 ? t('File expired') : t('Could not download file'));
      const cipher = new Uint8Array(await res.arrayBuffer());
      const nonce = fromBase64(key.n);
      const secret = fromBase64(key.k);
      // Chunked files carry the chunk size; files sent before that are one big box.
      const plain = key.c ? await openChunks(cipher, secret, nonce, key.c) : nacl.secretbox.open(cipher, nonce, secret);
      // Boxes don't say how many there should be: a file cut between two of them shows only in its size.
      if (!plain || (key.c && plain.length !== key.size)) throw new Error(t('This file could not be decrypted'));
      const meta = openedMeta.get(messageId);
      if (meta) meta.size = plain.length;
      if (Platform.OS === 'web') return URL.createObjectURL(new Blob([plain as BlobPart], { type: mime }));
      const safe = name.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(-100) || 'file';
      const out = new File(filesFolder(), `${messageId.slice(0, 8)}-${safe}`);
      out.create({ overwrite: true });
      out.writeSync(plain);
      return out.uri;
    })();
    opened.set(messageId, job);
    openedMeta.set(messageId, { category: mimeCategory(mime), urlPromise: job });
    job.catch(() => {
      opened.delete(messageId);
      openedMeta.delete(messageId);
    });
  }
  return job;
}

/** The decrypted file's local URL for a secret attachment (null while it loads). */
export function useSealedUrl(messageId: string, attachment: { url: string | null; name: string; mimeType: string; sealed?: SealedKey } | null) {
  const [state, setState] = useState<{ url: string | null; error: string }>({ url: null, error: '' });
  const sealed = attachment?.sealed;
  const remote = attachment?.url ?? null;
  useEffect(() => {
    if (!sealed || !remote || !attachment) return;
    let alive = true;
    openSealed(messageId, remote, sealed, attachment.name, attachment.mimeType).then(
      (url) => alive && setState({ url, error: '' }),
      (e) => alive && setState({ url: null, error: e instanceof Error ? e.message : t('Could not download file') }),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one decryption per message
  }, [messageId, remote, sealed?.k]);
  return state;
}
