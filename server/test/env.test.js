import test from 'node:test';
import assert from 'node:assert/strict';

// env.js checks the real environment when it is imported, so give it a valid one first.
process.env.JWT_SECRET = 'test-secret-0123456789abcdef0123456789';
process.env.DATABASE_URL = 'postgres://flock:flock@127.0.0.1:5432/flock';
const { validateEnv } = await import('../src/env.js');

const JWT = 'a'.repeat(64);
const remote = 'postgres://flock:s3cret-pass@db.example.com:5432/flock';

test('a complete environment passes', () => {
  assert.equal(validateEnv({ JWT_SECRET: JWT, DATABASE_URL: remote }), null);
});

test('a local database may use the default password', () => {
  assert.equal(validateEnv({ JWT_SECRET: JWT, DATABASE_URL: 'postgres://flock:flock@localhost:5432/flock' }), null);
});

test('a missing or short JWT secret is refused', () => {
  assert.match(validateEnv({ DATABASE_URL: remote }), /JWT_SECRET is not set/);
  assert.match(validateEnv({ JWT_SECRET: 'short', DATABASE_URL: remote }), /too short/);
});

test('an example JWT secret is refused', () => {
  assert.match(validateEnv({ JWT_SECRET: 'change-me-' + 'x'.repeat(40), DATABASE_URL: remote }), /example value/);
});

test('a missing or broken database address is refused', () => {
  assert.match(validateEnv({ JWT_SECRET: JWT }), /DATABASE_URL is not set/);
  assert.match(validateEnv({ JWT_SECRET: JWT, DATABASE_URL: 'not a url' }), /not a valid URL/);
});

test('an example database password is refused anywhere', () => {
  assert.match(validateEnv({ JWT_SECRET: JWT, DATABASE_URL: 'postgres://flock:change-me@db.example.com:5432/flock' }), /default or example/);
  assert.match(validateEnv({ JWT_SECRET: JWT, DATABASE_URL: 'postgres://flock:change-me@localhost:5432/flock' }), /default or example/);
});

test('a weak password is refused for a remote database', () => {
  for (const password of ['flock', 'postgres', 'password', '123456']) {
    assert.match(validateEnv({ JWT_SECRET: JWT, DATABASE_URL: `postgres://flock:${password}@db.example.com:5432/flock` }), /default or example/);
  }
});
