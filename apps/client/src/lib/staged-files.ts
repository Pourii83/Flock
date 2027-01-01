// Files waiting in a chat's message box (pasted, dropped or picked) and the upload they turn into. Kept by
// chat and outside the box, so going to another chat and back loses neither, like the text's draft
// (Flock Issues). Only while the app is open: the files themselves aren't stored anywhere.
import type { DocumentPickerAsset } from 'expo-document-picker';
import { useSyncExternalStore } from 'react';

export type StagedItem = { asset: DocumentPickerAsset; preview: string | null };
export type StagedUpload = { /** 0..1 */ progress: number; controller: AbortController };

const NONE: StagedItem[] = [];
const files = new Map<string, StagedItem[]>();
const uploads = new Map<string, StagedUpload>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

const release = (item: StagedItem) => {
  if (item.preview?.startsWith('blob:') && typeof URL !== 'undefined') URL.revokeObjectURL(item.preview);
};

export const getStaged = (conversationId: string) => files.get(conversationId) ?? NONE;

/** Replaces a chat's waiting files; the previews of the ones left out are let go. */
export function setStaged(conversationId: string, next: StagedItem[]) {
  getStaged(conversationId).forEach((item) => {
    if (!next.includes(item)) release(item);
  });
  if (next.length) files.set(conversationId, next);
  else files.delete(conversationId);
  emit();
}

export function setStagedUpload(conversationId: string, upload: StagedUpload | null) {
  if (upload) uploads.set(conversationId, upload);
  else uploads.delete(conversationId);
  emit();
}

/** Signed out: the next account on this device sees none of it. */
export function clearAllStaged() {
  uploads.forEach((upload) => upload.controller.abort());
  uploads.clear();
  files.forEach((list) => list.forEach(release));
  files.clear();
  emit();
}

export function useStaged(conversationId: string) {
  const read = () => getStaged(conversationId);
  return useSyncExternalStore(subscribe, read, read);
}

export function useStagedUpload(conversationId: string) {
  const read = () => uploads.get(conversationId) ?? null;
  return useSyncExternalStore(subscribe, read, read);
}
