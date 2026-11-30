import { useSyncExternalStore } from 'react';

import { getItem, setItem } from './storage';

// Small per-device preferences for the chat list. Stored locally (like the theme mode): they are
// about how this device is handled, not about the account.

const SWIPE_LOOP_KEY = 'flock.swipeLoop';
let swipeLoop = false;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** Phones: swiping past the last chat filter wraps around to the first (and back). Off by default. */
export const getSwipeLoop = () => swipeLoop;

export async function loadChatPrefs() {
  swipeLoop = (await getItem(SWIPE_LOOP_KEY)) === '1';
  listeners.forEach((fn) => fn());
}

export async function setSwipeLoop(next: boolean) {
  swipeLoop = next;
  listeners.forEach((fn) => fn());
  await setItem(SWIPE_LOOP_KEY, next ? '1' : '0');
}

export function useSwipeLoop() {
  return useSyncExternalStore(subscribe, getSwipeLoop, getSwipeLoop);
}
