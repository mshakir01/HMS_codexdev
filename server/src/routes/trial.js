import { Router } from 'express';
import { z } from 'zod';
import { Clinic, PaymentRequest } from '../models/index.js';
import { ah, HttpError } from '../lib/http.js';
import { validate } from '../middleware/index.js';
import { logActivity } from '../services/activity.js';
import { invalidateClinic } from '../tenancy/resolve.js';
import { getTrialSettings, trialView, loadSampleData, clearSampleData } from '../services/trial.js';

/** The signed-in clinic's own trial: status, welcome guide, sample data and the upgrade request. */
const r = Router();

const needTrial = (req, _res, next) => (req.clinic?.trial ? next() : next(new HttpError(404, 'This clinic is not on a free trial')));
const adminOnly = (req, _res, next) => (req.user.role === 'clinic_admin' ? next() : next(new HttpError(403, 'Only a clinic admin can do this.', { code: 'permission' })));
r.use(needTrial);

r.get(
  '/',
  ah(async (req, res) => {
    const s = await getTrialSettings();
    const c = await Clinic.findById(req.clinicId).lean();
    const view = trialView(c, s);
    const sample = c.trial.sample ?? {};
    const sampleP = (sample.Patient ?? []).length;
    const sampleD = (sample.Doctor ?? []).map(String);
    const sampleA = (sample.Appointment ?? []).map(String);
    const [patients, staff, hasProfile, doctors, appts, invoices, pending] = await Promise.all([
      req.db.Patient.countDocuments({}),
      req.db.User.countDocuments({ isPrimaryAdmin: { $ne: true }, deletedAt: { $exists: false } }),
      Boolean(req.settings.profile?.description || req.settings.branding?.logo),
      req.db.Doctor.find({}).select('_id').lean(),
      req.db.Appointment.find({}).select('_id').limit(200).lean(),
      req.db.Invoice.countDocuments({}),
      PaymentRequest.findOne({ clinic: req.clinicId, status: 'pending' }).sort({ createdAt: -1 }).lean(),
    ]);
    const lastRejected = pending ? null : await PaymentRequest.findOne({ clinic: req.clinicId, status: 'rejected' }).sort({ decidedAt: -1 }).lean();
    res.json({
      ...view,
      usage: { patients: Math.max(0, patients - sampleP), staff, logins: c.trial.usage?.logins ?? 0 },
      guide: [
        { key: 'profile', label: 'Set up your clinic profile', to: '/settings', done: hasProfile },
        { key: 'doctor', label: 'Add a doctor', to: '/doctors', done: doctors.some((d) => !sampleD.includes(String(d._id))) },
        { key: 'appointment', label: 'Book an appointment', to: '/appointments', done: appts.some((a) => !sampleA.includes(String(a._id))) },
        { key: 'invoice', label: 'Create an invoice', to: '/billing', done: invoices > 0 },
      ],
      plans: s.plans,
      payment: s.payment,
      pendingPayment: pending ? { plan: pending.plan, method: pending.method, reference: pending.reference, at: pending.createdAt } : null,
      rejectedPayment: lastRejected ? { reference: lastRejected.reference, note: lastRejected.decisionNote || '', at: lastRejected.decidedAt } : null,
      timezone: req.settings.regional?.timezone || 'Asia/Karachi',
    });
  }),
);

r.post(
  '/sample',
  adminOnly,
  ah(async (req, res) => {
    if (req.trialStatus !== 'active') throw new HttpError(403, 'Sample data can be loaded only during an active trial.');
    const c = await Clinic.findById(req.clinicId).select('trial').lean();
    if (c.trial.sample) throw new HttpError(409, 'Sample data is already loaded.');
    const out = await loadSampleData(req.clinicId, req.settings.regional?.timezone);
    await logActivity(req, { action: 'settings.sample', label: 'Loaded sample data', detail: `${out.doctors} doctors · ${out.patients} patients · ${out.appointments} appointments` });
    res.status(201).json(out);
  }),
);

r.delete(
  '/sample',
  adminOnly,
  ah(async (req, res) => {
    const out = await clearSampleData(req.clinicId);
    await logActivity(req, { action: 'settings.sample', label: 'Cleared sample data', detail: `${out.removed} records removed` });
    res.json(out);
  }),
);

r.post(
  '/guide/dismiss',
  ah(async (req, res) => {
    await Clinic.updateOne({ _id: req.clinicId }, { $set: { 'trial.guideDismissed': true } });
    invalidateClinic(req.clinicId);
    res.json({ ok: true });
  }),
);

/** "I have paid": the plan, how and the transaction id. The Super Admin confirms it. */
r.post(
  '/payment',
  adminOnly,
  validate({
    body: z.object({
      plan: z.string().trim().min(1, 'Choose a plan').max(60),
      method: z.enum(['Bank transfer', 'JazzCash', 'Easypaisa'], { errorMap: () => ({ message: 'Choose how you paid' }) }),
      reference: z.string().trim().min(4, 'Enter the transaction ID').max(80),
      payerName: z.string().trim().max(80).optional().default(''),
      note: z.string().trim().max(300).optional().default(''),
    }),
  }),
  ah(async (req, res) => {
    if (req.trialStatus === 'converted') throw new HttpError(409, 'Your clinic is already on a paid plan.');
    const s = await getTrialSettings();
    const plan = s.plans.find((p) => p.name === req.body.plan);
    if (!plan) throw new HttpError(400, 'Choose a plan from the list', { field: 'plan' });
    if (await PaymentRequest.exists({ clinic: req.clinicId, status: 'pending' })) throw new HttpError(409, 'We already have a payment from you waiting to be confirmed.');
    const p = await PaymentRequest.create({ clinic: req.clinicId, plan: plan.name, amount: plan.price ?? undefined, method: req.body.method, reference: req.body.reference, payerName: req.body.payerName, note: req.body.note, submittedBy: req.user.id });
    await logActivity(req, { action: 'billing.upgrade', label: 'Sent upgrade payment', detail: `${plan.name} · ${req.body.method} · ${req.body.reference}` });
    res.status(201).json({ ok: true, id: String(p._id) });
  }),
);

export default r;
