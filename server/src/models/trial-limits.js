import mongoose from 'mongoose';
import { HttpError } from '../lib/http.js';

/**
 * Trial limits, checked when a patient or staff account is created by any route (dashboard,
 * walk-in, online booking). Sample data is loaded in bulk and doesn't count.
 *   kind 'patients': patient records, sample patients excluded
 *   kind 'staff':    staff logins besides the owner (the primary clinic admin)
 */
export async function checkTrialLimit(kind, doc) {
  if (!doc.clinic) return;
  const clinic = await mongoose.model('Clinic').findById(doc.clinic).select('trial').lean();
  const t = clinic?.trial;
  if (!t || t.status === 'converted') return;
  const limit = t.limits?.[kind];
  if (!limit) return;
  const M = doc.constructor;
  if (kind === 'patients') {
    const sample = t.sample?.Patient?.length ?? 0;
    const n = await M.countDocuments({ clinic: doc.clinic });
    if (n - sample >= limit) throw new HttpError(403, `The free trial allows up to ${limit} patient records. Upgrade to add more.`, { code: 'trial_limit' });
  } else {
    if (doc.isPrimaryAdmin) return;
    const n = await M.countDocuments({ clinic: doc.clinic, isPrimaryAdmin: { $ne: true }, deletedAt: { $exists: false } });
    if (n >= limit) throw new HttpError(403, `The free trial allows up to ${limit} staff accounts besides the owner. Upgrade to add more.`, { code: 'trial_limit' });
  }
}
