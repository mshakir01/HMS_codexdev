/**
 * Models for Phases 3–8: laboratory, radiology, billing, pharmacy and inventory, IPD,
 * notifications and patient portal, OT and emergency, accounts and HR.
 * Every document belongs to one clinic (`clinic`) and is reached through req.db (tenancy/scoped.js).
 * Money is stored in the clinic's currency as plain numbers (PKR has no subunits in practice).
 */
import mongoose from 'mongoose';
import { medLineSchema } from './medline.js';

const { Schema, model } = mongoose;
const opts = { timestamps: true, versionKey: false };
const clinicRef = () => ({ type: Schema.Types.ObjectId, ref: 'Clinic', required: true, index: true });
const id = (ref, required = false) => ({ type: Schema.Types.ObjectId, ref, ...(required ? { required: true } : {}) });
const str = (max = 200, extra = {}) => ({ type: String, trim: true, maxlength: max, ...extra });
const money = (extra = {}) => ({ type: Number, min: 0, default: 0, ...extra });
const ymd = () => ({ type: String, match: /^\d{4}-\d{2}-\d{2}$/ });
const sub = (fields) => new Schema(fields, { _id: true, timestamps: false });

/* ======================= Phase 3: Laboratory ======================= */
const paramSchema = new Schema(
  {
    name: str(80, { required: true }),
    unit: str(30),
    kind: { type: String, enum: ['number', 'text', 'choice'], default: 'number' },
    choices: { type: [String], default: [] }, // e.g. Positive / Negative
    normalChoice: str(40), // the choice that is normal; others flag A (abnormal)
    refLow: Number,
    refHigh: Number,
    refText: str(80), // printed range, e.g. "13.0–17.0" or "Negative"
  },
  { _id: false },
);
export const LAB_SAMPLES = ['Blood', 'Serum', 'Plasma', 'Urine', 'Stool', 'Swab', 'Sputum', 'Other'];
const labTestSchema = new Schema(
  {
    clinic: clinicRef(),
    code: str(20, { required: true, uppercase: true }),
    name: str(120, { required: true }),
    category: str(60, { default: 'General' }),
    sampleType: { type: String, enum: LAB_SAMPLES, default: 'Blood' },
    price: money(),
    turnaroundHours: { type: Number, min: 0, max: 720, default: 24 },
    parameters: { type: [paramSchema], default: [] },
    active: { type: Boolean, default: true },
  },
  opts,
);
labTestSchema.index({ clinic: 1, code: 1 }, { unique: true });
export const LabTest = model('LabTest', labTestSchema);

const resultSchema = new Schema({ name: String, unit: String, value: str(120), flag: { type: String, enum: ['', 'L', 'H', 'A'], default: '' }, refText: String }, { _id: false });
const labItemSchema = sub({
  test: id('LabTest'),
  code: String,
  name: String,
  category: String,
  sampleType: String,
  price: money(),
  parameters: { type: [paramSchema], default: [] }, // snapshot at order time, so later catalog edits don't change old reports
  results: { type: [resultSchema], default: [] },
  comment: str(500),
  status: { type: String, enum: ['ordered', 'resulted', 'verified', 'cancelled'], default: 'ordered' },
  resultedAt: Date,
  resultedBy: String,
  verifiedAt: Date,
  verifiedBy: String,
});
export const LAB_STATUSES = ['ordered', 'collected', 'in_progress', 'resulted', 'verified', 'cancelled'];
const labOrderSchema = new Schema(
  {
    clinic: clinicRef(),
    ref: { type: String, required: true }, // LAB-1001
    patient: id('Patient', true),
    doctor: id('Doctor'),
    encounter: id('Encounter'),
    appointment: id('Appointment'),
    admission: id('Admission'),
    orderedBy: str(80),
    priority: { type: String, enum: ['routine', 'urgent'], default: 'routine' },
    clinicalNotes: str(500),
    items: { type: [labItemSchema], default: [] },
    status: { type: String, enum: LAB_STATUSES, default: 'ordered', index: true },
    sampleId: String,
    collectedAt: Date,
    collectedBy: String,
    verifiedAt: Date,
    verifyToken: { type: String, select: false }, // random; printed as a QR so anyone holding the report can check it
    invoice: id('Invoice'),
    date: { ...ymd(), required: true },
  },
  opts,
);
labOrderSchema.index({ clinic: 1, ref: 1 }, { unique: true });
labOrderSchema.index({ clinic: 1, patient: 1, createdAt: -1 });
export const LabOrder = model('LabOrder', labOrderSchema);

/* ======================= Phase 8: Radiology ======================= */
export const MODALITIES = ['X-ray', 'Ultrasound', 'CT', 'MRI', 'ECG', 'Echo', 'Mammography', 'Other'];
const radExamSchema = new Schema({ clinic: clinicRef(), name: str(120, { required: true }), modality: { type: String, enum: MODALITIES, default: 'X-ray' }, price: money(), active: { type: Boolean, default: true } }, opts);
export const RadiologyExam = model('RadiologyExam', radExamSchema);
const radOrderSchema = new Schema(
  {
    clinic: clinicRef(),
    ref: { type: String, required: true }, // RAD-1001
    patient: id('Patient', true),
    doctor: id('Doctor'),
    encounter: id('Encounter'),
    admission: id('Admission'),
    exam: id('RadiologyExam'),
    name: String,
    modality: String,
    price: money(),
    priority: { type: String, enum: ['routine', 'urgent'], default: 'routine' },
    clinicalNotes: str(500),
    status: { type: String, enum: ['ordered', 'scheduled', 'done', 'reported', 'cancelled'], default: 'ordered', index: true },
    scheduledFor: String, // "YYYY-MM-DD HH:mm"
    performedAt: Date,
    findings: str(4000),
    impression: str(1000),
    images: { type: [{ type: Schema.Types.ObjectId, ref: 'Asset' }], default: [] },
    reportedBy: String,
    reportedAt: Date,
    verifyToken: { type: String, select: false },
    invoice: id('Invoice'),
    orderedBy: str(80),
    date: { ...ymd(), required: true },
  },
  opts,
);
radOrderSchema.index({ clinic: 1, ref: 1 }, { unique: true });
export const RadiologyOrder = model('RadiologyOrder', radOrderSchema);

/* ======================= Phase 4: Billing ======================= */
export const BILL_KINDS = ['consultation', 'lab', 'radiology', 'pharmacy', 'room', 'procedure', 'ot', 'emergency', 'other'];
export const PAY_METHODS_ALL = ['Cash', 'Card', 'JazzCash / Easypaisa', 'JazzCash', 'Easypaisa', 'Bank transfer', 'Panel / insurance', 'Advance deposit'];
/** How a pharmacy counter sale can be paid. */
export const POS_METHODS = ['Cash', 'Card', 'JazzCash', 'Easypaisa'];
const panelSchema = new Schema({ clinic: clinicRef(), name: str(100, { required: true }), kind: { type: String, enum: ['Insurance', 'Company', 'Welfare', 'Other'], default: 'Company' }, discountPercent: { type: Number, min: 0, max: 100, default: 0 }, contact: str(200), active: { type: Boolean, default: true } }, opts);
export const Panel = model('Panel', panelSchema);

const invItemSchema = sub({
  kind: { type: String, enum: BILL_KINDS, default: 'other' },
  refId: Schema.Types.ObjectId, // the appointment, lab order, sale or admission the line came from
  description: str(200, { required: true }),
  qty: { type: Number, min: 0.01, default: 1 },
  unitPrice: money(),
  amount: money(),
});
const paySchema = sub({
  kind: { type: String, enum: ['payment', 'refund'], default: 'payment' },
  amount: { type: Number, min: 0, required: true },
  method: { type: String, enum: PAY_METHODS_ALL, required: true },
  note: str(200),
  at: { type: Date, default: Date.now },
  byName: String,
  by: id('User'),
  session: id('CashSession'),
});
export const INVOICE_STATUSES = ['unpaid', 'partial', 'paid', 'refunded', 'void'];
const invoiceSchema = new Schema(
  {
    clinic: clinicRef(),
    ref: { type: String, required: true }, // INV-1001
    patient: id('Patient', true),
    panel: id('Panel'),
    panelName: String,
    date: { ...ymd(), required: true }, // clinic-local
    items: { type: [invItemSchema], default: [] },
    subtotal: money(),
    discount: { amount: money(), percent: { type: Number, min: 0, max: 100, default: 0 }, reason: str(200), byName: String },
    total: money(),
    paid: money(),
    refunded: money(),
    balance: { type: Number, default: 0 },
    status: { type: String, enum: INVOICE_STATUSES, default: 'unpaid', index: true },
    payments: { type: [paySchema], default: [] },
    voidReason: str(200),
    admission: id('Admission'),
    createdByName: String,
    notes: str(500),
  },
  opts,
);
invoiceSchema.index({ clinic: 1, ref: 1 }, { unique: true });
invoiceSchema.index({ clinic: 1, date: -1 });
invoiceSchema.index({ clinic: 1, patient: 1 });
export const Invoice = model('Invoice', invoiceSchema);

const depositSchema = new Schema(
  {
    clinic: clinicRef(),
    ref: { type: String, required: true }, // DEP-1001
    patient: id('Patient', true),
    admission: id('Admission'),
    amount: { type: Number, min: 1, required: true },
    remaining: { type: Number, min: 0, required: true },
    method: { type: String, enum: PAY_METHODS_ALL.filter((m) => m !== 'Advance deposit'), required: true },
    note: str(200),
    byName: String,
    session: id('CashSession'),
    refunded: { type: Boolean, default: false },
  },
  opts,
);
export const Deposit = model('Deposit', depositSchema);

const cashSessionSchema = new Schema(
  {
    clinic: clinicRef(),
    user: id('User', true),
    userName: String,
    openedAt: { type: Date, default: Date.now },
    openingFloat: money(),
    status: { type: String, enum: ['open', 'closed'], default: 'open' },
    closedAt: Date,
    expected: { type: Schema.Types.Mixed, default: {} }, // { Cash: 12000, Card: 5000, … }
    countedCash: Number,
    difference: Number,
    note: str(300),
  },
  opts,
);
export const CashSession = model('CashSession', cashSessionSchema);

/* ======================= Phase 5: Pharmacy & inventory ======================= */
export const ITEM_FORMS = ['Tablet', 'Capsule', 'Syrup', 'Suspension', 'Injection', 'Drops', 'Inhaler', 'Cream', 'Ointment', 'Sachet', 'Infusion', 'Supply', 'Other'];
const itemSchema = new Schema(
  {
    clinic: clinicRef(),
    store: { type: String, enum: ['pharmacy', 'general'], default: 'pharmacy' }, // general = consumables, lab and ward supplies
    name: str(120, { required: true }), // brand name
    generic: str(120),
    manufacturer: str(120), // company
    strength: str(40),
    form: { type: String, enum: ITEM_FORMS, default: 'Tablet' }, // tablet, syrup, injection…
    category: str(60), // e.g. Antibiotic, Analgesic
    unit: str(20, { default: 'unit' }), // what one quantity means: tablet, bottle, box…
    packSize: { type: Number, min: 1, default: 1 }, // units in one pack, e.g. 10 tablets a strip
    purchasePrice: money(), // usual cost per unit; each batch keeps its own cost too
    salePrice: money(), // per unit
    discountLimit: { type: Number, min: 0, max: 100, default: 0 }, // highest discount a pharmacist may give, in %
    reorderLevel: { type: Number, min: 0, default: 10 }, // minimum stock: below this it's "low"
    barcode: str(40),
    rack: str(40), // shelf / rack location
    active: { type: Boolean, default: true },
  },
  opts,
);
itemSchema.index({ clinic: 1, store: 1, name: 1 });
itemSchema.index({ clinic: 1, store: 1, generic: 1 });
itemSchema.index({ clinic: 1, barcode: 1 });
export const Item = model('Item', itemSchema);

const batchSchema = new Schema(
  {
    clinic: clinicRef(),
    item: id('Item', true),
    batchNo: str(40, { required: true }),
    expiry: { ...ymd(), required: true },
    qty: { type: Number, min: 0, required: true }, // on hand
    received: { type: Number, min: 0, default: 0 },
    costPrice: money(),
    supplier: id('Supplier'),
    receipt: id('StockReceipt'),
  },
  opts,
);
batchSchema.index({ clinic: 1, item: 1, expiry: 1 });
export const Batch = model('Batch', batchSchema);

const supplierSchema = new Schema({ clinic: clinicRef(), name: str(120, { required: true }), phone: str(20), email: str(120), contact: str(80), address: str(200), ntn: str(40), openingBalance: money(), active: { type: Boolean, default: true } }, opts);
export const Supplier = model('Supplier', supplierSchema);

const receiptSchema = new Schema(
  {
    clinic: clinicRef(),
    ref: { type: String, required: true }, // GRN-1001
    supplier: id('Supplier'),
    supplierName: String,
    supplierInvoice: str(40),
    purchaseOrder: id('PurchaseOrder'),
    lines: { type: [sub({ item: id('Item'), name: String, batchNo: String, expiry: String, qty: Number, costPrice: Number })], default: [] },
    total: money(),
    paid: money(), // paid on receipt; the rest is owed to the supplier
    byName: String,
    date: { ...ymd(), required: true },
  },
  opts,
);
export const StockReceipt = model('StockReceipt', receiptSchema);

const moveSchema = new Schema(
  {
    clinic: clinicRef(),
    item: id('Item', true),
    batch: id('Batch'),
    qty: { type: Number, required: true }, // + in, − out
    kind: { type: String, enum: ['receive', 'sale', 'dispense', 'return', 'adjust', 'issue', 'expired', 'damaged', 'lost', 'purchase_return'], required: true },
    ref: String,
    note: str(200),
    byName: String,
  },
  opts,
);
moveSchema.index({ clinic: 1, item: 1, createdAt: -1 });
export const StockMove = model('StockMove', moveSchema);

const saleSchema = new Schema(
  {
    clinic: clinicRef(),
    ref: { type: String, required: true }, // PH-1001
    patient: id('Patient'),
    customerName: str(80),
    encounter: id('Encounter'), // when dispensing a prescription
    admission: id('Admission'),
    customerPhone: str(20), // walk-in's number, for a WhatsApp receipt
    items: { type: [sub({ item: id('Item'), name: String, batch: id('Batch'), batchNo: String, expiry: String, qty: Number, unitPrice: Number, costPrice: Number, amount: Number, returned: { type: Number, default: 0 } })], default: [] },
    subtotal: money(),
    discount: money(),
    total: money(),
    refunded: money(),
    method: str(30), // how it was paid at the counter
    tendered: money(), // cash handed over
    invoice: id('Invoice'),
    status: { type: String, enum: ['completed', 'returned', 'partly_returned'], default: 'completed' },
    byId: id('User'),
    byName: String,
    date: { ...ymd(), required: true },
  },
  opts,
);
saleSchema.index({ clinic: 1, ref: 1 }, { unique: true });
saleSchema.index({ clinic: 1, date: 1 });
export const Sale = model('Sale', saleSchema);

/** Purchase order to a supplier: ordered → (partly) received → closed. */
const poSchema = new Schema(
  {
    clinic: clinicRef(),
    store: { type: String, enum: ['pharmacy', 'general'], default: 'pharmacy' },
    ref: { type: String, required: true }, // PO-1001
    supplier: id('Supplier', true),
    supplierName: String,
    lines: { type: [sub({ item: id('Item'), name: String, qty: Number, costPrice: Number, received: { type: Number, default: 0 } })], default: [] },
    total: money(),
    status: { type: String, enum: ['ordered', 'partly_received', 'received', 'cancelled'], default: 'ordered' },
    expected: ymd(),
    note: str(300),
    byName: String,
    date: { ...ymd(), required: true },
  },
  opts,
);
export const PurchaseOrder = model('PurchaseOrder', poSchema);

/**
 * Supplier account: purchase invoices raise what is owed, payments and purchase returns lower it.
 * Balance = opening balance + invoices − payments − returns.
 */
const supplierTxnSchema = new Schema(
  {
    clinic: clinicRef(),
    supplier: id('Supplier', true),
    kind: { type: String, enum: ['invoice', 'payment', 'return'], required: true },
    amount: money({ required: true }),
    ref: String, // GRN-…, PR-…, SP-…
    method: str(30),
    note: str(200),
    byName: String,
    date: { ...ymd(), required: true },
  },
  opts,
);
supplierTxnSchema.index({ clinic: 1, supplier: 1, createdAt: -1 });
export const SupplierTxn = model('SupplierTxn', supplierTxnSchema);

/** Purchase return: stock sent back to the supplier from given batches. */
const purchaseReturnSchema = new Schema(
  {
    clinic: clinicRef(),
    ref: { type: String, required: true }, // PR-1001
    supplier: id('Supplier', true),
    supplierName: String,
    lines: { type: [sub({ item: id('Item'), name: String, batch: id('Batch'), batchNo: String, expiry: String, qty: Number, costPrice: Number })], default: [] },
    total: money(),
    reason: str(200),
    byName: String,
    date: { ...ymd(), required: true },
  },
  opts,
);
export const PurchaseReturn = model('PurchaseReturn', purchaseReturnSchema);

/** A counter bill put on hold, to finish later. Deleted when resumed or completed. */
const heldSchema = new Schema(
  {
    clinic: clinicRef(),
    label: str(80),
    patient: id('Patient'),
    customerName: str(80),
    customerPhone: str(20),
    encounter: id('Encounter'),
    items: { type: [sub({ item: id('Item'), qty: Number, unitPrice: Number })], default: [] },
    discount: money(),
    byName: String,
  },
  opts,
);
export const HeldBill = model('HeldBill', heldSchema);

/* ======================= Phase 6: IPD ======================= */
const wardSchema = new Schema({ clinic: clinicRef(), name: str(60, { required: true }), kind: { type: String, enum: ['General', 'Semi-private', 'Private', 'ICU', 'Nursery', 'Emergency'], default: 'General' }, dailyRate: money(), active: { type: Boolean, default: true } }, opts);
export const Ward = model('Ward', wardSchema);
const bedSchema = new Schema({ clinic: clinicRef(), ward: id('Ward', true), number: str(20, { required: true }), status: { type: String, enum: ['available', 'occupied', 'cleaning', 'maintenance'], default: 'available' }, admission: id('Admission') }, opts);
bedSchema.index({ clinic: 1, ward: 1, number: 1 }, { unique: true });
export const Bed = model('Bed', bedSchema);

const admissionSchema = new Schema(
  {
    clinic: clinicRef(),
    ref: { type: String, required: true }, // ADM-1001
    patient: id('Patient', true),
    doctor: id('Doctor'),
    bed: id('Bed'),
    bedLabel: String, // "General A · 4"
    dailyRate: money(),
    admittedAt: { type: Date, default: Date.now },
    reason: str(500),
    diagnosis: str(300),
    status: { type: String, enum: ['admitted', 'discharged'], default: 'admitted', index: true },
    transfers: { type: [sub({ from: String, to: String, at: { type: Date, default: Date.now }, byName: String })], default: [] },
    vitals: { type: [sub({ at: { type: Date, default: Date.now }, byName: String, bpSys: Number, bpDia: Number, pulse: Number, tempC: Number, spo2: Number, rr: Number, sugarMgDl: Number, intakeMl: Number, outputMl: Number, note: str(200) })], default: [] },
    notes: { type: [sub({ at: { type: Date, default: Date.now }, byName: String, kind: { type: String, enum: ['doctor', 'nursing'], default: 'nursing' }, text: str(2000) })], default: [] },
    medOrders: { type: [sub({ drug: str(120), dose: str(60), route: str(30), frequency: str(60), startAt: { type: Date, default: Date.now }, stoppedAt: Date, byName: String, active: { type: Boolean, default: true } })], default: [] },
    mar: { type: [sub({ order: Schema.Types.ObjectId, drug: String, at: { type: Date, default: Date.now }, byName: String, status: { type: String, enum: ['given', 'held', 'refused'], default: 'given' }, note: str(200) })], default: [] },
    charges: { type: [sub({ date: String, kind: { type: String, enum: BILL_KINDS, default: 'other' }, description: str(200), amount: Number, byName: String })], default: [] },
    discharge: { at: Date, byName: String, condition: { type: String, enum: ['', 'Recovered', 'Improved', 'Referred', 'LAMA', 'Expired'], default: '' }, diagnosis: str(500), summary: str(4000), treatment: str(2000), advice: str(2000), medicines: { type: [medLineSchema], default: [] }, followUp: String },
    invoice: id('Invoice'),
  },
  opts,
);
admissionSchema.index({ clinic: 1, ref: 1 }, { unique: true });
export const Admission = model('Admission', admissionSchema);

/* ======================= Phase 7: Notifications & patient portal ======================= */
const notificationSchema = new Schema(
  {
    clinic: clinicRef(),
    channel: { type: String, enum: ['whatsapp', 'sms'], default: 'whatsapp' },
    to: str(20, { required: true }),
    patient: id('Patient'),
    template: str(40),
    body: str(1000),
    status: { type: String, enum: ['sent', 'failed', 'not_configured', 'skipped'], default: 'not_configured' },
    error: str(200),
    ref: String,
  },
  opts,
);
notificationSchema.index({ clinic: 1, createdAt: -1 });
export const Notification = model('Notification', notificationSchema);

const otpSchema = new Schema({ clinic: clinicRef(), phone: { type: String, required: true }, codeHash: { type: String, required: true }, expiresAt: { type: Date, required: true }, attempts: { type: Number, default: 0 }, used: { type: Boolean, default: false } }, opts);
otpSchema.index({ clinic: 1, phone: 1, createdAt: -1 });
export const PortalOtp = model('PortalOtp', otpSchema);

/* ======================= Phase 8: OT & emergency ======================= */
const otSchema = new Schema(
  {
    clinic: clinicRef(),
    ref: { type: String, required: true }, // OT-1001
    patient: id('Patient', true),
    surgeon: id('Doctor'),
    anaesthetist: str(80),
    procedure: str(200, { required: true }),
    theatre: str(40, { default: 'OT 1' }),
    date: { ...ymd(), required: true },
    start: { type: String, match: /^\d{2}:\d{2}$/, required: true },
    durationMin: { type: Number, min: 10, max: 720, default: 60 },
    anaesthesia: { type: String, enum: ['General', 'Spinal', 'Local', 'Sedation', 'Other'], default: 'General' },
    status: { type: String, enum: ['scheduled', 'in_progress', 'done', 'cancelled'], default: 'scheduled' },
    checklist: { consent: { type: Boolean, default: false }, fasting: { type: Boolean, default: false }, siteMarked: { type: Boolean, default: false }, bloodArranged: { type: Boolean, default: false }, allergiesChecked: { type: Boolean, default: false } },
    notes: str(4000),
    fee: money(),
    admission: id('Admission'),
  },
  opts,
);
export const OtBooking = model('OtBooking', otSchema);

const erSchema = new Schema(
  {
    clinic: clinicRef(),
    ref: { type: String, required: true }, // ER-1001
    patient: id('Patient'),
    unknownName: str(80), // e.g. "Unknown male, ~40" until identified
    arrivedAt: { type: Date, default: Date.now },
    triage: { type: Number, min: 1, max: 5, required: true }, // 1 = immediate … 5 = non-urgent
    complaint: str(300, { required: true }),
    vitals: { bpSys: Number, bpDia: Number, pulse: Number, spo2: Number, tempC: Number, gcs: Number },
    notes: { type: [sub({ at: { type: Date, default: Date.now }, byName: String, text: str(1000) })], default: [] },
    doctor: id('Doctor'),
    status: { type: String, enum: ['waiting', 'in_treatment', 'closed'], default: 'waiting' },
    disposition: { type: String, enum: ['', 'Discharged', 'Admitted', 'Referred', 'LAMA', 'Expired'], default: '' },
    closedAt: Date,
    admission: id('Admission'),
    fee: money(),
  },
  opts,
);
export const ErVisit = model('ErVisit', erSchema);

/* ======================= Phase 8: Accounts & HR ======================= */
export const EXPENSE_CATEGORIES = ['Salaries', 'Rent', 'Utilities', 'Medicines & supplies', 'Lab reagents', 'Maintenance', 'Marketing', 'Equipment', 'Taxes & fees', 'Other'];
const expenseSchema = new Schema({ clinic: clinicRef(), date: { ...ymd(), required: true }, category: { type: String, enum: EXPENSE_CATEGORIES, default: 'Other' }, description: str(200, { required: true }), amount: { type: Number, min: 1, required: true }, method: { type: String, default: 'Cash' }, paidTo: str(100), byName: String, payroll: id('Payroll') }, opts);
expenseSchema.index({ clinic: 1, date: -1 });
export const Expense = model('Expense', expenseSchema);

const employeeSchema = new Schema({ clinic: clinicRef(), name: str(80, { required: true }), designation: str(80), department: str(60), phone: str(20), cnic: str(15), joinDate: String, salary: money(), allowances: money(), user: id('User'), active: { type: Boolean, default: true } }, opts);
export const Employee = model('Employee', employeeSchema);

const attendanceSchema = new Schema({ clinic: clinicRef(), employee: id('Employee', true), date: { ...ymd(), required: true }, status: { type: String, enum: ['present', 'absent', 'leave', 'half'], default: 'present' }, in: String, out: String, byName: String }, opts);
attendanceSchema.index({ clinic: 1, employee: 1, date: 1 }, { unique: true });
export const Attendance = model('Attendance', attendanceSchema);

const payrollSchema = new Schema(
  {
    clinic: clinicRef(),
    month: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    lines: { type: [sub({ employee: id('Employee'), name: String, designation: String, basic: Number, allowances: Number, absentDays: Number, deductions: Number, net: Number })], default: [] },
    total: money(),
    status: { type: String, enum: ['draft', 'paid'], default: 'draft' },
    paidAt: Date,
    byName: String,
  },
  opts,
);
payrollSchema.index({ clinic: 1, month: 1 }, { unique: true });
export const Payroll = model('Payroll', payrollSchema);

/** Every model above, for the clinic-scoped data layer. */
export const MODULE_MODELS = { LabTest, LabOrder, RadiologyExam, RadiologyOrder, Panel, Invoice, Deposit, CashSession, Item, Batch, Supplier, StockReceipt, StockMove, Sale, PurchaseOrder, SupplierTxn, PurchaseReturn, HeldBill, Ward, Bed, Admission, Notification, PortalOtp, OtBooking, ErVisit, Expense, Employee, Attendance, Payroll };
