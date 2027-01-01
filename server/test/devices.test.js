// Secret chats v2 on the server: device bundles and v2 envelopes, over HTTP against a real PostgreSQL.
// Runs when TEST_DATABASE_URL names a database it may fill (CI gives it one); skipped otherwise.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const url = process.env.TEST_DATABASE_URL;

test('device bundles', { skip: !url && 'TEST_DATABASE_URL is not set' }, async (t) => {
  process.env.JWT_SECRET = 'test-secret-0123456789abcdef0123456789';
  process.env.DATABASE_URL = url;
  const { default: express } = await import('express');
  const db = await import('../src/db.js');
  const { signToken } = await import('../src/auth.js');
  const { createRouter } = await import('../src/routes.js');
  await db.migrate();

  // Nobody is connected in this test: what the router tells the sockets goes nowhere.
  const realtime = new Proxy({ liveSessions: () => new Set() }, { get: (o, name) => o[name] ?? (async () => {}) });
  const app = express().use(express.json()).use('/api', createRouter(realtime));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const people = [];
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await db.query('DELETE FROM conversations WHERE created_by = ANY($1::uuid[])', [people]);
    await db.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [people]);
    await db.pool.end();
  });

  const person = async () => {
    const id = db.newId();
    const name = `t${id.slice(0, 12).replace('-', '')}`;
    await db.query("INSERT INTO users (id, username, display_name, password_hash, avatar_color, created_at) VALUES ($1, $2, $2, 'x', '#fff', $3)", [id, name, db.now()]);
    people.push(id);
    return signIn(id);
  };
  const signIn = (id) => {
    const token = signToken(id);
    const call = async (method, path, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    return { id, call };
  };
  const bytes = (n) => crypto.randomBytes(n).toString('base64');
  const identity = () => ({ sign: bytes(32), agree: bytes(32), agreeSignature: bytes(64) });
  const signedPrekey = (id) => ({ id, publicKey: bytes(32), signature: bytes(64) });
  const once = (from, count) => Array.from({ length: count }, (_, i) => ({ id: from + i, publicKey: bytes(32) }));
  const device = async (who) => (await who.call('POST', '/devices', { publicKey: bytes(32) })).body.id;

  const [ann, ben, cat] = await Promise.all([person(), person(), person()]);
  const id = await device(ann);
  const me = identity();

  await t.test('a device without an identity is not offered to others', async () => {
    assert.deepEqual((await ben.call('GET', `/users/${ann.id}/devices`)).body, []);
    assert.equal((await ben.call('POST', `/devices/${id}/bundle`)).status, 404);
    assert.equal((await ann.call('POST', `/devices/${id}/prekeys`, { oneTimePrekeys: once(1, 1) })).status, 409);
  });

  await t.test('only its owner sets a bundle, and only a well-formed one', async () => {
    const good = { identity: me, signedPrekey: signedPrekey(1), oneTimePrekeys: once(1, 3) };
    assert.equal((await ben.call('PUT', `/devices/${id}/bundle`, good)).status, 404);
    for (const bad of [
      {},
      { ...good, identity: { ...me, sign: 'short' } },
      { ...good, signedPrekey: { ...good.signedPrekey, signature: bytes(32) } },
      { ...good, signedPrekey: { ...good.signedPrekey, id: -1 } },
      { ...good, oneTimePrekeys: [...once(1, 1), ...once(1, 1)] },
      { ...good, oneTimePrekeys: once(1, 201) },
      { ...good, oneTimePrekeys: [null] },
    ])
      assert.equal((await ann.call('PUT', `/devices/${id}/bundle`, bad)).status, 400);
    assert.deepEqual(await ann.call('PUT', `/devices/${id}/bundle`, good), { status: 200, body: { oneTimePrekeys: 3 } });
    const [listed] = (await ben.call('GET', `/users/${ann.id}/devices`)).body;
    assert.equal(listed.id, id);
    assert.deepEqual(listed.identity, me);
  });

  await t.test('the signed prekey rotates, the identity never changes', async () => {
    const next = signedPrekey(2);
    assert.equal((await ann.call('PUT', `/devices/${id}/bundle`, { identity: me, signedPrekey: next })).status, 200);
    assert.equal((await ann.call('PUT', `/devices/${id}/bundle`, { identity: identity(), signedPrekey: signedPrekey(3) })).status, 409);
    const state = (await ann.call('GET', `/devices/${id}/prekeys`)).body;
    assert.equal(state.signedPrekey.id, 2);
    assert.equal(state.oneTimePrekeys, 3);
    assert.equal((await ben.call('GET', `/devices/${id}/prekeys`)).status, 404);
  });

  await t.test('asked for together, every one-time prekey goes to one person only', async () => {
    const got = await Promise.all([ben, cat, ben, cat, ben].map((p) => p.call('POST', `/devices/${id}/bundle`)));
    assert.ok(got.every((g) => g.status === 200 && g.body.userId === ann.id && g.body.signedPrekey.id === 2));
    const ids = got.map((g) => g.body.oneTimePrekey?.id).filter((n) => n !== undefined);
    assert.equal(new Set(ids).size, ids.length);
    const left = (await ann.call('GET', `/devices/${id}/prekeys`)).body.oneTimePrekeys;
    assert.equal(ids.length + left, 3);
  });

  await t.test('one-time prekeys are added up to the limit, twice the same counts once', async () => {
    const before = (await ann.call('GET', `/devices/${id}/prekeys`)).body.oneTimePrekeys;
    const more = { oneTimePrekeys: once(100, 20) };
    assert.equal((await ann.call('POST', `/devices/${id}/prekeys`, more)).body.oneTimePrekeys, before + 20);
    assert.equal((await ann.call('POST', `/devices/${id}/prekeys`, more)).body.oneTimePrekeys, before + 20);
    assert.equal((await ann.call('POST', `/devices/${id}/prekeys`, { oneTimePrekeys: once(1000, 200) })).status, 409);
    assert.equal((await ann.call('GET', `/devices/${id}/prekeys`)).body.oneTimePrekeys, before + 20);
  });

  await t.test('one person can’t use up someone’s keys', async () => {
    const dan = await person();
    const codes = [];
    for (let i = 0; i < 11; i++) codes.push((await dan.call('POST', `/devices/${id}/bundle`)).status);
    assert.deepEqual(codes, [...Array(10).fill(200), 429]);
  });

  await t.test('a block closes both ways', async () => {
    await db.query('INSERT INTO user_blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, $3)', [ann.id, cat.id, db.now()]);
    assert.equal((await cat.call('GET', `/users/${ann.id}/devices`)).status, 403);
    assert.equal((await cat.call('POST', `/devices/${id}/bundle`)).status, 403);
  });

  const join = async (who) => {
    const d = await device(who);
    assert.equal((await who.call('PUT', `/devices/${d}/bundle`, { identity: identity(), signedPrekey: signedPrekey(1) })).status, 200);
    return d;
  };
  /** The same person signed in once more, on another device. */
  const again = (who) => signIn(who.id);

  await t.test('a v2 message is for every device of both people', async () => {
    const start = (version = 2) => ann.call('POST', '/conversations/secret', { userId: ben.id, deviceId: id, version });
    assert.equal((await start()).status, 409); // Ben's devices are all v1 ones
    assert.equal((await start(null)).status, 409); // as an app from before v2 asks
    const his = await join(ben);
    assert.equal((await ann.call('POST', '/conversations/secret', { userId: ben.id, deviceId: db.newId(), version: 2 })).status, 400);
    const made = await start(2);
    assert.equal(made.status, 201);
    assert.equal(made.body.secret.version, 2);
    const chat = made.body.id;
    assert.equal((await start(2)).body.id, chat);
    assert.equal((await ben.call('POST', '/conversations/secret', { userId: ann.id, deviceId: his, version: 2 })).body.id, chat); // one for the two of them
    assert.equal((await ben.call('POST', `/conversations/${chat}/secret/accept`, { deviceId: his })).status, 400);

    const key = (f, t, more) => ({ v: 2, h: { f, t, k: bytes(32), p: 0, n: 0, ...more }, c: bytes(140) });
    const send = async (k, c = bytes(40), who = ann) => (await who.call('POST', `/conversations/${chat}/messages`, { body: JSON.stringify({ v: 2, c, k }) })).status;
    assert.equal(await send([key(id, his)]), 201);
    const s = { identity: identity(), ephemeral: bytes(32), signedPrekeyId: 1, oneTimePrekeyId: 1 };
    assert.equal(await send([key(id, his, { s })], bytes(4000 * 3 + 16)), 201); // the longest text there is
    assert.equal(await send([key(id, his)], bytes(50_000)), 400);
    for (const k of [[], [null], 'x', [key(id, his, { n: -1 })], [key(id, his, { s: 'x' })], [key(id, his), key(id, his)]]) assert.equal(await send(k), 400);
    assert.equal(await send([key(his, id)]), 400); // in Ben's name
    assert.equal(await send([key(id, db.newId())]), 409);
    assert.equal((await ann.call('POST', `/conversations/${chat}/messages`, { body: JSON.stringify({ v: 1, n: bytes(24), c: bytes(40) }) })).status, 400);

    // Both sign in on one more device: a message that leaves one out is refused, edits too.
    const ben2 = again(ben);
    const his2 = await join(ben2);
    const mine2 = await join(again(ann));
    assert.equal(await send([key(id, his)]), 409);
    assert.equal(await send([key(id, his), key(id, his2)]), 409);
    const all = [key(id, his), key(id, his2), key(id, mine2)];
    assert.equal(await send(all), 201);
    const [last] = (await ben2.call('GET', `/conversations/${chat}/messages`)).body.slice(-1);
    assert.equal(JSON.parse(last.body).k.length, 3);
    const edit = async (k) => (await ann.call('PATCH', `/messages/${last.id}`, { body: JSON.stringify({ v: 2, c: bytes(40), k }) })).status;
    assert.equal(await edit([key(id, his)]), 409);
    assert.equal(await edit(all), 200);

    // The Devices list says which ones read secret chats; signing one out takes it out of them.
    const sessions = (await ben.call('GET', '/me/sessions')).body;
    assert.ok(sessions.every((x) => x.secretChats));
    await ben.call('DELETE', `/me/sessions/${sessions.find((x) => !x.current).id}`);
    assert.deepEqual((await ann.call('GET', `/users/${ben.id}/devices`)).body.map((d) => d.id), [his]);
    assert.equal((await ann.call('POST', `/devices/${his2}/bundle`)).status, 404);
    assert.equal(await send(all), 409);
    assert.equal(await send([key(id, his), key(id, mine2)]), 201);

    // Signed in again on the same device: back with the same identity, once the app says so.
    const ben3 = again(ben);
    assert.equal((await ben3.call('PUT', `/devices/${his2}/session`)).status, 200);
    assert.equal((await ann.call('PUT', `/devices/${his2}/session`)).status, 404);
    assert.deepEqual((await ann.call('GET', `/users/${ben.id}/devices`)).body.map((d) => d.id).sort(), [his, his2].sort());
    assert.equal(await send(all), 201);
  });

  await t.test('v1 secret chats that exist go on, no new one starts', async () => {
    const [mine, his] = [await device(ann), await device(ben)];
    assert.equal((await ann.call('POST', '/conversations/secret', { userId: ben.id, deviceId: mine })).status, 409);
    // One from before, as the server kept it.
    const made = { id: db.newId() };
    await db.query("INSERT INTO conversations (id, type, description, created_by, created_at, secret, secret_initiator_device) VALUES ($1, 'direct', '', $2, $3, TRUE, $4)", [made.id, ann.id, db.now(), mine]);
    for (const who of [ann, ben]) await db.query("INSERT INTO members (conversation_id, user_id, joined_at, last_read_at, role) VALUES ($1, $2, $3, $3, 'member')", [made.id, who.id, db.now()]);
    assert.equal((await ann.call('GET', `/conversations/${made.id}`)).body.secret.version, 1);
    const send = async (body) => (await ann.call('POST', `/conversations/${made.id}/messages`, { body: JSON.stringify(body) })).status;
    const v1 = { v: 1, n: bytes(24), c: bytes(40) };
    assert.equal(await send(v1), 409);
    assert.equal((await ben.call('POST', `/conversations/${made.id}/secret/accept`, { deviceId: his })).status, 200);
    assert.equal(await send(v1), 201);
    assert.equal(await send({ v: 2, c: bytes(40), k: [] }), 400);
  });

  await t.test('a device no chat uses is deleted, and a person has at most 20', async () => {
    const eve = await person();
    const ids = [];
    for (let i = 0; i < 21; i++) ids.push(await device(eve));
    const put = async (d) => (await eve.call('PUT', `/devices/${d}/bundle`, { identity: identity(), signedPrekey: signedPrekey(1), oneTimePrekeys: once(1, 2) })).status;
    for (const d of ids.slice(0, 20)) assert.equal(await put(d), 200);
    assert.equal(await put(ids[20]), 409);
    assert.equal((await eve.call('DELETE', `/devices/${ids[0]}`)).status, 200);
    assert.equal((await db.query('SELECT 1 FROM device_prekeys WHERE device_id = $1', [ids[0]])).length, 0);
    assert.equal((await db.query('SELECT 1 FROM device_keys WHERE id = $1', [ids[0]])).length, 0);
    assert.equal(await put(ids[20]), 200);
  });
});
