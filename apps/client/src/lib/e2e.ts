// End-to-end encryption for secret chats.
//
// Every device makes its own Curve25519 key pair (NaCl box). Only the public half goes to the server;
// the secret half stays in this device's storage (OS keystore on phones, browser storage on the web).
// A secret chat is bound to one device on each side, and messages are sealed with
// XSalsa20-Poly1305 between those two keys, so the server only ever stores ciphertext.
//
// That is v1, here for the chats that began with it. New secret chats are
// v2 (e2e2/secret.ts); what the screens ask below answers for both.
import * as ExpoCrypto from 'expo-crypto';
import { useSyncExternalStore } from 'react';
import nacl from 'tweetnacl';

import { api } from './api';
import { fromBase64, toBase64, utf8 } from './base64';
import { getApiUrl } from './config';
import { deviceSince, keepV2, onSecretChange, safetyBytes, statusV2, useSecretChanges, myV2Device, type V2Status } from './e2e2/secret';
import { t } from './i18n';
import { getItem, setItem } from './storage';
import type { Conversation } from './types';

nacl.setPRNG((out, n) => {
  const bytes = ExpoCrypto.getRandomBytes(n);
  for (let i = 0; i < n; i++) out[i] = bytes[i]!;
});

export { fromBase64, toBase64 };

// ---------- this device ----------

export type DeviceIdentity = { id: string; publicKey: string; secretKey: string };

let device: DeviceIdentity | null = null;
let deviceUser: string | null = null;
const listeners = new Set<() => void>();
export const onDeviceChange = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

// One identity per account per server on this device. SecureStore keys allow only [A-Za-z0-9._-].
const storageKey = (userId: string) => `flock.device.${getApiUrl().replace(/[^A-Za-z0-9._-]/g, '_')}.${userId}`;

export const getDevice = () => device;

// ---------- remembered keys ----------

// The key of the other device in each secret chat, as first seen here. A secret chat belongs to the
// same two devices for good, so a different key later (or none, or the chat turning into a normal
// one) means someone between us is trying to read it: the chat stops instead of using the new key.
let pins: Record<string, string> = {};
const pinsKey = (userId: string) => `${storageKey(userId)}.peers`;
/** Enough of the key to tell any two apart (132 bits), kept short for phones' small secure storage. */
const pinOf = (key: string) => key.slice(0, 22);

function parsePins(saved: string | null): Record<string, string> {
  try {
    const value = saved ? JSON.parse(saved) : null;
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

let pinWrites: Promise<unknown> = Promise.resolve();
function pin(conversationId: string, key: string) {
  const userId = deviceUser;
  if (!userId) return;
  pins[conversationId] = pinOf(key);
  // One write at a time, over what is stored now: another tab may have added its own.
  pinWrites = pinWrites
    .then(async () => {
      const stored = parsePins(await getItem(pinsKey(userId)));
      await setItem(pinsKey(userId), JSON.stringify({ [conversationId]: pinOf(key), ...stored }));
    })
    .catch(() => {});
}

/** A chat this device knows as secret stays secret, whatever the server now says it is. */
export function keepSecret(c: Conversation): Conversation {
  const kept = keepV2(c);
  if (kept !== c) return kept;
  if (c.secret || !pins[c.id]) return c;
  return { ...c, secret: { initiatorUserId: '', initiatorDeviceId: null, initiatorKey: null, recipientDeviceId: null, recipientKey: null } };
}

/** Loads this device's identity for `userId` if it has one (doesn't create it). */
export async function loadDevice(userId: string) {
  deviceUser = userId;
  const [saved, savedPins] = await Promise.all([getItem(storageKey(userId)), getItem(pinsKey(userId))]);
  if (deviceUser !== userId) return null;
  pins = { ...parsePins(savedPins), ...(device ? pins : {}) };
  try {
    device = saved ? (JSON.parse(saved) as DeviceIdentity) : null;
  } catch {
    device = null;
  }
  listeners.forEach((fn) => fn());
  return device;
}

export function forgetLoadedDevice() {
  device = null;
  deviceUser = null;
  pins = {};
  shared.clear();
}

/** This device's identity, created and registered with the server on first use. */
export async function ensureDevice(userId: string) {
  if (device && deviceUser === userId) return device;
  const existing = await loadDevice(userId);
  if (existing) return existing;
  const pair = nacl.box.keyPair();
  const publicKey = toBase64(pair.publicKey);
  const { id } = await api.registerDevice(publicKey);
  device = { id, publicKey, secretKey: toBase64(pair.secretKey) };
  deviceUser = userId;
  await setItem(storageKey(userId), JSON.stringify(device));
  listeners.forEach((fn) => fn());
  return device;
}

// ---------- secret chats ----------

/**
 * Where a secret chat stands on this device:
 * - ready: both device keys are known and one of them is this device's
 * - waiting: I started it here; the other person hasn't accepted yet
 * - invite: someone started it with me and no device of mine has accepted yet
 * - elsewhere: it belongs to another of my devices (or this device lost its keys)
 * - changed: the other side's key is not the one this chat started with; nothing is sent or opened
 */
export type SecretStatus = V2Status | { state: 'ready'; v?: 1; peerKey: string } | { state: 'waiting' | 'invite' | 'elsewhere' | 'changed' };

export function secretStatus(c: Conversation, meId: string | undefined): SecretStatus | null {
  if (c.secret?.version === 2) return statusV2(c);
  const status = reportedStatus(c, meId);
  const pinned = device ? pins[c.id] : undefined;
  if (pinned) return status?.state === 'ready' && pinOf(status.peerKey) === pinned ? status : { state: 'changed' };
  if (status?.state === 'ready') pin(c.id, status.peerKey);
  return status;
}

/** Where the chat stands according to the server alone. */
function reportedStatus(c: Conversation, meId: string | undefined): Exclude<SecretStatus, V2Status> | { state: 'elsewhere' | 'changed' } | null {
  const s = c.secret;
  if (!s) return null;
  const mine = device;
  if (mine && s.initiatorDeviceId === mine.id) return s.recipientKey ? { state: 'ready', peerKey: s.recipientKey } : { state: 'waiting' };
  if (mine && s.recipientDeviceId === mine.id && s.initiatorKey) return { state: 'ready', peerKey: s.initiatorKey };
  if (!s.recipientDeviceId && s.initiatorUserId !== meId) return { state: 'invite' };
  return { state: 'elsewhere' };
}

/** Re-renders when this device's key loads or is created. */
export function useDevice() {
  return useSyncExternalStore(onDeviceChange, getDevice, getDevice);
}

/** secretStatus() that updates when the device key arrives. */
export function useSecretStatus(c: Conversation | undefined, meId: string | undefined) {
  'use no memo'; // the answer also depends on what these two watch, which React's compiler can't see
  useDevice();
  useSecretChanges();
  return c ? secretStatus(c, meId) : null;
}

const shared = new Map<string, Uint8Array>();
function sharedKey(peerKey: string) {
  if (!device) throw new Error('no device key');
  const id = `${device.id}:${peerKey}`;
  let key = shared.get(id);
  if (!key) {
    key = nacl.box.before(fromBase64(peerKey), fromBase64(device.secretKey));
    shared.set(id, key);
  }
  return key;
}

/** Seals a message for the other device: `{"v":1,"n":nonce,"c":ciphertext}`. */
export function encryptText(text: string, peerKey: string) {
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const sealed = nacl.box.after(utf8.encode(text), nonce, sharedKey(peerKey));
  return JSON.stringify({ v: 1, n: toBase64(nonce), c: toBase64(sealed) });
}

/** Opens a sealed message, or null if it isn't one or this device can't read it. */
export function decryptText(body: string, peerKey: string) {
  try {
    const envelope = JSON.parse(body);
    if (envelope?.v !== 1) return null;
    const opened = nacl.box.open.after(fromBase64(envelope.c), fromBase64(envelope.n), sharedKey(peerKey));
    return opened ? utf8.decode(opened) : null;
  } catch {
    return null;
  }
}

const SAFETY_EMOJIS = [
  '🔒', '🔑', '🛡️', '🌟', '🔥', '🍀', '🚀', '🎨',
  '🎵', '🦊', '🐳', '🦋', '🌙', '☀️', '⚡', '🌈',
  '💎', '🧭', '⚓', '🔔', '🎈', '🎁', '🍎', '🍋',
  '🍓', '🍒', '🥑', '🌵', '🌲', '🌸', '🌻', '🌊',
  '🏔️', '🏝️', '🛸', '🎯', '🧩', '🎲', '🎸', '📷',
  '📚', '✏️', '📌', '🧪', '🔭', '🪐', '🦉', '🐝',
  '🐢', '🐙', '🦄', '🐼', '🦁', '🐸', '🐧', '🦜',
  '☕', '🥐', '🍕', '🍉', '🏆', '💡', '⚙️', '❤️',
];

/**
 * Ten emojis from the two devices' keys (the same on both sides), compared to be sure nobody swapped
 * the keys. Emojis only, no number code (user request): ten from 64 carry 60 bits, so faking a key
 * pair that shows the same ten is out of reach (five, as before beside the code, were only 30).
 */
export function safetyEmojis(keyA: string, keyB: string) {
  const [first, second] = [keyA, keyB].sort();
  return emojisOf(nacl.hash(utf8.encode(`${first}|${second}`)));
}

/** The emojis of a secret chat on this device; null while they can't be told. */
export function chatEmojis(c: Conversation, status: SecretStatus): string[] | null {
  if (c.secret?.version === 2) {
    const bytes = safetyBytes(c);
    return bytes && emojisOf(bytes);
  }
  return device && status.state === 'ready' && 'peerKey' in status ? safetyEmojis(device.publicKey, status.peerKey) : null;
}

function emojisOf(digest: Uint8Array) {
  const out: string[] = [];
  for (let i = 0; i < 10; i++) out.push(SAFETY_EMOJIS[digest[i]! % SAFETY_EMOJIS.length]!);
  return out;
}

/** Starts a secret chat, on all devices of both people. */
export async function startSecretChat(userId: string) {
  const mine = await myV2Device();
  // The keys aren't there yet, or the server is from before v2.
  if (!mine) throw new Error(t('Secret chats aren’t ready on this device. Try again shortly, or update the server.'));
  return api.createSecretConversation(userId, mine);
}

export { deviceSince, onSecretChange };
