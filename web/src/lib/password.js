/**
 * Password rules (same as server/src/lib/password.js) and temporary passwords.
 * Temporary passwords are made here, in the admin's browser, so the server never sends a
 * password back in a response.
 */
export const PASSWORD_RULE = 'At least 8 characters, with letters and numbers.';

export function passwordProblem(pw) {
  const s = String(pw ?? '');
  if (s.length < 8) return 'Use at least 8 characters';
  if (s.length > 200) return 'Use at most 200 characters';
  if (!/[A-Za-z]/.test(s)) return 'Add at least one letter';
  if (!/\d/.test(s)) return 'Add at least one number';
  if (/^\s|\s$/.test(s)) return 'Remove spaces at the start or end';
  return null;
}

/** 0 (weak) … 4 (strong); same scale as the server. */
export function passwordStrength(pw) {
  const s = String(pw ?? '');
  if (!s) return 0;
  let score = 0;
  if (s.length >= 8) score++;
  if (s.length >= 12) score++;
  if (/[a-z]/.test(s) && /[A-Z]/.test(s)) score++;
  if (/\d/.test(s) && /[^A-Za-z0-9]/.test(s)) score++;
  if (/^(.)\1+$/.test(s) || /^(?:password|12345678|qwerty)/i.test(s)) score = 0;
  return Math.min(4, score);
}
export const STRENGTH_LABELS = ['Too weak', 'Weak', 'Fair', 'Good', 'Strong'];

/**
 * Easy to read out and type: no look-alikes (0/O, 1/l/I), grouped as Abcd-2345-efgh.
 * Always has upper and lower case letters and numbers.
 */
export function makeTempPassword() {
  const L = 'abcdefghjkmnpqrstuvwxyz';
  const U = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  const D = '23456789';
  const pick = (set, n) => {
    const v = new Uint32Array(n);
    crypto.getRandomValues(v);
    return [...v].map((x) => set[x % set.length]).join('');
  };
  return `${pick(U, 1)}${pick(L, 3)}-${pick(D, 4)}-${pick(L, 4)}`;
}
