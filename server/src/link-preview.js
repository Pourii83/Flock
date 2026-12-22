import { resolve4 } from 'node:dns/promises';
import { get } from 'node:https';
import { isIP } from 'node:net';

const cache = new Map();
const excluded = /^(?:0|10|127|22[4-9]|23\d|24\d|25\d)\.|^(?:169\.254|192\.(?:0|88|168)|198\.(?:18|19|51)|203\.0|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|172\.(?:1[6-9]|2\d|3[01]))\./;

// Patterns stop at the next "<": a page made of unclosed tags must not keep the server busy.
// Fetch only public HTTPS HTML. Pin the resolved address and never follow redirects.
export async function preview(input) {
  if (typeof input !== 'string' || input.length > 2048) return null;
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || isIP(url.hostname) || !url.hostname.includes('.')) return null;
  url.hash = '';
  const hit = cache.get(url.href);
  if (hit && hit.expires > Date.now()) return hit.value;
  const [address] = await resolve4(url.hostname);
  if (!address || excluded.test(address)) return null;
  const html = await new Promise((resolve, reject) => {
    const req = get(url, { family: 4, agent: false, lookup: (_host, _opts, cb) => cb(null, address, 4),
      signal: AbortSignal.timeout(4500), headers: { Accept: 'text/html' } }, (res) => {
      if (res.statusCode !== 200 || !/^text\/html\b/i.test(res.headers['content-type'] || '')) {
        res.destroy();
        return resolve('');
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('error', reject);
      res.on('data', (chunk) => {
        body += chunk;
        if (body.length > 98304 || /<\/head>/i.test(chunk)) {
          resolve(body.slice(0, 98304));
          res.destroy();
        }
      });
      res.on('end', () => resolve(body));
    });
    req.on('error', reject);
  });
  const fields = {};
  for (const [tag] of html.matchAll(/<meta\b[^<>]{1,2048}>/gi)) {
    const key = tag.match(/\b(?:property|name)=["'](?:og:|twitter:)?(title|description)["']/i)?.[1]?.toLowerCase();
    const value = tag.match(/\bcontent=(["'])(.*?)\1/i)?.[2];
    if (key && value) fields[key] = value.slice(0, 300).replaceAll('&amp;', '&').replaceAll('&quot;', '"');
  }
  fields.title ||= html.match(/<title(?:\s[^<>]{0,200})?>([^<]{1,300})<\/title>/i)?.[1];
  const value = fields.title ? fields : null;
  if (cache.size >= 300) cache.delete(cache.keys().next().value);
  cache.set(url.href, { value, expires: Date.now() + 600000 });
  return value;
}
