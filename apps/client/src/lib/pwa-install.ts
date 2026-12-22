// Installing the web app on a phone's home screen (PWA), from a tip on the chat list and from
// Settings → About (Flock Issues). Chrome-based browsers hand over an install prompt, kept by
// index.html; Safari on iPhone has none, so the steps are shown instead.
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

import { confirm } from './confirm';
import { t } from './i18n';

type PromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };
type InstallWindow = Window & { __flockInstallPrompt?: PromptEvent | null; __flockInstalled?: boolean; flockDesktop?: unknown };

const TIP_KEY = 'flock.installTip.dismissed';
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((fn) => fn());
if (Platform.OS === 'web' && typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', () => setTimeout(changed, 0));
  window.addEventListener('appinstalled', () => setTimeout(changed, 0));
}

const win = () => (typeof window === 'undefined' ? null : (window as InstallWindow));

/** Running in a browser tab, not as the installed app (home-screen PWA or the desktop app). */
export function canInstallApp(): boolean {
  const w = win();
  if (Platform.OS !== 'web' || !w || w.flockDesktop || w.__flockInstalled) return false;
  const standalone = w.matchMedia?.('(display-mode: standalone)').matches || (w.navigator as { standalone?: boolean }).standalone === true;
  return !standalone;
}

/** A phone or tablet browser: the tip on the chat list is only for these. */
export function onPhoneBrowser(): boolean {
  const w = win();
  return !!w && canInstallApp() && (w.matchMedia?.('(pointer: coarse)').matches ?? false);
}

export const isIos = () => /iphone|ipad|ipod/i.test(win()?.navigator.userAgent ?? '') || (win()?.navigator.platform === 'MacIntel' && (win()?.navigator.maxTouchPoints ?? 0) > 1);

/** Opens the browser's install prompt, or explains how to add the app where there is none. */
export async function installApp(): Promise<boolean> {
  const w = win();
  const prompt = w?.__flockInstallPrompt;
  if (prompt) {
    w!.__flockInstallPrompt = null;
    await prompt.prompt();
    const { outcome } = await prompt.userChoice.catch(() => ({ outcome: 'dismissed' as const }));
    changed();
    return outcome === 'accepted';
  }
  await confirm(
    t('Install Flock'),
    isIos()
      ? t('In Safari, tap the Share button, then “Add to Home Screen”.')
      : t('Open your browser’s menu and choose “Install app” or “Add to Home screen”.'),
    t('Got it'),
    t('Close'),
    'primary',
  );
  return false;
}

function readDismissed() {
  try {
    return win()?.localStorage.getItem(TIP_KEY) === '1';
  } catch {
    return false;
  }
}

/** Whether the install tip should show: a phone browser, not installed, not closed before. */
export function useInstallTip(): [boolean, () => void] {
  const show = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => onPhoneBrowser() && !readDismissed(),
    () => false,
  );
  const dismiss = () => {
    try {
      win()?.localStorage.setItem(TIP_KEY, '1');
    } catch {
      // Private mode: it just shows again next time.
    }
    changed();
  };
  return [show, dismiss];
}
