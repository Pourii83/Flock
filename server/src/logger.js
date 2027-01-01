// Small JSON logger for the server: one line per event, no extra package.
// Levels: debug, info, warn, error. LOG_LEVEL sets the lowest level that is printed (default: info).
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const configured = String(process.env.LOG_LEVEL ?? '').trim().toLowerCase();
const threshold = LEVELS[configured] ?? LEVELS.info;

function errorFields(error) {
  if (!(error instanceof Error)) return error;
  const out = { name: error.name, message: error.message };
  if (error.code) out.code = error.code;
  if (error.stack) out.stack = error.stack;
  return out;
}

function write(level, msg, fields = {}) {
  if (LEVELS[level] < threshold) return;
  const entry = { time: new Date().toISOString(), level, msg };
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) entry[key] = key === 'error' ? errorFields(value) : value;
  }
  let line;
  try {
    line = JSON.stringify(entry);
  } catch {
    // A value that cannot be turned into JSON (for example a circular object) must not stop the log.
    line = JSON.stringify({ time: entry.time, level, msg, note: 'fields could not be encoded as JSON' });
  }
  (level === 'warn' || level === 'error' ? process.stderr : process.stdout).write(`${line}\n`);
}

export const log = {
  debug: (msg, fields) => write('debug', msg, fields),
  info: (msg, fields) => write('info', msg, fields),
  warn: (msg, fields) => write('warn', msg, fields),
  error: (msg, fields) => write('error', msg, fields),
};
