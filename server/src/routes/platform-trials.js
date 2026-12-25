import { Router } from 'express';
import { z } from 'zod';
import { Clinic, Patient, User, PaymentRequest } from '../models/index.js';
import { ah, HttpError, notFound, escapeRegex } from '../lib/http.js';
import { validate } from '../middleware/index.js';
import { logActivity } from '../services/activity.js';
import { invalidateClinic } from '../tenancy/resolve.js';
import { config } from '../config.js';
import { mailConfigured } from '../services/mail.js';
import { getTrialSettings, saveTrialSettings, effectiveStatus, purgeDate, convertTrial, purgeClinicData, sendTrialMessage, captchaConfigured, DEFAULT_TRIAL_SETTINGS } from '../services/trial.js';

/** Super Admin → Trials: every trial clinic, the numbers, actions, settings and upgrade payments. */
const r = Router();
const id = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id') });
const DAY = 24 * 3600 * 1000;
const log = (req, e) => logActivity(req, { ...e, clinic: null, actorName: req.user?.name });

async function trialClinic(clinicId) {
  const c = await Clinic.findOne({ _id: clinicId, trial: { $exists: true } }).lean();
  if (!c) throw notFound('Trial not found');
  return c;
}

r.get(
  '/trials',
  validate({ query: z.object({ status: z.enum(['all', 'active', 'expired', 'converted', 'blocked']).default('all'), q: z.string().trim().max(80).optional().default('') }) }),
  ah(async (req, res) => {
    const settings = await getTrialSettings();
    const now = new Date();
    const all = await Clinic.find({ trial: { $exists: true } }).sort({ 'trial.start': -1 }).limit(1000).lean();
    const ids = all.map((c) => c._id);
    const [pat, staff, pending] = await Promise.all([
      Patient.aggregate([{ $match: { clinic: { $in: ids } } }, { $group: { _id: '$clinic', n: { $sum: 1 } } }]),
      User.aggregate([{ $match: { clinic: { $in: ids }, isPrimaryAdmin: { $ne: true }, deletedAt: { $exists: false } } }, { $group: { _id: '$clinic', n: { $sum: 1 } } }]),
      PaymentRequest.aggregate([{ $match: { clinic: { $in: ids }, status: 'pending' } }, { $group: { _id: '$clinic', n: { $sum: 1 } } }]),
    ]);
    const m = (rows) => new Map(rows.map((x) => [String(x._id), x.n]));
    const [pm, sm, paym] = [m(pat), m(staff), m(pending)];
    const rows = all.map((c) => {
      const t = c.trial;
      const status = effectiveStatus(t, now);
      return {
        id: String(c._id),
        name: c.name,
        slug: c.slug,
        contact: t.contact ?? {},
        start: t.start,
        end: t.end,
        msLeft: status === 'active' ? Math.max(0, new Date(t.end) - now) : 0,
        status,
        plan: c.plan || null,
        purgeAt: status === 'expired' ? purgeDate(t, settings) : null,
        extendedDays: t.extendedDays ?? 0,
        blockedReason: t.blockedReason || '',
        usage: { logins: t.usage?.logins ?? 0, lastLoginAt: t.usage?.lastLoginAt ?? null, patients: Math.max(0, (pm.get(String(c._id)) ?? 0) - (t.sample?.Patient?.length ?? 0)), staff: sm.get(String(c._id)) ?? 0 },
        pendingPayment: (paym.get(String(c._id)) ?? 0) > 0,
      };
    });
    const count = (s) => rows.filter((x) => x.status === s).length;
    const since = (days) => rows.filter((x) => now - new Date(x.start) <= days * DAY).length;
    const converted = count('converted');
    const finished = converted + count('expired') + count('blocked');
    const summary = { total: rows.length, last7: since(7), last30: since(30), active: count('active'), expired: count('expired'), converted, blocked: count('blocked'), conversionRate: finished ? Math.round((converted / finished) * 1000) / 10 : null, pendingPayments: await PaymentRequest.countDocuments({ status: 'pending' }) };
    let list = req.q.status === 'all' ? rows : rows.filter((x) => x.status === req.q.status);
    if (req.q.q) {
      const rx = new RegExp(escapeRegex(req.q.q), 'i');
      list = list.filter((x) => rx.test(x.name) || rx.test(x.slug) || rx.test(x.contact.email ?? '') || rx.test(x.contact.phone ?? '') || rx.test(x.contact.ownerName ?? ''));
    }
    res.json({ summary, list, plans: settings.plans.map((p) => p.name) });
  }),
);

/** +1 to +7 days. An ended trial starts again from now; reminders are sent again for the new end. */
r.post(
  '/trials/:id/extend',
  validate({ params: id, body: z.object({ days: z.coerce.number().int().min(1).max(7) }) }),
  ah(async (req, res) => {
    const c = await trialClinic(req.params.id);
    const now = new Date();
    const status = effectiveStatus(c.trial, now);
    if (!['active', 'expired'].includes(status)) throw new HttpError(409, `A ${status} trial can’t be extended.`);
    const from = status === 'active' ? new Date(c.trial.end) : now;
    const end = new Date(from.getTime() + req.body.days * DAY);
    await Clinic.updateOne({ _id: c._id }, { $set: { 'trial.status': 'active', 'trial.end': end }, $unset: { 'trial.purgeAt': 1, 'trial.reminders.h24': 1, 'trial.reminders.h2': 1, 'trial.reminders.expired': 1, 'trial.reminders.purgeWarn': 1 }, $inc: { 'trial.extendedDays': req.body.days } });
    invalidateClinic(c._id);
    await log(req, { action: 'clinic.trial', label: 'Extended trial', detail: `${c.name} · +${req.body.days} day${req.body.days > 1 ? 's' : ''} · ends ${end.toISOString()}` });
    res.json({ ok: true, end });
  }),
);

r.post(
  '/trials/:id/end',
  validate({ params: id }),
  ah(async (req, res) => {
    const c = await trialClinic(req.params.id);
    if (effectiveStatus(c.trial) !== 'active') throw new HttpError(409, 'Only an active trial can be ended.');
    const settings = await getTrialSettings();
    const now = new Date();
    const done = await Clinic.findOneAndUpdate({ _id: c._id }, { $set: { 'trial.status': 'expired', 'trial.end': now, 'trial.purgeAt': new Date(now.getTime() + settings.retentionDays * DAY), 'trial.reminders.expired': now } }, { new: true }).lean();
    invalidateClinic(c._id);
    sendTrialMessage(done, 'expired').catch(() => {});
    await log(req, { action: 'clinic.trial', label: 'Ended trial early', detail: c.name });
    res.json({ ok: true });
  }),
);

r.post(
  '/trials/:id/convert',
  validate({ params: id, body: z.object({ plan: z.string().trim().min(1, 'Choose a plan').max(60) }) }),
  ah(async (req, res) => {
    const c = await trialClinic(req.params.id);
    if (c.trial.status === 'converted') throw new HttpError(409, 'This clinic is already on a paid plan.');
    await convertTrial(c._id, req.body.plan);
    await PaymentRequest.updateMany({ clinic: c._id, status: 'pending' }, { $set: { status: 'approved', decidedAt: new Date(), decisionNote: 'Converted by the Super Admin' } });
    await log(req, { action: 'clinic.trial', label: 'Converted trial to paid', detail: `${c.name} · ${req.body.plan}` });
    res.json({ ok: true });
  }),
);

r.post(
  '/trials/:id/block',
  validate({ params: id, body: z.object({ reason: z.string().trim().max(200).optional().default('') }) }),
  ah(async (req, res) => {
    const c = await trialClinic(req.params.id);
    const status = effectiveStatus(c.trial);
    if (!['active', 'expired'].includes(status)) throw new HttpError(409, `A ${status} trial can’t be blocked.`);
    await Clinic.updateOne({ _id: c._id }, { $set: { 'trial.status': 'blocked', 'trial.blockedFrom': status, 'trial.blockedReason': req.body.reason } });
    invalidateClinic(c._id);
    await log(req, { action: 'clinic.trial', label: 'Blocked trial', detail: `${c.name}${req.body.reason ? ` · ${req.body.reason}` : ''}` });
    res.json({ ok: true });
  }),
);

r.post(
  '/trials/:id/unblock',
  validate({ params: id }),
  ah(async (req, res) => {
    const c = await trialClinic(req.params.id);
    if (c.trial.status !== 'blocked') throw new HttpError(409, 'This trial isn’t blocked.');
    await Clinic.updateOne({ _id: c._id }, { $set: { 'trial.status': c.trial.blockedFrom || 'active' }, $unset: { 'trial.blockedReason': 1, 'trial.blockedFrom': 1 } });
    invalidateClinic(c._id);
    await log(req, { action: 'clinic.trial', label: 'Unblocked trial', detail: c.name });
    res.json({ ok: true });
  }),
);

/** Deletes the trial clinic and all its data for good. The address is typed to confirm. */
r.delete(
  '/trials/:id',
  validate({ params: id, body: z.object({ confirm: z.string().trim().toLowerCase() }) }),
  ah(async (req, res) => {
    const c = await trialClinic(req.params.id);
    if (c.trial.status === 'converted') throw new HttpError(409, 'This clinic is on a paid plan. Close it from its clinic page instead.');
    if (req.body.confirm !== c.slug) throw new HttpError(400, `Type ${c.slug} to confirm`, { field: 'confirm' });
    const counts = await purgeClinicData(c._id);
    await log(req, { action: 'clinic.trial', label: 'Deleted trial', detail: `${c.name} · ${c.slug} · ${Object.values(counts).reduce((a, b) => a + b, 0)} records` });
    res.json({ ok: true });
  }),
);

/* ---------- settings ---------- */
r.get(
  '/trial-settings',
  ah(async (_req, res) => {
    res.json({
      settings: await getTrialSettings({ fresh: true }),
      defaults: DEFAULT_TRIAL_SETTINGS,
      services: { email: mailConfigured(), whatsapp: Boolean(config.NOTIFY_WEBHOOK_URL), captcha: captchaConfigured() },
    });
  }),
);

const plan = z.object({
  id: z.string().trim().max(40).optional(),
  name: z.string().trim().min(1, 'Name the plan').max(60),
  price: z.union([z.null(), z.coerce.number().min(0).max(100_000_000)]),
  period: z.enum(['month', 'year']).default('month'),
  features: z.array(z.string().trim().min(1).max(100)).max(12).default([]),
});
r.put(
  '/trial-settings',
  validate({
    body: z.object({
      enabled: z.boolean(),
      days: z.coerce.number().int().min(1, 'At least 1 day').max(30, 'At most 30 days'),
      limits: z.object({ staff: z.coerce.number().int().min(0).max(1000), patients: z.coerce.number().int().min(0).max(100000) }),
      retentionDays: z.coerce.number().int().min(1).max(365),
      purgeWarnDays: z.coerce.number().int().min(1).max(30).default(3),
      plans: z.array(plan).min(1, 'Add at least one plan').max(6),
      payment: z.object({ bank: z.string().trim().max(500).default(''), jazzcash: z.string().trim().max(200).default(''), easypaisa: z.string().trim().max(200).default(''), note: z.string().trim().max(500).default('') }),
    }),
  }),
  ah(async (req, res) => {
    const names = req.body.plans.map((p) => p.name.toLowerCase());
    if (new Set(names).size !== names.length) throw new HttpError(400, 'Give each plan a different name', { field: 'plans' });
    const plans = req.body.plans.map((p, i) => ({ ...p, id: p.id || p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || `plan-${i + 1}` }));
    const saved = await saveTrialSettings({ ...req.body, plans });
    await log(req, { action: 'settings.trial', label: 'Changed trial settings', detail: `${saved.enabled ? 'On' : 'Off'} · ${saved.days} days · ${saved.limits.staff} staff · ${saved.limits.patients} patients` });
    res.json(saved);
  }),
);

/* ---------- upgrade payments ---------- */
r.get(
  '/payments',
  validate({ query: z.object({ status: z.enum(['pending', 'approved', 'rejected', 'all']).default('pending') }) }),
  ah(async (req, res) => {
    const list = await PaymentRequest.find(req.q.status === 'all' ? {} : { status: req.q.status }).sort({ createdAt: -1 }).limit(300).populate({ path: 'clinic', select: 'name slug trial.contact' }).lean();
    res.json(
      list.map((p) => ({
        id: String(p._id),
        clinic: p.clinic ? { id: String(p.clinic._id), name: p.clinic.name, slug: p.clinic.slug, owner: p.clinic.trial?.contact?.ownerName || '', phone: p.clinic.trial?.contact?.phone || '' } : null,
        plan: p.plan,
        amount: p.amount ?? null,
        method: p.method,
        reference: p.reference,
        payerName: p.payerName || '',
        note: p.note || '',
        status: p.status,
        at: p.createdAt,
        decidedAt: p.decidedAt ?? null,
        decisionNote: p.decisionNote || '',
      })),
    );
  }),
);

r.post(
  '/payments/:id/approve',
  validate({ params: id }),
  ah(async (req, res) => {
    const p = await PaymentRequest.findOneAndUpdate({ _id: req.params.id, status: 'pending' }, { $set: { status: 'approved', decidedAt: new Date() } }, { new: true });
    if (!p) throw new HttpError(409, 'This payment has already been handled.');
    const c = await Clinic.findById(p.clinic).lean();
    if (c?.trial && c.trial.status !== 'converted') await convertTrial(c._id, p.plan);
    await log(req, { action: 'clinic.trial', label: 'Approved upgrade payment', detail: `${c?.name ?? 'Clinic'} · ${p.plan} · ${p.method} ${p.reference}` });
    res.json({ ok: true });
  }),
);

r.post(
  '/payments/:id/reject',
  validate({ params: id, body: z.object({ note: z.string().trim().max(300).optional().default('') }) }),
  ah(async (req, res) => {
    const p = await PaymentRequest.findOneAndUpdate({ _id: req.params.id, status: 'pending' }, { $set: { status: 'rejected', decidedAt: new Date(), decisionNote: req.body.note } }, { new: true }).populate({ path: 'clinic', select: 'name' });
    if (!p) throw new HttpError(409, 'This payment has already been handled.');
    await log(req, { action: 'clinic.trial', label: 'Rejected upgrade payment', detail: `${p.clinic?.name ?? 'Clinic'} · ${p.reference}${req.body.note ? ` · ${req.body.note}` : ''}` });
    res.json({ ok: true });
  }),
);

export default r;
