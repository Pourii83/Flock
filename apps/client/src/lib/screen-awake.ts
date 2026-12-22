import { Platform } from 'react-native';

type Sentinel = { released: boolean; release: () => Promise<void> };

/**
 * Keeps the screen from switching itself off until the returned function is called. For browsers
 * and the desktop app; in the Android/iOS apps call audio already does it (native-media.native.ts).
 * The browser drops the lock whenever the page is hidden, so it is taken again on the way back.
 */
export function keepScreenAwake(): () => void {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return () => {};
  const wakeLock = (navigator as any).wakeLock as { request: (type: 'screen') => Promise<Sentinel> } | undefined;
  if (!wakeLock) return () => {};
  let done = false;
  let asking = false;
  let lock: Sentinel | null = null;
  const take = async () => {
    if (done || asking || document.visibilityState !== 'visible' || (lock && !lock.released)) return;
    asking = true;
    try {
      const got = await wakeLock.request('screen');
      if (done) void got.release().catch(() => {});
      else lock = got;
    } catch {
      // Refused (battery saver, for one): asked again the next time the page is shown.
    } finally {
      asking = false;
    }
  };
  document.addEventListener('visibilitychange', take);
  void take();
  return () => {
    done = true;
    document.removeEventListener('visibilitychange', take);
    void lock?.release().catch(() => {});
  };
}
