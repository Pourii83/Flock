// The Windows app's own buttons under its picture in the taskbar, for the voice message or song that plays
// (apps/desktop/taskbar-player.js). Elsewhere, and in an app from before them, this does nothing.
import { getVoice, skipVoice, subscribeVoice, toggleVoice } from '@/state/voice';
import { t } from './i18n';

type Bridge = {
  platform?: string;
  setTaskbarPlayer?: (state: { playing: boolean; labels: Record<'back' | 'toggle' | 'forward', string> } | null) => Promise<boolean>;
  onTaskbarPlayer?: (fn: (action: string) => void) => void;
};

let listening = false;

/** Returns what takes the buttons away (signing out). */
export function startTaskbarPlayer() {
  const bridge = typeof window === 'undefined' ? undefined : (window as { flockDesktop?: Bridge }).flockDesktop;
  if (bridge?.platform !== 'win32' || !bridge.setTaskbarPlayer) return undefined;
  if (!listening) {
    listening = true;
    bridge.onTaskbarPlayer?.((action) => {
      if (action === 'toggle') toggleVoice();
      else if (action === 'back') skipVoice(-10);
      else if (action === 'forward') skipVoice(10);
    });
  }
  let shown = '';
  // The player reports its clock many times a second: only what the buttons show is passed on.
  const show = () => {
    const voice = getVoice();
    const next = !voice ? '' : voice.playing ? 'playing' : 'paused';
    if (next === shown) return;
    shown = next;
    void bridge.setTaskbarPlayer!(
      voice && { playing: voice.playing, labels: { back: t('Back 10 seconds'), toggle: voice.playing ? t('Pause') : t('Play'), forward: t('Forward 10 seconds') } },
    );
  };
  const stop = subscribeVoice(show);
  show();
  return () => {
    stop();
    void bridge.setTaskbarPlayer!(null);
  };
}
