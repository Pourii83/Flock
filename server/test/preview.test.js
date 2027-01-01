import test from 'node:test';
import assert from 'node:assert/strict';

import { plainPreview } from '../src/preview.js';

test('plain text stays as it is', () => {
  assert.equal(plainPreview('Hello world'), 'Hello world');
  assert.equal(plainPreview('سلام دنیا'), 'سلام دنیا');
});

test('empty input gives an empty preview', () => {
  assert.equal(plainPreview(''), '');
  assert.equal(plainPreview(null), '');
  assert.equal(plainPreview(undefined), '');
  assert.equal(plainPreview('   \n  '), '');
});

test('format marks lose their marks', () => {
  assert.equal(plainPreview('**bold** and __italic__'), 'bold and italic');
  assert.equal(plainPreview('~~gone~~ and `code`'), 'gone and code');
  assert.equal(plainPreview('nested **bold __and italic__**'), 'nested bold and italic');
});

test('spoilers stay hidden', () => {
  assert.equal(plainPreview('a ||secret|| b'), 'a ••• b');
});

test('code fences lose their fences', () => {
  assert.equal(plainPreview('```js\nlet x = 1\n```'), 'let x = 1');
});

test('links read as their label', () => {
  assert.equal(plainPreview('see [the docs](https://example.com/page)'), 'see the docs');
});

test('line breaks and extra spaces fold into one space', () => {
  assert.equal(plainPreview('one\n\n  two\tthree'), 'one two three');
});

test('a marker with no closing pair is kept as typed', () => {
  assert.equal(plainPreview('**not bold'), '**not bold');
  assert.equal(plainPreview('a ` b'), 'a ` b');
});
