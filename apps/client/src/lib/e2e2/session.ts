// Secret chats v2, step 1 of docs/security/e2ee-design.md: device keys, starting a session (X3DH) and its
// messages (Double Ratchet). Nothing here talks to the server or to storage: the caller (secret.ts, through
// chat.ts) keeps the secrets and the sessions, which are plain JSON.
//
// The app must set NaCl's random source first (lib/e2e.ts does); without one NaCl throws, it never guesses.
import nacl from 'tweetnacl';

import { fromBase64, toBase64, utf8 } from '../base64.ts';
import { concat, hkdf, hmac, sha256 } from './hkdf.ts';

/** Keys of messages that haven't arrived are kept for this many of them, and this long. */
export const MAX_SKIPPED = 1000;
export const SKIPPED_MS = 30 * 86_400_000;

// ---------- keys ----------

export type KeyPair = { publicKey: string; secretKey: string };
/**
 * A device's long-term keys. The Ed25519 one signs and is what people compare; the X25519 one, signed by
 * it, takes part in the key agreement. (NaCl can't turn one kind into the other, and two keys with one
 * job each need no argument about sharing a key between two uses.)
 */
export type Identity = { sign: KeyPair; agree: KeyPair; agreeSignature: string };
export type PublicIdentity = { sign: string; agree: string; agreeSignature: string };
export type SignedPrekey = KeyPair & { id: number; signature: string };
export type OneTimePrekey = KeyPair & { id: number };
/** What the server hands out about a device. */
export type Bundle = {
  identity: PublicIdentity;
  signedPrekey: { id: number; publicKey: string; signature: string };
  oneTimePrekey?: { id: number; publicKey: string };
};

const pairOf = (p: { publicKey: Uint8Array; secretKey: Uint8Array }): KeyPair => ({ publicKey: toBase64(p.publicKey), secretKey: toBase64(p.secretKey) });
const newPair = () => pairOf(nacl.box.keyPair());

function key(text: unknown, length = 32): Uint8Array {
  if (typeof text !== 'string') throw new Error('bad key');
  const bytes = fromBase64(text);
  if (bytes.length !== length) throw new Error('bad key');
  return bytes;
}

// What a signature is for is part of what is signed, so one can't be passed off as the other.
const agreeText = (publicKey: string) => utf8.encode(`flock v2 agreement key|${publicKey}`);
const prekeyText = (id: number, publicKey: string) => utf8.encode(`flock v2 signed prekey|${id}|${publicKey}`);
const sign = (text: Uint8Array, identity: KeyPair) => toBase64(nacl.sign.detached(text, key(identity.secretKey, 64)));
const signed = (text: Uint8Array, signature: string, by: string) => nacl.sign.detached.verify(text, key(signature, 64), key(by));

export function createIdentity(): Identity {
  const signing = pairOf(nacl.sign.keyPair());
  const agree = newPair();
  return { sign: signing, agree, agreeSignature: sign(agreeText(agree.publicKey), signing) };
}

export const publicIdentity = (i: Identity): PublicIdentity => ({ sign: i.sign.publicKey, agree: i.agree.publicKey, agreeSignature: i.agreeSignature });

export function createSignedPrekey(identity: Identity, id: number): SignedPrekey {
  const pair = newPair();
  return { id, ...pair, signature: sign(prekeyText(id, pair.publicKey), identity.sign) };
}

export const createOneTimePrekeys = (firstId: number, count: number): OneTimePrekey[] => Array.from({ length: count }, (_, i) => ({ id: firstId + i, ...newPair() }));

const identityHolds = (i: PublicIdentity) => signed(agreeText(i.agree), i.agreeSignature, i.sign);

/** Whether everything in a bundle was signed by the identity in it. Who that identity is, people compare. */
export function verifyBundle(b: Bundle): boolean {
  try {
    return identityHolds(b.identity) && signed(prekeyText(b.signedPrekey.id, b.signedPrekey.publicKey), b.signedPrekey.signature, b.identity.sign);
  } catch {
    return false;
  }
}

// ---------- key agreement ----------

function dh(secretKey: string, publicKey: string): Uint8Array {
  const out = nacl.scalarMult(key(secretKey), key(publicKey));
  // A few public keys give zeros with every secret: such a "shared" secret is known to everyone.
  if (!out.some((b) => b !== 0)) throw new Error('bad key');
  return out;
}

/** Fields one after the other, each with its length, so no two lists of fields give the same bytes. */
function fields(...parts: (string | number)[]): Uint8Array {
  return concat(
    ...parts.flatMap((p) => {
      const bytes = utf8.encode(String(p));
      const size = new Uint8Array(4);
      new DataView(size.buffer).setUint32(0, bytes.length);
      return [size, bytes];
    }),
  );
}

/** One side of a chat: a person and one of their devices. */
export type Party = { userId: string; deviceId: string };

/** Bound into every message, so none opens in another chat, or as from or to someone else. */
const associated = (conversationId: string, a: Party, b: Party, ia: PublicIdentity, ib: PublicIdentity) =>
  sha256(fields('flock v2', conversationId, a.userId, a.deviceId, ia.sign, ia.agree, b.userId, b.deviceId, ib.sign, ib.agree));

const sessionSecret = (...shared: Uint8Array[]) => hkdf(concat(new Uint8Array(32).fill(0xff), ...shared), new Uint8Array(32), utf8.encode('flock v2 x3dh'), 32);

/** What the first messages carry so that the other device can work out the same secret. */
export type Setup = { identity: PublicIdentity; ephemeral: string; signedPrekeyId: number; oneTimePrekeyId?: number };

type Skipped = { k: string; n: number; key: string; at: number };
export type Session = {
  v: 2;
  ad: string;
  me: string;
  peer: string;
  /** Who the other device says it is; a different one later must stop the chat. */
  peerIdentity: PublicIdentity;
  root: string;
  mine: KeyPair;
  theirs: string | null;
  sendChain: string | null;
  receiveChain: string | null;
  sent: number;
  received: number;
  previous: number;
  skipped: Skipped[];
  /** Sent along until the other side has answered. */
  setup?: Setup;
};

/** A new root key and chain from the old root and a fresh agreement. */
function nextRoot(root: string, shared: Uint8Array): [root: string, chain: string] {
  const out = hkdf(shared, key(root), utf8.encode('flock v2 root'), 64);
  return [toBase64(out.subarray(0, 32)), toBase64(out.subarray(32))];
}

/** The key of this message and the chain for the next; neither leads back to the chain before. */
const nextMessage = (chain: string): [messageKey: string, chain: string] => [toBase64(hmac(key(chain), new Uint8Array([1]))), toBase64(hmac(key(chain), new Uint8Array([2])))];

/** Starts a session with a device from its bundle. Throws when the bundle isn't signed as it should be. */
export function startSession(o: { conversationId: string; me: Party; peer: Party; identity: Identity; bundle: Bundle }): Session {
  const { bundle, identity } = o;
  if (!verifyBundle(bundle)) throw new Error('bad bundle');
  const ephemeral = newPair();
  const prekey = bundle.signedPrekey.publicKey;
  const shared = [dh(identity.agree.secretKey, prekey), dh(ephemeral.secretKey, bundle.identity.agree), dh(ephemeral.secretKey, prekey)];
  if (bundle.oneTimePrekey) shared.push(dh(ephemeral.secretKey, bundle.oneTimePrekey.publicKey));
  const mine = newPair();
  const [root, sendChain] = nextRoot(toBase64(sessionSecret(...shared)), dh(mine.secretKey, prekey));
  return {
    v: 2,
    ad: toBase64(associated(o.conversationId, o.me, o.peer, publicIdentity(identity), bundle.identity)),
    me: o.me.deviceId,
    peer: o.peer.deviceId,
    peerIdentity: bundle.identity,
    root,
    mine,
    theirs: prekey,
    sendChain,
    receiveChain: null,
    sent: 0,
    received: 0,
    previous: 0,
    skipped: [],
    setup: {
      identity: publicIdentity(identity),
      ephemeral: ephemeral.publicKey,
      signedPrekeyId: bundle.signedPrekey.id,
      ...(bundle.oneTimePrekey ? { oneTimePrekeyId: bundle.oneTimePrekey.id } : {}),
    },
  };
}

/**
 * The other side of startSession, from the setup in a first message. The one-time prekey must be deleted
 * once that message has opened, and only then: anyone can send a setup that leads nowhere.
 */
export function acceptSession(o: { conversationId: string; me: Party; peer: Party; identity: Identity; setup: Setup; signedPrekey: SignedPrekey; oneTimePrekey?: OneTimePrekey }): Session {
  const { setup, identity, signedPrekey, oneTimePrekey } = o;
  if (!identityHolds(setup.identity)) throw new Error('bad setup');
  if (setup.signedPrekeyId !== signedPrekey.id || setup.oneTimePrekeyId !== oneTimePrekey?.id) throw new Error('prekey is gone');
  const shared = [dh(signedPrekey.secretKey, setup.identity.agree), dh(identity.agree.secretKey, setup.ephemeral), dh(signedPrekey.secretKey, setup.ephemeral)];
  if (oneTimePrekey) shared.push(dh(oneTimePrekey.secretKey, setup.ephemeral));
  return {
    v: 2,
    ad: toBase64(associated(o.conversationId, o.peer, o.me, setup.identity, publicIdentity(identity))),
    me: o.me.deviceId,
    peer: o.peer.deviceId,
    peerIdentity: setup.identity,
    root: toBase64(sessionSecret(...shared)),
    mine: { publicKey: signedPrekey.publicKey, secretKey: signedPrekey.secretKey },
    theirs: null,
    sendChain: null,
    receiveChain: null,
    sent: 0,
    received: 0,
    previous: 0,
    skipped: [],
  };
}

// ---------- messages ----------

/** Short names, because every message carries them: from, to, ratchet key, previous count, number, setup. */
type Header = { f: string; t: string; k: string; p: number; n: number; s?: Setup };
export type Envelope = { v: 2; h: Header; c: string };

const count = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 0xffffffff;
const text = (s: unknown): s is string => typeof s === 'string' && s.length <= 200;

function readSetup(s: any): Setup | null {
  const i = s?.identity;
  if (!i || ![i.sign, i.agree, i.agreeSignature, s.ephemeral].every(text) || !count(s.signedPrekeyId)) return null;
  if (s.oneTimePrekeyId !== undefined && !count(s.oneTimePrekeyId)) return null;
  return {
    identity: { sign: i.sign, agree: i.agree, agreeSignature: i.agreeSignature },
    ephemeral: s.ephemeral,
    signedPrekeyId: s.signedPrekeyId,
    ...(s.oneTimePrekeyId === undefined ? {} : { oneTimePrekeyId: s.oneTimePrekeyId }),
  };
}

/** A v2 message's parts, or null when it isn't one. Only its look is checked here; `open` proves it. */
export function readEnvelope(body: string): Envelope | null {
  try {
    const e = JSON.parse(body);
    const h = e?.h;
    if (e?.v !== 2 || typeof e.c !== 'string' || !h || ![h.f, h.t, h.k].every(text) || !count(h.p) || !count(h.n)) return null;
    const s = h.s === undefined ? undefined : readSetup(h.s);
    if (s === null) return null;
    return { v: 2, h: { f: h.f, t: h.t, k: h.k, p: h.p, n: h.n, ...(s ? { s } : {}) }, c: e.c };
  } catch {
    return null;
  }
}

/**
 * The box's key and nonce. The header and the session's associated data go into them (NaCl's box takes no
 * such data itself): with one letter of either changed, the key is another one and the box doesn't open.
 */
function boxKey(messageKey: string, ad: string, h: Header) {
  const s = h.s;
  const setup = s ? [s.identity.sign, s.identity.agree, s.identity.agreeSignature, s.ephemeral, s.signedPrekeyId, s.oneTimePrekeyId ?? '-'] : [];
  const out = hkdf(key(messageKey), sha256(fields('flock v2 message', ad, h.f, h.t, h.k, h.p, h.n, ...setup)), utf8.encode('flock v2 box'), 56);
  return { boxKey: out.subarray(0, 32), nonce: out.subarray(32) };
}

/** Seals a message. Save the returned session before sending: a key must never be used twice. */
export function seal(session: Session, message: string): { session: Session; body: string } {
  if (!session.sendChain) throw new Error('the first message has not been opened yet');
  const [messageKey, sendChain] = nextMessage(session.sendChain);
  const h: Header = { f: session.me, t: session.peer, k: session.mine.publicKey, p: session.previous, n: session.sent, ...(session.setup ? { s: session.setup } : {}) };
  const { boxKey: k, nonce } = boxKey(messageKey, session.ad, h);
  const envelope: Envelope = { v: 2, h, c: toBase64(nacl.secretbox(utf8.encode(message), nonce, k)) };
  return { session: { ...session, sendChain, sent: session.sent + 1 }, body: JSON.stringify(envelope) };
}

/** Moves the receiving chain up to message `until`, keeping the keys of those passed over. */
function skipTo(s: Session, until: number, now: number): Session {
  if (until - s.received > MAX_SKIPPED) throw new Error('too many messages missing');
  if (!s.receiveChain || !s.theirs || until <= s.received) return s;
  const skipped = [...s.skipped];
  let chain = s.receiveChain;
  for (let n = s.received; n < until; n++) {
    const [messageKey, next] = nextMessage(chain);
    skipped.push({ k: s.theirs, n, key: messageKey, at: now });
    chain = next;
  }
  return { ...s, receiveChain: chain, received: until, skipped: skipped.slice(-MAX_SKIPPED) };
}

/**
 * Opens a message: the text and the session to save from now on, or null when it doesn't open (changed,
 * not for this session, already opened, or its key is gone). The session given is never changed, so a
 * forged message can't disturb it.
 */
export function open(session: Session, body: string, now = Date.now()): { session: Session; message: string } | null {
  const e = readEnvelope(body);
  if (!e || e.h.f !== session.peer || e.h.t !== session.me) return null;
  const { h } = e;
  try {
    const box = (messageKey: string) => {
      const { boxKey: k, nonce } = boxKey(messageKey, session.ad, h);
      const opened = nacl.secretbox.open(fromBase64(e.c), nonce, k);
      return opened ? utf8.decode(opened) : null;
    };
    let s: Session = { ...session, skipped: session.skipped.filter((x) => now - x.at < SKIPPED_MS) };
    const late = s.skipped.find((x) => x.k === h.k && x.n === h.n);
    if (late) {
      const message = box(late.key);
      return message === null ? null : { message, session: { ...s, skipped: s.skipped.filter((x) => x !== late) } };
    }
    if (h.k !== s.theirs || !s.receiveChain) {
      // Their key is new: the rest of the old chain may still come, then both chains start afresh.
      s = skipTo(s, h.p, now);
      const [root, receiveChain] = nextRoot(s.root, dh(s.mine.secretKey, h.k));
      const mine = newPair();
      const [nextRootKey, sendChain] = nextRoot(root, dh(mine.secretKey, h.k));
      s = { ...s, root: nextRootKey, mine, theirs: h.k, receiveChain, sendChain, previous: s.sent, sent: 0, received: 0 };
    }
    if (h.n < s.received) return null;
    s = skipTo(s, h.n, now);
    const [messageKey, receiveChain] = nextMessage(s.receiveChain!);
    const message = box(messageKey);
    if (message === null) return null;
    // An answer means they have the session: the setup needn't go along any more.
    const { setup: _done, ...rest } = s;
    return { message, session: { ...rest, receiveChain, received: h.n + 1 } };
  } catch {
    return null;
  }
}
