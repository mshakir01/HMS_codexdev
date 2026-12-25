import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { Clinic, ClinicSettings, User, TrialSignup, TrialClaim } from '../models/index.js';
import { MODULES as MODULE_INFO, BUILT_PHASE } from '../auth/permissions.js';
import { ah, HttpError } from '../lib/http.js';
import { validate } from '../middleware/index.js';
import { newPassword } from '../lib/password.js';
import { config } from '../config.js';
import { deliver } from '../services/notify.js';
import { sendMail, mailConfigured } from '../services/mail.js';
import { logActivity } from '../services/activity.js';
import { getTrialSettings, claimKeys, captchaConfigured, verifyCaptcha, newCode, hashCode, sameHash, freeSlug, clinicUrl, loadSampleData, sendTrialMessage } from '../services/trial.js';

/**
 * Public trial sign-up on the platform website:
 *   GET  /config   is the trial on, its length and limits, the plans, the CAPTCHA site key
 *   POST /start    form + CAPTCHA → a 6-digit code by email and WhatsApp
 *   POST /resend   a new code (3 at most, a minute apart)
 *   POST /verify   the code → the clinic, its owner account and a one-time sign-in link
 */
const r = Router();
const CODE_MINUTES = 10;
const MAX_ATTEMPTS = 5;
const MAX_SENDS = 3;

const startLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many sign-up attempts from this network. Try again in an hour.' } });
const verifyLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many attempts. Wait 15 minutes and try again.' } });

const channels = () => [...(mailConfigured() ? ['email'] : []), ...(config.NOTIFY_WEBHOOK_URL ? ['whatsapp'] : [])];
const mask = {
  email: (e) => e.replace(/^(.)(.*)(.@.*)$/, (_, a, b, c) => `${a}${'•'.repeat(Math.min(b.length, 6))}${c}`),
  phone: (p) => `•••• ${String(p).replace(/\D/g, '').slice(-4)}`,
};

r.get(
  '/config',
  ah(async (_req, res) => {
    const s = await getTrialSettings();
    res.json({
      enabled: s.enabled,
      days: s.days,
      limits: s.limits,
      retentionDays: s.retentionDays,
      plans: s.plans,
      captchaSiteKey: captchaConfigured() ? config.TURNSTILE_SITE_KEY : null,
      verifyBy: channels(),
    });
  }),
);

const phone = z
  .string()
  .trim()
  .transform((v) => v.replace(/[^\d+]/g, ''))
  .pipe(z.string().regex(/^(\+?\d{10,15})$/, 'Enter a valid mobile number with WhatsApp'));
const startBody = z.object({
  clinicName: z.string().trim().min(2, 'Enter the clinic or hospital name').max(80),
  ownerName: z.string().trim().min(2, 'Enter the owner’s name').max(80),
  email: z.string().trim().toLowerCase().email('Check the email').max(120),
  phone,
  city: z.string().trim().min(2, 'Enter the city').max(60),
  clinicType: z.enum(['Clinic', 'Hospital', 'Lab', 'Pharmacy'], { errorMap: () => ({ message: 'Choose a type' }) }),
  password: newPassword,
  sampleData: z.boolean().optional().default(true),
  captcha: z.string().max(4000).optional().default(''),
  website: z.string().max(0).optional(), // hidden field: people leave it empty, bots fill it
});

/** Which detail already had a trial, as a field error. */
async function usedClaim(keys) {
  const hit = await TrialClaim.findOne({ $or: [{ kind: 'email', key: keys.email }, { kind: 'phone', key: keys.phone }, { kind: 'name', key: keys.name }] }).lean();
  if (!hit) return null;
  return { email: ['email', 'This email has already been used for a free trial.'], phone: ['phone', 'This phone number has already been used for a free trial.'], name: ['clinicName', 'A free trial has already been used for this clinic name.'] }[hit.kind];
}

async function sendCode(signup, code) {
  const text = `Your HMS verification code is ${code}. It expires in ${CODE_MINUTES} minutes. Don’t share it with anyone.`;
  const out = await Promise.all(
    channels().map(async (ch) => [ch, ch === 'email' ? await sendMail({ to: signup.email, subject: `${code} is your HMS verification code`, text: `Hello ${signup.ownerName},\n\n${text}\n\nIf you didn’t start a free trial of HMS, you can ignore this email.` }) : await deliver({ channel: 'whatsapp', to: signup.phone, body: text })]),
  );
  return out.filter(([, o]) => o.status === 'sent').map(([ch]) => ch);
}

r.post(
  '/start',
  startLimiter,
  validate({ body: startBody }),
  ah(async (req, res) => {
    const s = await getTrialSettings();
    if (!s.enabled) throw new HttpError(403, 'Free trials are paused right now. Please contact us.', { code: 'trial_off' });
    const b = req.body;
    if (b.website) throw new HttpError(400, 'Please check the form');
    if (!(await verifyCaptcha(b.captcha, req.ip))) throw new HttpError(400, 'Please complete the security check and try again.', { code: 'captcha', field: 'captcha' });
    const keys = claimKeys(b);
    const used = await usedClaim(keys);
    if (used) throw new HttpError(409, used[1], { field: used[0] });
    if (await User.exists({ email: b.email })) throw new HttpError(409, 'This email already has an HMS account. Sign in instead.', { field: 'email' });
    const via = channels();
    if (!via.length && config.isProd) throw new HttpError(503, 'We can’t send verification codes right now. Please contact us to start your trial.');
    const code = newCode();
    const _id = new mongoose.Types.ObjectId();
    // One pending sign-up per email: a new start replaces the old one.
    await TrialSignup.deleteMany({ 'keys.email': keys.email });
    const signup = await TrialSignup.create({
      _id,
      clinicName: b.clinicName,
      ownerName: b.ownerName,
      email: b.email,
      phone: b.phone,
      city: b.city,
      clinicType: b.clinicType,
      passwordHash: await bcrypt.hash(b.password, 12),
      codeHash: hashCode(code, String(_id)),
      lastSentAt: new Date(),
      ip: req.ip,
      keys,
      expiresAt: new Date(Date.now() + 30 * 60 * 1000),
    });
    const sent = via.length ? await sendCode(signup, code) : [];
    if (via.length && !sent.length) {
      await TrialSignup.deleteOne({ _id });
      throw new HttpError(502, 'We couldn’t send your code. Check the email and phone number, then try again.');
    }
    await TrialSignup.updateOne({ _id }, { $set: { sentTo: sent } });
    res.status(201).json({
      id: String(_id),
      sentTo: sent.map((ch) => (ch === 'email' ? { channel: 'email', to: mask.email(b.email) } : { channel: 'whatsapp', to: mask.phone(b.phone) })),
      minutes: CODE_MINUTES,
      // Development only, when no email or WhatsApp is set up: the code, so the flow can be tried.
      ...(!via.length && !config.isProd ? { devCode: code } : {}),
    });
  }),
);

const idBody = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Start again') });

r.post(
  '/resend',
  verifyLimiter,
  validate({ body: idBody }),
  ah(async (req, res) => {
    const signup = await TrialSignup.findById(req.body.id);
    if (!signup) throw new HttpError(410, 'This sign-up has expired. Please start again.', { code: 'expired' });
    if (signup.sends >= MAX_SENDS) throw new HttpError(429, 'You’ve asked for the most codes allowed. Please start again in 30 minutes.');
    if (Date.now() - new Date(signup.lastSentAt).getTime() < 60_000) throw new HttpError(429, 'Wait a minute before asking for a new code.');
    const code = newCode();
    signup.codeHash = hashCode(code, String(signup._id));
    signup.attempts = 0;
    signup.sends += 1;
    signup.lastSentAt = new Date();
    await signup.save();
    const sent = channels().length ? await sendCode(signup, code) : [];
    res.json({ ok: true, minutes: CODE_MINUTES, ...(!channels().length && !config.isProd ? { devCode: code } : {}), sent: sent.length });
  }),
);

r.post(
  '/verify',
  verifyLimiter,
  validate({ body: idBody.extend({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code'), sampleData: z.boolean().optional().default(true) }) }),
  ah(async (req, res) => {
    const settings = await getTrialSettings();
    if (!settings.enabled) throw new HttpError(403, 'Free trials are paused right now. Please contact us.', { code: 'trial_off' });
    const signup = await TrialSignup.findById(req.body.id);
    if (!signup) throw new HttpError(410, 'This sign-up has expired. Please start again.', { code: 'expired' });
    if (signup.attempts >= MAX_ATTEMPTS) throw new HttpError(429, 'Too many wrong codes. Ask for a new code.', { field: 'code' });
    if (Date.now() - new Date(signup.lastSentAt).getTime() > CODE_MINUTES * 60_000) throw new HttpError(400, 'This code has expired. Ask for a new one.', { field: 'code' });
    if (!sameHash(hashCode(req.body.code, String(signup._id)), signup.codeHash)) {
      await TrialSignup.updateOne({ _id: signup._id }, { $inc: { attempts: 1 } });
      throw new HttpError(400, 'That code isn’t right. Check it and try again.', { field: 'code' });
    }

    // Claim the email, phone and name first: the unique index stops two sign-ups racing.
    const keys = signup.keys;
    let claims = [];
    try {
      claims = await TrialClaim.insertMany(['email', 'phone', 'name'].map((kind) => ({ kind, key: keys[kind] })), { ordered: true });
    } catch (e) {
      await TrialClaim.deleteMany({ _id: { $in: claims.map((c) => c._id) } });
      if (e?.code === 11000 || e?.writeErrors) {
        const used = await usedClaim(keys);
        throw new HttpError(409, used?.[1] ?? 'A free trial has already been used with these details.', { field: used?.[0] });
      }
      throw e;
    }

    const now = new Date();
    const slug = await freeSlug(signup.clinicName);
    let clinic;
    try {
      if (await User.exists({ email: signup.email })) throw new HttpError(409, 'This email already has an HMS account. Sign in instead.', { field: 'email' });
      clinic = await Clinic.create({
        name: signup.clinicName,
        slug,
        trial: {
          status: 'active',
          start: now,
          end: new Date(now.getTime() + settings.days * 24 * 3600 * 1000),
          limits: { ...settings.limits },
          contact: { ownerName: signup.ownerName, email: signup.email, phone: signup.phone, city: signup.city, type: signup.clinicType },
          usage: { logins: 1, lastLoginAt: now },
          reminders: {},
        },
      });
      await ClinicSettings.create({ clinic: clinic._id, modules: Object.fromEntries(Object.entries(MODULE_INFO).filter(([, m]) => m.toggle).map(([k, m]) => [k, m.phase <= BUILT_PHASE])), profile: { ownerName: signup.ownerName }, contact: { email: signup.email, whatsapp: signup.phone, phones: [signup.phone], address: signup.city } });
      const admin = await User.create({ clinic: clinic._id, name: signup.ownerName, email: signup.email, phone: signup.phone, role: 'clinic_admin', isPrimaryAdmin: true, passwordHash: signup.passwordHash, lastSignInAt: now });
      await TrialClaim.updateMany({ _id: { $in: claims.map((c) => c._id) } }, { $set: { clinic: clinic._id } });
      await TrialSignup.deleteOne({ _id: signup._id });
      if (req.body.sampleData) await loadSampleData(clinic._id).catch((e) => console.error('[trial] sample data failed:', e.message));
      await logActivity(req, { action: 'clinic.trial', label: 'Free trial started', detail: `${clinic.name} · ${slug} · ${signup.clinicType} · ${signup.city}`, clinic: null, actorName: `${signup.ownerName} (sign-up)` });
      await logActivity(req, { action: 'auth.signin', label: 'Started free trial', detail: signup.email, clinic: clinic._id, actorName: signup.ownerName });
      // Welcome message now; the job would send it within 10 minutes otherwise.
      Clinic.findOneAndUpdate({ _id: clinic._id, 'trial.reminders.welcome': { $exists: false } }, { $set: { 'trial.reminders.welcome': new Date() } }, { new: true })
        .lean()
        .then((c) => c && sendTrialMessage(c, 'welcome'))
        .catch((e) => console.error('[trial] welcome failed:', e.message));
      const token = jwt.sign({ sub: String(admin._id), purpose: 'handoff', jti: crypto.randomUUID() }, config.JWT_SECRET, { expiresIn: '2m' });
      res.status(201).json({ slug, redirect: `${clinicUrl(slug, '/login')}${config.ALLOW_CLINIC_OVERRIDE ? '&' : '?'}handoff=${encodeURIComponent(token)}` });
    } catch (e) {
      // Nothing half-made: free the claims and remove what was created.
      await TrialClaim.deleteMany({ _id: { $in: claims.map((c) => c._id) } });
      if (clinic) await Promise.all([ClinicSettings.deleteMany({ clinic: clinic._id }), User.deleteMany({ clinic: clinic._id }), Clinic.deleteOne({ _id: clinic._id })]);
      throw e;
    }
  }),
);

export default r;
