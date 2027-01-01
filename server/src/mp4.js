// Silent MP4s for "My GIFs" (Flock Issues): most GIFs saved from other messengers are really short MP4 videos.
// The sound goes without any video tool: an audio track's box is renamed to "free", which players skip.
// Nothing moves in the file, so every offset stays right.
import fs from 'node:fs/promises';

/** The index of a real GIF-like clip is a few KB; a huge one isn't read into memory. */
const MAX_INDEX = 16 * 1024 * 1024;

/** The boxes inside buf[start, end); null when their sizes don't add up. */
function boxes(buf, start, end) {
  const out = [];
  for (let at = start; at < end; ) {
    if (end - at < 8) return null;
    let size = buf.readUInt32BE(at);
    let head = 8;
    if (size === 1) {
      if (end - at < 16) return null;
      size = Number(buf.readBigUInt64BE(at + 8));
      head = 16;
    } else if (size === 0) size = end - at;
    if (size < head || at + size > end) return null;
    out.push({ type: buf.toString('latin1', at + 4, at + 8), at, body: at + head, end: at + size });
    at += size;
  }
  return out;
}
const child = (buf, box, type) => box && boxes(buf, box.body, box.end)?.find((b) => b.type === type);

/** The top-level boxes, read from the file one header at a time. */
async function topBoxes(handle, length) {
  const out = [];
  const head = Buffer.alloc(16);
  for (let at = 0; at < length; ) {
    const { bytesRead } = await handle.read(head, 0, 16, at);
    if (bytesRead < 8) return null;
    let size = head.readUInt32BE(0);
    if (size === 1) size = bytesRead === 16 ? Number(head.readBigUInt64BE(8)) : 0;
    else if (size === 0) size = length - at;
    if (size < 8 || at + size > length || out.length > 20_000) return null;
    out.push({ type: head.toString('latin1', 4, 8), at, size });
    at += size;
  }
  return out;
}

/** Takes the sound out of an MP4, in place. Its picture size, or null when it isn't an MP4 with a picture. */
export async function silenceMp4(file) {
  const handle = await fs.open(file, 'r+');
  try {
    const top = await topBoxes(handle, (await handle.stat()).size);
    if (top?.[0]?.type !== 'ftyp') return null;
    const load = async (box) => {
      if (box.size > MAX_INDEX) return null;
      const buf = Buffer.alloc(box.size);
      await handle.read(buf, 0, box.size, box.at);
      return buf;
    };
    const index = top.find((b) => b.type === 'moov');
    const moov = index && (await load(index));
    const whole = moov && boxes(moov, 0, moov.length)?.[0];
    const parts = whole && boxes(moov, whole.body, whole.end);
    if (!parts) return null;

    let size = null;
    const sound = new Set();
    /** File positions of the box names to overwrite; written only once the whole file made sense. */
    const silenced = [];
    for (const trak of parts.filter((b) => b.type === 'trak')) {
      const tkhd = child(moov, trak, 'tkhd');
      const hdlr = child(moov, child(moov, trak, 'mdia'), 'hdlr');
      if (!tkhd || !hdlr || hdlr.end - hdlr.body < 12 || tkhd.end - tkhd.body < 84) return null;
      const kind = moov.toString('latin1', hdlr.body + 8, hdlr.body + 12);
      if (kind === 'soun') {
        // Version 1 headers keep their two dates in 8 bytes each.
        sound.add(moov.readUInt32BE(tkhd.body + (moov[tkhd.body] === 1 ? 20 : 12)));
        silenced.push(index.at + trak.at + 4);
      } else if (kind === 'vide' && !size) {
        const width = moov.readUInt32BE(tkhd.end - 8) >>> 16;
        const height = moov.readUInt32BE(tkhd.end - 4) >>> 16;
        if (width && height) size = { width, height };
      }
    }
    if (!size) return null;

    // Recordings made in a browser come in fragments, and each one names its tracks again.
    const mvex = parts.find((b) => b.type === 'mvex');
    if (mvex && sound.size) {
      for (const trex of boxes(moov, mvex.body, mvex.end) ?? [])
        if (trex.type === 'trex' && trex.end - trex.body >= 8 && sound.has(moov.readUInt32BE(trex.body + 4))) silenced.push(index.at + trex.at + 4);
      for (const box of top.filter((b) => b.type === 'moof')) {
        const moof = await load(box);
        const root = moof && boxes(moof, 0, moof.length)?.[0];
        const inside = root && boxes(moof, root.body, root.end);
        if (!inside) return null;
        for (const traf of inside.filter((b) => b.type === 'traf')) {
          const tfhd = child(moof, traf, 'tfhd');
          if (!tfhd || tfhd.end - tfhd.body < 8) return null;
          if (sound.has(moof.readUInt32BE(tfhd.body + 4))) silenced.push(box.at + traf.at + 4);
        }
      }
    }
    for (const at of silenced) await handle.write('free', at, 'latin1');
    return size;
  } finally {
    await handle.close();
  }
}
