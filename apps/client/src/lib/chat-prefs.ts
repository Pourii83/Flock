import { useSyncExternalStore } from 'react';

import { getItem, setItem } from './storage';

// Small per-device preferences for the chat list. Stored locally (like the theme mode): they are
// about how this device is handled, not about the account.

/** The folders above the chat list, in tab order (a swipe steps through them). */
export type ChatFolder = 'all' | 'unread' | 'people' | 'groups' | 'channels' | 'secret';
export const CHAT_FOLDERS: ChatFolder[] = ['all', 'unread', 'people', 'groups', 'channels', 'secret'];
export const FOLDER_LABEL: Record<ChatFolder, string> = { all: 'All', unread: 'Unread', people: 'People', groups: 'Groups', channels: 'Channels', secret: 'Secret' };

/** The emoji offered first: the message menu's row, and the choices for the quick reaction. */
export const QUICK_REACTIONS = ['❤️', '👍', '😂', '😢', '🙏', '👎'] as const;

const HIDDEN_FOLDERS_KEY = 'flock.folders.hidden';
const FOLDER_ORDER_KEY = 'flock.folders.order';
const QUICK_REACTION_KEY = 'flock.quickReaction';
const SWIPE_LOOP_KEY = 'flock.swipeLoop';
const AUTO_DOWNLOAD_PHOTOS_KEY = 'flock.autoDownload.photos';
const AUTO_DOWNLOAD_VIDEOS_KEY = 'flock.autoDownload.videos';
const CALL_AUTO_HIDE_KEY = 'flock.call.autoHide';
let folderOrder = CHAT_FOLDERS;
let folders = CHAT_FOLDERS;
let quickReaction = '👍';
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

/** The folders this device shows; "All" is always one of them. */
export const getChatFolders = () => folders;
/** Every folder, shown or not, in this device's order; "All" is always first. */
export const getFolderOrder = () => folderOrder;
/** The reaction a double click (a double tap on phones) puts on a message. */
export const getQuickReaction = () => quickReaction;
const showAllBut = (hidden: string[]) => folderOrder.filter((folder) => folder === 'all' || !hidden.includes(folder));

export async function loadChatPrefs() {
  const [loop, photos, videos, autoHide, hidden, order, reaction] = await Promise.all([
    getItem(SWIPE_LOOP_KEY),
    getItem(AUTO_DOWNLOAD_PHOTOS_KEY),
    getItem(AUTO_DOWNLOAD_VIDEOS_KEY),
    getItem(CALL_AUTO_HIDE_KEY),
    getItem(HIDDEN_FOLDERS_KEY),
    getItem(FOLDER_ORDER_KEY),
    getItem(QUICK_REACTION_KEY),
  ]);
  // A folder the saved order doesn't know (a newer version's) goes last.
  const saved = (order ?? '').split(',');
  const place = (folder: ChatFolder) => (folder === 'all' ? -1 : saved.includes(folder) ? saved.indexOf(folder) : saved.length);
  folderOrder = [...CHAT_FOLDERS].sort((a, b) => place(a) - place(b));
  quickReaction = reaction || '👍';
  folders = showAllBut((hidden ?? '').split(','));
  callAutoHide = autoHide !== '0';
  swipeLoop = loop === '1';
  autoDownloadPhotos = photos !== '0';
  autoDownloadVideos = videos !== '0';
  listeners.forEach((fn) => fn());
}

export async function setFolderShown(folder: ChatFolder, shown: boolean) {
  const hidden = CHAT_FOLDERS.filter((f) => (f === folder ? !shown : !folders.includes(f)));
  folders = showAllBut(hidden);
  listeners.forEach((fn) => fn());
  await setItem(HIDDEN_FOLDERS_KEY, hidden.join(','));
}

/** Moves a folder one place up (-1) or down (1); "All" keeps the first one. */
export async function moveFolder(folder: ChatFolder, by: -1 | 1) {
  const from = folderOrder.indexOf(folder);
  const to = from + by;
  if (from < 1 || to < 1 || to >= folderOrder.length) return;
  const next = [...folderOrder];
  [next[from], next[to]] = [next[to], next[from]];
  folderOrder = next;
  folders = next.filter((f) => folders.includes(f));
  listeners.forEach((fn) => fn());
  await setItem(FOLDER_ORDER_KEY, next.join(','));
}

export function useFolderOrder() {
  return useSyncExternalStore(subscribe, getFolderOrder, getFolderOrder);
}

export async function setQuickReaction(emoji: string) {
  quickReaction = emoji;
  listeners.forEach((fn) => fn());
  await setItem(QUICK_REACTION_KEY, emoji);
}

export function useQuickReaction() {
  return useSyncExternalStore(subscribe, getQuickReaction, getQuickReaction);
}

export function useChatFolders() {
  return useSyncExternalStore(subscribe, getChatFolders, getChatFolders);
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
