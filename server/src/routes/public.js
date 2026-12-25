import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { initialsOf } from '../services/lab.js';
import { config } from '../config.js';
import { ACTIVE_STATUSES } from '../models/index.js';
import { ah, conflict, badRequest, HttpError } from '../lib/http.js';
import { validate, attachClinic } from '../middleware/index.js';
import { publicSite } from '../services/site.js';
import { clinicFreeSlots } from '../services/slots.js';
import { createWithRef, logActivity, nextMr } from '../services/activity.js';
import { toDoctor, toTreatment } from '../lib/serialize.js';
import { effectiveStatus } from '../services/trial.js';

/**
 * Endpoints for the public clinic website (e.g. a CodexDev ServiceKit site):
 * list bookable doctors/treatments/free times, request a booking, send a message.
 * New bookings arrive as "Awaiting confirmation" in the staff Requests screen.
 */
const r = Router();
const limiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many requests. Please try again shortly or call the clinic.' } });
const writeLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many requests. Please try again shortly or call the clinic.' } });
r.use(limiter);
r.use((req, _res, next) => {
  if (config.PUBLIC_API_KEY && req.get('X-Api-Key') !== config.PUBLIC_API_KEY) return next(new HttpError(401, 'Invalid API key'));
  next();
});
// Every public request belongs to the clinic its address (subdomain or own domain) points at.
r.use(
  ah(async (req, _res, next) => {
    if (!req.site) throw new HttpError(404, 'Clinic not found');
    if (req.site.clinic.status === 'deleted') throw new HttpError(404, 'Clinic not found');
    if (req.site.clinic.status !== 'active') throw new HttpError(503, 'This clinic’s website is temporarily unavailable.');
    await attachClinic(req, req.site.clinic._id);
    next();
  }),
);
const bookingOpen = (req, _res, next) => {
  // A trial that has ended or been blocked takes no new online bookings.
  const t = req.clinic?.trial;
  if (t && ['expired', 'blocked'].includes(effectiveStatus(t))) return next(new HttpError(403, 'Online booking is closed. Please call the clinic.'));
  return req.settings.modules.appointments && req.settings.operations.bookingEnabled ? next() : next(new HttpError(403, 'Online booking is closed. Please call the clinic.'));
};

const phone = z.string().trim().transform((v) => v.replace(/[^\d+]/g, '')).pipe(z.string().regex(/^(\+92|0092|92|0)?3\d{9}$/, 'Enter a valid mobile number'));
const honeypot = z.string().max(0).optional(); // must stay empty

/** Everything the clinic website shows: branding, contact, hours, doctors, services. */
r.get(
  '/site',
  ah(async (req, res) => {
    const [doctors, treatments] = await Promise.all([req.db.Doctor.find({ active: true }).sort({ name: 1 }).lean(), req.db.Treatment.find({ active: true }).sort({ name: 1 }).lean()]);
    res.json(publicSite(req.clinic, req.settings, { doctors, treatments, today: req.today }));
  }),
);

r.get(
  '/catalog',
  ah(async (req, res) => {
    const [doctors, treatments] = await Promise.all([req.db.Doctor.find({ active: true, onlineBooking: true }).lean(), req.db.Treatment.find({ active: true }).lean()]);
    res.json({
      doctors: doctors.map((d) => {
        const x = toDoctor(d);
        return { id: x.id, name: x.name, title: x.title, department: x.department, treatments: x.treatments };
      }),
      treatments: treatments.map(toTreatment),
    });
  }),
);

r.get(
  '/free',
  bookingOpen,
  validate({ query: z.object({ doctor: z.string().regex(/^[a-f\d]{24}$/i), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }) }),
  ah(async (req, res) => {
    const d = await req.db.Doctor.findOne({ _id: req.q.doctor, active: true, onlineBooking: true }).lean();
    if (!d) throw badRequest('This doctor cannot be booked online');
    const booked = await req.db.Appointment.find({ doctor: d._id, date: req.q.date, status: { $in: ACTIVE_STATUSES } }).distinct('time');
    res.json({ free: clinicFreeSlots(req, d, req.q.date, booked) });
  }),
);

r.post(
  '/booking-requests',
  writeLimiter,
  bookingOpen,
  validate({
    body: z.object({
      name: z.string().trim().min(2).max(80),
      phone,
      email: z.union([z.literal(''), z.string().email()]).optional(),
      doctorId: z.string().regex(/^[a-f\d]{24}$/i),
      treatmentId: z.string().regex(/^[a-f\d]{24}$/i),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      time: z.string().regex(/^\d{2}:\d{2}$/),
      message: z.string().trim().max(1000).optional(),
      company: honeypot,
    }),
  }),
  ah(async (req, res) => {
    const b = req.body;
    const [doctor, treatment] = await Promise.all([req.db.Doctor.findOne({ _id: b.doctorId, active: true, onlineBooking: true }).lean(), req.db.Treatment.findOne({ _id: b.treatmentId, active: true }).lean()]);
    if (!doctor || !treatment) throw badRequest('Choose a doctor and treatment from the list');
    const booked = await req.db.Appointment.find({ doctor: doctor._id, date: b.date, status: { $in: ACTIVE_STATUSES } }).distinct('time');
    if (!clinicFreeSlots(req, doctor, b.date, booked).includes(b.time)) throw conflict('That time was just taken. Choose another time.');
    const patient = (await req.db.Patient.findOne({ phone: b.phone, erasedAt: { $exists: false }, deletedAt: { $exists: false } })) ?? (await req.db.Patient.create({ name: b.name, phone: b.phone, email: b.email || undefined, firstContact: 'Website', mrNumber: await nextMr(req.clinicId) }));
    const appt = await createWithRef(req.db, {
      patient: patient._id,
      doctor: doctor._id,
      treatment: treatment._id,
      treatmentName: treatment.name,
      date: b.date,
      time: b.time,
      status: 'await',
      source: 'Website',
      video: treatment.video,
      fee: treatment.fee,
      patientNote: b.message,
    });
    await logActivity(req, { action: 'appointment.request', label: 'Booking requested', ref: appt.ref, detail: `${patient.name} · ${treatment.name}`, actorName: `${patient.name} (website)` });
    res.status(201).json({ ref: appt.ref, status: 'awaiting confirmation' });
  }),
);

r.post(
  '/messages',
  writeLimiter,
  (req, _res, next) => (req.settings.modules.inbox ? next() : next(new HttpError(403, 'Messages are switched off. Please call the clinic.'))),
  validate({ body: z.object({ name: z.string().trim().min(2).max(80), phone: phone.optional(), email: z.union([z.literal(''), z.string().email()]).optional(), subject: z.string().trim().max(120).optional(), body: z.string().trim().min(5).max(4000), company: honeypot }) }),
  ah(async (req, res) => {
    const { company: _c, ...data } = req.body;
    await req.db.Message.create(data);
    res.status(201).json({ ok: true });
  }),
);

/**
 * Report check behind the QR code on printed lab and radiology reports: confirms the report is
 * genuine and verified, showing only initials, test names and dates (no results).
 */
r.get(
  '/verify/:kind/:token',
  validate({ params: z.object({ kind: z.enum(['lab', 'radiology']), token: z.string().regex(/^[A-Za-z0-9]{16,40}$/, 'Invalid code') }) }),
  ah(async (req, res) => {
    const M = req.params.kind === 'lab' ? req.db.LabOrder : req.db.RadiologyOrder;
    const o = await M.findOne({ verifyToken: req.params.token }).select('+verifyToken').populate({ path: 'patient', select: 'name' }).lean();
    if (!o) throw new HttpError(404, 'No report matches this code');
    const tests = req.params.kind === 'lab' ? o.items.filter((i) => i.status === 'verified').map((i) => ({ name: i.name, verifiedAt: i.verifiedAt })) : o.status === 'reported' ? [{ name: `${o.modality} ${o.name}`, verifiedAt: o.reportedAt }] : [];
    res.json({ clinic: req.site.clinic.name, ref: o.ref, date: o.date, patient: initialsOf(o.patient?.name), tests, genuine: tests.length > 0 });
  }),
);

export default r;
