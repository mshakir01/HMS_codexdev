/**
 * Seeds the Super Admin and (optionally) two sample clinics with their own branding and data.
 *   npm run seed            → super admin + sample clinics (only if there are no clinics yet)
 *   npm run seed -- --admin → super admin only (use this on production)
 *   npm run seed -- --reset → wipe and reseed sample data (development only!)
 *   npm run seed -- --reset-owner → set the Super Admin's password to SUPER_ADMIN_PASSWORD
 *     (the platform owner's "forgot password"; signs out their open sessions)
 */
import bcrypt from 'bcryptjs';
import { config } from './config.js';
import { connectDb, disconnectDb } from './db.js';
import { User, Doctor, Treatment, Patient, Appointment, Message, Activity, Counter, Clinic, ClinicSettings, Asset, Encounter, RxTemplate, PatientDoc } from './models/index.js';
import { ymd, addDays } from './lib/http.js';
import { zonedNow } from './lib/time.js';
import { workingSlots } from './services/slots.js';
import { seedModules } from './seed-modules.js';
import { DEFAULT_MODULES } from './auth/permissions.js';
import { MODULE_MODELS } from './models/index.js';

const args = new Set(process.argv.slice(2));
await connectDb(config.MONGODB_URI);

if (args.has('--reset')) {
  if (config.isProd) throw new Error('Refusing to reset a production database');
  await Promise.all([User, Doctor, Treatment, Patient, Appointment, Message, Activity, Counter, Clinic, ClinicSettings, Asset, Encounter, RxTemplate, PatientDoc, ...Object.values(MODULE_MODELS)].map((m) => m.deleteMany({})));
  console.log('Database cleared');
}

// ---- the one Super Admin ----
const superEmail = config.SUPER_ADMIN_EMAIL;
if (!(await User.exists({ role: 'super_admin' }))) {
  if (!superEmail || !config.SUPER_ADMIN_PASSWORD) throw new Error('Set SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD (12+ characters) in .env');
  await User.create({ name: 'Platform Owner', email: superEmail, role: 'super_admin', passwordHash: await bcrypt.hash(config.SUPER_ADMIN_PASSWORD, 12) });
  console.log(`Super admin created: ${superEmail}`);
}
if (args.has('--reset-owner')) {
  const { passwordProblem } = await import('./lib/password.js');
  const pw = config.SUPER_ADMIN_PASSWORD;
  const problem = !pw ? 'Set SUPER_ADMIN_PASSWORD first' : pw.length < 12 ? 'SUPER_ADMIN_PASSWORD needs 12+ characters' : passwordProblem(pw);
  if (problem) throw new Error(problem);
  const r = await User.updateOne({ role: 'super_admin' }, { $set: { passwordHash: await bcrypt.hash(pw, 12), passwordChangedAt: new Date(), mustChangePassword: false, active: true } });
  await Activity.create({ actorName: 'Server', action: 'auth.password', label: 'Super Admin password reset from the server', category: 'Sign-in' });
  console.log(r.modifiedCount ? 'Super Admin password reset.' : 'No Super Admin found.');
  await disconnectDb();
  process.exit(0);
}
if (args.has('--admin')) {
  await disconnectDb();
  process.exit(0);
}
// Sample clinics use known demo passwords, so never create them on production by accident.
if (config.isProd && !args.has('--sample')) {
  console.log('Production: only the super admin was created. Create clinics from the Super Admin panel.');
  await disconnectDb();
  process.exit(0);
}
if (await Clinic.exists({})) {
  console.log('Clinics already exist — skipping sample data (use --reset in development to rebuild).');
  await disconnectDb();
  process.exit(0);
}

// ---- deterministic pseudo-random ----
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const pick = (a) => a[Math.floor(rnd() * a.length)];
const wk = (days, start, end) => days.map((day) => ({ day, start, end }));
const today = ymd(zonedNow('Asia/Karachi'));
const staffHash = await bcrypt.hash('ChangeMe-2026!', 12);
const adminHash = await bcrypt.hash(config.SEED_ADMIN_PASSWORD || 'HmsDemo-2026', 12);

const SAMPLES = [
  {
    clinic: { name: 'City Care Clinic', slug: 'citycare' },
    settings: {
      profile: { tagline: 'Family doctors you can reach', description: 'General practice, preventive care and skin clinic in Gulberg, Lahore. Same-week appointments and WhatsApp reminders.', ownerName: 'Dr. Sana Malik', ownerQualifications: 'MBBS, FCPS (Family Medicine)' },
      branding: { primary: '#082F6B', secondary: '#061E46', accent: '#A6D92C', mode: 'system' },
      contact: { whatsapp: '0300 1234567', phones: ['042 3571 0000'], email: 'hello@citycare.example', address: '24 Main Boulevard, Gulberg III, Lahore', social: { facebook: 'https://facebook.com/citycare.example', instagram: 'https://instagram.com/citycare.example', tiktok: '', youtube: '' } },
      operations: { hours: wk([1, 2, 3, 4, 5, 6], '10:00', '19:00'), holidays: [{ date: addDays(today, 18), label: 'Quaid-e-Azam Day' }], slotMinutes: 20, bookingEnabled: true },
      website: { bannerHeading: 'Family doctors you can reach', bannerText: 'Book a visit online in a minute. We confirm on WhatsApp.', showPrices: true },
      documents: { header: 'City Care Clinic · 24 Main Boulevard, Gulberg III, Lahore', footer: 'Thank you for visiting City Care.', showLogo: true, signatoryName: 'Dr. Sana Malik' },
    },
    admin: { name: 'Ayesha Siddiqui', email: config.SEED_ADMIN_EMAIL ?? 'admin@citycare.example' },
    staff: [
      { name: 'Kashif Nawaz', email: 'kashif@citycare.example', role: 'receptionist' },
      { name: 'Dr. Imran Qureshi', email: 'imran@citycare.example', role: 'doctor', linkDoctor: 'Dr. Imran Qureshi' },
      { name: 'Saima Bibi', email: 'saima@citycare.example', role: 'nurse' },
      { name: 'Nadia Karim', email: 'nadia@citycare.example', role: 'accountant' },
      { name: 'Usman Tariq', email: 'usman@citycare.example', role: 'lab_technician' },
      { name: 'Farah Javed', email: 'farah@citycare.example', role: 'pharmacist' },
    ],
    // The main demo clinic uses every module, including the optional ones.
    modules: { ...DEFAULT_MODULES, portal: true, radiology: true, ot: true, accounts: true },
    full: true,
    treatments: [
      { name: 'General consultation', department: 'General practice', minutes: 20, fee: 2500, description: 'For new symptoms, follow-ups and referrals.' },
      { name: 'Diabetes / BP review', department: 'General practice', minutes: 30, fee: 3000, description: 'Regular check of sugar, blood pressure and medicines.' },
      { name: 'Health check', department: 'Preventive', minutes: 40, fee: 6500, description: 'Full check-up with blood tests and a doctor’s review.' },
      { name: 'Vaccination', department: 'Preventive', minutes: 15, fee: 1500, description: 'Adult and travel vaccines.' },
      { name: 'Skin consultation', department: 'Skin', minutes: 30, fee: 4000, description: 'Acne, eczema, rashes and moles.' },
    ],
    doctors: [
      { name: 'Dr. Sana Malik', title: 'Family physician', department: 'General practice', qualifications: 'MBBS, FCPS', hours: wk([1, 2, 3, 4, 5, 6], '10:00', '18:00'), slotMinutes: 20 },
      { name: 'Dr. Imran Qureshi', title: 'Internal medicine', department: 'General practice', qualifications: 'MBBS, MRCP', hours: wk([1, 2, 3, 4, 5], '12:00', '19:00'), slotMinutes: 20 },
      { name: 'Dr. Hira Baig', title: 'Dermatologist', department: 'Skin', qualifications: 'MBBS, FCPS (Derm)', hours: wk([2, 4, 6], '11:00', '17:00'), slotMinutes: 30 },
    ],
    patients: 120,
    days: 100,
  },
  {
    clinic: { name: 'Smile Dental Studio', slug: 'smiledental' },
    settings: {
      profile: { tagline: 'Gentle dentistry for the whole family', description: 'Check-ups, cleaning, fillings and braces in DHA Karachi.', ownerName: 'Dr. Omar Farooq', ownerQualifications: 'BDS, MDS (Orthodontics)' },
      branding: { primary: '#0E6E6E', secondary: '#083D3D', accent: '#F59E0B', mode: 'light' },
      contact: { whatsapp: '0321 7654321', phones: ['021 3589 1111'], email: 'care@smiledental.example', address: 'Plot 12, Khayaban-e-Ittehad, DHA Phase 6, Karachi', social: { facebook: '', instagram: 'https://instagram.com/smiledental.example', tiktok: 'https://tiktok.com/@smiledental.example', youtube: '' } },
      operations: { hours: wk([1, 2, 3, 4, 5], '11:00', '20:00').concat(wk([6], '11:00', '16:00')), holidays: [], slotMinutes: 30, bookingEnabled: true },
      website: { bannerHeading: 'Healthy smiles, no stress', bannerText: 'Same-week appointments with friendly dentists.', showPrices: true },
    },
    admin: { name: 'Zara Hassan', email: 'admin@smiledental.example' },
    staff: [{ name: 'Bilal Ahmed', email: 'bilal@smiledental.example', role: 'receptionist' }],
    // A dental studio has no lab, pharmacy or wards: shows the Super Admin switching modules off.
    modules: { ...DEFAULT_MODULES, lab: false, pharmacy: false, inventory: false, ipd: false },
    treatments: [
      { name: 'Dental check-up', department: 'General dentistry', minutes: 30, fee: 2000 },
      { name: 'Scaling & polishing', department: 'General dentistry', minutes: 45, fee: 5000 },
      { name: 'Tooth filling', department: 'General dentistry', minutes: 45, fee: 6000 },
      { name: 'Braces consultation', department: 'Orthodontics', minutes: 30, fee: 3000 },
    ],
    doctors: [
      { name: 'Dr. Omar Farooq', title: 'Orthodontist', department: 'Orthodontics', qualifications: 'BDS, MDS', hours: wk([1, 3, 5], '11:00', '19:00'), slotMinutes: 30 },
      { name: 'Dr. Maha Rizvi', title: 'Dentist', department: 'General dentistry', qualifications: 'BDS', hours: wk([1, 2, 3, 4, 5], '12:00', '20:00'), slotMinutes: 30 },
    ],
    patients: 60,
    days: 70,
  },
];

const FIRST = ['Ayesha', 'Bilal', 'Fatima', 'Hamza', 'Zainab', 'Usman', 'Mariam', 'Ali', 'Sara', 'Omar', 'Hina', 'Faisal', 'Noor', 'Kamran', 'Amna', 'Saad', 'Iqra', 'Tariq', 'Rabia', 'Danish', 'Mahnoor', 'Asad', 'Sidra', 'Junaid'];
const LAST = ['Khan', 'Ahmed', 'Raza', 'Hussain', 'Shah', 'Butt', 'Iqbal', 'Akhtar', 'Javed', 'Rehman', 'Mirza', 'Chaudhry'];
const WOMEN = new Set(['Ayesha', 'Fatima', 'Zainab', 'Mariam', 'Sara', 'Hina', 'Noor', 'Amna', 'Iqra', 'Rabia', 'Mahnoor', 'Sidra']);

for (const [ci, S] of SAMPLES.entries()) {
  const clinic = await Clinic.create(S.clinic);
  const C = { clinic: clinic._id };
  await ClinicSettings.create({ ...C, ...S.settings, modules: S.modules });
  const treatments = await Treatment.insertMany(S.treatments.map((t) => ({ ...C, ...t })));
  const doctors = await Doctor.insertMany(S.doctors.map((d) => ({ ...C, ...d })));
  const users = await User.insertMany([
    { ...C, ...S.admin, role: 'clinic_admin', passwordHash: adminHash },
    ...S.staff.map(({ linkDoctor, ...u }) => ({ ...C, ...u, doctor: doctors.find((d) => d.name === linkDoctor)?._id, passwordHash: staffHash })),
  ]);
  const patients = await Patient.insertMany(
    Array.from({ length: S.patients }, (_, i) => {
      const f = FIRST[(i + ci * 5) % FIRST.length];
      const male = !WOMEN.has(f);
      const dob = new Date(1948 + Math.floor(rnd() * 62), i % 12, 1 + (i % 27));
      return {
        ...C,
        mrNumber: `MR-${String(i + 1).padStart(6, '0')}`,
        cnic: dob.getFullYear() < 2008 && i % 5 ? `3${String(5200 + (i % 80))}${String(1000000 + Math.floor(rnd() * 8999999))}${male ? 1 : 2}` : undefined,
        guardianName: `${pick(FIRST.filter((x) => !WOMEN.has(x)))} ${LAST[(i * 3) % LAST.length]}`,
        guardianRelation: male ? 'Father' : i % 2 ? 'Husband' : 'Father',
        bloodGroup: pick(['A+', 'B+', 'B+', 'O+', 'O+', 'AB+', 'A-', 'O-', '']),
        city: pick(['Lahore', 'Lahore', 'Lahore', 'Kasur', 'Sheikhupura']),
        allergies: i % 9 === 0 ? ['Penicillin'] : i % 13 === 0 ? ['NSAIDs (ibuprofen, diclofenac)'] : i % 17 === 0 ? ['Sulfa drugs'] : [],
        conditions: dob.getFullYear() < 1975 ? pick([['Hypertension'], ['Type 2 diabetes'], ['Hypertension', 'Type 2 diabetes'], []]) : i % 11 === 0 ? ['Asthma'] : [],
        emergencyContact: { name: `${pick(FIRST)} ${LAST[(i * 5) % LAST.length]}`, phone: `0300${String(1000000 + i * 1371).slice(0, 7)}`, relation: pick(['Brother', 'Sister', 'Spouse', 'Son', 'Daughter']) },
        name: `${f} ${LAST[(i * 7 + Math.floor(i / FIRST.length) + ci) % LAST.length]}`,
        phone: `03${String(10 + (i % 40))}${String(1000000 + Math.floor(rnd() * 8999999))}`,
        email: i % 3 ? `${f.toLowerCase()}${i}@mail.example` : undefined,
        dob,
        gender: male ? 'Male' : 'Female',
        onlineAccount: i % 2 === 0,
        consentMessages: i % 4 !== 0,
        firstContact: pick(['Website', 'Phone', 'WhatsApp', 'Walk-in']),
      };
    }),
  );

  // ---- appointments: a few months back, 2 weeks ahead ----
  const docs = [];
  let ref = 1000;
  for (let d = -S.days; d <= 14; d++) {
    const date = addDays(today, d);
    if (S.settings.operations.holidays.some((h) => h.date === date)) continue;
    for (const doc of doctors) {
      const slots = workingSlots(doc, date);
      if (!slots.length) continue;
      const n = Math.min(slots.length, 1 + Math.floor(rnd() * 3));
      const used = new Set();
      for (let k = 0; k < n; k++) {
        const time = pick(slots);
        if (used.has(time)) continue;
        used.add(time);
        const fit = treatments.filter((t) => t.department === doc.department);
        const t = pick(fit.length ? fit : treatments);
        const status = d < 0 ? pick(['done', 'done', 'done', 'done', 'done', 'noshow', 'cancel']) : d === 0 ? pick(['conf', 'arrived', 'arrived', 'conf']) : pick(['conf', 'conf', 'conf', 'await']);
        let payment = { status: 'due' };
        if (status === 'done') {
          const r = rnd();
          payment = r < 0.84 ? { status: 'paid', amount: t.fee, method: pick(['Cash', 'Cash', 'Cash', 'Card', 'Card', 'JazzCash / Easypaisa', 'Bank transfer', 'Panel / insurance']), paidAt: new Date(`${date}T18:00:00`) } : { status: r < 0.94 ? 'pending' : 'waived' };
        } else if (['noshow', 'cancel'].includes(status)) payment = { status: 'none' };
        docs.push({
          ...C,
          ref: `BK-${++ref}`,
          patient: pick(patients)._id,
          doctor: doc._id,
          treatment: t._id,
          treatmentName: t.name,
          date,
          time,
          status,
          source: pick(['Website', 'Phone', 'WhatsApp', 'Walk-in']),
          video: t.video,
          fee: t.fee,
          payment,
          moveRequest: status === 'conf' && d > 1 && rnd() < 0.1 ? { date: addDays(date, 2), time, requestedAt: new Date() } : undefined,
          requestedAt: new Date(Date.now() - rnd() * 3 * 86400000),
        });
      }
    }
  }
  // Today's OPD queue: tokens in order of booking time for patients already checked in.
  for (const doc of doctors) {
    const waiting = docs.filter((a) => a.date === today && String(a.doctor) === String(doc._id) && a.status === 'arrived').sort((a, b) => a.time.localeCompare(b.time));
    waiting.forEach((a, i) => Object.assign(a, { token: i + 1, checkedInAt: new Date(Date.now() - (waiting.length - i) * 600000) }));
    if (waiting.length) await Counter.findOneAndUpdate({ _id: `${clinic._id}:T:${doc._id}:${today}` }, { seq: waiting.length }, { upsert: true });
  }
  const appts = await Appointment.insertMany(docs);
  await Counter.findOneAndUpdate({ _id: `${clinic._id}:BK` }, { seq: ref - 1000 }, { upsert: true });
  await Counter.findOneAndUpdate({ _id: `${clinic._id}:MR` }, { seq: patients.length }, { upsert: true });

  // Signed consultations with prescriptions for recent completed visits (so patient history has content).
  const SAMPLE_VISITS = [
    { complaint: 'Fever and body aches for 3 days', diagnoses: [{ code: 'R50.9', text: 'Fever' }], vitals: { tempC: 38.4, pulse: 96, bpSys: 118, bpDia: 76 }, items: [{ name: 'Paracetamol', strength: '500 mg', form: 'Tablet', dose: '2 tablets', frequency: 'Three times a day', timing: 'After meals', durationDays: 3, instructionsUr: '2 گولیاں دن میں تین بار کھانے کے بعد، 3 دن' }], advice: 'Drink plenty of fluids. Return if fever lasts more than 3 days.', investigations: ['CBC', 'Dengue NS1'] },
    { complaint: 'Follow-up for blood pressure', diagnoses: [{ code: 'I10', text: 'Essential (primary) hypertension' }], vitals: { bpSys: 146, bpDia: 92, pulse: 80, weightKg: 82, heightCm: 172 }, items: [{ name: 'Amlodipine', strength: '5 mg', form: 'Tablet', dose: '1 tablet', frequency: 'Once a day', timing: 'In the morning', durationDays: 30, instructionsUr: '1 گولی روزانہ صبح، 30 دن' }], advice: 'Less salt. Walk 30 minutes a day.', investigations: ['Lipid profile'] },
    { complaint: 'Sore throat and cough', diagnoses: [{ code: 'J02.9', text: 'Acute pharyngitis (sore throat)' }], vitals: { tempC: 37.6, pulse: 88, spo2: 98 }, items: [{ name: 'Azithromycin', strength: '500 mg', form: 'Tablet', dose: '1 tablet', frequency: 'Once a day', timing: 'Before meals', durationDays: 3, instructionsUr: '1 گولی روزانہ کھانے سے پہلے، 3 دن' }, { name: 'Paracetamol', strength: '500 mg', form: 'Tablet', dose: '1 tablet', frequency: 'When needed', durationDays: 3, instructionsUr: 'ضرورت کے وقت 1 گولی' }], advice: 'Warm salt-water gargles.' },
    { complaint: 'Raised sugar on home testing', diagnoses: [{ code: 'E11.9', text: 'Type 2 diabetes mellitus without complications' }], vitals: { sugarMgDl: 212, sugarType: 'Random', bpSys: 128, bpDia: 82, weightKg: 77, heightCm: 165 }, items: [{ name: 'Metformin', strength: '500 mg', form: 'Tablet', dose: '1 tablet', frequency: 'Twice a day', timing: 'With meals', durationDays: 30, instructionsUr: '1 گولی دن میں دو بار کھانے کے ساتھ، 30 دن' }], advice: 'Avoid sugary drinks. Check fasting sugar weekly.', investigations: ['HbA1c'] },
  ];
  const recent = appts.filter((a) => a.status === 'done' && a.date >= addDays(today, -30)).slice(-16);
  let rx = 1000;
  const encounters = recent.map((a, i) => {
    const v = SAMPLE_VISITS[i % SAMPLE_VISITS.length];
    return {
      ...C,
      patient: a.patient,
      doctor: a.doctor,
      appointment: a._id,
      date: a.date,
      vitals: v.vitals,
      complaint: v.complaint,
      diagnoses: v.diagnoses,
      investigations: v.investigations || [],
      rx: { number: `RX-${++rx}`, items: v.items, advice: v.advice },
      followUpDate: addDays(a.date, 14),
      status: 'signed',
      signedAt: new Date(`${a.date}T17:00:00`),
    };
  });
  if (encounters.length) await Encounter.insertMany(encounters);
  await Counter.findOneAndUpdate({ _id: `${clinic._id}:RX` }, { seq: rx - 1000 }, { upsert: true });
  for (const d of doctors) {
    await RxTemplate.create({ ...C, doctor: d._id, name: 'Adult fever', items: SAMPLE_VISITS[0].items, advice: SAMPLE_VISITS[0].advice });
  }
  await Message.insertMany([
    { ...C, name: 'Fatima Raza', phone: '03124455667', subject: 'Report collection', body: 'Are my results ready to collect, or can they be sent on WhatsApp?' },
    { ...C, name: 'Omar Shah', phone: '03009988776', subject: 'Parking near the clinic', body: 'Is there parking near the clinic for an elderly patient?' },
  ]);
  if (S.full) console.log('Modules:', await seedModules({ clinic, C, today, patients, doctors, appts, users, full: true, rnd }));
  console.log(`Seeded ${clinic.name} (${clinic.slug}): ${doctors.length} doctors, ${treatments.length} services, ${patients.length} patients, ${docs.length} appointments. Admin: ${S.admin.email}`);
}

console.log('Sample staff password for every non-admin account: ChangeMe-2026!');
await disconnectDb();
