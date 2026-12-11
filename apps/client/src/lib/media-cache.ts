import { Directory, File, Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import { Platform } from 'react-native';

import { chatStore } from '@/state/chat-store';
import { getApiUrl } from './config';
import { clearSealedCache, sealedCacheSizes } from './sealed-files';
import { clearWaveformCache } from './waveform';

export type CacheSelection = {
  images: boolean;
  videos: boolean;
  voice: boolean;
  files: boolean;
};

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|heic|avif)$/i;
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;
const AUDIO_EXT = /\.(ogg|opus|m4a|mp3|wav|aac|flac)$/i;

type Category = keyof CacheSelection;

function categoryOfName(name: string, inImageCache: boolean): Category {
  if (inImageCache || IMAGE_EXT.test(name)) return 'images';
  if (VIDEO_EXT.test(name)) return 'videos';
  if (AUDIO_EXT.test(name) || name.startsWith('voice-')) return 'voice';
  return 'files';
}

function categoryOfMime(mime: string): Category {
  if (mime.startsWith('image/')) return 'images';
  if (mime.startsWith('video/')) return 'videos';
  if (mime.startsWith('audio/')) return 'voice';
  return 'files';
}

/** Native: every file under the app's cache folder, by kind. The image loader's own folders count as photos. */
function scanNative(dir: Directory, sizes: Record<Category, number>, inImageCache = false, depth = 0) {
  if (depth > 4) return;
  for (const entry of dir.list()) {
    if (entry instanceof File) sizes[categoryOfName(entry.name.toLowerCase(), inImageCache)] += entry.size ?? 0;
    else if (entry instanceof Directory) scanNative(entry, sizes, inImageCache || /image|glide|sdweb|expo-image/i.test(entry.name), depth + 1);
  }
}

/**
 * Web: the media this tab has loaded since the cache was last cleared. The browser's own cache can't
 * be measured, so each chat file the page fetched (the browser lists them) counts at its known size.
 */
let webClearedAt: Partial<Record<Category, number>> = {};
if (Platform.OS === 'web' && typeof performance !== 'undefined') {
  // The default list keeps only 250 loads; a long chat has more pictures than that.
  try {
    performance.setResourceTimingBufferSize?.(5000);
  } catch {
    // Not supported: the sizes just stay smaller.
  }
}

function scanWeb(sizes: Record<Category, number>) {
  if (typeof performance === 'undefined') return;
  const known = new Map<string, { size: number; mimeType: string }>();
  const base = getApiUrl();
  for (const list of Object.values(chatStore.state.messages)) {
    for (const m of list) {
      for (const a of m.attachments?.length ? m.attachments : m.attachment ? [m.attachment] : []) {
        if (a.url && !a.sealed) known.set(`${base}${a.url}`, a);
      }
    }
  }
  const seen = new Set<string>();
  for (const entry of performance.getEntriesByType('resource')) {
    const url = entry.name.split('#')[0];
    const a = known.get(url) ?? known.get(url.split('?')[0]);
    if (!a || seen.has(url)) continue;
    const cat = categoryOfMime(a.mimeType);
    if ((webClearedAt[cat] ?? -1) >= entry.startTime) continue;
    seen.add(url);
    sizes[cat] += a.size;
  }
}

/** Roughly how much each kind of media takes on this device (Clear media cache shows it). */
export function mediaCacheSizes(): Record<Category, number> {
  const sizes: Record<Category, number> = { images: 0, videos: 0, voice: 0, files: 0 };
  try {
    if (Platform.OS === 'web') scanWeb(sizes);
    else {
      const dir = new Directory(Paths.cache);
      if (dir.exists) scanNative(dir, sizes);
    }
  } catch {
    // An unreadable cache just shows what was counted.
  }
  const sealed = sealedCacheSizes();
  sizes.images += sealed.image;
  sizes.videos += sealed.video;
  sizes.voice += sealed.audio;
  sizes.files += sealed.file;
  return sizes;
}

function clearNativeCacheFiles(selection: CacheSelection) {
  if (Platform.OS === 'web') return;
  try {
    const dir = new Directory(Paths.cache);
    if (!dir.exists) return;
    for (const entry of dir.list()) {
      if (!(entry instanceof File)) continue;
      const name = entry.name.toLowerCase();
      const isImg = IMAGE_EXT.test(name);
      const isVid = VIDEO_EXT.test(name);
      const isAud = AUDIO_EXT.test(name) || name.startsWith('voice-');
      const isOther = !isImg && !isVid && !isAud;
      if (
        (selection.images && isImg) ||
        (selection.videos && isVid) ||
        (selection.voice && isAud) ||
        (selection.files && isOther)
      ) {
        try {
          entry.delete();
        } catch {
          // Ignore locked or already-deleted cache entries.
        }
      }
    }
  } catch {
    // Ignore unsupported or inaccessible cache directory.
  }
}

/** Clears cached media on this device for the chosen categories. */
export async function clearMediaCache(selection: CacheSelection, clearVideoThumbs?: () => void) {
  const tasks: Promise<unknown>[] = [];
  if (selection.images) {
    tasks.push(Image.clearMemoryCache().catch(() => {}));
    tasks.push(Image.clearDiskCache().catch(() => {}));
    tasks.push(clearSealedCache('image'));
  }
  if (selection.videos) {
    clearVideoThumbs?.();
    tasks.push(clearSealedCache('video'));
  }
  if (selection.voice) {
    clearWaveformCache();
    tasks.push(clearSealedCache('audio'));
  }
  if (selection.files) {
    tasks.push(clearSealedCache('file'));
  }
  await Promise.all(tasks);
  clearNativeCacheFiles(selection);
  if (Platform.OS === 'web' && typeof performance !== 'undefined') {
    const now = performance.now();
    webClearedAt = { ...webClearedAt, ...Object.fromEntries((Object.keys(selection) as Category[]).filter((k) => selection[k]).map((k) => [k, now])) };
  }
}
