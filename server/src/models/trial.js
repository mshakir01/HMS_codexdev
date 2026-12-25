import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const opts = { timestamps: true, versionKey: false };

/**
 * A trial sign-up waiting for its one-time code. Nothing is created for the clinic until the
 * code is right. Codes are stored hashed; the record removes itself after 30 minutes.
 */
const signupSchema = new Schema(
  {
    clinicName: { type: String, required: true, trim: true, maxlength: 80 },
    ownerName: { type: String, required: true, trim: true, maxlength: 80 },
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 120 },
    phone: { type: String, required: true, trim: true, maxlength: 20 },
    city: { type: String, trim: true, maxlength: 60 },
    clinicType: { type: String, enum: ['Clinic', 'Hospital', 'Lab', 'Pharmacy'], required: true },
    passwordHash: { type: String, required: true },
    codeHash: { type: String, required: true },
    attempts: { type: Number, default: 0 },
    sends: { type: Number, default: 1 },
    lastSentAt: Date,
    sentTo: [String], // 'email', 'whatsapp'
    ip: String,
    keys: { email: String, phone: String, name: String },
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
  },
  opts,
);
export const TrialSignup = model('TrialSignup', signupSchema);

/**
 * One trial per email, phone and clinic name, for good: a claim outlives the clinic, so a
 * deleted trial can't be started again with the same details.
 */
const claimSchema = new Schema(
  {
    kind: { type: String, enum: ['email', 'phone', 'name'], required: true },
    key: { type: String, required: true },
    clinic: { type: Schema.Types.ObjectId, ref: 'Clinic' },
  },
  opts,
);
claimSchema.index({ kind: 1, key: 1 }, { unique: true });
export const TrialClaim = model('TrialClaim', claimSchema);

/** Platform-wide settings kept in the database (one document per key), e.g. key 'trial'. */
const platformSettingSchema = new Schema({ _id: String, value: { type: Schema.Types.Mixed, default: {} } }, { timestamps: true, versionKey: false });
export const PlatformSetting = model('PlatformSetting', platformSettingSchema);

/** A clinic's "I have paid" request with the transaction id; the Super Admin approves or rejects it. */
const paymentSchema = new Schema(
  {
    clinic: { type: Schema.Types.ObjectId, ref: 'Clinic', required: true, index: true },
    plan: { type: String, required: true, trim: true, maxlength: 60 },
    amount: { type: Number, min: 0 },
    method: { type: String, required: true, trim: true, maxlength: 40 },
    reference: { type: String, required: true, trim: true, maxlength: 80 },
    payerName: { type: String, trim: true, maxlength: 80 },
    note: { type: String, trim: true, maxlength: 300 },
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending', index: true },
    decidedAt: Date,
    decisionNote: { type: String, trim: true, maxlength: 300 },
    submittedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  opts,
);
export const PaymentRequest = model('PaymentRequest', paymentSchema);
