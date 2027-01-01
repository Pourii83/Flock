import './env.js';
import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { AVATAR_DIR } from './avatars.js';
import { hashPassword, loadEndedSessions } from './auth.js';
import { migrate, one, pool, query } from './db.js';
import { loadSettings } from './settings.js';
import { deleteStoredFile } from './files.js';
import { createRealtime } from './realtime.js';
import { createRouter } from './routes.js';
import * as repo from './repo.js';
import { initPush } from './push.js';
import { startScheduler } from './scheduled.js';
import { installedVersion } from './version.js';
import { passwordProblem } from './password.js';
import { log } from './logger.js';

// Crashes and rejected promises that nobody handled go to the log as JSON, then the process exits so
// the service manager can start it again.
process.on('uncaughtException', (error) => {
  log.error('uncaught exception', { error });
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  log.error('unhandled rejection', { error: reason });
  process.exit(1);
});

const PORT = Number(process.env.PORT || 4000);
const HOST = process.env.HOST || '0.0.0.0';
// Optional: serve the built PWA from this process (used by the non-Docker install).
const WEB_DIR = process.env.WEB_DIR ? path.resolve(process.env.WEB_DIR) : null;
// Browsers enforce CORS for cross-origin API calls. Same-origin pages need no CORS headers, so the
// default allows only the desktop app (app://flock); native mobile apps don't use CORS. CORS_ORIGIN
// adds extra browser origins (comma-separated). "*" allows any website — only for special setups.
const DESKTOP_ORIGIN = 'app://flock';
const rawOrigins = (process.env.CORS_ORIGIN ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const allowAnyOrigin = rawOrigins.includes('*');
const CORS_ORIGIN = allowAnyOrigin ? '*' : [...new Set([DESKTOP_ORIGIN, ...rawOrigins])];
if (allowAnyOrigin) {
  log.warn('CORS_ORIGIN=* lets any website call this API from a browser; set it to your web app origin(s) in production.');
}

await migrate();
await loadSettings();
await loadEndedSessions();
await repo.closeInterruptedCalls();

// One-click cloud deploys have no shell to run create-admin.js: ADMIN_USERNAME and ADMIN_PASSWORD
// (asked for by the Railway/Render deploy form) create the admin on first start. Only while the
// server has no admin yet, so changing or leaving the variables later never resets anything.
{
  const username = process.env.ADMIN_USERNAME?.trim() || 'admin';
  const password = process.env.ADMIN_PASSWORD ?? '';
  if (password) {
    const hasAdmin = await one('SELECT 1 FROM users WHERE is_admin LIMIT 1');
    const adminProblem = /^[a-zA-Z0-9_.]{3,24}$/.test(username) ? passwordProblem(password) : 'ADMIN_USERNAME must be 3–24 letters, numbers, _ or .';
    if (hasAdmin) {
      // Nothing to do: the server already has its admin.
    } else if (adminProblem) {
      log.warn(`${adminProblem}; no admin created`);
    } else {
      // Never promote an existing account: someone else could have signed up with that name.
      if (await repo.getUserByUsername(username)) {
        log.warn('ADMIN_USERNAME is already taken by a normal account; no admin created', { username });
      } else {
        const user = await repo.createUser({ username, displayName: username, passwordHash: await hashPassword(password) });
        await query('UPDATE users SET is_admin = TRUE WHERE id = $1', [user.id]);
        log.info('admin created from ADMIN_USERNAME/ADMIN_PASSWORD', { username });
      }
    }
  }
}
// Background notifications; the server runs without them if this fails.
await initPush().catch((error) => log.warn('push notifications unavailable', { error }));

const app = express();
app.disable('x-powered-by');
// The whole path (req.path loses its start inside a router), without the query and without the codes
// that let anyone holding them in.
const logPath = (req) => req.originalUrl.split('?')[0].replace(/\/(invite|rooms\/public)\/[^/]+/, '/$1/…');
// Every request gets an id (sent back as X-Request-Id and put in log lines). With LOG_LEVEL=debug every
// finished API request is a line too: who talks where isn't kept unless an operator asks for it.
app.use((req, res, next) => {
  req.id = crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  if (!req.path.startsWith('/api/') || req.path === '/api/health') return next();
  const startedAt = Date.now();
  res.on('finish', () => {
    log.debug('request', {
      requestId: req.id,
      method: req.method,
      path: logPath(req),
      status: res.statusCode,
      durationMs: Date.now() - startedAt,
    });
  });
  next();
});
// Behind Nginx/Caddy the visitor's address comes from X-Forwarded-For. Trust it only from local or
// private-network proxies by default; set TRUST_PROXY (an Express "trust proxy" value) for other setups.
const trustProxy = process.env.TRUST_PROXY?.trim();
app.set('trust proxy', !trustProxy ? 'loopback, linklocal, uniquelocal' : /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy === 'false' ? false : trustProxy);
// Security headers on every response, including the API. The page's Content-Security-Policy is
// PAGE_POLICY below; the web container sets the same headers from apps/client/security-headers.conf.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Matches frame-ancestors 'self' in PAGE_POLICY.
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=()');
  // Only over HTTPS (directly or through the reverse proxy), as browsers require. This host only:
  // Flock can't know whether other sites on its subdomains have HTTPS.
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next();
});
app.use(cors({ origin: CORS_ORIGIN }));
// Avatars arrive as base64 JSON; everything else stays small.
app.use('/api/me/avatar', express.json({ limit: '7mb' }));
app.use(express.json({ limit: '128kb' }));
// Public, immutable: file names are random and change on every upload.
app.use('/api/avatars', express.static(AVATAR_DIR, { immutable: true, maxAge: '365d', index: false, fallthrough: false, setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff') }));

// The moving versions of the emojis (Lottie, already compressed; scripts/pack-emoji.mjs). The version
// in the address changes whenever a file does.
app.use(
  '/api/emoji/:version',
  express.static(path.join(import.meta.dirname, 'emoji'), {
    immutable: true,
    maxAge: '365d',
    index: false,
    fallthrough: false,
    setHeaders: (res, file) => {
      if (!file.endsWith('.gz')) return;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Encoding', 'gzip');
    },
  }),
);

const server = http.createServer(app);
const realtime = createRealtime(server, CORS_ORIGIN);

app.use('/api', createRouter(realtime));

// Expired attachment bytes are removed, while their chat messages remain as history.
const cleanExpiredFiles = async () => {
  for (const file of await repo.detachExpiredFiles()) await deleteStoredFile(file);
  await loadEndedSessions();
  await repo.cleanupOldReadMarks();
};
await cleanExpiredFiles();
const cleanupTimer = setInterval(() => cleanExpiredFiles().catch((error) => log.error('expired file cleanup failed', { error })), 60 * 60 * 1000);
cleanupTimer.unref();

// What the web app's page may load and run: its own scripts only, so text that ever slipped into the
// page as markup could not run or send anything out. The same policy is in apps/client/nginx.conf
// (Docker) and scripts/build-pwa.sh (the hosted PWA): change all three together.
const PAGE_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'", // wasm: the call noise filter
  "style-src 'self' 'unsafe-inline'", // react-native-web writes its styles into the page
  "img-src 'self' blob: data:",
  "font-src 'self' data:",
  "media-src 'self' blob: data: https: http:", // watch together plays a shared video link
  "connect-src 'self' blob: data:",
  'frame-src https://www.youtube.com',
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

if (WEB_DIR && fs.existsSync(path.join(WEB_DIR, 'index.html'))) {
  app.use((_req, res, next) => {
    res.setHeader('Content-Security-Policy', PAGE_POLICY);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // YouTube's player needs to know which site embeds it, so the origin (never the path) is sent.
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(
    express.static(WEB_DIR, {
      index: false,
      setHeaders: (res, file) => {
        // Content-hashed bundles never change; everything else is revalidated.
        const immutable = file.includes(`${path.sep}_expo${path.sep}`);
        res.setHeader('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    }),
  );
  // SPA fallback for client-side routes (/chat/123, /calls, ...).
  app.get(/^(?!\/api\/|\/socket\.io\/).*/, (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(WEB_DIR, 'index.html'));
  });
  log.info('serving web app', { dir: WEB_DIR });
} else {
  // Server only (cloud hosting, the API container): opening the address in a browser would show a
  // bare 404 and look broken. Say it is running and how to connect instead.
  app.get('/', async (req, res) => {
    const address = `${req.protocol}://${req.get('host')}`.replace(/[<>"&]/g, '');
    const version = (await installedVersion().catch(() => null)) ?? '';
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Flock server</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0e14;color:#e6e8ee;font:16px/1.6 system-ui,sans-serif}main{max-width:520px;padding:32px}h1{font-size:24px;margin:0 0 8px}code{background:#1a1f2b;padding:2px 6px;border-radius:6px}a{color:#7cc4ff}.fa{direction:rtl;margin-top:24px;color:#b8bdc9}</style></head>
<body><main><h1>✓ Flock server is running</h1>
<p>This address is the server only. Open the Flock app (Android or Windows) and enter it on the sign-in screen:</p>
<p><code>${address}</code></p>
<p><a href="https://docs.flock.beer/apps/">Get the apps</a> · <a href="https://docs.flock.beer/install/cloud/">Cloud hosting guide</a>${version ? ` · ${version.replace(/[<>"&]/g, '')}` : ''}</p>
<p class="fa">سرور Flock روشن است. این آدرس فقط سرور است؛ اپ Flock (اندروید یا ویندوز) را باز کنید و همین آدرس را در صفحه‌ی ورود وارد کنید.</p>
</main></body></html>`);
  });
}
app.use((err, req, res, _next) => {
  // Client errors (bad JSON, too large, missing/forbidden file) keep their status.
  const status = err.status || err.statusCode || 500;
  if (status >= 500) log.error('request failed', { requestId: req.id, method: req.method, path: logPath(req), status, error: err });
  // The id lets someone find the matching log line when they report a 500.
  res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err.expose ? err.message : 'Request failed', ...(status >= 500 ? { requestId: req.id } : {}) });
});

const stopScheduler = startScheduler(realtime);

server.listen(PORT, HOST, () => log.info('server listening', { host: HOST, port: PORT }));

// How long a stopping server lets running requests finish, and when it exits whatever is left.
const SHUTDOWN_GRACE_MS = 3000;
const SHUTDOWN_TIMEOUT_MS = 10_000;
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info('shutting down', { signal });
  clearInterval(cleanupTimer);
  stopScheduler();
  // A slow download would keep a restart waiting (the server answers nobody meanwhile): it is cut.
  setTimeout(() => server.closeAllConnections?.(), SHUTDOWN_GRACE_MS).unref();
  // Database work that never ends must not keep the old process alive forever.
  const forceExit = setTimeout(() => {
    log.error('shutdown timed out');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();
  // Stop taking new connections, disconnect live sockets, close the pool, then exit.
  realtime.io.close(() => {
    pool.end().finally(() => process.exit(0));
  });
  // Idle keep-alive connections are dropped now instead of waiting for their timeout.
  server.closeIdleConnections?.();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
