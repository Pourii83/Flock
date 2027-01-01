// My own GIFs for the emoji panel (Flock Issues). They live on the server, so every device of mine has them;
// this keeps the list for the session once the panel was opened.
import type { DocumentPickerAsset } from 'expo-document-picker';
import { useEffect, useSyncExternalStore } from 'react';

import { api } from './api';

export type Gif = { id: string; url: string; size: number; width: number; height: number; /** A silent MP4 that plays like a GIF. */ video?: boolean };

const shortName = (gif: Gif) => `gif-${gif.id.slice(0, 8)}`;
/** What a GIF of mine is called and is, when this device sends the file itself (secret chats). */
export const gifFile = (gif: Gif) => (gif.video ? { name: `${shortName(gif)}.mp4`, mimeType: 'video/mp4' } : { name: 'animation.gif', mimeType: 'image/gif' });
/** A sent MP4 that is a GIF: the name says so (the server and gifFile give it), and older apps still see a video. */
export const isGifVideo = (a: { name: string; mimeType: string }) => a.mimeType === 'video/mp4' && /^gif-[0-9a-f]{8}\.mp4$/.test(a.name);
export type GifList = { items: Gif[]; /** Bytes, of `limit`. */ used: number; limit: number };

let list: GifList | null = null;
let wanted = false;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
const put = (next: GifList | null) => {
  list = next;
  listeners.forEach((fn) => fn());
};

let turn = 0;
/** Reads the list again, when something here has shown it. The latest answer wins. */
export async function loadGifs() {
  if (!wanted) return;
  const mine = ++turn;
  const next = await api.gifs();
  if (mine === turn && wanted) put(next);
}

const change = async (work: Promise<GifList>) => {
  const next = await work;
  turn++;
  wanted = true;
  put(next);
};
export const addGif = (asset: DocumentPickerAsset) => change(api.addGif(asset));
export const addGifFromMessage = (messageId: string) => change(api.addGifFromMessage(messageId));
export const removeGif = (id: string) => change(api.removeGif(id));

export function clearGifs() {
  wanted = false;
  turn++;
  put(null);
}

/** null until they were read. */
export function useGifs(onError: (error: unknown) => void) {
  useEffect(() => {
    wanted = true;
    loadGifs().catch(onError);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening
  }, []);
  return useSyncExternalStore(subscribe, () => list, () => list);
}
