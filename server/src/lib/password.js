/**
 * Password rules, shared by every place a password is set: staff accounts, admin resets,
 * "change my password", clinic admins made by the Super Admin.
 *
 * - At least 8 characters, with at least one letter and one number.
 * - Stored only as a bcrypt hash; never returned by the API, never logged.
 * - Temporary passwords are made in the browser of the admin who sets them, so the server
 *   never has to send a password back in a response.
 */
import { z } from 'zod';

export const PASSWORD_MIN = 8;
export const PASSWORD_RULE = 'Use at least 8 characters, with letters and numbers';

/** The first problem with a password, or null when it follows the rules. */
export function passwordProblem(pw) {
  const s = String(pw ?? '');
  if (s.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters`;
  if (s.length > 200) return 'Use at most 200 characters';
  if (!/[A-Za-z]/.test(s)) return 'Add at least one letter';
  if (!/\d/.test(s)) return 'Add at least one number';
  if (/^\s|\s$/.test(s)) return 'Remove spaces at the start or end';
  return null;
}

/** zod schema for a new password. */
export const newPassword = z.string().superRefine((v, ctx) => {
  const p = passwordProblem(v);
  if (p) ctx.addIssue({ code: z.ZodIssueCode.custom, message: p });
});

/**
 * 0 (weak) … 4 (strong). Same scale the web app shows; a password must still pass
 * passwordProblem() whatever its score.
 */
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
