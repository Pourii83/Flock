import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';

// auth.js reads the secret through env.js at import, so set a valid environment first.
process.env.JWT_SECRET = 'test-secret-0123456789abcdef0123456789';
process.env.DATABASE_URL = 'postgres://flock:flock@127.0.0.1:5432/flock';
const auth = await import('../src/auth.js');

const USER = '6f0e7d1c-4a2b-4c3d-8e9f-0123456789ab';

test('a session token gives back its user', () => {
  const token = auth.signToken(USER);
  assert.equal(auth.verifyToken(token), USER);
});

test('a token from another secret or a broken token is refused', () => {
  const foreign = jwt.sign({ sub: USER }, 'another-secret-0123456789abcdef0123', { expiresIn: '30d' });
  assert.equal(auth.verifyToken(foreign), null);
  assert.equal(auth.verifyToken('not.a.token'), null);
  assert.equal(auth.verifyToken(''), null);
});

test('a guest token is not a user session', () => {
  const token = auth.signGuestToken({ guestId: 'g1', name: 'Sara', roomId: 'r1' }, 3600);
  assert.equal(auth.verifyToken(token), null);
  assert.deepEqual(auth.verifyGuestToken(token), { guestId: 'g1', name: 'Sara', roomId: 'r1' });
});

test('a user token is not a guest pass', () => {
  assert.equal(auth.verifyGuestToken(auth.signToken(USER)), null);
});

test('file links work, then stop after they expire', () => {
  const messageId = 'msg-1';
  const { exp, sig } = auth.signFileLink(messageId, 600);
  assert.equal(auth.verifyFileLink(messageId, exp, sig), true);
  assert.equal(auth.verifyFileLink('msg-2', exp, sig), false);
  assert.equal(auth.verifyFileLink(messageId, exp, sig + 'x'), false);
  assert.equal(auth.verifyFileLink(messageId, exp, ''), false);

  const old = auth.signFileLink(messageId, -10);
  assert.equal(auth.verifyFileLink(messageId, old.exp, old.sig), false);
  assert.equal(auth.verifyFileLink(messageId, 'soon', sig), false);
});

test('the session hash ignores the signature part', () => {
  const token = auth.signToken(USER);
  const [header, payload] = token.split('.');
  assert.equal(auth.tokenHash(token), auth.tokenHash(`${header}.${payload}.other-signature`));
  assert.notEqual(auth.tokenHash(token), auth.tokenHash(auth.signToken(USER)));
});
