// My messages waiting to be sent later, by chat (Flock Issues). The server keeps and sends them; this holds
// what the open chats show, and asks again whenever the server says it changed.
import { useEffect, useSyncExternalStore } from 'react';

import { api } from './api';

export type ScheduledMessage = { id: string; conversationId: string; body: string; sendAt: number; createdAt: number; /** It was due but wasn't allowed any more (left, blocked, no longer an admin). */ failed: boolean };

const NONE: ScheduledMessage[] = [];
let lists: Record<string, ScheduledMessage[]> = {};
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
const asked = new Map<string, number>();

export async function loadScheduled(conversationId: string) {
  // The latest answer wins when several are under way.
  const turn = (asked.get(conversationId) ?? 0) + 1;
  asked.set(conversationId, turn);
  // An older server doesn't know them: none then.
  const list = await api.scheduled(conversationId).catch(() => null);
  if (!list || asked.get(conversationId) !== turn) return;
  lists = { ...lists, [conversationId]: list };
  listeners.forEach((fn) => fn());
}

/** Something changed on the server; chats nobody opened yet are read when they are. */
export function scheduledChanged(conversationId: string) {
  if (asked.has(conversationId)) void loadScheduled(conversationId);
}

/** Connected again: what was sent or changed meanwhile. */
export const refreshScheduled = () => [...asked.keys()].forEach((id) => void loadScheduled(id));

export function clearScheduled() {
  asked.clear();
  lists = {};
  listeners.forEach((fn) => fn());
}

export function useScheduled(conversationId: string, enabled: boolean) {
  useEffect(() => {
    if (enabled) void loadScheduled(conversationId);
  }, [conversationId, enabled]);
  const read = () => lists[conversationId] ?? NONE;
  return useSyncExternalStore(subscribe, read, read);
}
