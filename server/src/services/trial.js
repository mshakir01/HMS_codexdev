/**
 * Free trials: settings, the status a clinic is in, reminders, expiry, data deletion and the
 * optional sample data. All times are stored in UTC and shown in the clinic's time zone.
 */
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { config } from '../config.js';
import { Clinic, ClinicSettings, Counter, PlatformSetting, PaymentRequest, Doctor, Treatment, Patient, Appointment } from '../models/index.js';
import { TENANT_MODELS } from '../tenancy/scoped.js';
import { invalidateClinic, RESERVED_SLUGS, SLUG_RE } from '../tenancy/resolve.js';
import { deliver, intl } from './notify.js';
import { sendMail } from './mail.js';
import { ymd, addDays } from '../lib/http.js';
import { zonedNow } from '../lib/time.js';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

/* ---------- settings (Super Admin → Trials → Settings) ---------- */
export const DEFAULT_TRIAL_SETTINGS = {
  enabled: true,
  days: 3,
  limits: { staff: 3, patients: 50 },
  retentionDays: 15,
  purgeWarnDays: 3,
  plans: [
    { id: 'clinic', name: 'Clinic', price: null, period: 'month', features: ['All modules', 'Unlimited patients', 'Up to 10 staff', 'Clinic website and online booking', 'WhatsApp reminders'] },
    { id: 'hospital', name: 'Hospital', price: null, period: 'month', features: ['Everything in Clinic', 'Unlimited staff', 'IPD, OT and emergency', 'Priority support'] },
  ],
  payment: { bank: '', jazzcash: '', easypaisa: '', note: 'Send the payment, then enter the transaction ID below. We confirm within one working day.' },
};

let cached = null;
export async function getTrialSettings({ fresh = false } = {}) {
  if (!fresh && cached && Date.now() - cached.at < 30_000) return cached.value;
  const doc = await PlatformSetting.findById('trial').lean();
  const v = doc?.value ?? {};
  const value = {
    ...DEFAULT_TRIAL_SETTINGS,
    ...v,
    limits: { ...DEFAULT_TRIAL_SETTINGS.limits, ...(v.limits ?? {}) },
    payment: { ...DEFAULT_TRIAL_SETTINGS.payment, ...(v.payment ?? {}) },
    plans: Array.isArray(v.plans) && v.plans.length ? v.plans : DEFAULT_TRIAL_SETTINGS.plans,
  };
  cached = { at: Date.now(), value };
  return value;
}
export async function saveTrialSettings(value) {
  await PlatformSetting.findByIdAndUpdate('trial', { value }, { upsert: true });
  cached = null;
  return getTrialSettings({ fresh: true });
}

/* ---------- one trial per email, phone and clinic name ---------- */
export const claimKeys = ({ email, phone, clinicName }) => ({
  email: String(email).trim().toLowerCase(),
  phone: intl(phone),
  name: String(clinicName).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, ''),
});

/* ---------- status ---------- */
/** The status as of `now`: an active trial past its end counts as expired before the job marks it. */
export function effectiveStatus(t, now = new Date()) {
  if (!t) return null;
  if (t.status === 'active' && t.end && now >= new Date(t.end)) return 'expired';
  return t.status;
}

export const purgeDate = (t, settings) => (t.purgeAt ? new Date(t.purgeAt) : t.end ? new Date(new Date(t.end).getTime() + settings.retentionDays * DAY) : null);

/** What the clinic's dashboard needs to know about its trial. */
export function trialView(clinic, settings, now = new Date()) {
  const t = clinic?.trial;
  if (!t) return null;
  const status = effectiveStatus(t, now);
  const end = t.end ? new Date(t.end) : null;
  return {
    status,
    start: t.start,
    end: t.end,
    msLeft: end && status === 'active' ? Math.max(0, end - now) : 0,
    readOnly: status === 'expired',
    limits: t.limits ?? settings.limits,
    purgeAt: status === 'expired' ? purgeDate(t, settings) : null,
    sampleLoaded: Boolean(t.sample),
    guideDismissed: Boolean(t.guideDismissed),
    plan: clinic.plan || null,
  };
}

/** "2 days 5 hours", "3 hours 10 minutes", "12 minutes". */
export function leftText(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const min = m % 60;
  const pl = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (d) return h ? `${pl(d, 'day')} ${pl(h, 'hour')}` : pl(d, 'day');
  if (h) return min ? `${pl(h, 'hour')} ${pl(min, 'minute')}` : pl(h, 'hour');
  return pl(min, 'minute');
}

/** A clinic-local date and time like "Sun 28 Dec, 9:30 pm". */
export function localTime(date, tz) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(date));
}

/* ---------- address for a new trial clinic ---------- */
export async function freeSlug(name) {
  let base = String(name)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
    .replace(/-+$/g, '');
  if (base.length < 3) base = `clinic-${base}`.replace(/-+$/, '');
  for (let i = 0; i < 50; i++) {
    const s = i === 0 ? base : `${base}-${i + 1}`;
    if (SLUG_RE.test(s) && !RESERVED_SLUGS.has(s) && !(await Clinic.exists({ slug: s }))) return s;
  }
  return `clinic-${crypto.randomBytes(4).toString('hex')}`;
}

/** The address clinic staff use: the subdomain, or ?clinic= on the platform where that is allowed. */
export function clinicUrl(slug, path = '/login') {
  const origin = config.origins.find((o) => o.startsWith('https://')) || config.origins[0] || `https://${config.PLATFORM_DOMAIN}`;
  if (config.ALLOW_CLINIC_OVERRIDE) return `${origin}${path}${path.includes('?') ? '&' : '?'}clinic=${slug}`;
  const u = new URL(origin);
  return `${u.protocol}//${slug}.${config.PLATFORM_DOMAIN}${u.port ? `:${u.port}` : ''}${path}`;
}

/* ---------- messages to the clinic owner (email + WhatsApp) ---------- */
const MESSAGES = {
  welcome: (c, x) => ({
    subject: `Your HMS free trial has started: ${c.name}`,
    text: `Welcome to HMS, ${x.owner}!\n\nYour free trial for ${c.name} is ready. It runs until ${x.end}.\n\nSign in: ${x.url}\n\nStart with the short guide on your dashboard: set up your clinic profile, add a doctor, book an appointment and create an invoice.\n\nQuestions? Just reply to this email.`,
    wa: `Welcome to HMS! Your free trial for ${c.name} is ready and runs until ${x.end}. Sign in: ${x.url}`,
  }),
  h24: (c, x) => ({
    subject: `24 hours left in your HMS trial`,
    text: `Hi ${x.owner},\n\nYour free trial for ${c.name} ends in about 24 hours (${x.end}).\n\nUpgrade to keep working without interruption. All your data stays as it is: ${x.upgrade}`,
    wa: `HMS: your free trial for ${c.name} ends in about 24 hours (${x.end}). Upgrade to keep everything: ${x.upgrade}`,
  }),
  h2: (c, x) => ({
    subject: `2 hours left in your HMS trial`,
    text: `Hi ${x.owner},\n\nYour free trial for ${c.name} ends in about 2 hours (${x.end}). After that the account becomes read-only until you upgrade.\n\nUpgrade: ${x.upgrade}`,
    wa: `HMS: your trial for ${c.name} ends in about 2 hours (${x.end}). Upgrade: ${x.upgrade}`,
  }),
  expired: (c, x) => ({
    subject: `Your HMS trial has ended`,
    text: `Hi ${x.owner},\n\nYour free trial for ${c.name} has ended. You can still sign in and view your data, but you can't add or change anything.\n\nWe keep your data until ${x.purge}. Upgrade before then and everything carries over: ${x.upgrade}`,
    wa: `HMS: your trial for ${c.name} has ended. Your data is kept until ${x.purge}. Upgrade to continue: ${x.upgrade}`,
  }),
  purgeWarn: (c, x) => ({
    subject: `Your HMS trial data will be deleted on ${x.purge}`,
    text: `Hi ${x.owner},\n\nThe data from your HMS trial for ${c.name} will be deleted permanently on ${x.purge}.\n\nUpgrade before then to keep it: ${x.upgrade}`,
    wa: `HMS: the trial data for ${c.name} will be deleted on ${x.purge}. Upgrade to keep it: ${x.upgrade}`,
  }),
};

export async function sendTrialMessage(clinic, kind) {
  const settings = await getTrialSettings();
  const cs = await ClinicSettings.findOne({ clinic: clinic._id }).select('regional').lean();
  const tz = cs?.regional?.timezone || 'Asia/Karachi';
  const t = clinic.trial;
  const x = {
    owner: t.contact?.ownerName || 'there',
    end: t.end ? localTime(t.end, tz) : '',
    purge: localTime(purgeDate(t, settings) ?? new Date(), tz).replace(/, .*$/, ''),
    url: clinicUrl(clinic.slug, '/login'),
    upgrade: clinicUrl(clinic.slug, '/dashboard/upgrade'),
  };
  const m = MESSAGES[kind](clinic, x);
  const [email, wa] = await Promise.all([
    t.contact?.email ? sendMail({ to: t.contact.email, subject: m.subject, text: m.text }) : { status: 'skipped' },
    t.contact?.phone ? deliver({ channel: 'whatsapp', to: t.contact.phone, body: m.wa, clinic: String(clinic._id) }) : { status: 'skipped' },
  ]);
  return { email: email.status, whatsapp: wa.status };
}

/* ---------- deleting a clinic's data for good ---------- */
export async function purgeClinicData(clinicId) {
  const id = new mongoose.Types.ObjectId(String(clinicId));
  const counts = {};
  for (const [n, M] of Object.entries(TENANT_MODELS)) counts[n] = (await M.deleteMany({ clinic: id })).deletedCount;
  await Promise.all([ClinicSettings.deleteMany({ clinic: id }), PaymentRequest.deleteMany({ clinic: id }), Counter.deleteMany({ _id: new RegExp(`^${id}:`) }), Clinic.deleteOne({ _id: id })]);
  invalidateClinic(id);
  return counts;
}

/* ---------- the scheduled job: reminders, expiry, deletion ---------- */
/** Sets a reminder's date only if it isn't set yet, so two runs never send it twice. */
const claimReminder = (clinicId, key) => Clinic.findOneAndUpdate({ _id: clinicId, [`trial.reminders.${key}`]: { $exists: false } }, { $set: { [`trial.reminders.${key}`]: new Date() } }, { new: true }).lean();

export async function runTrialJobs(now = new Date()) {
  const settings = await getTrialSettings({ fresh: true });
  const out = { reminders: 0, expired: 0, purged: 0 };
  const list = await Clinic.find({ 'trial.status': { $in: ['active', 'expired'] } }).lean();
  for (const c of list) {
    try {
      const t = c.trial;
      const end = new Date(t.end);
      if (t.status === 'active') {
        if (!t.reminders?.welcome && (await claimReminder(c._id, 'welcome'))) out.reminders += (await sendTrialMessage(c, 'welcome'), 1);
        if (now >= end) {
          const purgeAt = new Date(end.getTime() + settings.retentionDays * DAY);
          const done = await Clinic.findOneAndUpdate({ _id: c._id, 'trial.status': 'active', 'trial.end': { $lte: now } }, { $set: { 'trial.status': 'expired', 'trial.purgeAt': purgeAt } }, { new: true }).lean();
          if (done) {
            out.expired++;
            invalidateClinic(c._id);
            if (await claimReminder(c._id, 'expired')) out.reminders += (await sendTrialMessage(done, 'expired'), 1);
          }
        } else if (end - now <= 2 * HOUR) {
          if (!t.reminders?.h2 && (await claimReminder(c._id, 'h2'))) out.reminders += (await sendTrialMessage(c, 'h2'), 1);
        } else if (end - now <= 24 * HOUR) {
          if (!t.reminders?.h24 && (await claimReminder(c._id, 'h24'))) out.reminders += (await sendTrialMessage(c, 'h24'), 1);
        }
      } else if (t.status === 'expired') {
        const purgeAt = purgeDate(t, settings);
        if (purgeAt && now >= purgeAt) {
          await purgeClinicData(c._id);
          out.purged++;
        } else if (purgeAt && purgeAt - now <= settings.purgeWarnDays * DAY && !t.reminders?.purgeWarn && (await claimReminder(c._id, 'purgeWarn'))) {
          out.reminders += (await sendTrialMessage(c, 'purgeWarn'), 1);
        }
      }
    } catch (e) {
      console.error(`[trial job] ${c.slug}:`, e.message);
    }
  }
  return out;
}

/** Runs the trial job every 10 minutes inside the web server (no cron needed on Hostinger). */
export function startTrialScheduler() {
  const tick = () =>
    runTrialJobs().then(
      (o) => (o.reminders || o.expired || o.purged) && console.log(`[trial job] ${JSON.stringify(o)}`),
      (e) => console.error('[trial job]', e.message),
    );
  setTimeout(tick, 30_000).unref();
  setInterval(tick, 10 * 60 * 1000).unref();
}

/* ---------- actions shared by the Super Admin routes ---------- */
export async function convertTrial(clinicId, plan) {
  const c = await Clinic.findOneAndUpdate({ _id: clinicId, trial: { $exists: true } }, { $set: { 'trial.status': 'converted', 'trial.convertedAt': new Date(), plan }, $unset: { 'trial.purgeAt': 1 } }, { new: true }).lean();
  invalidateClinic(clinicId);
  return c;
}

/* ---------- sample data ---------- */
const wk = (days, start, end) => days.map((day) => ({ day, start, end }));
const SAMPLE_DOCTORS = [
  { name: 'Dr. Ayesha Rahman (sample)', title: 'Family physician', department: 'General practice', qualifications: 'MBBS, FCPS', hours: wk([1, 2, 3, 4, 5, 6], '10:00', '18:00'), slotMinutes: 20 },
  { name: 'Dr. Hamza Siddiqui (sample)', title: 'Paediatrician', department: 'Children', qualifications: 'MBBS, DCH', hours: wk([1, 2, 3, 4, 5], '12:00', '19:00'), slotMinutes: 20 },
];
const SAMPLE_TREATMENTS = [
  { name: 'General consultation', department: 'General practice', minutes: 20, fee: 2000, description: 'New symptoms, follow-ups and referrals.' },
  { name: 'Child check-up', department: 'Children', minutes: 20, fee: 2500, description: 'Growth, vaccines and common illnesses.' },
  { name: 'BP / sugar review', department: 'General practice', minutes: 20, fee: 1500, description: 'Regular blood pressure and sugar check.' },
];
const SAMPLE_PATIENTS = ['Sara Ahmed', 'Bilal Khan', 'Fatima Raza', 'Usman Ali', 'Hina Shah', 'Omar Farooq', 'Zainab Iqbal', 'Ali Hassan'];

export async function loadSampleData(clinicId, tz = 'Asia/Karachi') {
  const C = { clinic: clinicId };
  const today = ymd(zonedNow(tz));
  const doctors = await Doctor.insertMany(SAMPLE_DOCTORS.map((d) => ({ ...C, ...d })));
  const treatments = await Treatment.insertMany(SAMPLE_TREATMENTS.map((t) => ({ ...C, ...t })));
  const patients = await Patient.insertMany(
    SAMPLE_PATIENTS.map((name, i) => ({
      ...C,
      name,
      mrNumber: `DEMO-${String(i + 1).padStart(3, '0')}`,
      phone: `0300${String(1234500 + i * 37).slice(0, 7)}`,
      gender: i % 2 ? 'Male' : 'Female',
      dob: new Date(1960 + i * 5, i, 10),
      city: 'Lahore',
      firstContact: 'Walk-in',
      consentMessages: false,
    })),
  );
  const appts = [];
  const plan = [
    [-1, 0, 0, '10:00', 'done'],
    [-1, 1, 1, '12:20', 'done'],
    [0, 2, 0, '11:00', 'conf'],
    [0, 3, 2, '11:40', 'conf'],
    [0, 4, 1, '13:00', 'conf'],
    [1, 5, 0, '10:20', 'conf'],
    [1, 6, 1, '14:00', 'await'],
    [2, 7, 2, '12:00', 'conf'],
  ];
  plan.forEach(([d, pi, ti, time, status], k) => {
    const t = treatments[ti];
    const doc = doctors[t.department === 'Children' ? 1 : 0];
    appts.push({ ...C, ref: `DEMO-${101 + k}`, patient: patients[pi]._id, doctor: doc._id, treatment: t._id, treatmentName: t.name, date: addDays(today, d), time, status, source: 'Walk-in', fee: t.fee, payment: status === 'done' ? { status: 'paid', amount: t.fee, method: 'Cash', paidAt: new Date() } : { status: 'due' }, requestedAt: new Date() });
  });
  const appointments = await Appointment.insertMany(appts);
  const sample = { Doctor: doctors.map((x) => String(x._id)), Treatment: treatments.map((x) => String(x._id)), Patient: patients.map((x) => String(x._id)), Appointment: appointments.map((x) => String(x._id)) };
  await Clinic.updateOne({ _id: clinicId }, { $set: { 'trial.sample': sample } });
  invalidateClinic(clinicId);
  return { doctors: doctors.length, patients: patients.length, appointments: appointments.length };
}

/** Removes the sample records and anything the clinic made for sample patients or doctors. */
export async function clearSampleData(clinicId) {
  const c = await Clinic.findById(clinicId).select('trial').lean();
  const s = c?.trial?.sample;
  if (!s) return { removed: 0 };
  const id = new mongoose.Types.ObjectId(String(clinicId));
  const pIds = (s.Patient ?? []).map((x) => new mongoose.Types.ObjectId(x));
  const dIds = (s.Doctor ?? []).map((x) => new mongoose.Types.ObjectId(x));
  let removed = 0;
  for (const [n, M] of Object.entries(TENANT_MODELS)) {
    if (['Patient', 'Doctor', 'Treatment', 'User'].includes(n)) continue;
    const or = [];
    if (M.schema.path('patient') && pIds.length) or.push({ patient: { $in: pIds } });
    if (M.schema.path('doctor') && dIds.length) or.push({ doctor: { $in: dIds } });
    if (n === 'Appointment' && s.Appointment?.length) or.push({ _id: { $in: s.Appointment } });
    if (or.length) removed += (await M.deleteMany({ clinic: id, $or: or })).deletedCount;
  }
  for (const [n, M] of [
    ['Patient', Patient],
    ['Doctor', Doctor],
    ['Treatment', Treatment],
  ])
    if (s[n]?.length) removed += (await M.deleteMany({ clinic: id, _id: { $in: s[n] } })).deletedCount;
  await Clinic.updateOne({ _id: clinicId }, { $unset: { 'trial.sample': 1 } });
  invalidateClinic(clinicId);
  return { removed };
}

/* ---------- Cloudflare Turnstile ---------- */
export const captchaConfigured = () => Boolean(config.TURNSTILE_SITE_KEY && config.TURNSTILE_SECRET_KEY);
export async function verifyCaptcha(token, ip) {
  if (!captchaConfigured()) return true;
  if (!token) return false;
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret: config.TURNSTILE_SECRET_KEY, response: token, ...(ip ? { remoteip: ip } : {}) }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json();
    return data.success === true;
  } catch {
    return false;
  }
}

/* ---------- one-time codes ---------- */
export const newCode = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
export const hashCode = (code, salt) => crypto.createHmac('sha256', config.JWT_SECRET).update(`${salt}:${code}`).digest('hex');
export const sameHash = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
