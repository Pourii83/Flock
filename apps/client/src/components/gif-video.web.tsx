import { useEffect, useState } from 'react';

import { api } from '@/lib/api';
import { attachmentBlob } from '@/lib/attachments';
import { getApiUrl } from '@/lib/config';
import { isLocalUrl } from '@/lib/sealed-files';

type Props = { url: string; onSize?: (width: number, height: number) => void };

/** A silent MP4 that plays by itself, over and over, like a GIF (web/Electron). Fills its parent. */
function Loop({ src, onSize }: { src: string | null; onSize?: Props['onSize'] }) {
  if (!src) return null;
  return (
    <video
      src={src}
      autoPlay
      loop
      muted
      playsInline
      disablePictureInPicture
      onLoadedMetadata={(e) => onSize?.(e.currentTarget.videoWidth || 640, e.currentTarget.videoHeight || 360)}
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', pointerEvents: 'none', display: 'block' }}
    />
  );
}

/** One that was sent: streamed through a short-lived signed link, like any other video. */
export function GifVideo({ url, onSize }: Props) {
  const [src, setSrc] = useState<string | null>(isLocalUrl(url) ? url : null);
  useEffect(() => {
    if (isLocalUrl(url)) return;
    let cancelled = false;
    api
      .fileLink(url)
      .then(({ url: signed }) => !cancelled && setSrc(`${getApiUrl()}${signed}`))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [url]);
  return <Loop src={src} onSize={onSize} />;
}

/** One of mine in the GIF panel: only I can read it, so there is no link for it and it loads whole. */
export function GifTile({ url }: Props) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let cancelled = false;
    attachmentBlob(url)
      .then((blob) => {
        if (cancelled) return;
        made = URL.createObjectURL(blob);
        setSrc(made);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [url]);
  return <Loop src={src} />;
}
