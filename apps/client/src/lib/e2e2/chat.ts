// Secret chats v2: one message for many devices, on top of session.ts. Like it, nothing here talks to the
// server or to storage: functions take what is stored and give back what to store (docs/security/e2ee-design.md).
import nacl from 'tweetnacl';

import { fromBase64, toBase64, utf8 } from '../base64.ts';
import { concat, sha256 } from './hkdf.ts';
import { acceptSession, open, publicIdentity, readEnvelope, seal, startSession, type Bundle, type Envelope, type Identity, type OneTimePrekey, type Party, type PublicIdentity, type Session, type SignedPrekey } from './session.ts';

/** This device: its secrets, which never leave it. */
export type Device = Party & {
  identity: Identity;
  /** The newest first; older ones stay for a while, for sessions started before they were replaced. */
  signed: (SignedPrekey & { at: number })[];
  once: OneTimePrekey[];
  nextId: number;
  createdAt: number;
};

/** `start`: the ephemeral key the session was started with, which tells the sessions of one device apart. */
type Entry = { start: string; userId: string; session: Session };
/** One chat's sessions, by the other device. Two can exist when both sides wrote first; the newest used is first. */
export type Sessions = Record<string, Entry[]>;
const MAX_SESSIONS = 5;

/** A message as it travels: the text sealed once, and its key for each device. */
type SealedMessage = { v: 2; c: string; k: Envelope[] };

export function readSealed(body: string): SealedMessage | null {
  try {
    const m = JSON.parse(body);
    return m?.v === 2 && typeof m.c === 'string' && Array.isArray(m.k) ? m : null;
  } catch {
    return null;
  }
}

/** Names a sealed text, whoever it is for: what opened it is stored under this. */
export const sealedId = (m: { c: string }) => toBase64(sha256(utf8.encode(m.c))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');

/** The key is used for this one text only, so the nonce needn't change. */
const NONCE = new Uint8Array(nacl.secretbox.nonceLength);

/**
 * Seals a text for these devices. Each gets the text's key and its hash: without the hash, one of them
 * (who has the key too) could hand the others another text in the sender's name.
 * Save `sessions` before sending. Throws when a device has no session yet: start one with `begin`.
 */
export function sealFor(sessions: Sessions, devices: string[], text: string): { sessions: Sessions; body: string } {
  const key = nacl.randomBytes(nacl.secretbox.keyLength);
  const c = toBase64(nacl.secretbox(utf8.encode(text), NONCE, key));
  const inside = JSON.stringify({ k: toBase64(key), h: sealedId({ c }) });
  const next = { ...sessions };
  const k = devices.map((id) => {
    const entries = next[id] ?? [];
    const at = entries.findIndex((e) => e.session.sendChain);
    if (at < 0) throw new Error('no session');
    const sealed = seal(entries[at]!.session, inside);
    next[id] = entries.map((e, i) => (i === at ? { ...e, session: sealed.session } : e));
    return JSON.parse(sealed.body) as Envelope;
  });
  return { sessions: next, body: JSON.stringify({ v: 2, c, k } satisfies SealedMessage) };
}

/** The devices among these that there is no session to write in. */
export const withoutSession = (sessions: Sessions, devices: string[]) => devices.filter((id) => !sessions[id]?.some((e) => e.session.sendChain));

export function begin(sessions: Sessions, conversationId: string, device: Device, peer: Party, bundle: Bundle): Sessions {
  const session = startSession({ conversationId, me: { userId: device.userId, deviceId: device.deviceId }, peer, identity: device.identity, bundle });
  return keep(sessions, peer.deviceId, { start: session.setup!.ephemeral, userId: peer.userId, session });
}

/** Puts this session of a device first, in place of its older self. */
const keep = (sessions: Sessions, id: string, entry: Entry): Sessions => ({
  ...sessions,
  [id]: [entry, ...(sessions[id] ?? []).filter((e) => e.start !== entry.start)].slice(0, MAX_SESSIONS),
});

export type Opened =
  | { text: string; sessions: Sessions; device: Device }
  /** `other`: not for this device. `unknown`: from a device nobody confirmed here. `bad`: it doesn't open. */
  | { closed: 'other' | 'unknown' | 'bad'; from?: { deviceId: string; identity?: PublicIdentity } };

/**
 * Opens a message this device hasn't opened yet (each opens once: keep the text).
 * `known`: who each of the sender's devices is, as confirmed here.
 */
export function openFrom(sessions: Sessions, conversationId: string, device: Device, senderId: string, known: Record<string, string>, body: string): Opened {
  const m = readSealed(body);
  const envelope = m?.k.find((e) => e?.h?.t === device.deviceId);
  if (!m || !envelope) return { closed: m ? 'other' : 'bad' };
  const one = JSON.stringify(envelope);
  const read = readEnvelope(one);
  if (!read) return { closed: 'bad' };
  const from = read.h.f;
  const setup = read.h.s;
  if (known[from] === undefined || (setup && setup.identity.sign !== known[from])) return { closed: 'unknown', from: { deviceId: from, identity: setup?.identity } };

  const read2 = (inside: string) => {
    const { k, h } = JSON.parse(inside);
    if (h !== sealedId(m)) return null;
    const text = nacl.secretbox.open(fromBase64(m.c), NONCE, fromBase64(k));
    return text && utf8.decode(text);
  };
  try {
    for (const entry of sessions[from] ?? []) {
      // Someone else's session, or of an identity that isn't the confirmed one (any more).
      if (entry.userId !== senderId || entry.session.peerIdentity.sign !== known[from]) continue;
      if (setup && setup.ephemeral !== entry.start) continue;
      const opened = open(entry.session, one);
      if (!opened) continue;
      const text = read2(opened.message);
      return text === null ? { closed: 'bad' } : { text, device, sessions: keep(sessions, from, { ...entry, session: opened.session }) };
    }
    if (!setup || sessions[from]?.some((e) => e.start === setup.ephemeral)) return { closed: 'bad' };
    const signedPrekey = device.signed.find((p) => p.id === setup.signedPrekeyId);
    const oneTimePrekey = device.once.find((p) => p.id === setup.oneTimePrekeyId);
    if (!signedPrekey) return { closed: 'bad' };
    const me = { userId: device.userId, deviceId: device.deviceId };
    const session = acceptSession({ conversationId, me, peer: { userId: senderId, deviceId: from }, identity: device.identity, setup, signedPrekey, oneTimePrekey });
    const opened = open(session, one);
    const text = opened && read2(opened.message);
    if (!opened || text === null) return { closed: 'bad' };
    return {
      text,
      // Used once: with it gone, nobody can work out this session again.
      device: oneTimePrekey ? { ...device, once: device.once.filter((p) => p !== oneTimePrekey) } : device,
      sessions: keep(sessions, from, { start: setup.ephemeral, userId: senderId, session: opened.session }),
    };
  } catch {
    return { closed: 'bad' };
  }
}

/**
 * What two people compare: the same bytes on every device of both, bound to the accounts, the devices
 * and their identities, and different as soon as one device is added, gone or someone else's.
 */
export function safetyDigest(devices: { userId: string; deviceId: string; identity: string }[]): Uint8Array {
  const lines = devices.map((d) => JSON.stringify([d.userId, d.deviceId, d.identity])).sort();
  return sha256(concat(utf8.encode('flock v2 safety'), utf8.encode(JSON.stringify(lines))));
}

export { publicIdentity };
