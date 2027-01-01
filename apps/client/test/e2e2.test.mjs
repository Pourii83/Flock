// Secret chats v2 (src/lib/e2e2): published vectors, a second implementation from Node's own crypto, and
// what must and must not open. Run with `npm test`; no server, phone or browser is needed.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import nacl from 'tweetnacl';

import { hkdf, hmac, sha256 } from '../src/lib/e2e2/hkdf.ts';
import * as e2 from '../src/lib/e2e2/session.ts';

const hex = (b) => Buffer.from(b).toString('hex');
const un = (h) => new Uint8Array(Buffer.from(h, 'hex'));
const b64 = (s) => Buffer.from(s, 'base64');

test('SHA-256, HMAC and HKDF give the published results', () => {
  assert.equal(hex(sha256(new Uint8Array())), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(hex(sha256(Buffer.from('abc'))), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  // RFC 4231, case 2
  assert.equal(hex(hmac(Buffer.from('Jefe'), Buffer.from('what do ya want for nothing?'))), '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
  // RFC 5869, cases 1 and 3
  const ikm = un('0b'.repeat(22));
  assert.equal(hex(hkdf(ikm, un('000102030405060708090a0b0c'), un('f0f1f2f3f4f5f6f7f8f9'), 42)), '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865');
  assert.equal(hex(hkdf(ikm, new Uint8Array(), new Uint8Array(), 42)), '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8');
});

test('SHA-256, HMAC and HKDF agree with Node at every length around a block', () => {
  for (let n = 0; n < 200; n++) {
    const data = crypto.randomBytes(n);
    const key = crypto.randomBytes((n * 7) % 150);
    assert.equal(hex(sha256(data)), crypto.createHash('sha256').update(data).digest('hex'));
    assert.equal(hex(hmac(key, data)), crypto.createHmac('sha256', key).update(data).digest('hex'));
    assert.equal(hex(hkdf(data, key, data, 1 + (n % 100))), hex(crypto.hkdfSync('sha256', data, key, data, 1 + (n % 100))));
  }
});

const A = { userId: 'user-a', deviceId: 'device-a' };
const B = { userId: 'user-b', deviceId: 'device-b' };
const setupOf = (body) => JSON.parse(body).h.s;

/** Two devices, a first message sent and opened. */
function pair({ oneTime = true, conversationId = 'chat' } = {}) {
  const a = e2.createIdentity();
  const b = e2.createIdentity();
  const signedPrekey = e2.createSignedPrekey(b, 7);
  const [oneTimePrekey] = e2.createOneTimePrekeys(40, 1);
  const pub = ({ id, publicKey }) => ({ id, publicKey });
  const bundle = { identity: e2.publicIdentity(b), signedPrekey: { ...pub(signedPrekey), signature: signedPrekey.signature }, ...(oneTime ? { oneTimePrekey: pub(oneTimePrekey) } : {}) };
  const accept = (body, more = {}) =>
    e2.acceptSession({ conversationId, me: B, peer: A, identity: b, setup: setupOf(body), signedPrekey, ...(oneTime ? { oneTimePrekey } : {}), ...more });
  return { a, b, bundle, signedPrekey, oneTimePrekey, accept, alice: e2.startSession({ conversationId, me: A, peer: B, identity: a, bundle }) };
}

/** A chat where each side keeps its session, as the app would. */
function chat(options) {
  const p = pair(options);
  const s = { a: p.alice, b: null };
  const send = (who, text) => {
    const r = e2.seal(s[who], text);
    s[who] = JSON.parse(JSON.stringify(r.session));
    return r.body;
  };
  const get = (who, body, now) => {
    if (!s[who]) s[who] = p.accept(body);
    const r = e2.open(s[who], body, now);
    if (r) s[who] = JSON.parse(JSON.stringify(r.session));
    return r?.message ?? null;
  };
  return { ...p, s, send, get };
}

test('a conversation in both directions, with and without a one-time prekey', () => {
  for (const oneTime of [true, false]) {
    const c = chat({ oneTime });
    for (let i = 0; i < 30; i++) {
      for (const [from, to] of [['a', 'b'], ['b', 'a']]) for (let k = 0; k <= i % 3; k++) assert.equal(c.get(to, c.send(from, `سلام ${i}.${k} 👋`)), `سلام ${i}.${k} 👋`);
    }
  }
});

test('the key agreement matches one worked out with Node alone', () => {
  const c = pair();
  const body = e2.seal(c.alice, 'x').body;
  const setup = setupOf(body);
  const priv = (k) => crypto.createPrivateKey({ key: Buffer.concat([un('302e020100300506032b656e04220420'), b64(k)]), format: 'der', type: 'pkcs8' });
  const pub = (k) => crypto.createPublicKey({ key: Buffer.concat([un('302a300506032b656e032100'), b64(k)]), format: 'der', type: 'spki' });
  const dh = (s, p) => crypto.diffieHellman({ privateKey: priv(s), publicKey: pub(p) });
  const ikm = Buffer.concat([Buffer.alloc(32, 0xff), dh(c.signedPrekey.secretKey, setup.identity.agree), dh(c.b.agree.secretKey, setup.ephemeral), dh(c.signedPrekey.secretKey, setup.ephemeral), dh(c.oneTimePrekey.secretKey, setup.ephemeral)]);
  const secret = Buffer.from(crypto.hkdfSync('sha256', ikm, Buffer.alloc(32), 'flock v2 x3dh', 32));
  assert.equal(c.accept(body).root, secret.toString('base64'));
  const next = Buffer.from(crypto.hkdfSync('sha256', dh(c.signedPrekey.secretKey, c.alice.mine.publicKey), secret, 'flock v2 root', 64));
  assert.equal(c.alice.root, next.subarray(0, 32).toString('base64'));
  assert.equal(c.alice.sendChain, next.subarray(32).toString('base64'));
});

test('fixed keys give a fixed message (so a change of format is noticed)', () => {
  let seed = 0;
  const before = nacl.randomBytes(1); // the real source still works
  assert.equal(before.length, 1);
  nacl.setPRNG((x, n) => {
    const bytes = crypto.createHash('sha512').update(`seed ${seed++}`).digest();
    for (let i = 0; i < n; i++) x[i] = bytes[i];
  });
  try {
    const c = pair();
    assert.equal(crypto.createHash('sha256').update(e2.seal(c.alice, 'known answer').body).digest('hex'), 'e89e508720422c9fa39cf859c20a1a09d91a9de965eb030e94bbaf9e19b093d4');
  } finally {
    nacl.setPRNG((x, n) => void crypto.randomFillSync(x, 0, n));
  }
});

test('messages open in any order, each once', () => {
  const c = chat();
  const first = ['0', '1', '2', '3', '4'].map((t) => c.send('a', t));
  assert.equal(c.get('b', first[3]), '3');
  assert.equal(c.get('b', first[0]), '0');
  const answer = c.send('b', 'answer');
  assert.equal(c.get('a', answer), 'answer');
  const later = c.send('a', 'after the answer');
  assert.equal(c.get('b', later), 'after the answer');
  // Left behind on a chain that has since been replaced.
  for (const i of [4, 1, 2]) assert.equal(c.get('b', first[i]), String(i));
  for (const body of [...first, later]) assert.equal(c.get('b', body), null);
  assert.equal(c.get('a', answer), null);
  assert.equal(c.s.b.skipped.length, 0);
});

test('a changed message opens nowhere and disturbs nothing', () => {
  const c = chat();
  c.get('b', c.send('a', 'hello'));
  const body = c.send('a', 'pay 10');
  const before = JSON.stringify(c.s.b);
  const flip = (s) => (s[5] === 'A' ? s.slice(0, 5) + 'B' + s.slice(6) : s.slice(0, 5) + 'A' + s.slice(6));
  const other = e2.publicIdentity(e2.createIdentity());
  const changes = [
    (e) => (e.c = flip(e.c)),
    (e) => (e.h.k = flip(e.h.k)),
    (e) => (e.h.n += 1),
    (e) => (e.h.n += 5000),
    (e) => (e.h.p += 1),
    (e) => (e.h.f = 'device-c'),
    (e) => (e.h.t = 'device-c'),
    (e) => delete e.h.s,
    (e) => (e.h.s.ephemeral = flip(e.h.s.ephemeral)),
    (e) => (e.h.s.identity = other),
    (e) => (e.h.s.signedPrekeyId += 1),
    (e) => delete e.h.s.oneTimePrekeyId,
    (e) => (e.h.k = Buffer.alloc(32).toString('base64')),
    (e) => (e.v = 1),
  ];
  for (const change of changes) {
    const e = JSON.parse(body);
    change(e);
    assert.equal(c.get('b', JSON.stringify(e)), null, String(change));
    assert.equal(JSON.stringify(c.s.b), before, String(change));
  }
  for (const junk of ['', 'hi', 'null', '{"v":2}', '{"v":2,"h":null,"c":""}', '{"v":2,"h":{"f":1},"c":"x"}']) assert.equal(c.get('b', junk), null);
  assert.equal(c.get('b', body), 'pay 10');
});

test('a message belongs to its chat and its two people', () => {
  const c = pair();
  const body = e2.seal(c.alice, 'x').body;
  assert.equal(e2.open(c.accept(body), body)?.message, 'x');
  assert.equal(e2.open(c.accept(body, { conversationId: 'another chat' }), body), null);
  assert.equal(e2.open(c.accept(body, { peer: { ...A, userId: 'someone else' } }), body), null);
  assert.equal(e2.open(c.accept(body, { me: { ...B, userId: 'someone else' } }), body), null);
});

test('bundles and setups must be signed by their identity', () => {
  const c = pair();
  const stranger = e2.createIdentity();
  const bad = [
    { ...c.bundle, identity: { ...c.bundle.identity, sign: stranger.sign.publicKey } },
    { ...c.bundle, identity: { ...c.bundle.identity, agree: stranger.agree.publicKey } },
    { ...c.bundle, signedPrekey: { ...c.bundle.signedPrekey, publicKey: stranger.agree.publicKey } },
    { ...c.bundle, signedPrekey: { ...c.bundle.signedPrekey, id: 8 } },
    // A signature made for the agreement key, passed off as a prekey's.
    { ...c.bundle, signedPrekey: { id: 7, publicKey: c.b.agree.publicKey, signature: c.b.agreeSignature } },
    { ...c.bundle, signedPrekey: {} },
  ];
  assert.equal(e2.verifyBundle(c.bundle), true);
  for (const bundle of bad) {
    assert.equal(e2.verifyBundle(bundle), false);
    assert.throws(() => e2.startSession({ conversationId: 'chat', me: A, peer: B, identity: c.a, bundle }));
  }
  const body = e2.seal(c.alice, 'x').body;
  const setup = setupOf(body);
  assert.throws(() => c.accept(body, { setup: { ...setup, identity: { ...setup.identity, sign: stranger.sign.publicKey } } }));
  assert.throws(() => c.accept(body, { oneTimePrekey: undefined }), /gone/);
});

test('a public key that gives everyone the same secret is refused', () => {
  const c = pair();
  const zero = Buffer.alloc(32).toString('base64');
  assert.throws(() => e2.startSession({ conversationId: 'chat', me: A, peer: B, identity: c.a, bundle: { ...c.bundle, oneTimePrekey: { id: 1, publicKey: zero } } }), /bad key/);
});

test('missing messages are remembered up to a limit and for a time', () => {
  const c = chat();
  c.get('b', c.send('a', 'first'));
  const late = c.send('a', 'late');
  for (let i = 1; i < e2.MAX_SKIPPED; i++) c.send('a', 'lost');
  const now = Date.now();
  assert.equal(c.get('b', c.send('a', 'ok'), now), 'ok');
  assert.equal(c.s.b.skipped.length, e2.MAX_SKIPPED);
  const kept = c.s.b;
  assert.equal(c.get('b', late, now + e2.SKIPPED_MS), null);
  c.s.b = kept;
  assert.equal(c.get('b', late, now + e2.SKIPPED_MS - 1), 'late');
  for (let i = 0; i <= e2.MAX_SKIPPED; i++) c.send('a', 'lost');
  assert.equal(c.get('b', c.send('a', 'too far')), null);
});

test('the setup goes along until the first answer', () => {
  const c = chat();
  const [one, two] = [c.send('a', '1'), c.send('a', '2')];
  assert.ok(setupOf(one) && setupOf(two));
  assert.equal(c.get('b', two), '2');
  assert.equal(c.get('b', one), '1');
  c.get('a', c.send('b', 'hi'));
  assert.equal(setupOf(c.send('a', '3')), undefined);
});

test('the other side can’t write before it has opened something', () => {
  const c = pair();
  assert.throws(() => e2.seal(c.accept(e2.seal(c.alice, 'x').body), 'too early'));
});

test('a stolen session opens nothing from before, and nothing after both have answered', () => {
  const c = chat();
  const old = c.send('a', 'old');
  c.get('b', old);
  c.get('a', c.send('b', 'hi'));
  const older = c.send('a', 'older');
  c.get('b', older);
  const stolen = JSON.parse(JSON.stringify(c.s.b));
  assert.equal(e2.open(stolen, old), null);
  assert.equal(e2.open(stolen, older), null);
  // The thief follows what comes until b has answered with a key made after the theft.
  c.get('a', c.send('b', 'new key'));
  c.get('b', c.send('a', 'one'));
  c.get('a', c.send('b', 'two'));
  const after = c.send('a', 'three');
  assert.equal(e2.open(stolen, after), null);
  assert.equal(c.get('b', after), 'three');
});
