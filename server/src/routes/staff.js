import express, { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { User, CLINIC_ROLES } from '../models/index.js';
import { badRequest, ah, notFound, conflict, HttpError, escapeRegex } from '../lib/http.js';
import { ClinicSettings } from '../models/index.js';
import { ROLE_LABELS, MODULES, ACTIONS, DEFAULT_ROLE_PERMISSIONS, ALL_PERMISSIONS, EXTRA_PERMISSIONS, permissionsFor } from '../auth/permissions.js';
import { invalidateClinic } from '../tenancy/resolve.js';
import { guardClinicId } from '../middleware/index.js';
import { requirePermission, validate } from '../middleware/index.js';
import { logActivity } from '../services/activity.js';
import { newPassword } from '../lib/password.js';
import { primaryAdminOf } from '../services/primary-admin.js';
import { checkImage } from '../services/images.js';
import { saveAsset, removeAsset, readAsset } from '../services/storage.js';

/**
 * Staff Management (clinic side). Every query goes through req.db, so a clinic admin only ever
 * sees and changes their own clinic's staff. The Primary Clinic Admin is locked here: only the
 * Super Admin can change it (routes/platform.js). Nobody inside a clinic can create or grant the
 * Clinic Admin role.
 */
const r = Router();
r.param('id', guardClinicId);
const forbidden = (msg, code = 'permission') => new HttpError(403, msg, { code });
const id = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id') });
const STAFF_ROLES = CLINIC_ROLES.filter((x) => x !== 'clinic_admin'); // roles a clinic may give
const doctorRef = z.union([z.literal(''), z.null(), z.string().regex(/^[a-f\d]{24}$/i, 'Choose a doctor profile')]).optional();
const phone = z.union([z.literal(''), z.string().trim().regex(/^\+?[\d\s-]{7,20}$/, 'Check the phone number')]).optional();
const LOCKED = 'This is the Primary Clinic Admin. Only the platform owner (Super Admin) can change this account.';

const toStaff = (u, primaryId) => ({
  id: String(u._id),
  name: u.name,
  email: u.email,
  phone: u.phone || '',
  photoUrl: u.photo ? `/staff/${u._id}/photo?v=${String(u.photo).slice(-6)}` : null,
  role: u.role,
  roleLabel: ROLE_LABELS[u.role],
  active: u.active,
  status: u.deletedAt ? 'deleted' : u.active ? 'active' : 'disabled',
  isPrimaryAdmin: Boolean(primaryId && String(u._id) === String(primaryId)),
  mustChangePassword: Boolean(u.mustChangePassword),
  lastSignInAt: u.lastSignInAt ?? null,
  createdAt: u.createdAt ?? null,
  doctorId: u.doctor ? String(u.doctor) : null,
});

/** A doctor login is linked to one doctor profile, so it sees that doctor's queue and patients. */
async function checkDoctorLink(req, role, doctorId, selfId) {
  if (role !== 'doctor' || !doctorId) return undefined;
  if (!(await req.db.Doctor.exists({ _id: doctorId }))) throw badRequest('Choose a doctor profile from this clinic');
  const taken = await req.db.User.findOne({ doctor: doctorId, ...(selfId ? { _id: { $ne: selfId } } : {}) }).lean();
  if (taken) throw conflict(`${taken.name} is already linked to that doctor profile`);
  return doctorId;
}

/** Loads a staff member of this clinic and refuses changes to the locked primary admin. */
async function target(req, { allowPrimary = false } = {}) {
  const u = await req.db.User.findById(req.params.id);
  if (!u) throw notFound('Staff member not found');
  const primary = await primaryAdminOf(req.clinicId);
  const isPrimary = primary && String(primary._id) === String(u._id);
  if (isPrimary && !allowPrimary) {
    await logActivity(req, { action: 'security.blocked', label: 'Blocked: change to the Primary Clinic Admin', detail: `${req.method} ${req.originalUrl}` });
    throw forbidden(LOCKED, 'primary_admin');
  }
  return { u, primary, isPrimary };
}

/* ---------- list, search and filters ---------- */
r.get(
  '/',
  requirePermission('staff.view'),
  validate({ query: z.object({ q: z.string().trim().max(80).default(''), role: z.union([z.enum(CLINIC_ROLES), z.literal('')]).default(''), status: z.enum(['', 'active', 'disabled', 'deleted', 'all']).default('') }) }),
  ah(async (req, res) => {
    const { q, role, status } = req.q;
    const f = {};
    if (q) f.$or = ['name', 'email', 'phone'].map((k) => ({ [k]: new RegExp(escapeRegex(q), 'i') }));
    if (role) f.role = role;
    if (status === 'deleted') f.deletedAt = { $exists: true };
    else if (status !== 'all') f.deletedAt = { $exists: false };
    if (status === 'active') f.active = true;
    if (status === 'disabled') f.active = false;
    const [list, primary] = await Promise.all([req.db.User.find(f).sort({ active: -1, name: 1 }).limit(500).lean(), primaryAdminOf(req.clinicId)]);
    res.json(list.map((u) => toStaff(u, primary?._id)));
  }),
);

/* ---------- roles & permissions (per clinic) ---------- */
r.get(
  '/roles',
  requirePermission('staff.view'),
  ah(async (req, res) => {
    const modules = Object.entries(MODULES)
      .filter(([k, m]) => !m.toggle || req.settings.modules[k] !== false)
      .map(([key, m]) => ({ key, label: m.label, phase: m.phase, extra: (EXTRA_PERMISSIONS[key] ?? []).map((x) => ({ key: `${key}.${x.action}`, label: x.label })) }));
    res.json({
      actions: ACTIONS,
      modules,
      roles: CLINIC_ROLES.map((role) => ({
        key: role,
        label: ROLE_LABELS[role],
        editable: role !== 'clinic_admin',
        assignable: role !== 'clinic_admin', // only the Super Admin makes Clinic Admins
        customised: Array.isArray(req.settings.rolePermissions?.[role]),
        permissions: permissionsFor(role, req.settings),
      })),
    });
  }),
);

r.put(
  '/roles/:role',
  requirePermission('staff.edit'),
  validate({ params: z.object({ role: z.enum(CLINIC_ROLES) }), body: z.object({ permissions: z.array(z.string()).max(ALL_PERMISSIONS.length).nullable() }) }),
  ah(async (req, res) => {
    if (req.user.role !== 'clinic_admin') throw forbidden('Only a clinic admin can change role permissions');
    if (req.params.role === 'clinic_admin') throw forbidden('Clinic admins always have full access to their clinic');
    const bad = (req.body.permissions ?? []).filter((x) => !ALL_PERMISSIONS.includes(x));
    if (bad.length) throw new HttpError(400, `Unknown permission: ${bad[0]}`);
    // null = back to the default list for this role
    const value = req.body.permissions ? [...new Set(req.body.permissions)] : null;
    await ClinicSettings.findOneAndUpdate({ clinic: req.clinicId }, value ? { $set: { [`rolePermissions.${req.params.role}`]: value } } : { $unset: { [`rolePermissions.${req.params.role}`]: 1 } }, { upsert: true });
    invalidateClinic(req.clinicId);
    await logActivity(req, { action: 'staff.roles', label: value ? 'Changed role permissions' : 'Reset role permissions', detail: `${ROLE_LABELS[req.params.role]} · ${(value ?? DEFAULT_ROLE_PERMISSIONS[req.params.role]).length} permissions` });
    res.json({ ok: true });
  }),
);

/* ---------- one person: profile and activity ---------- */
r.get(
  '/:id',
  requirePermission('staff.view'),
  validate({ params: id }),
  ah(async (req, res) => {
    const u = await req.db.User.findById(req.params.id).lean();
    if (!u) throw notFound('Staff member not found');
    const primary = await primaryAdminOf(req.clinicId);
    res.json({ ...toStaff(u, primary?._id), permissions: permissionsFor(u.role, req.settings) });
  }),
);

/** Sign-ins and important actions by this person (bills, refunds, deletions…), newest first. */
r.get(
  '/:id/activity',
  requirePermission('staff.view'),
  validate({ params: id, query: z.object({ kind: z.enum(['all', 'signin', 'important']).default('all'), limit: z.coerce.number().int().min(1).max(200).default(60) }) }),
  ah(async (req, res) => {
    const u = await req.db.User.findById(req.params.id).lean();
    if (!u) throw notFound('Staff member not found');
    const f = { actorId: u._id };
    if (req.q.kind === 'signin') f.action = { $in: ['auth.signin', 'auth.failed', 'staff.password'] };
    if (req.q.kind === 'important') f.action = { $regex: /(invoice|billing|payment|refund|return|delete|remove|discount|cancel|void|sale|adjust|staff)/ };
    // Failed sign-ins carry the email, not the account id.
    const rows = await req.db.Activity.find(req.q.kind === 'important' ? f : { $or: [f, { action: 'auth.failed', detail: u.email }] }).sort({ at: -1 }).limit(req.q.limit).lean();
    res.json(rows.map((a) => ({ at: a.at, action: a.action, label: a.label, category: a.category, ref: a.ref || '', detail: a.detail || '', ip: a.ip || '' })));
  }),
);

/* ---------- add a staff member ---------- */
r.post(
  '/',
  requirePermission('staff.create'),
  validate({
    body: z.object({
      name: z.string().trim().min(2, 'Enter the full name').max(80),
      email: z.string().trim().toLowerCase().email('Check the email'),
      phone,
      role: z.enum(CLINIC_ROLES).default('receptionist'),
      doctorId: doctorRef,
      password: newPassword,
      mustChangePassword: z.boolean().default(true),
    }),
  }),
  ah(async (req, res) => {
    if (req.body.role === 'clinic_admin') throw forbidden('Only the platform owner (Super Admin) can add a Clinic Admin.', 'admin_role');
    // Emails are unique across the whole platform (one sign-in per person).
    if (await User.exists({ email: req.body.email })) throw conflict('Someone already uses this email');
    const { doctorId, password, ...rest } = req.body;
    const doctor = await checkDoctorLink(req, rest.role, doctorId);
    const u = await req.db.User.create({ ...rest, phone: rest.phone || undefined, doctor, passwordHash: await bcrypt.hash(password, 12) });
    await logActivity(req, { action: 'staff.add', label: 'Added staff', detail: `${u.name} · ${ROLE_LABELS[u.role]}` });
    res.status(201).json({ staff: toStaff(u) });
  }),
);

/* ---------- edit details, role, access ---------- */
r.patch(
  '/:id',
  requirePermission('staff.edit'),
  validate({
    params: id,
    body: z.object({
      name: z.string().trim().min(2, 'Enter the full name').max(80).optional(),
      email: z.string().trim().toLowerCase().email('Check the email').optional(),
      phone,
      role: z.enum(CLINIC_ROLES).optional(),
      active: z.boolean().optional(),
      doctorId: doctorRef,
    }),
  }),
  ah(async (req, res) => {
    const { u, primary } = await target(req);
    const self = String(u._id) === req.user.id;
    if (self && (req.body.role !== undefined || req.body.active !== undefined)) throw conflict('You cannot change your own role or access');
    if (u.deletedAt) throw conflict('This account is deleted. Restore it first.');
    if (req.body.role === 'clinic_admin' && u.role !== 'clinic_admin') throw forbidden('Only the platform owner (Super Admin) can make someone a Clinic Admin.', 'admin_role');
    if (u.role === 'clinic_admin' && req.user.role !== 'clinic_admin') throw forbidden('Only a clinic admin can change a clinic admin');
    if (req.body.email && req.body.email !== u.email && (await User.exists({ email: req.body.email, _id: { $ne: u._id } }))) throw conflict('Someone already uses this email');
    const { doctorId, ...rest } = req.body;
    const before = { role: u.role, active: u.active, email: u.email };
    if (rest.phone !== undefined) rest.phone = rest.phone || undefined;
    Object.assign(u, rest);
    if (u.role !== 'doctor') u.doctor = undefined;
    else if (doctorId !== undefined) u.doctor = (await checkDoctorLink(req, 'doctor', doctorId, u._id)) ?? undefined;
    // A new email or role signs the person out, so they come back with the right access.
    if (before.email !== u.email) u.passwordChangedAt = new Date();
    await u.save();
    const changes = [before.role !== u.role && `role ${ROLE_LABELS[before.role]} → ${ROLE_LABELS[u.role]}`, before.active !== u.active && (u.active ? 'access restored' : 'access removed'), before.email !== u.email && 'email changed', (rest.name || rest.phone !== undefined) && 'details edited'].filter(Boolean);
    await logActivity(req, { action: 'staff.change', label: 'Changed staff account', detail: `${u.name} · ${changes.join(', ') || 'no change'}` });
    res.json(toStaff(u.toObject(), primary?._id));
  }),
);

/** Admin sets a new password (typed, or a temporary one made in the admin's browser). */
r.post(
  '/:id/reset-password',
  requirePermission('staff.edit'),
  validate({ params: id, body: z.object({ password: newPassword, mustChangePassword: z.boolean().default(true) }) }),
  ah(async (req, res) => {
    const { u } = await target(req);
    if (String(u._id) === req.user.id) throw conflict('Change your own password under My account');
    if (u.role === 'clinic_admin' && req.user.role !== 'clinic_admin') throw forbidden('Only a clinic admin can reset a clinic admin’s password');
    u.passwordHash = await bcrypt.hash(req.body.password, 12);
    u.mustChangePassword = req.body.mustChangePassword;
    u.passwordChangedAt = new Date(); // signs out their open sessions
    await u.save();
    await logActivity(req, { action: 'staff.reset', label: 'Reset password', detail: `${u.name}${req.body.mustChangePassword ? ' · must change at next sign-in' : ''}` });
    res.json({ ok: true });
  }),
);

/** Soft delete: the account stops working and leaves the list; its history stays. */
r.delete(
  '/:id',
  requirePermission('staff.delete'),
  validate({ params: id }),
  ah(async (req, res) => {
    const { u } = await target(req);
    if (String(u._id) === req.user.id) throw conflict('You cannot delete your own account');
    if (u.role === 'clinic_admin' && req.user.role !== 'clinic_admin') throw forbidden('Only a clinic admin can delete a clinic admin');
    if (u.deletedAt) return res.json({ ok: true });
    u.deletedAt = new Date();
    u.active = false;
    u.doctor = undefined;
    await u.save();
    await logActivity(req, { action: 'staff.delete', label: 'Deleted staff account', detail: `${u.name} · ${u.email}` });
    res.json({ ok: true });
  }),
);

r.post(
  '/:id/restore',
  requirePermission('staff.delete'),
  validate({ params: id }),
  ah(async (req, res) => {
    const { u, primary } = await target(req);
    if (!u.deletedAt) return res.json(toStaff(u.toObject(), primary?._id));
    u.deletedAt = undefined;
    u.active = true;
    u.passwordChangedAt = new Date();
    await u.save();
    await logActivity(req, { action: 'staff.restore', label: 'Restored staff account', detail: u.name });
    res.json(toStaff(u.toObject(), primary?._id));
  }),
);

/* ---------- photo (private: signed-in staff of this clinic only) ---------- */
r.get(
  '/:id/photo',
  requirePermission('staff.view'),
  validate({ params: id }),
  ah(async (req, res) => {
    const u = await req.db.User.findById(req.params.id).lean();
    const a = u?.photo && (await readAsset(u.photo));
    if (!a) throw notFound('No photo'); // the user was found through req.db, so the photo is this clinic's
    res.setHeader('Content-Type', a.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(a.bytes);
  }),
);
r.post(
  '/:id/photo',
  requirePermission('staff.edit'),
  validate({ params: id }),
  express.raw({ type: () => true, limit: '1mb' }),
  ah(async (req, res) => {
    const { u, primary, isPrimary } = await target(req, { allowPrimary: true });
    // The primary admin may change their own photo; nobody else may change theirs.
    if (isPrimary && String(u._id) !== req.user.id) throw forbidden(LOCKED, 'primary_admin');
    const check = checkImage(req.body instanceof Uint8Array ? req.body : null, 'staff');
    if (!check.ok) throw badRequest(check.error);
    const a = await saveAsset(req.db, { kind: 'staff', mime: check.mime, bytes: req.body, userId: req.user.id });
    const old = u.photo;
    u.photo = a._id;
    await u.save();
    await removeAsset(req.db, old);
    await logActivity(req, { action: 'staff.photo', label: 'Changed staff photo', detail: u.name });
    res.status(201).json(toStaff(u.toObject(), primary?._id));
  }),
);

export { STAFF_ROLES };
export default r;
