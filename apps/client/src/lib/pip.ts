// Picture-in-picture for calls in a browser: the other person's video keeps playing in a small
// floating window while the user is in another tab or app.
// - Desktop browsers / the Windows app: the Picture-in-Picture API, opened automatically on leaving
//   the tab where Chrome allows it, or with the button.
// - Chrome on Android (also the installed PWA) has no such API for pages; it shrinks a *fullscreen*
//   playing video into its own floating window when the user leaves the app. The button there puts
//   the other person's video fullscreen (with the call's sound), so going home keeps the call on top.
// Native apps don't have it yet (it needs a native module and a new APK).
import { useEffect } from 'react';
import { Platform } from 'react-native';

type PipVideo = HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> };

/** Picture-in-picture is possible here (web, the browser supports it). */
export const pipSupported =
  Platform.OS === 'web' && typeof document !== 'undefined' && !!(document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled;

/** Android browsers: picture-in-picture comes from Chrome itself, through a fullscreen video. */
export const pipFullscreenOnly =
  !pipSupported &&
  Platform.OS === 'web' &&
  typeof document !== 'undefined' &&
  !!document.fullscreenEnabled &&
  typeof navigator !== 'undefined' &&
  /Android/i.test(navigator.userAgent);

/** Picture-in-picture of either kind is possible here. */
export const pipAvailable = pipSupported || pipFullscreenOnly;

let fullscreenVideo: HTMLVideoElement | null = null;
let silenced: { el: HTMLAudioElement; muted: boolean }[] = [];

function leaveFullscreenVideo() {
  const video = fullscreenVideo;
  fullscreenVideo = null;
  for (const { el, muted } of silenced) el.muted = muted;
  silenced = [];
  if (!video) return;
  video.pause();
  video.srcObject = null;
  video.remove();
}

/** Android: the other person's video fullscreen, playing the call's sound itself (Chrome only floats audible video). */
async function enterFullscreenVideo(stream: MediaStream) {
  // Still up from last time (its floating window was closed, which only pauses it): play it again
  // rather than building a second one over it.
  if (fullscreenVideo && document.fullscreenElement === fullscreenVideo) {
    if (fullscreenVideo.srcObject !== stream) fullscreenVideo.srcObject = stream;
    await fullscreenVideo.play().catch(() => {});
    return true;
  }
  // A fullscreen left over from anything else must end first, or the new request is refused and the
  // button worked only once (Flock Issues).
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  leaveFullscreenVideo();
  const video = document.createElement('video');
  video.playsInline = true;
  video.autoplay = true;
  video.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;object-fit:contain;background:#000;z-index:2147483646;';
  video.srcObject = stream;
  document.body.appendChild(video);
  fullscreenVideo = video;
  // The call's own <audio> goes quiet meanwhile, so the sound isn't heard twice.
  silenced = Array.from(document.querySelectorAll('audio')).map((el) => ({ el, muted: el.muted }));
  for (const { el } of silenced) el.muted = true;
  video.muted = false;
  const done = () => {
    if (!document.fullscreenElement) {
      document.removeEventListener('fullscreenchange', done);
      leaveFullscreenVideo();
    }
  };
  document.addEventListener('fullscreenchange', done);
  try {
    // Fullscreen is asked for first, while the press still counts; playing follows.
    const playing = video.play();
    await video.requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions);
    await playing;
    return true;
  } catch {
    document.removeEventListener('fullscreenchange', done);
    leaveFullscreenVideo();
    return false;
  }
}

/**
 * A hidden <video> made just for the PiP window. Never the one on screen: while a video is in PiP
 * the page shows "Playing in picture-in-picture" in its place, and if that element stayed in PiP
 * (a request that finished after the user came back) the call's tile was stuck until it remounted.
 */
function videoFor(stream: MediaStream): PipVideo {
  let hidden = document.getElementById('flock-pip-video') as PipVideo | null;
  if (!hidden) {
    hidden = document.createElement('video') as PipVideo;
    hidden.id = 'flock-pip-video';
    hidden.muted = true; // the call's audio already plays elsewhere
    hidden.playsInline = true;
    hidden.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;bottom:0;left:0';
    // Closing the window pauses the video; keep it playing so the next window opens at once.
    hidden.addEventListener('leavepictureinpicture', () => {
      if (hidden?.isConnected && hidden.paused) void hidden.play().catch(() => {});
    });
    // Keep the muted 1x1 hidden element playing while the call stays active: pausing or clearing
    // srcObject drops Chrome's decoded frame readiness so the second PiP click either misses the
    // user gesture waiting for a keyframe or fails silently. Cleaned up when the call ends.
    document.body.appendChild(hidden);
  }
  const liveTrack = stream.getVideoTracks().some((t) => t.readyState === 'live');
  if (hidden.srcObject !== stream || (liveTrack && hidden.readyState === 0)) {
    hidden.srcObject = stream;
  }
  if (hidden.paused) void hidden.play().catch(() => {});
  return hidden;
}

/**
 * Opens the floating window for this stream. Resolves false if the browser refused.
 * `auto`: opened because the user left the tab; if they are back before it opened, close it again.
 */
export async function enterPip(stream: MediaStream | null, { auto = false }: { auto?: boolean } = {}): Promise<boolean> {
  if (!stream || !stream.getVideoTracks().length) return false;
  if (pipFullscreenOnly) return enterFullscreenVideo(stream);
  if (!pipSupported) return false;
  // A second try with a fresh hidden video: after the first window closed, Chrome could keep
  // refusing the old element, so the window never opened again, not even from the button (Flock
  // Issues). The press still counts for the second try (it is a few hundred ms later at most).
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // Never throw away the video that is in the window right now.
      if (attempt > 0 && document.pictureInPictureElement !== document.getElementById('flock-pip-video')) disposePipVideo();
      const video = videoFor(stream);
      if (document.pictureInPictureElement === video) return true;
      // Ready already (the usual case now, the stream stays attached): ask at once, still inside the
      // press. Otherwise wait for the first frame's size, but not forever (a paused remote camera).
      if (video.readyState < 1) {
        const loaded = await Promise.race([
          new Promise<boolean>((r) => video.addEventListener('loadedmetadata', () => r(true), { once: true })),
          new Promise<boolean>((r) => setTimeout(() => r(false), attempt > 0 ? 1500 : 4000)),
        ]);
        if (!loaded) continue;
      }
      await video.requestPictureInPicture?.();
      if (auto && document.visibilityState === 'visible') {
        exitPip();
        return false;
      }
      return true;
    } catch (error) {
      console.warn('Picture-in-picture refused:', error);
      // Opened by leaving the tab: without a press a second try is refused too, and replacing the
      // hidden video then left the next request (the button, or the next tab switch) with a video
      // that had no frame yet, so picture-in-picture worked only once (Flock Issues).
      if (auto) break;
    }
  }
  return false;
}

export function exitPip() {
  if (fullscreenVideo) {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    leaveFullscreenVideo();
    return;
  }
  if (!pipSupported) return;
  if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => {});
}

function disposePipVideo() {
  if (typeof document === 'undefined') return;
  const hidden = document.getElementById('flock-pip-video') as PipVideo | null;
  if (hidden) {
    hidden.pause();
    hidden.srcObject = null;
    hidden.remove();
  }
}

/**
 * While a video call is on: leaving the tab/app opens the floating window by itself where the
 * browser allows it (Chrome's automatic PiP for video calls, via the Media Session action), and
 * coming back closes it.
 */
export function useAutoPip(stream: MediaStream | null, active: boolean) {
  // Android: coming back to the app after its floating window was closed leaves the paused fullscreen
  // copy over the call; take it away, so the call shows again and the button starts afresh.
  useEffect(() => {
    if (!pipFullscreenOnly || !active) return;
    const onVisibility = () => {
      if (document.visibilityState !== 'visible' || !fullscreenVideo?.paused) return;
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      leaveFullscreenVideo();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [active]);

  useEffect(() => {
    if (!pipSupported || !active) return;
    // (Android has no automatic route: the button puts the video fullscreen first.)
    // The hidden video is ready before it is needed: a shared screen that is not changing sends
    // frames rarely, and a video made at the moment of the request waited too long for its first
    // frame, so the browser no longer counted the press or the tab switch.
    if (stream) videoFor(stream);
    const session = (navigator as Navigator & { mediaSession?: MediaSession }).mediaSession;
    let registered = false;
    try {
      session?.setActionHandler('enterpictureinpicture' as MediaSessionAction, () => void enterPip(stream, { auto: true }));
      registered = !!session;
    } catch {
      // Older browsers don't know this action.
    }
    const onVisibility = () => {
      // Where the browser has its own automatic route (the Media Session action above), this one
      // only raced it: refused without a press, and its retry replaced the hidden video under the
      // window that had just opened.
      if (document.visibilityState === 'hidden') {
        if (!registered) void enterPip(stream, { auto: true });
      } else if (!registered) exitPip();
      // Media Session owns automatic PiP. Chrome closes its own window on return.
      // An explicit exit here races that close and interferes with subsequent tab switches.
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      if (registered) {
        try {
          session?.setActionHandler('enterpictureinpicture' as MediaSessionAction, null);
        } catch {}
      }
    };
  }, [stream, active]);

  // The call ended: close the window and let go of the stream the hidden video still holds.
  useEffect(() => {
    if (active) return;
    exitPip();
    disposePipVideo();
  }, [active]);
}
