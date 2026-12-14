/**
 * The Primary Clinic Admin: one locked account per clinic.
 *
 * The Super Admin makes it with the clinic. Inside the clinic nobody can edit, disable,
 * delete, reset or change the role of this account, and nobody can make another Clinic Admin;
 * the primary admin cannot downgrade or delete themselves either. Only the Super Admin can
 * change who it is, reset its password, or disable and re-enable it (routes/platform.js).
 *
 * Clinics made before this rule existed have no flag yet: the first time it is needed, their
 * oldest Clinic Admin becomes the primary admin.
 */
import { User } from '../models/index.js';

const live = { deletedAt: { $exists: false } };

/** The clinic's primary admin (a lean user), marking the oldest Clinic Admin when none is set. */
export async function primaryAdminOf(clinicId) {
  const found = await User.findOne({ clinic: clinicId, isPrimaryAdmin: true }).lean();
  if (found) return found;
  const oldest = await User.findOne({ clinic: clinicId, role: 'clinic_admin', ...live }).sort({ active: -1, createdAt: 1, _id: 1 }).lean();
  if (!oldest) return null;
  try {
    await User.updateOne({ _id: oldest._id }, { $set: { isPrimaryAdmin: true } });
  } catch (e) {
    if (e?.code !== 11000) throw e; // another request marked one first
    return User.findOne({ clinic: clinicId, isPrimaryAdmin: true }).lean();
  }
  return { ...oldest, isPrimaryAdmin: true };
}

/** Is this user the clinic's primary admin? */
export async function isPrimaryAdmin(clinicId, userId) {
  const p = await primaryAdminOf(clinicId);
  return Boolean(p && String(p._id) === String(userId));
}

/**
 * Makes `userId` the clinic's primary admin (Super Admin only). The old primary admin keeps
 * the Clinic Admin role unless `demoteTo` names another role, and loses the lock.
 */
export async function setPrimaryAdmin(clinicId, userId, { demoteTo } = {}) {
  const before = await primaryAdminOf(clinicId);
  if (before && String(before._id) === String(userId)) return { before, after: before };
  if (before) await User.updateOne({ _id: before._id }, { $set: { isPrimaryAdmin: false, ...(demoteTo ? { role: demoteTo, passwordChangedAt: new Date() } : {}) } });
  try {
    await User.updateOne({ _id: userId, clinic: clinicId }, { $set: { isPrimaryAdmin: true, role: 'clinic_admin', active: true }, $unset: { deletedAt: 1 } });
  } catch (e) {
    if (before) await User.updateOne({ _id: before._id }, { $set: { isPrimaryAdmin: true, role: 'clinic_admin' } });
    throw e;
  }
  return { before, after: await User.findById(userId).lean() };
}
