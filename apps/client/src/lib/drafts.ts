// Per-conversation composer drafts. Kept in memory (so switching chats is instant) and persisted
// through lib/storage (localStorage on web/desktop, SecureStore on native) with a short debounce.
// They also follow the account to its other devices (Flock Issues): a change is sent a moment after the
// typing stops, and the last one wins. What could not be sent yet is remembered and goes on the next connection.
import { useSyncExternalStore } from 'react';

import { api } from './api';
import { getItem, setItem } from './storage';

const KEY = 'flock.drafts';
// When each draft was started: the chat list moves a chat with a draft up to that time.
const TIMES_KEY = 'flock.draftTimes';
const MAX_ENTRIES = 100;
const MAX_LENGTH = 10_000;
const SAVE_DELAY = 400;
/** Chats whose text here the server doesn't have yet. */
const UNSENT_KEY = 'flock.draftsUnsent';
const SEND_DELAY = 1000;
/** Tells this app's own changes from another device's when they come back. */
const ME = Math.random().toString(36).slice(2);

export type ServerDraft = { conversationId: string; text: string; startedAt: number; from?: string };

export type Drafts = Record<string, string>;

let drafts: Drafts = {};
let times: Record<string, number> = {};
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((fn) => fn());

const sanitize = (value: unknown): Drafts => {
  if (!value || typeof value !== 'object') return {};
  const out: Drafts = {};
  for (const [id, text] of Object.entries(value as Record<string, unknown>)) {
    if (typeof text === 'string' && text.length > 0) out[id] = text.slice(0, MAX_LENGTH);
  }
  return out;
};

let unsent = new Set<string>();
/** Set while signed in and connected once: whether a chat's draft may be sent. */
let goes: ((conversationId: string) => boolean) | null = null;
const sendTimers = new Map<string, ReturnType<typeof setTimeout>>();
const sending = new Set<string>();

async function load() {
  try {
    const raw = await getItem(KEY);
    // Anything typed before storage finished loading wins over the stored copy.
    if (raw) drafts = { ...sanitize(JSON.parse(raw)), ...drafts };
    const rawTimes = await getItem(TIMES_KEY);
    if (rawTimes) {
      const parsed = JSON.parse(rawTimes) as Record<string, unknown>;
      for (const [id, at] of Object.entries(parsed)) if (typeof at === 'number' && drafts[id] && !times[id]) times = { ...times, [id]: at };
    }
    const rawUnsent = await getItem(UNSENT_KEY);
    // None kept yet: drafts from before they were shared, which no other device has.
    const waiting = rawUnsent ? (JSON.parse(rawUnsent) as unknown) : Object.keys(drafts);
    if (Array.isArray(waiting)) unsent = new Set([...unsent, ...waiting.filter((id): id is string => typeof id === 'string')]);
  } catch {
    // Corrupt or unavailable storage: start empty.
  }
  emit();
}

const ready = load();

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const entries = Object.entries(drafts);
    // Drop the oldest conversations if the map grows too large.
    const trimmed = entries.length > MAX_ENTRIES ? Object.fromEntries(entries.slice(-MAX_ENTRIES)) : drafts;
    // Storage may be unavailable or size-limited (native keystore): drafts must never break the app.
    void Promise.resolve(setItem(KEY, Object.keys(trimmed).length ? JSON.stringify(trimmed) : null)).catch(() => {});
    const keptTimes = Object.fromEntries(Object.entries(times).filter(([id]) => id in trimmed));
    void Promise.resolve(setItem(TIMES_KEY, Object.keys(keptTimes).length ? JSON.stringify(keptTimes) : null)).catch(() => {});
    void Promise.resolve(setItem(UNSENT_KEY, JSON.stringify([...unsent].slice(-MAX_ENTRIES)))).catch(() => {});
  }, SAVE_DELAY);
}

export const getDraft = (conversationId: string): string => drafts[conversationId] ?? '';

export function setDraft(conversationId: string, text: string) {
  const value = text.slice(0, MAX_LENGTH);
  if ((drafts[conversationId] ?? '') === value) return;
  unsent.add(conversationId);
  write(conversationId, value);
  // Sent or cleared: the other devices drop it at once.
  sendLater(conversationId, value ? SEND_DELAY : 0);
}

function write(conversationId: string, value: string, startedAt = Date.now()) {
  if (value) {
    if (!drafts[conversationId]) times = { ...times, [conversationId]: startedAt };
    drafts = { ...drafts, [conversationId]: value };
  } else {
    const next = { ...drafts };
    delete next[conversationId];
    drafts = next;
    const nextTimes = { ...times };
    delete nextTimes[conversationId];
    times = nextTimes;
  }
  emit();
  scheduleSave();
}

function sendLater(conversationId: string, delay: number) {
  clearTimeout(sendTimers.get(conversationId));
  sendTimers.set(conversationId, setTimeout(() => void send(conversationId), delay));
}

async function send(conversationId: string) {
  clearTimeout(sendTimers.get(conversationId));
  sendTimers.delete(conversationId);
  // One at a time per chat, so an older text never lands after a newer one.
  if (!unsent.has(conversationId) || sending.has(conversationId) || !goes?.(conversationId)) return;
  const text = getDraft(conversationId);
  sending.add(conversationId);
  try {
    await api.saveDraft(conversationId, text, ME);
    if (getDraft(conversationId) === text) {
      unsent.delete(conversationId);
      scheduleSave();
    } else sendLater(conversationId, 0);
  } catch {
    // Offline, or an older server: it stays unsent until the next connection.
  } finally {
    sending.delete(conversationId);
  }
}

/** On every connection: takes the server's drafts, then sends the ones changed here meanwhile. */
export async function syncDrafts(mayGo: (conversationId: string) => boolean) {
  goes = mayGo;
  await ready;
  let list: ServerDraft[];
  try {
    list = await api.drafts();
  } catch {
    return;
  }
  if (goes !== mayGo) return;
  const there = new Set(list.map((d) => d.conversationId));
  for (const id of Object.keys(drafts)) if (!there.has(id) && !unsent.has(id) && mayGo(id)) write(id, '');
  list.forEach(receiveDraft);
  for (const id of [...unsent]) void send(id);
}

/** Signed out: nothing is sent any more. */
export function stopDrafts() {
  goes = null;
  sendTimers.forEach((timer) => clearTimeout(timer));
  sendTimers.clear();
}

/** A draft from another device of mine. What was typed here and not sent yet wins. */
export function receiveDraft(draft: ServerDraft) {
  const { conversationId, text, startedAt, from } = draft;
  if (from === ME || unsent.has(conversationId) || getDraft(conversationId) === text) return;
  write(conversationId, text, startedAt);
}

// Leaving for the other device right after typing: don't wait for the pause.
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') for (const id of [...sendTimers.keys()]) void send(id);
  });
}

export function clearDraft(conversationId: string) {
  setDraft(conversationId, '');
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** Every unsent draft (conversationId -> text), for the chat list. */
export function useAllDrafts(): Drafts {
  return useSyncExternalStore(subscribe, () => drafts, () => drafts);
}

/** When each draft was started (conversationId -> ms). */
export function useDraftTimes(): Record<string, number> {
  return useSyncExternalStore(subscribe, () => times, () => times);
}

/** Current draft for a conversation; re-renders when it changes or when storage finishes loading. */
export function useDraft(conversationId: string): string {
  return useSyncExternalStore(
    subscribe,
    () => drafts[conversationId] ?? '',
    () => drafts[conversationId] ?? '',
  );
}
