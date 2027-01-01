// The large emojis of a message move (Flock Issues): each plays once when it comes on screen and again
// when it is tapped. The animations are small vector files that the server keeps (server/src/emoji);
// a device downloads one the first time it is needed and keeps it.
import { useSyncExternalStore } from 'react';

import { ANIMATED } from './animated-emoji-list';
import { getApiUrl } from './config';

/** Raise it when the files on the server change: devices keep them for a year. */
const EMOJI_VERSION = 1;

export type EmojiAnimation = {
  url: string;
  /** The frame that looks like the still emoji: it stands on it, and plays from there around to it. */
  rest: number;
  frames: number;
};

let known: Map<string, [rest: number, frames: number]> | null = null;

/** An emoji's animation, or null for one that has none (it stays still). */
export function emojiAnimation(emoji: string): EmojiAnimation | null {
  known ??= new Map(
    ANIMATED.split(' ').map((entry) => {
      const [key, rest, frames] = entry.split(':');
      return [key!, [Number(rest), Number(frames)]];
    }),
  );
  const key = Array.from(emoji, (c) => c.codePointAt(0)!.toString(16))
    .filter((c) => c !== 'fe0f')
    .join('_');
  const found = known.get(key);
  return found ? { url: `${getApiUrl()}/api/emoji/${EMOJI_VERSION}/${key}.json.gz`, rest: found[0], frames: found[1] } : null;
}

// ---------- which messages are on screen ----------

let onScreen = new Set<string>();
const listeners = new Set<() => void>();

/** The open chat's list says what it shows, so nothing plays (or loads) far outside of it. */
export function setMessagesOnScreen(ids: string[]) {
  onScreen = new Set(ids);
  listeners.forEach((fn) => fn());
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

export const useMessageOnScreen = (id: string) => {
  const read = () => onScreen.has(id);
  return useSyncExternalStore(subscribe, read, read);
};

/** Messages that played already: scrolling back to one doesn't start it again. */
const played = new Set<string>();

export const playedBefore = (id: string) => played.has(id);

let started: number[] = [];

/**
 * True the first time only, and for three messages at once at most: a chat full of large emojis would
 * be too much for a slow phone. The newest come first; the others stand still until they are tapped.
 */
export function firstPlay(id: string) {
  if (played.has(id)) return false;
  played.add(id);
  const now = Date.now();
  started = started.filter((at) => now - at < 2000);
  if (started.length >= 3) return false;
  started.push(now);
  return true;
}
