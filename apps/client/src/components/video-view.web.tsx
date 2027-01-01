import { useEffect, useRef } from 'react';

/**
 * Renders a MediaStream's video with a DOM <video>; web/Electron only.
 * Always muted: call audio plays through RemoteAudio.
 *
 * The element stays for as long as the person is shown, and only gets a new source when the picture's own
 * track changed. It used to be made anew on every change in the call, by anyone (a mute, someone joining):
 * on phones all the videos went black and started over, or stayed frozen (Flock Issues).
 */
export function VideoView({ stream, version, mirror, contain }: { stream: MediaStream | null; /** Goes up when the stream's tracks may have changed. */ version?: number; mirror?: boolean; muted?: boolean; contain?: boolean; overlay?: boolean }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const shown = useRef<MediaStreamTrack | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.muted = true; // React's `muted` prop isn't reliably applied to the DOM property.
    const tracks = stream?.getVideoTracks() ?? [];
    const track = tracks.find((t) => t.readyState === 'live') ?? tracks[0] ?? null;
    if (shown.current !== track || !el.srcObject) {
      shown.current = track;
      // The track alone: a microphone swapped in the same stream must not make the picture start over.
      el.srcObject = track ? new MediaStream([track]) : null;
    }
    if (track && el.paused) el.play().catch(() => {});
  }, [stream, version]);
  // Phones pause videos by themselves (another app, a headset taken off, the screen going dark).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const resume = () => {
      if (document.visibilityState === 'visible' && el.paused && el.srcObject) el.play().catch(() => {});
    };
    const later = () => void setTimeout(resume, 300);
    el.addEventListener('pause', later);
    document.addEventListener('visibilitychange', resume);
    return () => {
      el.removeEventListener('pause', later);
      document.removeEventListener('visibilitychange', resume);
    };
  }, []);
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted
      style={{
        width: '100%',
        height: '100%',
        objectFit: contain ? 'contain' : 'cover',
        transform: mirror ? 'scaleX(-1)' : undefined,
        backgroundColor: '#0B0E14',
        display: 'block',
      }}
    />
  );
}
