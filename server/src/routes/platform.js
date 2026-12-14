import { Router } from 'express';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { Clinic, ClinicSettings, User, Patient, Appointment, Activity } from '../models/index.js';
import { RESERVED_SLUGS, SLUG_RE, invalidateClinic } from '../tenancy/resolve.js';
import { ah, notFound, escapeRegex, HttpError } from '../lib/http.js';
import { validate, requireSuperAdminAuth, issueSession, clearSession } from '../middleware/index.js';
import { MODULES as MODULE_INFO, SUPER_ADMIN, ROLE_LABELS } from '../auth/permissions.js';
import { loadSettings } from '../tenancy/resolve.js';
import { logActivity } from '../services/activity.js';
import { config } from '../config.js';
import { newPassword } from '../lib/password.js';
import { primaryAdminOf, setPrimaryAdmin } from '../services/primary-admin.js';
import { CLINIC_ROLES } from '../models/index.js';

/** Super Admin: every clinic on the platform. Platform events are logged with no clinic. */
const r = Router();

const id = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id') });
const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(SLUG_RE, 'Use 3–40 lowercase letters, numbers or hyphens, e.g. city-care')
  .refine((v) => !RESERVED_SLUGS.has(v), 'This address is reserved. Choose another.');
const domain = z.union([
  z.literal(''),
  z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(?=.{4,120}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/, 'Enter a domain like www.yourclinic.pk'),
]);
const platformLog = (req, e) => logActivity(req, { ...e, clinic: null, actorName: e.actorName ?? req.user?.name });

/** Counts per clinic in two queries instead of one per clinic. */
async function statsByClinic(ids) {
  const match = { $match: { clinic: { $in: ids } } };
  const group = { $group: { _id: '$clinic', n: { $sum: 1 } } };
  const [p, a, u] = await Promise.all([Patient.aggregate([match, group]), Appointment.aggregate([match, group]), User.aggregate([match, { $group: { _id: '$clinic', n: { $sum: 1 }, last: { $max: '$lastSignInAt' } } }])]);
  const m = (rows) => new Map(rows.map((x) => [String(x._id), x]));
  const [pm, am, um] = [m(p), m(a), m(u)];
  return (cid) => ({ patients: pm.get(cid)?.n ?? 0, appointments: am.get(cid)?.n ?? 0, users: um.get(cid)?.n ?? 0, lastSignInAt: um.get(cid)?.last ?? null });
}

const toClinic = (c, stats) => ({
  id: String(c._id),
  name: c.name,
  slug: c.slug,
  address: `${c.slug}.${config.PLATFORM_DOMAIN}`,
  customDomain: c.customDomain || '',
  status: c.status,
  suspendReason: c.suspendReason || '',
  createdAt: c.createdAt,
  ...(stats ? { stats: stats(String(c._id)) } : {}),
});

r.get(
  '/overview',
  ah(async (_req, res) => {
    const live = { status: { $ne: 'deleted' } };
    const ids = (await Clinic.find(live).select('_id').lean()).map((c) => c._id);
    const [clinics, active, patients, appointments] = await Promise.all([Clinic.countDocuments(live), Clinic.countDocuments({ status: 'active' }), Patient.countDocuments({ clinic: { $in: ids } }), Appointment.countDocuments({ clinic: { $in: ids } })]);
    res.json({ clinics, active, suspended: clinics - active, patients, appointments, platformDomain: config.PLATFORM_DOMAIN });
  }),
);

r.get(
  '/clinics',
  validate({ query: z.object({ q: z.string().trim().max(80).optional().default(''), status: z.enum(['all', 'active', 'suspended']).default('all') }) }),
  ah(async (req, res) => {
    const f = { status: { $ne: 'deleted' } };
    if (req.q.status !== 'all') f.status = req.q.status;
    if (req.q.q) {
      const rx = new RegExp(escapeRegex(req.q.q), 'i');
      f.$or = [{ name: rx }, { slug: rx }, { customDomain: rx }];
    }
    const list = await Clinic.find(f).sort({ createdAt: -1 }).limit(500).lean();
    const stats = await statsByClinic(list.map((c) => c._id));
    res.json(list.map((c) => toClinic(c, stats)));
  }),
);

const createBody = z.object({
  name: z.string().trim().min(2, 'Enter the clinic name').max(80),
  slug,
  customDomain: domain.default(''),
  ownerName: z.string().trim().max(80).optional().default(''),
  adminName: z.string().trim().min(2, 'Enter the admin’s name').max(80),
  adminEmail: z.string().trim().toLowerCase().email('Check the email'),
  // Made in the Super Admin's browser and shown there once; the API never sends passwords back.
  adminPassword: newPassword,
});

/** Creates the clinic, its settings (defaults) and its first Clinic Admin. */
r.post(
  '/clinics',
  validate({ body: createBody }),
  ah(async (req, res) => {
    const b = req.body;
    if (await Clinic.exists({ slug: b.slug })) throw new HttpError(409, 'This address is taken', { field: 'slug' });
    if (b.customDomain && (await Clinic.exists({ customDomain: b.customDomain }))) throw new HttpError(409, 'Another clinic uses this domain', { field: 'customDomain' });
    if (await User.exists({ email: b.adminEmail })) throw new HttpError(409, 'Someone already uses this email', { field: 'adminEmail' });
    const clinic = await Clinic.create({ name: b.name, slug: b.slug, customDomain: b.customDomain || undefined, createdBy: req.user.id });
    try {
      await ClinicSettings.create({ clinic: clinic._id, profile: { ownerName: b.ownerName } });
      const admin = await User.create({ clinic: clinic._id, name: b.adminName, email: b.adminEmail, role: 'clinic_admin', isPrimaryAdmin: true, passwordHash: await bcrypt.hash(b.adminPassword, 12), mustChangePassword: true });
      await platformLog(req, { action: 'clinic.create', label: 'Created clinic', detail: `${clinic.name} · ${clinic.slug} · primary admin ${admin.email}` });
      res.status(201).json({ clinic: toClinic(clinic.toObject()), admin: { id: String(admin._id), name: admin.name, email: admin.email, isPrimaryAdmin: true } });
    } catch (e) {
      // Leave nothing half-made if settings or the admin could not be created.
      await Promise.all([ClinicSettings.deleteMany({ clinic: clinic._id }), User.deleteMany({ clinic: clinic._id }), Clinic.deleteOne({ _id: clinic._id })]);
      throw e;
    }
  }),
);

r.get(
  '/clinics/:id',
  validate({ params: id }),
  ah(async (req, res) => {
    const c = await Clinic.findById(req.params.id).lean();
    if (!c || c.status === 'deleted') throw notFound('Clinic not found');
    const primary = await primaryAdminOf(c._id);
    const [stats, admins, staff, recent] = await Promise.all([
      statsByClinic([c._id]),
      User.find({ clinic: c._id, role: 'clinic_admin', deletedAt: { $exists: false } }).sort({ name: 1 }).lean(),
      User.find({ clinic: c._id, deletedAt: { $exists: false } }).select('name email role active').sort({ name: 1 }).limit(500).lean(),
      Activity.find({ clinic: c._id }).sort({ at: -1 }).limit(8).lean(),
    ]);
    const isP = (u) => Boolean(primary && String(primary._id) === String(u._id));
    res.json({
      clinic: toClinic(c, stats),
      users: admins
        .sort((a, b) => isP(b) - isP(a))
        .map((u) => ({ id: String(u._id), name: u.name, email: u.email, role: u.role, roleLabel: ROLE_LABELS[u.role], active: u.active, isPrimaryAdmin: isP(u), lastSignInAt: u.lastSignInAt ?? null })),
      staff: staff.map((u) => ({ id: String(u._id), name: u.name, email: u.email, roleLabel: ROLE_LABELS[u.role], active: u.active, isPrimaryAdmin: isP(u) })),
      recent: recent.map((a) => ({ at: a.at, who: a.actorName, label: a.label, detail: a.detail || '' })),
      modules: await modulesView(c._id),
    });
  }),
);

r.patch(
  '/clinics/:id',
  validate({ params: id, body: z.object({ name: createBody.shape.name.optional(), slug: slug.optional(), customDomain: domain.optional() }) }),
  ah(async (req, res) => {
    const c = await Clinic.findById(req.params.id);
    if (!c) throw notFound('Clinic not found');
    const b = req.body;
    if (b.slug && b.slug !== c.slug && (await Clinic.exists({ slug: b.slug }))) throw new HttpError(409, 'This address is taken', { field: 'slug' });
    if (b.customDomain && (await Clinic.exists({ customDomain: b.customDomain, _id: { $ne: c._id } }))) throw new HttpError(409, 'Another clinic uses this domain', { field: 'customDomain' });
    if (b.name) c.name = b.name;
    if (b.slug) c.slug = b.slug;
    if (b.customDomain !== undefined) c.customDomain = b.customDomain || undefined;
    await c.save();
    invalidateClinic(c._id);
    await platformLog(req, { action: 'clinic.edit', label: 'Edited clinic', detail: `${c.name} · ${c.slug}` });
    res.json(toClinic(c.toObject()));
  }),
);

r.post(
  '/clinics/:id/status',
  validate({ params: id, body: z.object({ status: z.enum(['active', 'suspended']), reason: z.string().trim().max(200).optional().default('') }) }),
  ah(async (req, res) => {
    const c = await Clinic.findById(req.params.id);
    if (!c) throw notFound('Clinic not found');
    c.status = req.body.status;
    c.suspendReason = req.body.status === 'suspended' ? req.body.reason : '';
    c.suspendedAt = req.body.status === 'suspended' ? new Date() : undefined;
    await c.save();
    invalidateClinic(c._id);
    await platformLog(req, { action: `clinic.${req.body.status === 'suspended' ? 'suspend' : 'activate'}`, label: req.body.status === 'suspended' ? 'Suspended clinic' : 'Activated clinic', detail: `${c.name}${req.body.reason ? ` · ${req.body.reason}` : ''}` });
    res.json(toClinic(c.toObject()));
  }),
);

/** Permanently removes a clinic and all of its data. The slug must be typed to confirm. */
r.delete(
  '/clinics/:id',
  validate({ params: id, body: z.object({ confirm: z.string().trim() }) }),
  ah(async (req, res) => {
    const c = await Clinic.findById(req.params.id).lean();
    if (!c) throw notFound('Clinic not found');
    if (req.body.confirm !== c.slug) throw new HttpError(400, `Type ${c.slug} to confirm`, { field: 'confirm' });
    // Medical records are never destroyed from the panel: the clinic is closed and hidden, its
    // accounts stop working and its address is freed. Data stays for legal retention and can be
    // purged later with `npm run purge-clinic -- <id>` by the platform owner.
    await Clinic.updateOne(
      { _id: c._id },
      { $set: { status: 'deleted', deletedAt: new Date(), slug: `${c.slug}--deleted-${String(c._id).slice(-6)}`, previousSlug: c.slug }, $unset: { customDomain: 1 } },
    );
    await User.updateMany({ clinic: c._id }, { $set: { active: false } });
    invalidateClinic(c._id);
    await platformLog(req, { action: 'clinic.delete', label: 'Deleted clinic', detail: `${c.name} · ${c.slug} (records kept)` });
    res.json({ ok: true });
  }),
);

/** Every Super Admin change to a Primary Clinic Admin goes into both audit logs. */
async function primaryLog(req, clinicId, label, detail) {
  await platformLog(req, { action: 'clinic.primary', label, detail });
  await logActivity(req, { action: 'security.primary', label: `${label} (by the platform owner)`, detail, clinic: clinicId, actorName: 'Platform owner' });
}

r.post(
  '/clinics/:id/users/:userId/reset-password',
  validate({ params: id.extend({ userId: id.shape.id }), body: z.object({ password: newPassword, mustChangePassword: z.boolean().default(true) }) }),
  ah(async (req, res) => {
    const u = await User.findOne({ _id: req.params.userId, clinic: req.params.id, deletedAt: { $exists: false } });
    if (!u) throw notFound('Account not found in this clinic');
    const primary = await primaryAdminOf(req.params.id);
    u.passwordHash = await bcrypt.hash(req.body.password, 12);
    u.mustChangePassword = req.body.mustChangePassword;
    u.passwordChangedAt = new Date(); // signs out their open sessions
    await u.save();
    if (primary && String(primary._id) === String(u._id)) await primaryLog(req, req.params.id, 'Reset Primary Clinic Admin password', `${u.name} · ${u.email}`);
    else {
      await platformLog(req, { action: 'clinic.reset', label: 'Reset clinic password', detail: `${u.name} · ${u.email}` });
      await logActivity(req, { action: 'staff.reset', label: 'Password reset by the platform owner', detail: u.name, clinic: req.params.id, actorName: 'Platform owner' });
    }
    res.json({ ok: true });
  }),
);

/**
 * Changes who the Primary Clinic Admin is: an existing account of the clinic (userId), or a new
 * person (name, email, password). The old primary admin keeps the Clinic Admin role unless
 * `oldRole` names another role, or `disableOld` turns their access off.
 */
r.post(
  '/clinics/:id/primary-admin',
  validate({
    params: id,
    body: z
      .object({
        userId: id.shape.id.optional(),
        name: z.string().trim().min(2, 'Enter the full name').max(80).optional(),
        email: z.string().trim().toLowerCase().email('Check the email').optional(),
        password: newPassword.optional(),
        oldRole: z.enum(CLINIC_ROLES).optional(),
        disableOld: z.boolean().default(false),
      })
      .refine((b) => b.userId || (b.name && b.email && b.password), { message: 'Choose a staff member, or enter the new admin’s name, email and password', path: ['userId'] }),
  }),
  ah(async (req, res) => {
    const c = await Clinic.findById(req.params.id).lean();
    if (!c || c.status === 'deleted') throw notFound('Clinic not found');
    const b = req.body;
    let next;
    if (b.userId) {
      next = await User.findOne({ _id: b.userId, clinic: c._id, deletedAt: { $exists: false } }).lean();
      if (!next) throw notFound('Choose a staff member of this clinic');
    } else {
      if (await User.exists({ email: b.email })) throw new HttpError(409, 'Someone already uses this email', { field: 'email' });
      next = (await User.create({ clinic: c._id, name: b.name, email: b.email, role: 'clinic_admin', passwordHash: await bcrypt.hash(b.password, 12), mustChangePassword: true })).toObject();
    }
    const { before, after } = await setPrimaryAdmin(c._id, next._id, { demoteTo: b.oldRole && b.oldRole !== 'clinic_admin' ? b.oldRole : undefined });
    if (before && String(before._id) !== String(after._id) && b.disableOld) await User.updateOne({ _id: before._id }, { $set: { active: false } });
    await primaryLog(req, c._id, 'Changed Primary Clinic Admin', `${before ? `${before.name} (${before.email})` : 'none'} → ${after.name} (${after.email})${b.oldRole && b.oldRole !== 'clinic_admin' ? ` · old admin now ${ROLE_LABELS[b.oldRole]}` : ''}${b.disableOld ? ' · old admin disabled' : ''}`);
    res.json({ primaryAdmin: { id: String(after._id), name: after.name, email: after.email } });
  }),
);

/** Adds another Clinic Admin to a clinic. */
r.post(
  '/clinics/:id/admins',
  validate({ params: id, body: z.object({ name: z.string().trim().min(2, 'Enter the full name').max(80), email: z.string().trim().toLowerCase().email('Check the email'), password: newPassword }) }),
  ah(async (req, res) => {
    const c = await Clinic.findById(req.params.id).lean();
    if (!c) throw notFound('Clinic not found');
    if (await User.exists({ email: req.body.email })) throw new HttpError(409, 'Someone already uses this email', { field: 'email' });
    const { password, ...rest } = req.body;
    const u = await User.create({ clinic: c._id, ...rest, role: 'clinic_admin', passwordHash: await bcrypt.hash(password, 12), mustChangePassword: true });
    await primaryAdminOf(c._id); // make sure the clinic has its locked primary admin
    await platformLog(req, { action: 'clinic.admin', label: 'Added clinic admin', detail: `${u.name} · ${c.name}` });
    await logActivity(req, { action: 'staff.add', label: 'Clinic admin added by the platform owner', detail: `${u.name} · ${u.email}`, clinic: c._id, actorName: 'Platform owner' });
    res.status(201).json({ user: { id: String(u._id), name: u.name, email: u.email, role: u.role } });
  }),
);

/** Turns a clinic account's access off or on. */
r.patch(
  '/clinics/:id/users/:userId',
  validate({ params: id.extend({ userId: id.shape.id }), body: z.object({ active: z.boolean(), force: z.boolean().default(false) }) }),
  ah(async (req, res) => {
    const u = await User.findOne({ _id: req.params.userId, clinic: req.params.id, deletedAt: { $exists: false } });
    if (!u) throw notFound('Account not found in this clinic');
    // Turning off the last active admin leaves nobody to run the clinic: allowed, but only when confirmed.
    if (!req.body.active && !req.body.force && u.role === 'clinic_admin' && (await User.countDocuments({ clinic: req.params.id, role: 'clinic_admin', active: true, deletedAt: { $exists: false } })) <= 1) {
      throw new HttpError(409, 'This is the clinic’s only active admin. Nobody will be able to manage the clinic. Confirm to continue, add another admin first, or suspend the clinic instead.', { code: 'last_admin' });
    }
    u.active = req.body.active;
    await u.save();
    const primary = await primaryAdminOf(req.params.id);
    if (primary && String(primary._id) === String(u._id)) await primaryLog(req, req.params.id, req.body.active ? 'Re-enabled Primary Clinic Admin' : 'Disabled Primary Clinic Admin', `${u.name} · ${u.email}`);
    else await platformLog(req, { action: 'clinic.access', label: req.body.active ? 'Restored clinic account' : 'Disabled clinic account', detail: `${u.name} · ${u.email}` });
    res.json({ ok: true });
  }),
);

/** Modules (features) switched on for a clinic. Only the Super Admin can change these. */
r.put(
  '/clinics/:id/modules',
  validate({ params: id, body: z.object(Object.fromEntries(Object.entries(MODULE_INFO).filter(([, m]) => m.toggle).map(([k]) => [k, z.boolean()]))) }),
  ah(async (req, res) => {
    const c = await Clinic.findById(req.params.id).lean();
    if (!c) throw notFound('Clinic not found');
    const $set = Object.fromEntries(Object.entries(req.body).map(([k, v]) => [`modules.${k}`, v]));
    await ClinicSettings.findOneAndUpdate({ clinic: c._id }, { $set }, { upsert: true });
    invalidateClinic(c._id);
    const on = Object.entries(req.body).filter(([, v]) => v).map(([k]) => MODULE_INFO[k].label);
    await platformLog(req, { action: 'clinic.modules', label: 'Changed clinic modules', detail: `${c.name} · ${on.length} on` });
    res.json(await modulesView(c._id));
  }),
);

async function modulesView(clinicId) {
  const st = await loadSettings(clinicId);
  return Object.entries(MODULE_INFO)
    .filter(([, m]) => m.toggle)
    .map(([key, m]) => ({ key, label: m.label, phase: m.phase, on: st.modules[key] !== false }));
}

/** Platform audit log: clinic changes, sign-ins to this panel, blocked attempts. */
r.get(
  '/activity',
  validate({ query: z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(25) }) }),
  ah(async (req, res) => {
    const f = { clinic: { $exists: false } };
    const [items, total] = await Promise.all([Activity.find(f).sort({ at: -1 }).skip((req.q.page - 1) * req.q.limit).limit(req.q.limit).lean(), Activity.countDocuments(f)]);
    res.json({ items: items.map((a) => ({ id: String(a._id), at: a.at, who: a.actorName, action: a.action, label: a.label, detail: a.detail || '' })), total, page: req.q.page, pages: Math.max(1, Math.ceil(total / req.q.limit)) });
  }),
);

export default r;

/** For on-demand TLS (Caddy `ask`): is this hostname one of our clinics? Public, no auth. */
export const domainCheck = Router().get(
  '/',
  ah(async (req, res) => {
    const d = String(req.query.domain || '').toLowerCase();
    const sub = d.endsWith(`.${config.PLATFORM_DOMAIN}`) ? d.slice(0, -config.PLATFORM_DOMAIN.length - 1) : null;
    // The platform's own address (Super Admin) is always ours; clinic subdomains and custom domains must exist.
    const ok = d === config.PLATFORM_DOMAIN || (sub ? await Clinic.exists({ slug: sub, status: { $ne: 'deleted' } }) : await Clinic.exists({ customDomain: d, status: { $ne: 'deleted' } }));
    res.status(ok ? 200 : 404).json({ ok: Boolean(ok) });
  }),
);

/* ---------- Super Admin sign-in (separate from clinic sign-in, own cookie) ---------- */
const DUMMY = bcrypt.hashSync('not-a-real-password', 12);
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, skipSuccessfulRequests: true, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many attempts. Wait 15 minutes and try again.' } });
export const platformAuth = Router();
platformAuth.post(
  '/login',
  limiter,
  validate({ body: z.object({ email: z.string().trim().toLowerCase().email('Enter your email'), password: z.string().min(1, 'Enter your password').max(200), remember: z.boolean().optional().default(false) }) }),
  ah(async (req, res) => {
    const user = await User.findOne({ email: req.body.email, role: SUPER_ADMIN }).select('+passwordHash');
    const ok = user ? await bcrypt.compare(req.body.password, user.passwordHash) : await bcrypt.compare(req.body.password, DUMMY);
    if (!user || !ok || !user.active) {
      await platformLog(req, { action: 'auth.failed', label: 'Failed Super Admin sign-in', detail: req.body.email, actorName: req.body.email });
      throw new HttpError(401, 'Wrong email or password', { code: 'wrong_password' });
    }
    user.lastSignInAt = new Date();
    await user.save();
    issueSession(res, user, 'platform', { remember: req.body.remember });
    await platformLog({ ip: req.ip }, { action: 'auth.signin', label: 'Super Admin signed in', detail: req.get('user-agent')?.slice(0, 80), actorName: user.name });
    res.json({ ok: true });
  }),
);
platformAuth.post('/logout', (_req, res) => {
  clearSession(res, 'platform');
  res.json({ ok: true });
});
platformAuth.get('/me', requireSuperAdminAuth, (req, res) => res.json({ user: req.user }));
platformAuth.post(
  '/password',
  requireSuperAdminAuth,
  validate({ body: z.object({ current: z.string().min(1, 'Enter your current password'), next: newPassword.refine((v) => v.length >= 12, 'The platform owner’s password needs at least 12 characters'), repeat: z.string() }).refine((v) => v.next === v.repeat, { message: 'The new passwords do not match', path: ['repeat'] }) }),
  ah(async (req, res) => {
    const user = await User.findById(req.user.id).select('+passwordHash');
    if (!(await bcrypt.compare(req.body.current, user.passwordHash))) throw new HttpError(400, 'Current password is not right', { field: 'current' });
    user.passwordHash = await bcrypt.hash(req.body.next, 12);
    user.mustChangePassword = false;
    user.passwordChangedAt = new Date();
    await user.save();
    issueSession(res, user, 'platform', { remember: req.remembered }); // other sessions end; this one continues
    await platformLog(req, { action: 'auth.password', label: 'Super Admin changed password' });
    res.json({ ok: true });
  }),
);
