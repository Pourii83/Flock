import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { silenceMp4 } from '../src/mp4.js';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'flock-mp4-'));
after(() => fs.rm(dir, { recursive: true, force: true }));

const u32 = (...n) => Buffer.concat(n.map((v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; }));
const box = (type, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]);
};
const trak = (id, kind, width = 0, height = 0) =>
  box('trak',
    box('tkhd', u32(0, 0, 0, id), Buffer.alloc(60), u32(width * 65536, height * 65536)),
    box('mdia', box('hdlr', u32(0, 0), Buffer.from(kind, 'latin1'), Buffer.alloc(12))));
const ftyp = box('ftyp', Buffer.from('isom', 'latin1'), u32(0));
const mdat = box('mdat', Buffer.from('soun trak free'));
const write = async (name, ...parts) => {
  const file = path.join(dir, name);
  await fs.writeFile(file, Buffer.concat(parts));
  return file;
};
const count = (buf, type) => buf.toString('latin1').split(type).length - 1;

test('the sound track goes, the picture and every offset stay', async () => {
  const source = Buffer.concat([ftyp, box('moov', box('mvhd'), trak(1, 'vide', 320, 240), trak(2, 'soun')), mdat]);
  const file = await write('a.mp4', source);
  assert.deepEqual(await silenceMp4(file), { width: 320, height: 240 });
  const after = await fs.readFile(file);
  assert.equal(after.length, source.length);
  assert.deepEqual(after.subarray(-mdat.length), mdat);
  assert.equal(count(after, 'trak'), count(source, 'trak') - 1);
  // Silent already: nothing more to change.
  assert.deepEqual(await silenceMp4(file), { width: 320, height: 240 });
  assert.deepEqual(await fs.readFile(file), after);
});

test('a fragmented recording loses the sound of every fragment', async () => {
  const traf = (id) => box('traf', box('tfhd', u32(0, id)));
  const moof = box('moof', box('mfhd', u32(0, 1)), traf(1), traf(2));
  const file = await write('b.mp4', ftyp, box('moov', trak(1, 'vide', 64, 48), trak(2, 'soun'), box('mvex', box('trex', u32(0, 1)), box('trex', u32(0, 2)))), moof, mdat, moof, mdat);
  assert.deepEqual(await silenceMp4(file), { width: 64, height: 48 });
  const after = await fs.readFile(file);
  assert.equal(count(after, 'traf'), 2);
  assert.equal(count(after, 'trex'), 1);
});

test('anything else is refused and left as it was', async () => {
  const cases = {
    'text.mp4': [Buffer.from('not a video at all')],
    'empty.mp4': [],
    'sound-only.mp4': [ftyp, box('moov', trak(1, 'soun')), mdat],
    'no-index.mp4': [ftyp, mdat],
    'cut.mp4': [ftyp, box('moov', trak(1, 'vide', 10, 10), trak(2, 'soun')).subarray(0, -20)],
    'bad-size.mp4': [ftyp, box('moov', trak(1, 'vide', 10, 10), trak(2, 'soun'), u32(9999), Buffer.from('trak'))],
  };
  for (const [name, parts] of Object.entries(cases)) {
    const file = await write(name, ...parts);
    assert.equal(await silenceMp4(file), null, name);
    assert.deepEqual(await fs.readFile(file), Buffer.concat(parts), name);
  }
});
