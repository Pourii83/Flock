import test from 'node:test';
import assert from 'node:assert/strict';

import { createLimiter } from '../src/ratelimit.js';

test('a key is blocked only after it reaches the limit', () => {
  const limiter = createLimiter({ limit: 3, windowMs: 60_000 });
  const t = 1_000_000;
  assert.equal(limiter.blockedFor('a', t), 0);
  limiter.hit('a', t);
  limiter.hit('a', t);
  assert.equal(limiter.blockedFor('a', t), 0);
  limiter.hit('a', t);
  assert.equal(limiter.blockedFor('a', t), 60);
});

test('the block lasts until the window ends, then the key starts fresh', () => {
  const limiter = createLimiter({ limit: 1, windowMs: 15_000 });
  const t = 1_000_000;
  limiter.hit('a', t);
  assert.equal(limiter.blockedFor('a', t + 10_000), 5);
  assert.equal(limiter.blockedFor('a', t + 15_000), 0);
  limiter.hit('a', t + 15_000);
  assert.equal(limiter.blockedFor('a', t + 15_001), 15);
});

test('keys are counted separately', () => {
  const limiter = createLimiter({ limit: 1, windowMs: 60_000 });
  limiter.hit('a', 1000);
  assert.ok(limiter.blockedFor('a', 1000) > 0);
  assert.equal(limiter.blockedFor('b', 1000), 0);
});

test('undo takes one hit back', () => {
  const limiter = createLimiter({ limit: 2, windowMs: 60_000 });
  limiter.hit('a', 1000);
  limiter.hit('a', 1000);
  assert.ok(limiter.blockedFor('a', 1000) > 0);
  limiter.undo('a', 1000);
  assert.equal(limiter.blockedFor('a', 1000), 0);
  limiter.undo('missing', 1000);
});

test('reset and sweep clear counters', () => {
  const limiter = createLimiter({ limit: 1, windowMs: 10_000 });
  limiter.hit('a', 1000);
  limiter.reset('a');
  assert.equal(limiter.blockedFor('a', 1000), 0);
  limiter.hit('a', 1000);
  limiter.sweep(11_000);
  assert.equal(limiter.blockedFor('a', 11_000), 0);
});
