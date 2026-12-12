// Changing the theme, accent or language remounts the whole app to repaint it. Settings remembers
// where it was scrolled so the page comes back to the same spot instead of jumping to the top.
//
// On the web the remount also has a moment where the fresh navigator is hidden while it returns to
// Settings. To make the change look instant, a frozen copy of the page stays on screen until the new
// page is back at its old scroll position, then it fades into the new look. Phones do the same with a
// snapshot of the screen (react-native-view-shot), shown by <RemountCover> in the root layout.
import { useSyncExternalStore, type ComponentRef, type RefObject } from 'react';
import { Platform, View } from 'react-native';
import { captureRef } from 'react-native-view-shot';

let offset = 0;
/** The offset at the moment of the change: the old page reports 0 while it is torn down, so the live value can't be trusted. */
let restoreOffset = 0;
let restoreUntil = 0;
let frozen: HTMLElement | null = null;
let thawTimer: ReturnType<typeof setTimeout> | null = null;

export const rememberSettingsScroll = (y: number) => {
  offset = y;
};

// ---------- phones: a snapshot of the screen held over the remount ----------
let target: RefObject<ComponentRef<typeof View> | null> | null = null;
/** The view whose picture is taken: the root layout's box around the app. */
export const setSnapshotTarget = (ref: RefObject<ComponentRef<typeof View> | null>) => {
  target = ref;
};
type Cover = { uri: string | null; fading: boolean };
let cover: Cover = { uri: null, fading: false };
const coverListeners = new Set<() => void>();
const setCover = (next: Cover) => {
  cover = next;
  coverListeners.forEach((fn) => fn());
};
/** What <RemountCover> shows: the old screen's picture, and whether it is fading out. */
export const useRemountCover = () =>
  useSyncExternalStore(
    (fn) => {
      coverListeners.add(fn);
      return () => coverListeners.delete(fn);
    },
    () => cover,
    () => cover,
  );
let shownResolve: (() => void) | null = null;
/** <RemountCover> drew the picture: the change can go ahead under it. */
export const coverShown = () => {
  shownResolve?.();
  shownResolve = null;
};
/** <RemountCover> finished fading the picture out. */
export const coverGone = () => setCover({ uri: null, fading: false });

async function freezeNative() {
  const view = target?.current;
  if (!view) return;
  try {
    const uri = await captureRef(view, { format: 'jpg', quality: 0.92, result: 'tmpfile' });
    thaw();
    revealed = false;
    pageReady = false;
    await new Promise<void>((resolve) => {
      shownResolve = resolve;
      setCover({ uri, fading: false });
      // Never hold the change back for long if the picture does not report that it is drawn.
      setTimeout(resolve, 400);
    });
    nativeFrozen = true;
    thawTimer = setTimeout(thaw, 1800);
  } catch {
    // No picture (the view is gone, or capture failed): the change simply happens without the fade.
  }
}
let nativeFrozen = false;

/** Keeps a picture of the current page on top while the app remounts underneath (web only). */
function freeze() {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return;
  const root = document.getElementById('root');
  if (!root) return;
  thaw();
  revealed = false;
  pageReady = false;
  const copy = root.cloneNode(true) as HTMLElement;
  copy.removeAttribute('id');
  copy.setAttribute('aria-hidden', 'true');
  // Same box as #root (index.html styles it by id, which the copy can't keep), pinned on top.
  copy.style.cssText = 'position:fixed;inset:0;display:flex;z-index:2147483647;pointer-events:none;';
  document.body.appendChild(copy);
  // cloneNode doesn't carry scroll positions: copy them so the picture matches what was on screen.
  const from = root.querySelectorAll<HTMLElement>('*');
  const to = copy.querySelectorAll<HTMLElement>('*');
  from.forEach((el, i) => {
    const twin = to[i];
    if (twin && (el.scrollTop || el.scrollLeft)) {
      twin.scrollTop = el.scrollTop;
      twin.scrollLeft = el.scrollLeft;
    }
  });
  frozen = copy;
  // Never leave the picture up if the new page doesn't report back.
  thawTimer = setTimeout(thaw, 1500);
}

// The picture goes away once the app is visible again and, on Settings, back at its old spot.
let revealed = false;
let pageReady = false;

/** The remounted app is visible again; `onSettings`: Settings will report when it has scrolled back. */
export function appRevealed(onSettings: boolean) {
  revealed = true;
  if (!onSettings || pageReady) thaw();
}

/** Settings is back at its old scroll position. */
export function settingsRestored() {
  pageReady = true;
  if (revealed) thaw();
}

/** How long the old picture takes to fade into the new page (a theme or accent change cross-fades). */
export const FADE_MS = 360;

/**
 * Removes the picture once the new page is drawn under it: it fades out, so a theme, accent or
 * language change melts into the new look instead of switching in one frame (user request). With
 * reduced motion it goes at once.
 */
function thaw() {
  if (thawTimer) clearTimeout(thawTimer);
  thawTimer = null;
  if (nativeFrozen) {
    nativeFrozen = false;
    // <RemountCover> fades it (or drops it at once with reduced motion) and calls coverGone.
    if (cover.uri) setCover({ uri: cover.uri, fading: true });
  }
  const copy = frozen;
  frozen = null;
  if (!copy) return;
  const still = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (still) return copy.remove();
      copy.style.transition = `opacity ${FADE_MS}ms cubic-bezier(0.4, 0, 0.2, 1)`;
      copy.style.opacity = '0';
      setTimeout(() => copy.remove(), FADE_MS + 40);
    }),
  );
}

/**
 * Call right before an action that remounts the app, and make the change when it resolves: on a
 * phone the picture of the old screen has to be up first (the web takes its copy at once).
 */
export const markRemount = (): Promise<void> => {
  restoreOffset = offset;
  restoreUntil = Date.now() + 4000;
  if (Platform.OS === 'web') {
    freeze();
    return Promise.resolve();
  }
  return freezeNative();
};

/** Where to scroll a freshly mounted Settings page: the old offset right after a remount, else the top. */
export const settingsScrollToRestore = () => (Date.now() < restoreUntil ? restoreOffset : 0);
