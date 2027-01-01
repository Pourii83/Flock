// Secret chats v2 in the app: this device's keys on the server, who the devices in a chat are, and sealing
// and opening messages. The rules are in docs/security/e2ee-design.md, the cryptography in chat.ts.
import { useSyncExternalStore } from 'react';

import { api, ApiError } from '../api';
import { getApiUrl } from '../config';
import { t } from '../i18n';
import type { Conversation, SecretDevice } from '../types';
import { begin, openFrom, readSealed, safetyDigest, sealedId, sealFor, withoutSession, type Device, type Sessions } from './chat';
import { openDb, type DeviceDb } from './db';
import { createIdentity, createOneTimePrekeys, createSignedPrekey, publicIdentity, type OneTimePrekey } from './session';

const DAY = 86_400_000;
const ROTATE_MS = 30 * DAY;
/** Replaced signed prekeys stay for sessions started with them and not yet seen here. */
const KEEP_SIGNED_MS = 90 * DAY;
const PREKEYS = 100;
const REFILL_BELOW = 20;
/** How long a list of someone's devices is taken as it is; the server says when one changes. */
const LIST_MS = 60_000;

/** An opened text. `i`: the message it came with, so the server can't show it again as another one. */
type Text = { b: string; u: string; i?: string };
/** `known`: who each device of a person is, as seen first or confirmed since. `chats`: v2 chats and who they are with. */
type People = { known: Record<string, Record<string, string>>; chats: Record<string, string> };

type Running = {
  userId: string;
  db: DeviceDb;
  device: Device;
  people: People;
  lists: Map<string, { at: number; devices: SecretDevice[] }>;
  /** Devices that showed up later (or with another identity): nothing goes to or comes from them until confirmed. */
  unconfirmed: Map<string, Map<string, string>>;
  /** Opened texts, by chat and sealed text. */
  texts: Map<string, Text>;
};

let running: Running | null = null;
let starting: Promise<unknown> | null = null;
/** Counts starts and stops: what was begun for one account must not end up in the next. */
let turn = 0;
let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version++;
  listeners.forEach((fn) => fn());
};
export const onSecretChange = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
/** Re-renders when anything below changes its answer. */
export const useSecretChanges = () => useSyncExternalStore(onSecretChange, () => version, () => version);

const isV2 = (c: Conversation) => c.secret?.version === 2;
const peerOf = (c: Conversation, me: string) => c.members.find((m) => m.id !== me)?.id ?? '';
const chatKey = (id: string) => `chat.${id}`;
const textKey = (chat: string, sealed: { c: string }) => `text.${chat}.${sealedId(sealed)}`;
const notFound = (e: unknown) => e instanceof ApiError && e.status === 404;

// ---------- this device ----------

/** Loads (or makes) this device's v2 keys and sees to it that the server has what others need of them. */
export function startSecret(userId: string) {
  const mine = ++turn;
  running = null;
  starting = (async () => {
    // Servers from before v2 don't know this question; secret chats there stay v1.
    await api.userDevices(userId);
    const db = await openDb(`flock-secret.${getApiUrl().replace(/[^A-Za-z0-9._-]/g, '_')}.${userId}`);
    let device = await db.update<Device | undefined>(['device'], ([d]) => ({ result: d }));
    // A server that can't be asked now is asked again on the next connection; what is here can be read.
    if (!device || !(await publish(db, device).catch(() => true))) {
      // No device yet, or the server no longer has it: its sessions are of no use to a new one.
      if (device) {
        await db.remove('device');
        await db.remove('chat.');
      }
      device = await create(db, userId);
      if (!(await publish(db, device, true))) throw new Error('device not accepted');
    }
    const people = await db.update<People>(['people'], ([p]) => ({ result: p ?? { known: {}, chats: {} } }));
    if (mine !== turn) return;
    running = { userId, db, device, people, lists: new Map(), unconfirmed: new Map(), texts: new Map() };
  })()
    // Without storage (or with an older server) this device has no v2 chats; v1 ones go on.
    .catch(() => {})
    .finally(() => {
      if (mine !== turn) return;
      starting = null;
      changed();
    });
  return starting;
}

let renewedAt = 0;
/** On every connection: starts what couldn't be started before, and now and then renews the keys. */
export async function renewSecret(userId: string) {
  if (starting) return starting;
  const r = running;
  if (!r) return startSecret(userId);
  if (Date.now() - renewedAt < 3_600_000) return;
  renewedAt = Date.now();
  // Newer than what this run started with: the keys used up since are gone from it.
  const device = await r.db.update<Device>(['device'], ([d]) => ({ result: d ?? r.device }));
  await publish(r.db, device).catch(() => (renewedAt = 0));
}

export function stopSecret() {
  renewedAt = 0;
  turn++;
  running = null;
  starting = null;
}

/** Making keys takes a phone some milliseconds each: a few at a time, so the screen keeps moving. */
async function makePrekeys(firstId: number, count: number) {
  const out: OneTimePrekey[] = [];
  while (out.length < count) {
    out.push(...createOneTimePrekeys(firstId + out.length, Math.min(5, count - out.length)));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return out;
}

async function create(db: DeviceDb, userId: string): Promise<Device> {
  const identity = createIdentity();
  const once = await makePrekeys(2, PREKEYS);
  const { id } = await api.registerDevice(identity.agree.publicKey);
  const now = Date.now();
  const device: Device = { userId, deviceId: id, identity, signed: [{ ...createSignedPrekey(identity, 1), at: now }], once, nextId: 2 + PREKEYS, createdAt: now };
  // Another tab may have been faster: then this is the same device as there.
  return db.update<Device>(['device'], ([other]) => (other ? { result: other } : { put: { device }, result: device }));
}

const publicKeys = (list: OneTimePrekey[]) => list.map(({ id, publicKey }) => ({ id, publicKey }));
const putBundle = (d: Device, once: OneTimePrekey[]) => {
  const { id, publicKey, signature } = d.signed[0]!;
  return api.putDeviceBundle(d.deviceId, { identity: publicIdentity(d.identity), signedPrekey: { id, publicKey, signature }, oneTimePrekeys: publicKeys(once) });
};

/** Tells the server this device is in use, and renews its keys there. False when the server has no such device. */
async function publish(db: DeviceDb, device: Device, isNew = false): Promise<boolean> {
  let state: Awaited<ReturnType<typeof api.useDevice>> | null;
  try {
    state = isNew ? null : await api.useDevice(device.deviceId);
  } catch (e) {
    if (!notFound(e)) throw e;
    state = null;
  }
  if (!state) {
    try {
      await putBundle(device, device.once.slice(-PREKEYS));
      return true;
    } catch (e) {
      if (notFound(e)) return false;
      throw e;
    }
  }
  const now = Date.now();
  if (state.signedPrekey?.id !== device.signed[0]!.id || now - device.signed[0]!.at > ROTATE_MS) {
    const next = await db.update<Device>(['device'], ([stored]) => {
      const d: Device = stored;
      const fresh = { ...createSignedPrekey(d.identity, d.nextId), at: now };
      const put = { ...d, nextId: d.nextId + 1, signed: [fresh, ...d.signed.filter((p) => now - p.at < KEEP_SIGNED_MS)] };
      return { put: { device: put }, result: put };
    });
    await putBundle(next, []);
  }
  if (state.oneTimePrekeys < REFILL_BELOW) {
    // Their numbers first: two tabs must not use the same ones.
    const count = PREKEYS - state.oneTimePrekeys;
    const first = await db.update<number>(['device'], ([d]) => ({ put: { device: { ...d, nextId: d.nextId + count } }, result: d.nextId }));
    const more = await makePrekeys(first, count);
    // Kept here before anyone can use them there.
    await db.update<void>(['device'], ([d]) => ({ put: { device: { ...d, once: [...d.once, ...more].slice(-5 * PREKEYS) } }, result: undefined }));
    await api.addPrekeys(device.deviceId, publicKeys(more));
  }
  return true;
}

// ---------- who is in a chat ----------

async function savePeople(r: Running, change: (p: People) => People) {
  r.people = await r.db.update<People>(['people'], ([stored]) => {
    const people = change(stored ?? { known: {}, chats: {} });
    return { put: { people }, result: people };
  });
}

const trust = (r: Running, userId: string, devices: [id: string, sign: string][]) =>
  savePeople(r, (p) => ({ ...p, known: { ...p.known, [userId]: { ...p.known[userId], ...Object.fromEntries(devices) } } }));

/** Asks the server for someone's devices. The first ones seen are taken as theirs; later ones wait to be confirmed. */
async function look(r: Running, userId: string, always = false) {
  const before = r.lists.get(userId);
  if (!always && before && Date.now() - before.at < LIST_MS) return;
  const devices = await api.userDevices(userId);
  r.lists.set(userId, { at: Date.now(), devices });
  const found = devices.map((d): [string, string] => (d.id === r.device.deviceId ? [d.id, r.device.identity.sign.publicKey] : [d.id, d.identity.sign]));
  if (!r.people.known[userId] && found.length) await trust(r, userId, found);
  const known = r.people.known[userId] ?? {};
  const waiting = r.unconfirmed.get(userId) ?? new Map<string, string>();
  for (const [id, sign] of found) {
    if (known[id] === sign) waiting.delete(id);
    else waiting.set(id, sign);
  }
  // A device that is gone and was never confirmed needs no answer any more.
  for (const id of waiting.keys()) if (!found.some(([f]) => f === id)) waiting.delete(id);
  r.unconfirmed.set(userId, waiting);
  changed();
}

/** Loads what a v2 chat needs to know about its two people. Errors (offline) are for the caller. */
async function ready(c: Conversation, always = false): Promise<{ r: Running; peer: string } | null> {
  await starting;
  const r = running;
  if (!r || !isV2(c)) return null;
  const peer = peerOf(c, r.userId);
  if (!peer) return null;
  if (!r.people.chats[c.id]) await savePeople(r, (p) => ({ ...p, chats: { [c.id]: peer, ...p.chats } }));
  if (r.people.chats[c.id] !== peer) return null;
  await Promise.all([look(r, peer, always), look(r, r.userId, always)]);
  return running === r ? { r, peer } : null;
}

/** The chat is on screen: see whose devices are in it now. */
export const checkDevices = (c: Conversation) => (isV2(c) ? ready(c).then(() => {}, () => {}) : Promise.resolve());

/** The server says someone's devices changed. */
export async function devicesChanged(userId: string) {
  await starting;
  const r = running;
  if (r?.lists.has(userId)) await look(r, userId, true).catch(() => {});
}

/** A chat this device knows as a v2 one stays one, whatever the server now says it is. */
export function keepV2(c: Conversation): Conversation {
  if (!running?.people.chats[c.id] || isV2(c)) return c;
  return { ...c, secret: { version: 2, broken: true, initiatorUserId: '', initiatorDeviceId: null, initiatorKey: null, recipientDeviceId: null, recipientKey: null } };
}

/**
 * - loading: this device's keys or the other's devices aren't known yet
 * - elsewhere: this device has no v2 keys, or the server doesn't count it as one of mine
 * - away: the other person is signed in on no device that could read it
 * - newDevice: someone here has a device that wasn't confirmed; nothing goes out until it is
 * - changed: the server now says this chat is another one
 */
export type V2Status = { state: 'ready'; v: 2 } | { state: 'loading' | 'elsewhere' | 'away' | 'changed' } | { state: 'newDevice'; of: ('me' | 'peer')[] };

export function statusV2(c: Conversation): V2Status {
  const r = running;
  if (!r) return { state: starting ? 'loading' : 'elsewhere' };
  const peer = peerOf(c, r.userId);
  const before = r.people.chats[c.id];
  if (c.secret?.broken || (before && before !== peer)) return { state: 'changed' };
  const of = ([['peer', peer], ['me', r.userId]] as const).filter(([, id]) => r.unconfirmed.get(id)?.size).map(([who]) => who);
  if (of.length) return { state: 'newDevice', of };
  const mine = r.lists.get(r.userId);
  if (mine && !mine.devices.some((d) => d.id === r.device.deviceId)) return { state: 'elsewhere' };
  const list = r.lists.get(peer);
  if (list && !list.devices.length) return { state: 'away' };
  return r.people.known[peer] ? { state: 'ready', v: 2 } : { state: 'loading' };
}

/** What both people compare: bound to every device of both, the new ones too. */
export function safetyBytes(c: Conversation): Uint8Array | null {
  const r = running;
  if (!r) return null;
  const mine = { userId: r.userId, deviceId: r.device.deviceId, identity: r.device.identity.sign.publicKey };
  const others = [r.userId, peerOf(c, r.userId)].flatMap((userId) =>
    (r.lists.get(userId)?.devices ?? []).filter((d) => d.id !== mine.deviceId).map((d) => ({ userId, deviceId: d.id, identity: d.identity.sign })),
  );
  return safetyDigest([mine, ...others]);
}

/** The person looked at the new devices and goes on with them. */
export async function confirmDevices(c: Conversation) {
  const r = running;
  if (!r) return;
  for (const userId of [peerOf(c, r.userId), r.userId]) {
    const waiting = [...(r.unconfirmed.get(userId) ?? [])];
    if (!waiting.length) continue;
    await trust(r, userId, waiting);
    r.unconfirmed.delete(userId);
  }
  changed();
}

// ---------- messages ----------

/** Whether a new secret chat with this person can be a v2 one; gives my device for it. */
export async function v2DeviceFor(userId: string): Promise<string | null> {
  await starting;
  if (!running) return null;
  const devices = await api.userDevices(userId).catch((e) => {
    if (notFound(e)) return [];
    throw e;
  });
  return devices.length ? running.device.deviceId : null;
}

/**
 * Hands `send` the text sealed for everyone's devices. When the server knows of another set of devices,
 * looks again and tries once more; a device nobody confirmed stops it.
 */
export async function sendSealed<T>(c: Conversation, text: string, send: (body: string) => Promise<T>): Promise<T> {
  for (let again = false; ; again = true) {
    const body = await sealText(c, text, again);
    try {
      return await send(body);
    } catch (e) {
      if (again || !(e instanceof ApiError) || e.status !== 409) throw e;
    }
  }
}

const notNow = () => new Error(t('This secret chat can’t be used on this device now'));

async function sealText(c: Conversation, text: string, always: boolean): Promise<string> {
  const at = await ready(c, always);
  if (!at || statusV2(c).state !== 'ready') throw notNow();
  const { r, peer } = at;
  const me = r.device;
  const targets = [peer, r.userId].flatMap((userId) => (r.lists.get(userId)?.devices ?? []).filter((d) => d.id !== me.deviceId).map((d) => ({ userId, deviceId: d.id })));
  const ids = targets.map((d) => d.deviceId);
  const missing = await r.db.update<string[]>([chatKey(c.id)], ([s]) => ({ result: withoutSession(s ?? {}, ids) }));
  const bundles = await Promise.all(missing.map((id) => api.takeBundle(id)));
  for (const b of bundles) {
    const peerId = targets.find((d) => d.deviceId === b.deviceId)?.userId;
    if (!peerId || r.people.known[peerId]?.[b.deviceId] !== b.identity.sign) {
      // Not who the list said: look again, which shows it to the person.
      if (peerId) r.unconfirmed.set(peerId, new Map(r.unconfirmed.get(peerId)).set(b.deviceId, b.identity.sign));
      changed();
      throw notNow();
    }
  }
  const sealed = await r.db.update<{ body: string; key: string; record: Text }>([chatKey(c.id)], ([stored]: (Sessions | undefined)[]) => {
    let sessions = stored ?? {};
    for (const b of bundles) {
      if (withoutSession(sessions, [b.deviceId]).length) sessions = begin(sessions, c.id, me, targets.find((d) => d.deviceId === b.deviceId)!, b);
    }
    const out = sealFor(sessions, ids, text);
    const key = textKey(c.id, readSealed(out.body)!);
    // My own words too: what goes to the server opens on the other devices only.
    const record: Text = { b: text, u: r.userId };
    return { put: { [key]: record, [chatKey(c.id)]: out.sessions }, result: { body: out.body, key, record } };
  });
  r.texts.set(sealed.key, sealed.record);
  return sealed.body;
}

export type SealedItem = { id: string; senderId: string; body: string };

/** Loads the texts of these messages that were opened before; true when one of someone else's was. */
export async function recall(c: Conversation, items: SealedItem[]): Promise<boolean> {
  await starting;
  const r = running;
  if (!r) return false;
  const keys = items.flatMap((item) => {
    const sealed = readSealed(item.body);
    return sealed ? [textKey(c.id, sealed)] : [];
  });
  const stored = await r.db.update<(Text | undefined)[]>(keys, (values) => ({ result: [...values] }));
  stored.forEach((text, i) => text && r.texts.set(keys[i]!, text));
  return stored.some((text) => text && text.u !== r.userId);
}

/** Opens what isn't open yet, oldest first. True when something new can be read. */
export async function openMessages(c: Conversation, items: SealedItem[]): Promise<boolean> {
  const at = await ready(c).catch(() => null);
  if (!at) return false;
  const { r } = at;
  const todo = new Map<string, SealedItem>();
  for (const item of items) {
    const sealed = readSealed(item.body);
    const key = sealed && textKey(c.id, sealed);
    if (key && !r.texts.get(key)?.i && !todo.has(key)) todo.set(key, item);
  }
  if (!todo.size) return false;
  const keys = [...todo.keys()];
  let fromUnknown: [userId: string, deviceId: string, sign: string][] = [];
  const attempt = () =>
    r.db.update<[string, Text][]>(['device', chatKey(c.id), ...keys], ([storedDevice, storedSessions, ...stored]: any[]) => {
      let device: Device = storedDevice;
      let sessions: Sessions = storedSessions ?? {};
      const texts: Record<string, Text> = {};
      const found: [string, Text][] = [];
      fromUnknown = [];
      keys.forEach((key, i) => {
        const item = todo.get(key)!;
        const old: Text | undefined = stored[i];
        if (old) {
          const record = old.i ? old : { ...old, i: item.id };
          if (record !== old) texts[key] = record;
          found.push([key, record]);
          return;
        }
        const opened = openFrom(sessions, c.id, device, item.senderId, r.people.known[item.senderId] ?? {}, item.body);
        if ('closed' in opened) {
          if (opened.closed === 'unknown' && opened.from?.identity) fromUnknown.push([item.senderId, opened.from.deviceId, opened.from.identity.sign]);
          return;
        }
        ({ device, sessions } = opened);
        texts[key] = { b: opened.text, u: item.senderId, i: item.id };
        found.push([key, texts[key]!]);
      });
      // The texts first: on a phone these are written one after another.
      return { put: { ...texts, ...(sessions !== storedSessions && Object.keys(sessions).length ? { [chatKey(c.id)]: sessions } : {}), ...(device !== storedDevice ? { device } : {}) }, result: found };
    });
  let found = await attempt();
  // Somebody seen here for the first time, who has signed out since writing: these are their first devices.
  const first = fromUnknown.filter(([userId]) => !r.people.known[userId]);
  if (first.length) {
    for (const [userId, id, sign] of first) await trust(r, userId, [[id, sign]]);
    found = await attempt();
  }
  let news = found.length > 0;
  for (const [userId, id, sign] of fromUnknown) {
    if (r.people.known[userId]?.[id] === sign || r.unconfirmed.get(userId)?.get(id) === sign) continue;
    news = true;
    r.unconfirmed.set(userId, new Map(r.unconfirmed.get(userId)).set(id, sign));
  }
  for (const [key, record] of found) r.texts.set(key, record);
  if (news) changed();
  return found.length > 0;
}

/** The text of a message that is open on this device, or null. */
export function openedText(conversationId: string, item: SealedItem): string | null {
  const sealed = running && readSealed(item.body);
  const text = sealed && running!.texts.get(textKey(conversationId, sealed));
  return text && text.u === item.senderId && (!text.i || text.i === item.id) ? text.b : null;
}

/** When this device joined: nothing older can be read on it. */
export const deviceSince = () => running?.device.createdAt ?? Infinity;

// What is deleted in the chat goes from this device too. The sessions stay: the chat can go on.
export async function forgetChat(conversationId: string) {
  const r = running;
  if (!r?.people.chats[conversationId]) return;
  const prefix = `text.${conversationId}.`;
  for (const key of r.texts.keys()) if (key.startsWith(prefix)) r.texts.delete(key);
  await r.db.remove(prefix).catch(() => {});
}
export async function forgetMessage(conversationId: string, messageId: string) {
  const r = running;
  if (!r?.people.chats[conversationId]) return;
  const which = (x: Text) => x?.i === messageId;
  for (const [key, text] of r.texts) if (which(text)) r.texts.delete(key);
  await r.db.remove(`text.${conversationId}.`, which).catch(() => {});
}
/** An edited message's earlier words. */
export async function forgetWords(conversationId: string, body: string) {
  const r = running;
  const sealed = readSealed(body);
  if (!r || !sealed) return;
  const key = textKey(conversationId, sealed);
  r.texts.delete(key);
  await r.db.update<void>([], () => ({ put: { [key]: undefined }, result: undefined })).catch(() => {});
}
