// Aparat links in Watch together (Flock Issues). Aparat's embedded player can't be controlled from another
// page, so it can't be kept in sync; its public API gives the same MP4 files its own download button does,
// and the call's video player plays those. Their addresses work for a few hours, longer than it takes to watch.
import { get } from 'node:https';

/** Tallest picture sent to everyone: a call is running at the same time. */
const MAX_HEIGHT = 720;

/** The video's id in an Aparat page or embed link, or null. */
export function aparatId(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (!/^(www\.|m\.)?aparat\.com$/.test(url.hostname)) return null;
  return url.pathname.match(/^\/(?:v|embed|video\/video\/embed\/videohash)\/([a-zA-Z0-9]{5,10})(?:\/|$)/)?.[1] ?? null;
}

const readJson = (url) =>
  new Promise((resolve, reject) => {
    const req = get(url, { signal: AbortSignal.timeout(6000), headers: { Accept: 'application/json' } }, (res) => {
      if (res.statusCode !== 200) {
        res.destroy();
        return reject(new Error(`Aparat answered ${res.statusCode}`));
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('error', reject);
      res.on('data', (chunk) => {
        body += chunk;
        if (body.length > 1_000_000) res.destroy(new Error('answer too long'));
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('error', reject);
  });

/** Only files on Aparat's own servers: this address is opened by everyone in the call. */
const ownFile = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && /(^|\.)aparat\.com$/.test(url.hostname) ? url.href : null;
  } catch {
    return null;
  }
};

/** The best file to watch in an API answer, or null (live, password, or its owner doesn't allow downloads). */
export function pickFile(answer) {
  const video = answer?.data?.attributes;
  if (!video || video.can_download === false || video.can_download === 'no' || video.video_pass) return null;
  const files = (Array.isArray(video.file_link_all) ? video.file_link_all : [])
    .map((f) => ({ height: Number.parseInt(f?.profile, 10) || 0, url: ownFile(f?.urls?.[0]) }))
    .filter((f) => f.url && f.height)
    .sort((a, b) => a.height - b.height);
  const file = files.filter((f) => f.height <= MAX_HEIGHT).at(-1) ?? files[0];
  return file ? { url: file.url, title: typeof video.title === 'string' ? video.title.trim().slice(0, 200) : '' } : null;
}

export const aparatFile = async (id) => pickFile(await readJson(`https://www.aparat.com/api/fa/v1/video/video/show/videohash/${id}`));
