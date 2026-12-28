// Packs Google's Noto Animated Emoji (Lottie, CC BY 4.0) for the server and lists them for the app.
//   node scripts/pack-emoji.mjs <folder>
// <folder> keeps the downloads, so a second run only fetches what is missing. Writes
// server/src/emoji/<key>.json.gz and apps/client/src/lib/animated-emoji-list.ts. The key is the
// emoji's code points in hex, joined by "_", without the emoji mark (fe0f).
// Many animations begin with a plain face or nothing at all. scripts/emoji-rest.json has the frame of each
// that looks most like the still emoji (found by drawing them all and comparing); it stands still there.
// If a file's content ever changes, raise EMOJI_VERSION in apps/client/src/lib/animated-emoji.ts:
// devices keep the files for a year.
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

const folder = process.argv[2];
if (!folder) throw new Error('Usage: node scripts/pack-emoji.mjs <download folder>');
fs.mkdirSync(folder, { recursive: true });
const root = path.join(import.meta.dirname, '..');
const out = path.join(root, 'server/src/emoji');

const catalogue = await (await fetch('https://googlefonts.github.io/noto-emoji-animation/data/api.json')).json();
const all = catalogue.icons.map((icon) => icon.codepoint);

const queue = all.filter((code) => !fs.existsSync(path.join(folder, `${code}.json`)));
await Promise.all(
  Array.from({ length: 12 }, async () => {
    for (let code; (code = queue.shift()); ) {
      const res = await fetch(`https://fonts.gstatic.com/s/e/notoemoji/latest/${code}/lottie.json`);
      // A few names in the catalogue have no file.
      if (res.status === 404) console.warn('no animation', code);
      else if (!res.ok) throw new Error(`${code}: ${res.status}`);
      else fs.writeFileSync(path.join(folder, `${code}.json`), JSON.stringify(await res.json()));
    }
  }),
);

/**
 * The small players don't run After Effects expressions. Nearly all of them only say "the same path as
 * that other shape", so the shape's own values go in their place; false for any other expression.
 */
function resolveExpressions(animation) {
  const comps = [animation, ...(animation.assets ?? [])].filter((c) => c.layers);
  const shapesOf = (layer) => [layer.shapes].flat().filter(Boolean);
  let ok = true;
  const visit = (value, comp, layer) => {
    if (!value || typeof value !== 'object') return;
    if (typeof value.x === 'string') {
      const from = /^var \$bm_rt;\s*\$bm_rt = thisComp\.layer\('([^']+)'\)((?:\.content\('[^']+'\))+)\.path;$/.exec(value.x.trim());
      const source = from && comp.layers.find((l) => l.nm === from[1]);
      let items = source ? shapesOf(source) : [];
      let found;
      for (const [, name] of from ? from[2].matchAll(/content\('([^']+)'\)/g) : []) {
        found = items.find((i) => i.nm === name);
        items = found?.it ?? [];
      }
      // The other shape may itself follow a third one.
      if (found && typeof found.ks?.x === 'string' && found.ks !== value) visit(found, comp, source);
      if (!found?.ks || typeof found.ks.x === 'string' || (found.ks.a === 1 && (source.st ?? 0) !== (layer.st ?? 0))) {
        // An expression that gives a property its own value changes nothing.
        if (!/transform\.xPosition;$/.test(value.x)) ok = false;
      } else Object.assign(value, { a: found.ks.a, k: found.ks.k });
      delete value.x;
    }
    for (const child of Object.values(value)) visit(child, comp, layer);
  };
  for (const comp of comps) for (const layer of comp.layers) visit(layer, comp, layer);
  return ok;
}

/** Drops the editor's names and digits nobody can see at the size these are drawn (up to 77 px of 512). */
function slim(value) {
  if (typeof value === 'number') return Number(value.toFixed(Math.abs(value) >= 10 ? 1 : 3));
  if (Array.isArray(value)) return value.map(slim);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([k, v]) => !((k === 'nm' || k === 'mn') && typeof v === 'string')).map(([k, v]) => [k, slim(v)]));
  return value;
}

for (const file of fs.existsSync(out) ? fs.readdirSync(out) : []) if (file.endsWith('.gz')) fs.unlinkSync(path.join(out, file));
fs.mkdirSync(out, { recursive: true });
const restFrames = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'emoji-rest.json'), 'utf8'));
const keys = new Map();
let bytes = 0;
for (const code of all) {
  const source = path.join(folder, `${code}.json`);
  if (!fs.existsSync(source)) continue;
  const key = code.split('_').filter((c) => c !== 'fe0f').join('_');
  const animation = JSON.parse(fs.readFileSync(source, 'utf8'));
  if (!resolveExpressions(animation)) {
    console.warn('needs the full player, left out', code);
    continue;
  }
  if (keys.has(key)) throw new Error(`two animations for ${key}`);
  if (animation.ip !== 0) throw new Error(`${code} doesn't start at frame 0`);
  // Skin tones move like the yellow one.
  const rest = restFrames[key.split('_').filter((c) => !/^1f3f[b-f]$/.test(c)).join('_')] ?? 0;
  keys.set(key, `${key}:${Math.min(rest, Math.floor(animation.op) - 1)}:${Math.floor(animation.op)}`);
  const packed = gzipSync(JSON.stringify(slim(animation)), { level: 9 });
  bytes += packed.length;
  fs.writeFileSync(path.join(out, `${key}.json.gz`), packed);
}

const lines = [...keys.values()].sort().join(' ').match(/.{1,110}(?: |$)/g).map((line) => `  '${line}'`);
fs.writeFileSync(
  path.join(root, 'apps/client/src/lib/animated-emoji-list.ts'),
  `// Written by scripts/pack-emoji.mjs: the emojis the server has an animation for,\n// each with the frame it stands still on and its number of frames.\nexport const ANIMATED =\n${lines.join(' +\n')};\n`,
);
console.log(`${keys.size} emojis, ${(bytes / 1e6).toFixed(1)} MB`);
