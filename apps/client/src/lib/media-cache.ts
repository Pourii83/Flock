import { Directory, File, Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import { Platform } from 'react-native';

import { clearSealedCache } from './sealed-files';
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
}
