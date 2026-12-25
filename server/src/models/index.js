import mongoose from 'mongoose';
import { checkTrialLimit } from './trial-limits.js';

const { Schema, model } = mongoose;
const opts = { timestamps: true, versionKey: false };
/** Every tenant document belongs to exactly one clinic. Queries go through tenancy/scoped.js, which always filters by it. */
const clinicRef = () => ({ type: Schema.Types.ObjectId, ref: 'Clinic', required: true, index: true });

/* ---------- constants shared with services and the web app ---------- */
/** Roles live in auth/permissions.js: super_admin (exactly one, no clinic) and clinic roles (one clinic each). */
import { ROLES, CLINIC_ROLES } from '../auth/permissions.js';
export { ROLES, CLINIC_ROLES };
export const STATUSES = ['await', 'conf', 'arrived', 'consult', 'done', 'noshow', 'cancel', 'rej']; // arrived = checked in, consult = in consultation
export const SOURCES = ['Website', 'Phone', 'WhatsApp', 'Walk-in'];
export const PAY_STATUSES = ['due', 'pending', 'paid', 'waived', 'none'];
export const PAY_METHODS = ['Cash', 'Card', 'JazzCash / Easypaisa', 'Bank transfer', 'Panel / insurance'];
export const ACTIVE_STATUSES = ['await', 'conf', 'arrived', 'consult'];

/* ---------- Staff user ---------- */
const userSchema = new Schema(
  {
    clinic: { type: Schema.Types.ObjectId, ref: 'Clinic', index: true }, // empty only for the super admin
    doctor: { type: Schema.Types.ObjectId, ref: 'Doctor' }, // a doctor's login is linked to their profile
    name: { type: String, required: true, trim: true, maxlength: 80 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 120 }, // unique platform-wide
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ROLES, default: 'receptionist', index: true },
    phone: { type: String, trim: true, maxlength: 20 },
    photo: { type: Schema.Types.ObjectId, ref: 'Asset' }, // private (kind 'staff'), served to signed-in staff only
    // The clinic's Primary Clinic Admin: made by the Super Admin with the clinic, and only the
    // Super Admin can change, reset, disable or replace it (see services/primary-admin.js).
    isPrimaryAdmin: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
    deletedAt: Date, // soft delete: hidden from the staff list and cannot sign in; history kept
    lastSignInAt: Date,
    mustChangePassword: { type: Boolean, default: false },
    passwordChangedAt: Date, // sessions issued before this are refused (password change or reset)
  },
  opts,
);
// One Primary Clinic Admin per clinic, enforced by the database as well as the API.
userSchema.index({ clinic: 1 }, { unique: true, partialFilterExpression: { isPrimaryAdmin: true }, name: 'one_primary_admin_per_clinic' });
userSchema.pre('save', async function () {
  if (this.isNew) await checkTrialLimit('staff', this);
});
export const User = model('User', userSchema);

/* ---------- Doctor ---------- */
const hoursSchema = new Schema(
  { day: { type: Number, min: 0, max: 6, required: true }, start: { type: String, match: /^\d{2}:\d{2}$/ }, end: { type: String, match: /^\d{2}:\d{2}$/ } },
  { _id: false },
);
import { medLineSchema } from './medline.js';

const doctorSchema = new Schema(
  {
    clinic: clinicRef(),
    photo: { type: Schema.Types.ObjectId, ref: 'Asset' },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    title: { type: String, trim: true, maxlength: 80 },
    department: { type: String, trim: true, maxlength: 60 },
    qualifications: { type: String, trim: true, maxlength: 200 },
    registrationNo: { type: String, trim: true, maxlength: 40 },
    bio: { type: String, trim: true, maxlength: 2000 },
    onlineBooking: { type: Boolean, default: true },
    active: { type: Boolean, default: true },
    treatments: [{ type: Schema.Types.ObjectId, ref: 'Treatment' }], // empty = offers every treatment
    hours: { type: [hoursSchema], default: [] },
    slotMinutes: { type: Number, default: 20, min: 5, max: 120 },
    breaks: { type: [{ start: String, end: String }], default: [{ start: '13:00', end: '14:00' }] },
    // Days off: no bookings between these dates (inclusive), e.g. leave or conferences.
    leaves: { type: [{ from: String, to: String, reason: String }], default: [] },
    // Medicines this doctor starred for quick prescribing.
    favouriteMeds: { type: [medLineSchema], default: [] },
  },
  opts,
);
export const Doctor = model('Doctor', doctorSchema);

/* ---------- Treatment ---------- */
const treatmentSchema = new Schema(
  {
    clinic: clinicRef(),
    description: { type: String, trim: true, maxlength: 300 },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    department: { type: String, trim: true, maxlength: 60 },
    minutes: { type: Number, default: 20, min: 5, max: 480 },
    fee: { type: Number, default: 0, min: 0 },
    video: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
  },
  opts,
);
export const Treatment = model('Treatment', treatmentSchema);

/* ---------- Patient ---------- */
const patientSchema = new Schema(
  {
    clinic: clinicRef(),
    mrNumber: { type: String, trim: true, maxlength: 20 }, // MR-000123, per clinic
    name: { type: String, required: true, trim: true, maxlength: 80 },
    guardianName: { type: String, trim: true, maxlength: 80 },
    guardianRelation: { type: String, enum: ['Father', 'Husband', 'Mother', 'Guardian', ''], default: '' },
    cnic: { type: String, trim: true, maxlength: 13 }, // 13 digits, no dashes
    phone: { type: String, required: true, trim: true, maxlength: 20 },
    altPhone: { type: String, trim: true, maxlength: 20 },
    email: { type: String, trim: true, lowercase: true, maxlength: 120 },
    dob: Date,
    dobEstimated: { type: Boolean, default: false }, // registered with an age, not a date of birth
    gender: { type: String, enum: ['Female', 'Male', 'Other', 'Not stated'], default: 'Not stated' },
    address: { type: String, trim: true, maxlength: 300 },
    city: { type: String, trim: true, maxlength: 60 },
    bloodGroup: { type: String, enum: ['', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'], default: '' },
    emergencyContact: { name: { type: String, trim: true, maxlength: 80 }, phone: { type: String, trim: true, maxlength: 20 }, relation: { type: String, trim: true, maxlength: 40 } },
    photo: { type: Schema.Types.ObjectId, ref: 'Asset' },
    allergies: { type: [String], default: [] }, // shown as red alerts
    conditions: { type: [String], default: [] }, // chronic conditions, shown as alerts
    consentMessages: { type: Boolean, default: true },
    onlineAccount: { type: Boolean, default: false },
    firstContact: { type: String, enum: SOURCES, default: 'Phone' },
    notes: { type: String, trim: true, maxlength: 1000 }, // administrative only
    erasedAt: Date,
    deletedAt: Date, // soft delete: hidden from lists, record kept
  },
  opts,
);
patientSchema.index({ clinic: 1, mrNumber: 1 }, { unique: true, partialFilterExpression: { mrNumber: { $type: 'string' } } });
patientSchema.index({ clinic: 1, cnic: 1 });
patientSchema.index({ clinic: 1, name: 1 });
patientSchema.index({ clinic: 1, phone: 1 });
patientSchema.pre('save', async function () {
  if (this.isNew) await checkTrialLimit('patients', this);
});
export const Patient = model('Patient', patientSchema);

/* ---------- Appointment ---------- */
const appointmentSchema = new Schema(
  {
    clinic: clinicRef(),
    ref: { type: String, required: true }, // BK-1001, unique per clinic
    patient: { type: Schema.Types.ObjectId, ref: 'Patient', required: true, index: true },
    doctor: { type: Schema.Types.ObjectId, ref: 'Doctor', required: true },
    treatment: { type: Schema.Types.ObjectId, ref: 'Treatment', required: true },
    treatmentName: String, // snapshot for history and reports
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // clinic-local date
    time: { type: String, required: true, match: /^\d{2}:\d{2}$/ }, // clinic-local time
    status: { type: String, enum: STATUSES, default: 'await', index: true },
    source: { type: String, enum: SOURCES, default: 'Website' },
    video: { type: Boolean, default: false },
    patientNote: { type: String, maxlength: 1000 },
    rejectReason: String,
    moveRequest: { date: String, time: String, requestedAt: Date },
    fee: { type: Number, default: 0, min: 0 },
    payment: {
      status: { type: String, enum: PAY_STATUSES, default: 'due' },
      amount: Number,
      method: { type: String, enum: [...PAY_METHODS, null] },
      paidAt: Date,
      recordedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    },
    staffNotes: [{ text: String, by: String, at: { type: Date, default: Date.now } }],
    requestedAt: { type: Date, default: Date.now },
    // OPD
    walkIn: { type: Boolean, default: false },
    slotBooked: { type: Boolean, default: true }, // false for walk-ins: they don't take a booking slot
    token: Number, // queue number for the doctor that day, given at check-in
    checkedInAt: Date,
    startedAt: Date,
    completedAt: Date,
    reminderSentAt: Date,
  },
  opts,
);
appointmentSchema.index({ clinic: 1, ref: 1 }, { unique: true });
appointmentSchema.index({ clinic: 1, date: 1, doctor: 1, token: 1 });
appointmentSchema.index({ clinic: 1, date: 1, time: 1 });
appointmentSchema.index({ doctor: 1, date: 1 });
// One active booking per doctor per slot.
appointmentSchema.index(
  { doctor: 1, date: 1, time: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ACTIVE_STATUSES }, slotBooked: true } },
);
export const Appointment = model('Appointment', appointmentSchema);

/* ---------- Website message ---------- */
const messageSchema = new Schema(
  {
    clinic: clinicRef(),
    name: { type: String, required: true, maxlength: 80 },
    phone: { type: String, maxlength: 20 },
    email: { type: String, maxlength: 120 },
    subject: { type: String, maxlength: 120 },
    body: { type: String, required: true, maxlength: 4000 },
    unread: { type: Boolean, default: true },
    archived: { type: Boolean, default: false },
  },
  opts,
);
messageSchema.index({ clinic: 1, archived: 1, createdAt: -1 });
export const Message = model('Message', messageSchema);

/* ---------- Activity (audit log) ---------- */
const activitySchema = new Schema(
  {
    clinic: { type: Schema.Types.ObjectId, ref: 'Clinic', index: true }, // empty = platform (super admin) event
    at: { type: Date, default: Date.now, index: true },
    actorId: { type: Schema.Types.ObjectId, ref: 'User' },
    actorName: String,
    action: { type: String, required: true }, // e.g. appointment.approve
    label: String, // e.g. Approved
    category: { type: String, index: true }, // Appointments, Patients, …
    ref: String, // BK-1001
    detail: String,
    ip: String,
  },
  { versionKey: false },
);
activitySchema.index({ clinic: 1, at: -1 }); // audit log list, newest first
export const Activity = model('Activity', activitySchema);

/* ---------- Counter for human-readable refs ---------- */
// _id is "<clinicId>:BK" so each clinic numbers its own bookings.
const counterSchema = new Schema({ _id: String, seq: { type: Number, default: 0 } }, { versionKey: false });
export const Counter = model('Counter', counterSchema);


export { Clinic, ClinicSettings, Asset, CLINIC_STATUSES, MODULES } from './clinic.js';
export { Encounter, RxTemplate, PatientDoc } from './emr.js';
export * from './modules.js';
export { TrialSignup, TrialClaim, PlatformSetting, PaymentRequest } from './trial.js';
