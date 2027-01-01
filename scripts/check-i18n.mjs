#!/usr/bin/env node
// Checks the client's translation files against the strings the code uses.
// Fails on a used key with no Persian text, a placeholder that differs between the two
// languages, an empty translation, and a key written twice in the Persian file.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const clientSrc = join(root, 'apps/client/src');
const faFile = join(clientSrc, 'lib/i18n.fa.ts');

function unescapeJs(text) {
  return text.replace(/\\(['"\\])/g, '$1').replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t');
}

/** Reads the flat `fa` dictionary: quoted or bare keys, one entry per top-level property. */
function readFaDictionary(source) {
  const entries = [];
  const body = source.slice(source.indexOf('{') + 1);
  const pattern = /^[ \t]{2}(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|([A-Za-z_$][\w$]*))\s*:\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/gm;
  let match;
  while ((match = pattern.exec(body))) {
    const key = match[1] ?? match[2] ?? match[3];
    const value = match[4] ?? match[5] ?? '';
    entries.push({ key: match[3] ?? unescapeJs(key), value: unescapeJs(value) });
  }
  return entries;
}

function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts') && name !== 'i18n.fa.ts') out.push(path);
  }
  return out;
}

const faEntries = readFaDictionary(readFileSync(faFile, 'utf8'));
const fa = new Map();
const errors = [];

for (const { key, value } of faEntries) {
  if (fa.has(key)) errors.push(`duplicate Persian key: ${JSON.stringify(key)}`);
  fa.set(key, value);
  if (!value.trim()) errors.push(`empty Persian text for ${JSON.stringify(key)}`);
}

const used = new Map();
const tPattern = /\bt\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1/g;
for (const file of sourceFiles(clientSrc)) {
  const rel = relative(root, file).replaceAll('\\', '/');
  const text = readFileSync(file, 'utf8');
  let match;
  while ((match = tPattern.exec(text))) {
    const key = unescapeJs(match[2]);
    if (!used.has(key)) used.set(key, new Set());
    used.get(key).add(rel);
  }
}

const placeholders = (text) => [...new Set(text.match(/\{[a-zA-Z0-9_]+\}/g) ?? [])].sort();
for (const [key, value] of fa) {
  const want = placeholders(key);
  const got = placeholders(value);
  if (want.join() !== got.join()) {
    errors.push(`placeholders differ for ${JSON.stringify(key)}: expected ${want.join(', ') || 'none'}, got ${got.join(', ') || 'none'}`);
  }
}
for (const [key, files] of [...used].sort(([a], [b]) => a.localeCompare(b))) {
  if (!fa.has(key)) errors.push(`missing Persian text for ${JSON.stringify(key)} (used in ${[...files].sort().join(', ')})`);
}

if (errors.length) {
  console.error(`i18n check failed (${errors.length}):`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}
console.log(`i18n check passed: ${used.size} used strings, ${fa.size} Persian entries.`);
