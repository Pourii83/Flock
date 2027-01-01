// Startup checks for the configuration every server needs. Imported first, before any other module
// reads the environment, so a missing or example secret stops the server with a clear message
// instead of running with a weak key.

// The examples' placeholders are public: with one of them anyone could sign their own sessions.
const PLACEHOLDER = /^change[-_ ]?me/i;
const WEAK_DB_PASSWORDS = new Set(['flock', 'postgres', 'password', '123456']);
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Returns a message for the first problem in `env`, or null when it is usable. */
export function validateEnv(env = process.env) {
  const jwt = String(env.JWT_SECRET ?? '');
  if (!jwt) return 'JWT_SECRET is not set. Generate one with: openssl rand -hex 32';
  if (jwt.length < 32) return 'JWT_SECRET is too short (at least 32 characters). Generate one with: openssl rand -hex 32';
  if (PLACEHOLDER.test(jwt.trim())) {
    return 'JWT_SECRET still has the example value. Generate a new one with: openssl rand -hex 32';
  }

  const dbUrl = String(env.DATABASE_URL ?? '');
  if (!dbUrl) return 'DATABASE_URL is not set (for example postgres://flock:PASSWORD@127.0.0.1:5432/flock)';
  let dbPass;
  let dbHost;
  try {
    const url = new URL(dbUrl);
    dbPass = decodeURIComponent(url.password);
    dbHost = url.hostname;
  } catch {
    return 'DATABASE_URL is not a valid URL';
  }
  // A default password is tolerated only for a database on this machine (local development).
  const local = LOCAL_HOSTS.has(dbHost);
  if (PLACEHOLDER.test(dbPass) || (!local && WEAK_DB_PASSWORDS.has(dbPass.toLowerCase()))) {
    return 'The database password in DATABASE_URL is a default or example value. Set a real password (and update POSTGRES_PASSWORD in .env).';
  }
  return null;
}

const problem = validateEnv();
if (problem) {
  console.error(`[flock] ${problem}`);
  process.exit(1);
}

/** People allowed in one call, caller included (2 to 50; default 8). A call is a mesh: everyone connects to everyone. */
export function maxCallParticipants(env = process.env) {
  const n = Number.parseInt(String(env.MAX_CALL_PARTICIPANTS ?? ''), 10);
  return Number.isFinite(n) ? Math.min(50, Math.max(2, n)) : 8;
}

export const MAX_CALL_PARTICIPANTS = maxCallParticipants();
export const JWT_SECRET = process.env.JWT_SECRET;
