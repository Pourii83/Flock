import { useSyncExternalStore } from 'react';

import { getItem, setItem } from './storage';

// Small per-device preferences for the chat list. Stored locally (like the theme mode): they are
// about how this device is handled, not about the account.

const SWIPE_LOOP_KEY = 'flock.swipeLoop';
const AUTO_DOWNLOAD_PHOTOS_KEY = 'flock.autoDownload.photos';
const AUTO_DOWNLOAD_VIDEOS_KEY = 'flock.autoDownload.videos';
const CALL_AUTO_HIDE_KEY = 'flock.call.autoHide';
let swipeLoop = false;
let callAutoHide = true;
let autoDownloadPhotos = true;
let autoDownloadVideos = true;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** Phones: swiping past the last chat filter wraps around to the first (and back). Off by default. */
export const getSwipeLoop = () => swipeLoop;
/** Whether photos in chat load automatically (true by default). */
export const getAutoDownloadPhotos = () => autoDownloadPhotos;
/** Whether video thumbnails/previews in chat load automatically (true by default). */
export const getAutoDownloadVideos = () => autoDownloadVideos;
/** In a call showing a shared screen, the controls fade away after a few seconds (on by default). */
export const getCallAutoHide = () => callAutoHide;

export async function loadChatPrefs() {
  const [loop, photos, videos, autoHide] = await Promise.all([
    getItem(SWIPE_LOOP_KEY),
    getItem(AUTO_DOWNLOAD_PHOTOS_KEY),
    getItem(AUTO_DOWNLOAD_VIDEOS_KEY),
    getItem(CALL_AUTO_HIDE_KEY),
  ]);
  callAutoHide = autoHide !== '0';
  swipeLoop = loop === '1';
  autoDownloadPhotos = photos !== '0';
  autoDownloadVideos = videos !== '0';
  listeners.forEach((fn) => fn());
}

export async function setSwipeLoop(next: boolean) {
  swipeLoop = next;
  listeners.forEach((fn) => fn());
  await setItem(SWIPE_LOOP_KEY, next ? '1' : '0');
}

export async function setAutoDownloadPhotos(next: boolean) {
  autoDownloadPhotos = next;
  listeners.forEach((fn) => fn());
  await setItem(AUTO_DOWNLOAD_PHOTOS_KEY, next ? '1' : '0');
}

export async function setAutoDownloadVideos(next: boolean) {
  autoDownloadVideos = next;
  listeners.forEach((fn) => fn());
  await setItem(AUTO_DOWNLOAD_VIDEOS_KEY, next ? '1' : '0');
}

export async function setCallAutoHide(next: boolean) {
  callAutoHide = next;
  listeners.forEach((fn) => fn());
  await setItem(CALL_AUTO_HIDE_KEY, next ? '1' : '0');
}

export function useCallAutoHide() {
  return useSyncExternalStore(subscribe, getCallAutoHide, getCallAutoHide);
}

export function useSwipeLoop() {
  return useSyncExternalStore(subscribe, getSwipeLoop, getSwipeLoop);
}

export function useAutoDownloadPhotos() {
  return useSyncExternalStore(subscribe, getAutoDownloadPhotos, getAutoDownloadPhotos);
}

export function useAutoDownloadVideos() {
  return useSyncExternalStore(subscribe, getAutoDownloadVideos, getAutoDownloadVideos);
}
