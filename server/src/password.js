// Password rules shared by every place that sets a password: sign-up, password change, admin
// account creation, create-admin.js and the ADMIN_PASSWORD start-up account. Login does not use
// them, so accounts with an older shorter password can still sign in and choose a new one.
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 200;

/** Returns what is wrong with `password`, or null when it is acceptable. */
export function passwordProblem(password) {
  const pw = String(password ?? '');
  if (pw.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  if (pw.length > MAX_PASSWORD_LENGTH) return 'Password is too long';
  return null;
}
