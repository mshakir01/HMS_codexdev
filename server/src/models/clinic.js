import mongoose from 'mongoose';
import { DEFAULT_SETTINGS } from './settings-defaults.js';

const { Schema, model } = mongoose;
const opts = { timestamps: true, versionKey: false };
const D = DEFAULT_SETTINGS;

export const CLINIC_STATUSES = ['active', 'suspended', 'deleted'];
export const MODULES = Object.keys(D.modules);

/* ---------- Clinic: identity, address on the platform, status ---------- */
const clinicSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 40 }, // subdomain
    customDomain: { type: String, lowercase: true, trim: true, maxlength: 120 }, // e.g. www.clinic.pk
    status: { type: String, enum: CLINIC_STATUSES, default: 'active', index: true },
    suspendReason: { type: String, trim: true, maxlength: 200 },
    suspendedAt: Date,
    deletedAt: Date, // closed by the platform owner; records are kept
    previousSlug: String,
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  opts,
);
// Unique only when set (several clinics have no custom domain).
clinicSchema.index({ customDomain: 1 }, { unique: true, partialFilterExpression: { customDomain: { $type: 'string' } } });
export const Clinic = model('Clinic', clinicSchema);

/* ---------- Clinic settings: everything a clinic can brand or configure (1 per clinic) ---------- */
const str = (max, def = '') => ({ type: String, trim: true, maxlength: max, default: def });
const asset = () => ({ type: Schema.Types.ObjectId, ref: 'Asset' });
const settingsSchema = new Schema(
  {
    clinic: { type: Schema.Types.ObjectId, ref: 'Clinic', required: true, unique: true },
    profile: {
      tagline: str(120, D.profile.tagline),
      description: str(1000, D.profile.description),
      ownerName: str(80),
      ownerQualifications: str(200),
    },
    branding: {
      logo: asset(),
      favicon: asset(),
      primary: str(7, D.branding.primary),
      secondary: str(7, D.branding.secondary),
      accent: str(7, D.branding.accent),
      mode: { type: String, enum: ['light', 'dark', 'system'], default: D.branding.mode },
    },
    contact: {
      whatsapp: str(20),
      phones: { type: [String], default: [] },
      email: str(120),
      address: str(300),
      mapUrl: str(500),
      social: { facebook: str(200), instagram: str(200), tiktok: str(200), youtube: str(200) },
    },
    operations: {
      hours: { type: [{ day: Number, start: String, end: String }], default: () => structuredClone(D.operations.hours) },
      holidays: { type: [{ date: String, label: String }], default: [] },
      slotMinutes: { type: Number, default: D.operations.slotMinutes, min: 5, max: 120 },
      bookingEnabled: { type: Boolean, default: D.operations.bookingEnabled },
    },
    regional: {
      currency: str(3, D.regional.currency),
      timezone: str(60, D.regional.timezone),
      language: str(5, D.regional.language),
    },
    documents: {
      header: str(300),
      footer: str(300, D.documents.footer),
      showLogo: { type: Boolean, default: D.documents.showLogo },
      signature: asset(),
      signatoryName: str(80),
    },
    website: {
      seoTitle: str(70),
      seoDescription: str(160),
      bannerImage: asset(),
      bannerHeading: str(100),
      bannerText: str(300),
      showPrices: { type: Boolean, default: D.website.showPrices },
    },
    // Switched on/off per clinic by the Super Admin.
    modules: Object.fromEntries(Object.entries(D.modules).map(([k, v]) => [k, { type: Boolean, default: v }])),
    // The clinic's own permission lists per role, e.g. { doctor: ['patients.view', …] }. Empty = defaults.
    rolePermissions: { type: Schema.Types.Mixed, default: () => ({}) },
  },
  opts,
);
export const ClinicSettings = model('ClinicSettings', settingsSchema);

/* ---------- Uploaded images (logo, favicon, banner, doctor photos, signature) ---------- */
const assetSchema = new Schema(
  {
    clinic: { type: Schema.Types.ObjectId, ref: 'Clinic', required: true, index: true },
    kind: { type: String, enum: ['logo', 'favicon', 'banner', 'doctor', 'signature', 'patient', 'document', 'radiology', 'staff'], required: true },
    mime: { type: String, required: true },
    size: { type: Number, required: true },
    data: { type: String, required: true, select: false }, // base64; swap services/storage.js for S3 at scale
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  opts,
);
export const Asset = model('Asset', assetSchema);
