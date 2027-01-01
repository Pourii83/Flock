import type { DocumentPickerAsset } from 'expo-document-picker';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { Platform } from 'react-native';

/** Photos are shrunk to this longest side and re-encoded before upload. */
const MAX_IMAGE_DIMENSION = 1920;
const IMAGE_QUALITY = 0.82;
/** Kinds of pictures that would lose something as a JPEG. */
const KEPT = new Set(['image/gif', 'image/svg+xml', 'image/webp', 'image/apng', 'image/avif']);
/** Videos cannot be re-encoded on the phone, so long ones are refused with a clear message. */
export const MAX_VIDEO_DURATION_SEC = 5 * 60;

/** A picked file; videos from the phone gallery also carry their length in milliseconds. */
export type UploadAsset = DocumentPickerAsset & { duration?: number | null };

const withExtension = (name: string, ext: string, fallback: string) => {
  const base = (name || '').trim().replace(/\.[^./\\]+$/, '');
  return `${base || fallback}.${ext}`;
};

/**
 * Shrinks and re-encodes a photo before it is staged for upload: at most 1920 px on the longest
 * side, JPEG at quality 0.82 (PNG keeps its format so transparency stays). GIFs, SVGs, WebPs (they may move or
 * be see-through, which a JPEG can't) and images
 * the device cannot read go up unchanged. A result that is not smaller is dropped too.
 */
export async function prepareUploadAsset(asset: DocumentPickerAsset): Promise<DocumentPickerAsset> {
  const mime = (asset.mimeType || asset.file?.type || '').toLowerCase();
  if (!mime.startsWith('image/') || KEPT.has(mime)) return asset;
  const png = mime === 'image/png';
  const format = png ? SaveFormat.PNG : SaveFormat.JPEG;
  const outMime = png ? 'image/png' : 'image/jpeg';
  let tempUrl: string | null = null;
  try {
    // Dropped and pasted files carry a web File; picked ones may only have a URI.
    const source = asset.file ? (tempUrl = URL.createObjectURL(asset.file)) : asset.uri;
    if (!source) return asset;
    const context = ImageManipulator.manipulate(source, { maxWidth: MAX_IMAGE_DIMENSION, maxHeight: MAX_IMAGE_DIMENSION });
    const image = await context.renderAsync();
    const saved = await image.saveAsync({ format, compress: IMAGE_QUALITY });
    const name = withExtension(asset.name, png ? 'png' : 'jpg', 'photo');
    if (Platform.OS === 'web') {
      const blob = await (await fetch(saved.uri)).blob();
      if (saved.uri.startsWith('blob:')) URL.revokeObjectURL(saved.uri);
      if (asset.size && blob.size >= asset.size) return asset;
      const file = new globalThis.File([blob], name, { type: outMime });
      return { ...asset, uri: '', name, size: file.size, mimeType: outMime, lastModified: Date.now(), file } as UploadAsset;
    }
    const out = new File(saved.uri);
    const size = out.size || asset.size;
    if (asset.size && size && size >= asset.size) {
      try {
        out.delete();
      } catch {}
      return asset;
    }
    return { ...asset, uri: saved.uri, name, size, mimeType: outMime, lastModified: Date.now() } as UploadAsset;
  } catch {
    // Formats this device cannot read, or a broken pick: upload the original and let the size check decide.
    return asset;
  } finally {
    if (tempUrl) URL.revokeObjectURL(tempUrl);
  }
}

/** Length of a video in seconds, or null when this device cannot tell. */
export async function videoDurationSeconds(asset: UploadAsset): Promise<number | null> {
  const mime = (asset.mimeType || asset.file?.type || '').toLowerCase();
  if (!mime.startsWith('video/')) return null;
  // The gallery picker reports milliseconds on Android and iOS.
  if (typeof asset.duration === 'number' && Number.isFinite(asset.duration) && asset.duration > 0) return asset.duration / 1000;
  if (Platform.OS !== 'web' || typeof document === 'undefined') return null;
  // Web and desktop: let a hidden video element read the length from the file's metadata.
  const owned = !!asset.file;
  const src = asset.file ? URL.createObjectURL(asset.file) : asset.uri;
  if (!src) return null;
  const video = document.createElement('video');
  video.preload = 'metadata';
  return new Promise((resolve) => {
    let done = false;
    const finish = (seconds: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute('src');
      if (owned) URL.revokeObjectURL(src);
      resolve(seconds);
    };
    const timer = setTimeout(() => finish(null), 5000);
    video.onloadedmetadata = () => finish(Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null);
    video.onerror = () => finish(null);
    video.src = src;
  });
}
