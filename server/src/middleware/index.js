import jwt from 'jsonwebtoken';
import { ZodError } from 'zod';
import mongoose from 'mongoose';
import { config } from '../config.js';
import { HttpError, ymd } from '../lib/http.js';
import { zonedNow } from '../lib/time.js';
import { findClinic } from '../tenancy/resolve.js';
import { scopedDb } from '../tenancy/scoped.js';
import { User, Activity, CLINIC_ROLES } from '../models/index.js';
import { SUPER_ADMIN, ROLE_LABELS, permissionsFor } from '../auth/permissions.js';
import { TENANT_MODELS } from '../tenancy/scoped.js';
import { effectiveStatus } from '../services/trial.js';

/* ---------- Sessions: one cookie per portal, so the two never mix ---------- */
export const PORTALS = {
  clinic: { cookie: 'hms_session', hours: () => config.sessionHours },
  platform: { cookie: 'hms_platform', hours: () => 8 },
};

/** The token carries the role and clinic id; both are checked against the database on every request. */
/**
 * "Remember me": the session lasts 14 days and survives closing the browser. Without it the
 * cookie ends with the browser session and the token after the portal's normal hours.
 */
export const REMEMBER_DAYS = 14;
export function issueSession(res, user, portal = 'clinic', { remember = false } = {}) {
  const p = PORTALS[portal];
  const hours = remember ? REMEMBER_DAYS * 24 : p.hours();
  const token = jwt.sign({ sub: String(user._id), role: user.role, clinic: user.clinic ? String(user.clinic) : null, portal, ...(remember ? { rem: 1 } : {}) }, config.JWT_SECRET, { expiresIn: `${hours}h` });
  res.cookie(p.cookie, token, { httpOnly: true, sameSite: 'lax', secure: config.isProd, ...(remember ? { maxAge: hours * 3600 * 1000 } : {}), path: '/' });
}

export function clearSession(res, portal = 'clinic') {
  res.clearCookie(PORTALS[portal].cookie, { path: '/' });
}

/** Verifies a portal's cookie and loads its user. Returns null when there is no valid session. */
async function sessionUser(req, portal) {
  const token = req.cookies?.[PORTALS[portal].cookie];
  if (!token) return null;
  let payload;
  try {
    payload = jwt.verify(token, config.JWT_SECRET);
  } catch {
    return { expired: true };
  }
  if (payload.portal !== portal) return null;
  const user = await User.findById(payload.sub).lean();
  if (!user || !user.active || user.deletedAt) return { removed: true };
  // Never trust the token alone: role and clinic must still match the account.
  if (user.role !== payload.role || String(user.clinic ?? '') !== String(payload.clinic ?? '')) return { changed: true };
  // A password change or reset ends sessions that started before it.
  if (user.passwordChangedAt && (payload.iat ?? 0) * 1000 < new Date(user.passwordChangedAt).getTime() - 1000) return { changed: true };
  return { user, remembered: Boolean(payload.rem) };
}

/** While a temporary password is in use, only these are allowed. */
const MUST_CHANGE_ALLOWED = new Set(['/api/auth/me', '/api/auth/password', '/api/auth/logout', '/api/super-admin/auth/me', '/api/super-admin/auth/password', '/api/super-admin/auth/logout']);

/** After a trial ends the account is read-only; these still work (sign-out, password, paying). */
const TRIAL_READONLY_ALLOWED = new Set(['/api/auth/logout', '/api/auth/password', '/api/trial/payment', '/api/trial/guide/dismiss']);

/**
 * Free-trial rules for a clinic request: blocked trials are refused; an ended trial can read but
 * not write; during a trial there is no data export and no bulk messaging.
 */
export function trialGuard(req, clinic) {
  if (!clinic.trial) return;
  const status = effectiveStatus(clinic.trial);
  req.trialStatus = status;
  if (status === 'blocked') throw new HttpError(403, 'This trial account has been blocked. Please contact support.', { code: 'trial_blocked' });
  if (status === 'converted') return;
  const p = req.originalUrl.split('?')[0];
  if (/\.csv$/i.test(p) || /\/export(\/|$)/i.test(p)) throw new HttpError(403, 'Data export isn’t available during the free trial. Upgrade to export your data.', { code: 'trial_limit' });
  if (req.method === 'POST' && p === '/api/notifications/reminders') throw new HttpError(403, 'Bulk WhatsApp and SMS messages aren’t available during the free trial.', { code: 'trial_limit' });
  if (status === 'expired' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !TRIAL_READONLY_ALLOWED.has(p)) throw new HttpError(403, 'Your free trial has ended. Upgrade to add or change anything.', { code: 'trial_readonly' });
}

/** Clinic-specific request context: scoped database, settings and clinic-local time. */
export async function attachClinic(req, clinicId) {
  const found = await findClinic({ id: String(clinicId) });
  if (!found) throw new HttpError(401, 'This clinic no longer exists');
  req.clinic = found.clinic;
  req.clinicId = String(found.clinic._id);
  req.settings = found.settings;
  req.db = scopedDb(req.clinicId);
  req.now = zonedNow(found.settings.regional.timezone);
  req.today = ymd(req.now);
  return found;
}

/**
 * Clinic dashboard: a clinic account (never the super admin), limited to its own clinic.
 * Sets req.user (with permissions), req.clinic, req.db.
 */
export async function requireClinicAuth(req, _res, next) {
  try {
    const s = await sessionUser(req, 'clinic');
    if (!s) throw new HttpError(401, 'Please sign in', { code: 'signin' });
    if (s.expired) throw new HttpError(401, 'Your session has ended. Please sign in again.', { code: 'signin' });
    if (s.removed || s.changed) throw new HttpError(401, 'Your access has changed. Please sign in again.', { code: 'signin' });
    const { user } = s;
    req.remembered = s.remembered;
    if (!CLINIC_ROLES.includes(user.role) || !user.clinic) throw new HttpError(403, 'Clinic pages are for clinic accounts only.', { code: 'wrong_portal' });
    const { clinic } = await attachClinic(req, user.clinic);
    if (clinic.status === 'deleted') throw new HttpError(401, 'This clinic is closed.', { code: 'signin' });
    if (clinic.status !== 'active') throw new HttpError(403, 'This clinic is suspended. Please contact support.', { code: 'suspended' });
    if (req.site && String(req.site.clinic._id) !== req.clinicId) throw new HttpError(403, 'This account belongs to another clinic.', { code: 'other_clinic' });
    trialGuard(req, clinic);
    // A temporary password must be changed before anything else.
    if (user.mustChangePassword && !MUST_CHANGE_ALLOWED.has(req.originalUrl.split('?')[0])) throw new HttpError(403, 'Change your temporary password first.', { code: 'password_change' });
    req.user = {
      id: String(user._id),
      name: user.name,
      email: user.email,
      role: user.role,
      roleLabel: ROLE_LABELS[user.role],
      permissions: permissionsFor(user.role, req.settings),
      mustChangePassword: user.mustChangePassword,
      doctorId: user.role === 'doctor' && user.doctor ? String(user.doctor) : null, // the doctor profile this login belongs to
      clinic: { id: req.clinicId, name: clinic.name, slug: clinic.slug },
    };
    next();
  } catch (e) {
    next(e);
  }
}

/**
 * Super Admin panel: only the super_admin account, with its own cookie. A signed-in clinic
 * account that tries a Super Admin URL gets 403 (and the web app sends it back to its dashboard).
 */
export async function requireSuperAdminAuth(req, _res, next) {
  try {
    const s = await sessionUser(req, 'platform');
    if (s?.user?.role === SUPER_ADMIN) {
      req.remembered = s.remembered;
      if (s.user.mustChangePassword && !MUST_CHANGE_ALLOWED.has(req.originalUrl.split('?')[0])) return next(new HttpError(403, 'Change your temporary password first.', { code: 'password_change' }));
      req.user = { id: String(s.user._id), name: s.user.name, email: s.user.email, role: SUPER_ADMIN, roleLabel: ROLE_LABELS.super_admin, mustChangePassword: s.user.mustChangePassword };
      return next();
    }
    const clinicSession = await sessionUser(req, 'clinic');
    if (clinicSession?.user) {
      await logActivityQuiet(req, clinicSession.user, 'auth.blocked', 'Blocked: tried a Super Admin page', req.originalUrl);
      throw new HttpError(403, 'That page is for the platform owner only.', { code: 'wrong_portal' });
    }
    throw new HttpError(401, 'Please sign in', { code: 'signin' });
  } catch (e) {
    next(e);
  }
}

/** Blocks an action the signed-in role isn't allowed (see auth/permissions.js). */
export const requirePermission = (permission) => (req, _res, next) =>
  req.user?.permissions?.includes(permission) ? next() : next(new HttpError(403, 'Your role doesn’t allow this. Ask your clinic admin.', { code: 'permission' }));

/** Blocks a feature the clinic has switched off (Settings → Modules). */
export const requireModule = (name) => (req, _res, next) =>
  req.settings?.modules?.[name] === false ? next(new HttpError(403, `The ${name} module is turned off for this clinic. An admin can turn it on in Settings → Modules.`, { code: 'module' })) : next();

/**
 * Route-param guard: an id that belongs to another clinic gets 403 (and is logged),
 * an id that doesn't exist gets 404 from the route itself.
 */
export async function guardClinicId(req, _res, next, value) {
  try {
    if (!req.clinicId || !/^[a-f\d]{24}$/i.test(String(value))) return next();
    const owners = await Promise.all(Object.values(TENANT_MODELS).map((M) => M.findOne({ _id: value }).select('clinic').lean()));
    const hit = owners.find(Boolean);
    if (hit && String(hit.clinic) !== req.clinicId) {
      await logActivityQuiet(req, { _id: req.user.id, name: req.user.name, clinic: req.clinicId }, 'auth.blocked', 'Blocked: another clinic’s record', req.originalUrl);
      throw new HttpError(403, 'That record belongs to another clinic.', { code: 'other_clinic' });
    }
    next();
  } catch (e) {
    next(e);
  }
}

async function logActivityQuiet(req, user, action, label, detail) {
  try {
    await Activity.create({ clinic: user.clinic || undefined, actorId: user._id, actorName: user.name, action, label, category: 'Security', detail: String(detail).slice(0, 200), ip: req.ip });
  } catch {
    /* never block on logging */
  }
}

/**
 * CSRF defence for cookie sessions: state-changing requests must carry a custom header.
 * Browsers cannot send it cross-site without a CORS preflight, which our CORS policy refuses.
 */
export function requireClientHeader(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-HMS-Client') !== 'web') return next(new HttpError(403, 'Missing client header'));
  next();
}

/* ---------- Validation ---------- */
/** validate({ body, query, params }) with zod schemas; parsed values replace the originals. */
export const validate = (schemas) => (req, _res, next) => {
  try {
    for (const key of ['params', 'query', 'body']) {
      if (schemas[key]) req[key === 'query' ? 'q' : key] = schemas[key].parse(req[key] ?? {});
    }
    next();
  } catch (e) {
    next(e);
  }
};

/* ---------- Errors ---------- */
export function notFoundHandler(_req, _res, next) {
  next(new HttpError(404, 'Route not found'));
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, _next) {
  if (err instanceof ZodError) {
    const fields = {};
    for (const i of err.issues) fields[i.path.join('.') || 'form'] ??= i.message;
    return res.status(400).json({ error: 'Please check the highlighted fields', fields });
  }
  if (err instanceof HttpError) {
    const { code, ...details } = err.details || {};
    return res.status(err.status).json({ error: err.message, ...(code ? { code } : {}), ...(Object.keys(details).length ? { details, fields: details.field ? { [details.field]: err.message } : undefined } : {}) });
  }
  if (err instanceof mongoose.Error.CastError) return res.status(400).json({ error: 'Invalid id' });
  if (err?.code === 11000) {
    const keys = Object.keys(err.keyPattern || {});
    const msg = keys.includes('time') ? 'That time was just taken. Choose another time.' : keys.includes('email') ? 'Someone already uses this email' : 'This already exists.';
    return res.status(409).json({ error: msg });
  }
  console.error(`[${req.method} ${req.originalUrl}]`, err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
}
