import { Router } from 'express';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { User, Clinic, CLINIC_ROLES } from '../models/index.js';
import { brandFor } from '../services/site.js';
import { ah, HttpError } from '../lib/http.js';
import { issueSession, clearSession, requireClinicAuth, validate } from '../middleware/index.js';
import { logActivity } from '../services/activity.js';
import { newPassword } from '../lib/password.js';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { effectiveStatus, getTrialSettings, trialView } from '../services/trial.js';

const r = Router();
// Real hash used when the email is unknown, so response time doesn't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

// 10 attempts per 15 minutes per IP; successful sign-ins don't count.
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, skipSuccessfulRequests: true, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many attempts. Wait 15 minutes and try again.' } });

const loginBody = z.object({ email: z.string().trim().toLowerCase().email('Enter your email'), password: z.string().min(1, 'Enter your password').max(200), remember: z.boolean().optional().default(false) });

/**
 * Clinic and staff sign-in. Messages:
 * - unknown email or wrong password → "Wrong email or password" (the same for both, so the form
 *   can't be used to find out which emails have accounts);
 * - only after the right password: "Account disabled", "Clinic suspended", or "this account
 *   belongs to another clinic" — telling the real owner why, without telling a guesser anything.
 */
r.post(
  '/login',
  loginLimiter,
  validate({ body: loginBody }),
  ah(async (req, res) => {
    const { email, password, remember } = req.body;
    const user = await User.findOne({ email }).select('+passwordHash');
    // Same message and similar timing whether the email exists or not.
    const ok = user ? await bcrypt.compare(password, user.passwordHash) : await bcrypt.compare(password, DUMMY_HASH);
    const fail = async (status, msg, code, clinic, label = 'Failed sign-in') => {
      await logActivity(req, { action: 'auth.failed', label, detail: email, actorName: email, clinic: clinic ?? (req.site ? req.site.clinic._id : null) });
      throw new HttpError(status, msg, { code });
    };
    // The platform owner signs in on /super-admin/login, so a super admin is "unknown" here.
    if (!user || !ok || !user.clinic || !CLINIC_ROLES.includes(user.role)) await fail(401, 'Wrong email or password', 'wrong_password', user?.clinic);
    if (user.deletedAt || !user.active) await fail(403, 'This account is disabled. Ask your clinic admin to turn it back on.', 'disabled', user.clinic, 'Sign-in blocked: account disabled');
    const clinic = await Clinic.findById(user.clinic).lean();
    if (!clinic || clinic.status === 'deleted') await fail(403, 'This account is disabled. Ask your clinic admin to turn it back on.', 'disabled', user.clinic, 'Sign-in blocked: clinic closed');
    if (req.site && String(req.site.clinic._id) !== String(clinic._id)) await fail(403, `This account belongs to another clinic. Sign in on ${clinic.name}’s own address.`, 'other_clinic', req.site.clinic._id, 'Sign-in blocked: another clinic’s account');
    if (clinic.status !== 'active') await fail(403, 'This clinic is suspended. Please contact support.', 'suspended', clinic._id, 'Sign-in blocked: clinic suspended');
    if (clinic.trial && effectiveStatus(clinic.trial) === 'blocked') await fail(403, 'This trial account has been blocked. Please contact support.', 'trial_blocked', clinic._id, 'Sign-in blocked: trial blocked');
    user.lastSignInAt = new Date();
    await user.save();
    if (clinic.trial) await Clinic.updateOne({ _id: clinic._id }, { $inc: { 'trial.usage.logins': 1 }, $set: { 'trial.usage.lastLoginAt': new Date() } });
    issueSession(res, user, 'clinic', { remember });
    await logActivity({ ip: req.ip, user: { id: user._id, name: user.name } }, { action: 'auth.signin', label: 'Signed in', detail: `${remember ? 'Remembered · ' : ''}${req.get('user-agent')?.slice(0, 80) ?? ''}`, clinic: clinic._id });
    res.json({ ok: true });
  }),
);

r.post('/logout', (_req, res) => {
  clearSession(res, 'clinic');
  res.json({ ok: true });
});

/** Signed-in user, plus the clinic's branding and modules so the dashboard can theme itself. */
r.get(
  '/me',
  requireClinicAuth,
  ah(async (req, res) => {
    const trial = req.clinic?.trial ? { ...trialView(req.clinic, await getTrialSettings()), timezone: req.settings.regional?.timezone || 'Asia/Karachi' } : null;
    res.json({ user: { ...req.user, trial }, brand: req.clinic ? brandFor(req.clinic, req.settings) : null });
  }),
);

/**
 * Signs in with a one-time link made right after a trial sign-up (the clinic's own address can
 * be on another host than the sign-up form). Each link works once, for two minutes.
 */
const usedHandoffs = new Map();
r.post(
  '/handoff',
  loginLimiter,
  validate({ body: z.object({ token: z.string().min(20).max(2000) }) }),
  ah(async (req, res) => {
    let p;
    try {
      p = jwt.verify(req.body.token, config.JWT_SECRET);
    } catch {
      throw new HttpError(401, 'This sign-in link has expired. Sign in with your email and password.', { code: 'handoff' });
    }
    if (p.purpose !== 'handoff' || !p.jti || usedHandoffs.has(p.jti)) throw new HttpError(401, 'This sign-in link has already been used. Sign in with your email and password.', { code: 'handoff' });
    const now = Date.now();
    for (const [k, at] of usedHandoffs) if (now - at > 10 * 60 * 1000) usedHandoffs.delete(k);
    usedHandoffs.set(p.jti, now);
    const user = await User.findById(p.sub);
    if (!user || !user.active || user.deletedAt || !user.clinic) throw new HttpError(401, 'Sign in with your email and password.', { code: 'handoff' });
    if (req.site && String(req.site.clinic._id) !== String(user.clinic)) throw new HttpError(403, 'This link belongs to another clinic.', { code: 'other_clinic' });
    user.lastSignInAt = new Date();
    await user.save();
    await Clinic.updateOne({ _id: user.clinic, trial: { $exists: true } }, { $inc: { 'trial.usage.logins': 1 }, $set: { 'trial.usage.lastLoginAt': new Date() } });
    issueSession(res, user, 'clinic');
    res.json({ ok: true });
  }),
);

const pwBody = z
  .object({ current: z.string().min(1, 'Enter your current password').max(200), next: newPassword, repeat: z.string() })
  .refine((v) => v.next === v.repeat, { message: 'The new passwords do not match', path: ['repeat'] })
  .refine((v) => v.next !== v.current, { message: 'Choose a password you haven’t just used', path: ['next'] });

r.post(
  '/password',
  requireClinicAuth,
  validate({ body: pwBody }),
  ah(async (req, res) => {
    const user = await User.findById(req.user.id).select('+passwordHash');
    if (!(await bcrypt.compare(req.body.current, user.passwordHash))) throw new HttpError(400, 'Current password is not right', { field: 'current' });
    user.passwordHash = await bcrypt.hash(req.body.next, 12);
    user.mustChangePassword = false;
    user.passwordChangedAt = new Date();
    await user.save();
    issueSession(res, user, 'clinic', { remember: req.remembered }); // other sessions end; this one continues
    await logActivity(req, { action: 'staff.password', label: 'Changed password', detail: 'Own account' });
    res.json({ ok: true });
  }),
);

export default r;
