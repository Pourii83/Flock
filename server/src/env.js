// Startup checks for the configuration every server needs. Imported first, before any other module
// reads the environment, so a missing or example secret stops the server with a clear message
// instead of running with a weak key.

const JWT_PLACEHOLDERS = new Set(['change-me-to-a-long-random-string', 'change_me_to_a_long_random_string']);
const WEAK_DB_PASSWORDS = new Set(['flock', 'postgres', 'password', '123456', 'changeme']);

/** Returns a message for the first problem in `env`, or null when it is usable. */
export function validateEnv(env = process.env) {
  const jwt = String(env.JWT_SECRET ?? '');
  if (!jwt) return 'JWT_SECRET is not set. Generate one with: openssl rand -hex 32';
  if (jwt.length < 32) return 'JWT_SECRET is too short (at least 32 characters). Generate one with: openssl rand -hex 32';
  if (JWT_PLACEHOLDERS.has(jwt.trim().toLowerCase())) {
    return 'JWT_SECRET still has the example value. Generate a new one with: openssl rand -hex 32';
  }

  const dbUrl = String(env.DATABASE_URL ?? '');
  if (!dbUrl) return 'DATABASE_URL is not set (for example postgres://flock:PASSWORD@127.0.0.1:5432/flock)';
  let dbPass;
  try {
    dbPass = decodeURIComponent(new URL(dbUrl).password ?? '');
  } catch {
    return 'DATABASE_URL is not a valid URL';
  }
  const lower = dbPass.toLowerCase();
  if (WEAK_DB_PASSWORDS.has(lower) || /^change[-_ ]?me/.test(lower)) {
    return 'The database password in DATABASE_URL is a default or example value. Set a real password (and update POSTGRES_PASSWORD in .env).';
  }
  return null;
}

const problem = validateEnv();
if (problem) {
  console.error(`[flock] ${problem}`);
  process.exit(1);
}

export const JWT_SECRET = process.env.JWT_SECRET;
