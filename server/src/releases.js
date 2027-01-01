// Server update checks: GitHub Releases are the source of truth for an installed server (not
// commits). The admin panel compares the latest release tag with the installed numeric release and
// can start a self-update; the actual download/install runs in a detached systemd unit so restarting
// the Flock service never kills the updater.
//
// The repository updates come from is trusted configuration: FLOCK_REPO in the server's own
// (root-owned) environment, or the main repository. The admin app cannot point updates at another
// repository, and self-update stays off unless the server owner sets SELF_UPDATE_ENABLED=1.
import fs from 'node:fs/promises';
import path from 'node:path';

import { installedVersion } from './version.js';

const DEFAULT_REPO = 'Pourii83/Flock';
const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
/** owner/name to check and download from; only the root-owned server environment can change it. */
const repoSlug = () => {
  const fromEnv = String(process.env.FLOCK_REPO ?? '').trim();
  return REPO_RE.test(fromEnv) ? fromEnv : DEFAULT_REPO;
};
const CACHE_MS = 10 * 60 * 1000;
/** After a failed check GitHub is left alone for a while: without internet every try takes seconds. */
const RETRY_MS = 2 * 60 * 1000;
let failedAt = 0;
/** The owner's GitHub mirror (`flockctl mirrors`, a root-owned file), or null. */
async function githubMirror() {
  const text = await fs.readFile('/etc/flock/mirrors.conf', 'utf8').catch(() => '');
  return /^GITHUB_MIRROR=(https?:\/\/\S+)$/m.exec(text)?.[1].replace(/\/$/, '') ?? null;
}

async function askLatest(url) {
  const res = await fetch(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'flock-server' },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

// Must match PathExists= in deploy/flock-self-update.path (StateDirectory=flock → /var/lib/flock).
const REQUEST_FILE = path.join(process.env.FLOCK_STATE_DIR || '/var/lib/flock', 'self-update-request');
const SELF_UPDATE_OFF = 'Self-update is off. Turn it on with SELF_UPDATE_ENABLED=1 in the server configuration.';

/** Self-update installs packages as root, so the server owner turns it on explicitly. */
export const selfUpdateEnabled = () => process.env.SELF_UPDATE_ENABLED === '1';

/** @typedef {{ tag: string, name: string, notes: string, url: string, publishedAt: string | null }} Release */
/** @type {{ at: number, release: Release | null }} */
let cache = { at: 0, release: null };

/** Numeric segments: "v1.9.1" -> [1,9,1], "v1.9.0-8-gabc" -> [1,9,0]. */
function segments(version) {
  if (!version) return [];
  const match = /(\d+(?:\.\d+)*)/.exec(String(version).replace(/^v/i, ''));
  return match ? match[1].split('.').map(Number) : [];
}

/** True when `candidate` is a newer release than `base`. */
export function isNewerRelease(candidate, base) {
  const next = segments(candidate);
  if (!next.length) return false;
  const current = segments(base);
  for (let i = 0; i < Math.max(next.length, current.length); i += 1) {
    const a = next[i] ?? 0;
    const b = current[i] ?? 0;
    if (a !== b) return a > b;
  }
  return false;
}

/** @returns {Promise<Release | null>} Latest GitHub release (cached; null when unreachable). */
export async function latestRelease(force = false) {
  const repo = repoSlug();
  if (!force && cache.release && Date.now() - cache.at < CACHE_MS) return cache.release;
  if (!force && Date.now() - failedAt < RETRY_MS) return cache.release;
  const url = `https://api.github.com/repos/${repo}/releases/latest`;
  try {
    const data = await askLatest(url).catch(async (err) => {
      const mirror = await githubMirror();
      if (!mirror) throw err;
      return askLatest(`${mirror}/${url}`);
    });
    const release = {
      tag: String(data.tag_name ?? ''),
      name: String(data.name ?? data.tag_name ?? ''),
      notes: String(data.body ?? '').slice(0, 4000),
      url: String(data.html_url ?? ''),
      publishedAt: data.published_at ?? null,
    };
    cache = { at: Date.now(), release };
    return release;
  } catch {
    failedAt = Date.now();
    return cache.release;
  }
}

/** What the admin panel needs: installed release vs the latest GitHub release. */
export async function serverUpdateInfo() {
  const [current, release] = await Promise.all([installedVersion(), latestRelease()]);
  const updateAvailable = !!release?.tag && isNewerRelease(release.tag, current);
  return {
    current,
    latest: release?.tag ?? null,
    updateAvailable,
    selfUpdateEnabled: selfUpdateEnabled(),
    notes: release?.notes ?? '',
    url: release?.url ?? '',
    publishedAt: release?.publishedAt ?? null,
  };
}

/**
 * Asks the root-owned helper to download and install the latest release in its own systemd unit.
 * Returns quickly; the UI polls /api/branding until the version changes.
 */
export async function startSelfUpdate(tag) {
  if (!selfUpdateEnabled()) return { ok: false, error: SELF_UPDATE_OFF };
  const clean = String(tag ?? '').trim();
  if (!/^v\d+\.\d+\.\d+$/.test(clean)) return { ok: false, error: 'Invalid release tag' };
  const release = await latestRelease(true);
  if (!release?.tag || release.tag !== clean) return { ok: false, error: 'That release is not the latest on GitHub' };
  const current = await installedVersion();
  if (!isNewerRelease(clean, current)) return { ok: false, error: 'The server is already up to date' };
  // The service is unprivileged (NoNewPrivileges, so no sudo): it only drops a request file. A
  // root-owned systemd path unit (flock-self-update.path) notices it and runs the worker, in its own
  // cgroup so restarting Flock can't kill it. 'wx' refuses to overwrite a request still pending.
  try {
    // One line: the tag, which was just checked against the latest release of the trusted repository.
    // The worker checks it again and downloads only from that repository.
    await fs.writeFile(REQUEST_FILE, `${clean}\n`, { flag: 'wx', mode: 0o644 });
    return { ok: true, started: true };
  } catch (error) {
    if (error?.code === 'EEXIST') return { ok: false, error: 'An update is already in progress' };
    if (error?.code === 'ENOENT' || error?.code === 'EACCES' || error?.code === 'EROFS') {
      return { ok: false, error: 'Self-update is not available on this install' };
    }
    return { ok: false, error: 'Could not start the update' };
  }
}
