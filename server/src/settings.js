// Server-wide settings the admin changes from the app ("App settings"). Stored in the database;
// the environment only gives the first defaults.
import { query } from './db.js';

const envInt = (name, fallback) => {
  const n = Number.parseInt(process.env[name] || '', 10);
  return Number.isFinite(n) ? n : fallback;
};

/** The project's own repository: always what the apps link to (not configurable). */
export const MAIN_REPO_URL = 'https://github.com/Pourii83/Flock';

/** App name shown everywhere instead of "Flock": 1–40 characters. */
const cleanAppName = (value) => {
  if (typeof value !== 'string') return undefined;
  const name = value.trim();
  return name.length >= 1 && name.length <= 40 ? name : undefined;
};

/** name -> [default, validate(value) => cleaned value or undefined] */
const FIELDS = {
  allowRegistration: [!/^(0|false|no|off)$/i.test(process.env.ALLOW_REGISTRATION?.trim() ?? ''), (v) => (typeof v === 'boolean' ? v : undefined)],
  allowGuestMeetings: [true, (v) => (typeof v === 'boolean' ? v : undefined)],
  maxUploadMb: [envInt('MAX_UPLOAD_MB', 100), (v) => (Number.isInteger(v) && v >= 1 && v <= 4096 ? v : undefined)],
  // Photos and videos sent together as one message (an album); each one still counts toward the upload rate.
  maxUploadFiles: [Math.min(100, Math.max(1, envInt('MAX_UPLOAD_FILES', 10))), (v) => (Number.isInteger(v) && v >= 1 && v <= 100 ? v : undefined)],
  // All of one person's own GIFs together (the emoji panel's GIF tab). Lowering it deletes nothing.
  gifStorageMb: [Math.min(1000, Math.max(1, envInt('GIF_STORAGE_MB', 20))), (v) => (Number.isInteger(v) && v >= 1 && v <= 1000 ? v : undefined)],
  // Everyone in a call connects to everyone else, so each person more costs every device more.
  maxCallParticipants: [Math.min(50, Math.max(2, envInt('MAX_CALL_PARTICIPANTS', 8))), (v) => (Number.isInteger(v) && v >= 2 && v <= 50 ? v : undefined)],
  // For passwords set from now on; signing in with an older, shorter one still works.
  minPasswordLength: [Math.min(64, Math.max(6, envInt('MIN_PASSWORD_LENGTH', 8))), (v) => (Number.isInteger(v) && v >= 6 && v <= 64 ? v : undefined)],
  // 0 = never delete: files sent while it is 0 stay on the server until their message is deleted.
  fileRetentionDays: [envInt('FILE_RETENTION_DAYS', 7), (v) => (Number.isInteger(v) && v >= 0 && v <= 365 ? v : undefined)],
  // Branding: the app's name. The project link is fixed (MAIN_REPO_URL).
  appName: [cleanAppName(process.env.APP_NAME) ?? 'Flock', cleanAppName],
};

let current = Object.fromEntries(Object.entries(FIELDS).map(([k, [d]]) => [k, d]));

export const getSettings = () => current;

export async function loadSettings() {
  for (const { key, value } of await query('SELECT key, value FROM app_settings')) {
    const field = FIELDS[key];
    const clean = field?.[1](value);
    if (clean !== undefined) current = { ...current, [key]: clean };
  }
  return current;
}

/** Applies the valid fields of `patch`; throws on an invalid one so the admin sees why. */
export async function updateSettings(patch) {
  const next = {};
  for (const [key, value] of Object.entries(patch || {})) {
    const field = FIELDS[key];
    if (!field) continue;
    const clean = field[1](value);
    if (clean === undefined) throw new Error(`Invalid value for ${key}`);
    next[key] = clean;
  }
  for (const [key, value] of Object.entries(next)) {
    await query('INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, JSON.stringify(value)]);
  }
  current = { ...current, ...next };
  return current;
}
