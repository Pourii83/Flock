// One message for many devices (src/lib/e2e2/chat.ts): who can open it, once, and who can't.
import assert from 'node:assert/strict';
import test from 'node:test';

import * as chat from '../src/lib/e2e2/chat.ts';
import * as e2 from '../src/lib/e2e2/session.ts';

const ID = 'chat-1';
const json = (x) => JSON.parse(JSON.stringify(x));

/** People with their devices, and a server that only carries public keys and bodies. */
function world(...names) {
  const devices = {};
  const add = (name) => {
    const identity = e2.createIdentity();
    const device = { userId: name[0], deviceId: name, identity, signed: [{ ...e2.createSignedPrekey(identity, 1), at: 0 }], once: e2.createOneTimePrekeys(2, 3), nextId: 5, createdAt: 0 };
    devices[name] = { device, sessions: {}, left: device.once.map((k) => k.id) };
  };
  names.forEach(add);
  const known = (user) => Object.fromEntries(Object.values(devices).filter((d) => d.device.userId === user).map((d) => [d.device.deviceId, d.device.identity.sign.publicKey]));
  const bundle = (name) => {
    const d = devices[name];
    const { id, publicKey, signature } = d.device.signed[0];
    const once = d.device.once.find((k) => k.id === d.left[0]);
    d.left.shift();
    return { identity: e2.publicIdentity(d.device.identity), signedPrekey: { id, publicKey, signature }, ...(once ? { oneTimePrekey: { id: once.id, publicKey: once.publicKey } } : {}) };
  };
  const write = (from, text, to = Object.keys(devices).filter((n) => n !== from)) => {
    const d = devices[from];
    for (const n of chat.withoutSession(d.sessions, to)) d.sessions = chat.begin(d.sessions, ID, d.device, { userId: n[0], deviceId: n }, bundle(n));
    const out = chat.sealFor(d.sessions, to, text);
    d.sessions = json(out.sessions);
    return out.body;
  };
  const read = (at, from, body, people = known(from[0]), id = ID) => {
    const d = devices[at];
    const r = chat.openFrom(d.sessions, id, d.device, from[0], people, body);
    if ('closed' in r) return r;
    d.sessions = json(r.sessions);
    d.device = json(r.device);
    return r.text;
  };
  return { devices, add, known, write, read };
}

test('every device of both people reads it, each once', () => {
  const w = world('a1', 'a2', 'b1', 'b2');
  const body = w.write('a1', 'سلام 👋');
  for (const at of ['a2', 'b1', 'b2']) assert.equal(w.read(at, 'a1', body), 'سلام 👋');
  for (const at of ['a2', 'b1', 'b2']) assert.deepEqual(w.read(at, 'a1', body), { closed: 'bad' });
  assert.deepEqual(w.read('a1', 'a1', body), { closed: 'other' });
  // And on from there, from any of them.
  for (let i = 0; i < 12; i++) {
    const from = ['b2', 'a2', 'b1', 'a1'][i % 4];
    const next = w.write(from, `n${i}`);
    for (const at of Object.keys(w.devices)) if (at !== from) assert.equal(w.read(at, from, next), `n${i}`);
  }
});

test('the one-time key is gone once used, the signed one alone works too', () => {
  const w = world('a1', 'b1');
  w.read('b1', 'a1', w.write('a1', 'x'));
  assert.deepEqual(w.devices.b1.device.once.map((k) => k.id), [3, 4]);
  w.devices.b1.left = [];
  w.add('a2');
  assert.equal(w.read('b1', 'a2', w.write('a2', 'y')), 'y');
  assert.equal(w.devices.b1.device.once.length, 2);
});

test('both write first at the same time: both are read, and the chat goes on', () => {
  const w = world('a1', 'b1');
  const [a, b] = [w.write('a1', 'from a'), w.write('b1', 'from b')];
  assert.equal(w.read('b1', 'a1', a), 'from a');
  assert.equal(w.read('a1', 'b1', b), 'from b');
  for (let i = 0; i < 6; i++) {
    const [from, to] = i % 2 ? ['a1', 'b1'] : ['b1', 'a1'];
    const [x, y] = [w.write(from, `x${i}`), w.write(to, `y${i}`)];
    assert.equal(w.read(to, from, x), `x${i}`);
    assert.equal(w.read(from, to, y), `y${i}`);
  }
  assert.ok(w.devices.a1.sessions.b1.length <= 2);
});

test('messages are read in any order', () => {
  const w = world('a1', 'b1');
  const bodies = Array.from({ length: 6 }, (_, i) => w.write('a1', `m${i}`));
  for (const i of [5, 0, 3, 1, 4, 2]) assert.equal(w.read('b1', 'a1', bodies[i]), `m${i}`);
});

test('a device that wasn’t confirmed, or is another one now, isn’t read', () => {
  const w = world('a1', 'b1');
  const body = w.write('a1', 'x');
  const r = w.read('b1', 'a1', body, {});
  assert.equal(r.closed, 'unknown');
  assert.equal(r.from.deviceId, 'a1');
  assert.equal(r.from.identity.sign, w.devices.a1.device.identity.sign.publicKey);
  assert.equal(w.read('b1', 'a1', body, { a1: e2.createIdentity().sign.publicKey }).closed, 'unknown');
  assert.equal(w.read('b1', 'a1', body), 'x'); // confirmed: nothing was lost
  // With a session already there, too.
  w.read('a1', 'b1', w.write('b1', 'y'));
  const later = w.write('a1', 'z');
  assert.deepEqual(w.read('b1', 'a1', later, { a1: e2.createIdentity().sign.publicKey }), { closed: 'bad' });
  assert.equal(w.read('b1', 'a1', later), 'z');
});

test('a message opens only as its sender’s, in its chat, and whole', () => {
  const w = world('a1', 'b1', 'b2');
  const body = w.write('a1', 'x');
  const all = { ...w.known('a'), ...w.known('b') };
  assert.ok('closed' in w.read('b1', 'b2', body, all)); // the server says Ben wrote it
  assert.ok('closed' in w.read('b1', 'a1', body, all, 'chat-2'));
  const m = JSON.parse(body);
  const flip = (c) => `${c[0] === 'A' ? 'B' : 'A'}${c.slice(1)}`;
  assert.deepEqual(w.read('b1', 'a1', JSON.stringify({ ...m, c: flip(m.c) })), { closed: 'bad' });
  for (const bad of ['', '{}', 'null', '{"v":2}', '{"v":2,"c":"","k":[null]}', JSON.stringify({ ...m, k: [{ h: { t: 'b1' } }] })]) assert.ok('closed' in w.read('b1', 'a1', bad));
  assert.equal(w.read('b1', 'a1', body), 'x');
});

test('one of the receivers can’t put other words in the sender’s mouth', async () => {
  const { default: nacl } = await import('tweetnacl');
  const w = world('a1', 'b1', 'b2');
  const body = JSON.parse(w.write('a1', 'yes'));
  // b2 opens its copy, so it has the text's key, and seals another text with it for b1.
  const entry = body.k.find((e) => e.h.t === 'b2');
  const b2 = w.devices.b2.device;
  const session = e2.acceptSession({ conversationId: ID, me: { userId: 'b', deviceId: 'b2' }, peer: { userId: 'a', deviceId: 'a1' }, identity: b2.identity, setup: entry.h.s, signedPrekey: b2.signed[0], oneTimePrekey: b2.once.find((k) => k.id === entry.h.s.oneTimePrekeyId) });
  const { k } = JSON.parse(e2.open(session, JSON.stringify(entry)).message);
  const c = Buffer.from(nacl.secretbox(Buffer.from('no!'), new Uint8Array(24), Buffer.from(k, 'base64'))).toString('base64');
  assert.deepEqual(w.read('b1', 'a1', JSON.stringify({ ...body, c })), { closed: 'bad' });
});

test('the safety code is the same in any order and changes with every device', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((u) => ({ userId: u, deviceId: `${u}1`, identity: e2.createIdentity().sign.publicKey }));
  const hex = (...list) => Buffer.from(chat.safetyDigest(list)).toString('hex');
  assert.equal(hex(a, b), hex(b, a));
  for (const other of [[a], [a, b, c], [a, { ...b, deviceId: 'b2' }], [a, { ...b, userId: 'x' }], [a, { ...b, identity: c.identity }]]) assert.notEqual(hex(...other), hex(a, b));
});

test('a chat with many devices stays within what the server takes', () => {
  const w = world('a1', ...Array.from({ length: 19 }, (_, i) => `a${i + 2}`), ...Array.from({ length: 20 }, (_, i) => `b${i + 1}`));
  const body = w.write('a1', '界'.repeat(4000));
  assert.ok(body.length < 60_000, `${body.length}`);
});
