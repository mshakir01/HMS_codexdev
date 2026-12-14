/**
 * API integration tests: sign-in, the two portals, roles and permissions, clinic data isolation,
 * validation and the main booking workflow. Runs against a real HTTP server.
 *
 * Database: set TEST_MONGODB_URI to a throwaway database, or leave it unset and the dev
 * dependency `mongodb-memory-server` starts an in-memory MongoDB for the run.
 * Everything in that database is deleted at the start.
 */
import { before, after, describe, test } from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, {
  NODE_ENV: 'test',
  JWT_SECRET: process.env.JWT_SECRET || 'integration-test-secret-0123456789abcdef',
  PLATFORM_DOMAIN: 'clinics.test',
  ALLOW_CLINIC_OVERRIDE: 'true',
});
let mem;
if (process.env.TEST_MONGODB_URI) process.env.MONGODB_URI = process.env.TEST_MONGODB_URI;
else {
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  mem = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mem.getUri('hms-test');
}

const { connectDb, disconnectDb } = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const M = await import('../src/models/index.js');
const bcrypt = (await import('bcryptjs')).default;

const PW = 'Test-Password-123';
let server;
let base;
const ids = {};

/** Tiny HTTP client with its own cookie jar (one per signed-in person). */
function client(clinicSlug) {
  const jar = new Map();
  const call = async (method, path, body, headers = {}) => {
    const raw = body instanceof Uint8Array;
    const res = await fetch(base + path, {
      method,
      headers: {
        'X-HMS-Client': 'web',
        ...(clinicSlug ? { 'X-Clinic': clinicSlug } : {}),
        ...(body !== undefined ? { 'Content-Type': raw ? 'image/png' : 'application/json' } : {}),
        ...(jar.size ? { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [kv] = c.split(';');
      const [k, ...v] = kv.split('=');
      if (/Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c)) jar.delete(k);
      else jar.set(k, v.join('='));
    }
    const text = await res.text();
    let data = text;
    try {
      data = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, data, headers: res.headers };
  };
  return {
    get: (p) => call('GET', p),
    post: (p, b = {}, h) => call('POST', p, b, h),
    put: (p, b) => call('PUT', p, b),
    patch: (p, b) => call('PATCH', p, b),
    del: (p, b = {}) => call('DELETE', p, b),
    raw: call,
  };
}
const signIn = async (email, password = PW, slug) => {
  const c = client(slug);
  const r = await c.post('/api/auth/login', { email, password });
  assert.equal(r.status, 200, `${email} signs in: ${JSON.stringify(r.data)}`);
  return c;
};
const signInSuper = async () => {
  const c = client();
  const r = await c.post('/api/super-admin/auth/login', { email: 'owner@test.example', password: PW });
  assert.equal(r.status, 200);
  return c;
};

async function makeClinic(slug, name) {
  const clinic = await M.Clinic.create({ name, slug });
  const C = { clinic: clinic._id };
  await M.ClinicSettings.create({ ...C });
  const hash = await bcrypt.hash(PW, 4);
  const users = await M.User.insertMany([
    { ...C, name: `${name} Admin`, email: `admin@${slug}.test`, role: 'clinic_admin', passwordHash: hash },
    { ...C, name: `${name} Reception`, email: `rec@${slug}.test`, role: 'receptionist', passwordHash: hash },
    { ...C, name: `${name} Lab`, email: `lab@${slug}.test`, role: 'lab_technician', passwordHash: hash },
  ]);
  const [treatment] = await M.Treatment.insertMany([{ ...C, name: 'Consultation', minutes: 20, fee: 2500 }]);
  const [doctor, otherDoctor] = await M.Doctor.insertMany([
    { ...C, name: 'Dr. Test', hours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, start: '09:00', end: '17:00' })), breaks: [], slotMinutes: 20 },
    { ...C, name: 'Dr. Other', hours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, start: '09:00', end: '17:00' })), breaks: [], slotMinutes: 20 },
  ]);
  await M.User.insertMany([
    { ...C, name: 'Dr. Test', email: `doc@${slug}.test`, role: 'doctor', doctor: doctor._id, passwordHash: hash },
    { ...C, name: `${name} Nurse`, email: `nurse@${slug}.test`, role: 'nurse', passwordHash: hash },
    { ...C, name: `${name} Accounts`, email: `acc@${slug}.test`, role: 'accountant', passwordHash: hash },
    { ...C, name: `${name} Pharmacy`, email: `pharm@${slug}.test`, role: 'pharmacist', passwordHash: hash },
  ]);
  const [patient] = await M.Patient.insertMany([{ ...C, name: 'Test Patient', phone: `0300${slug === 'alpha' ? '1111111' : '2222222'}` }]);
  const [appt] = await M.Appointment.insertMany([{ ...C, ref: 'BK-1001', patient: patient._id, doctor: doctor._id, treatment: treatment._id, treatmentName: 'Consultation', date: '2030-01-08', time: '10:00', status: 'await', fee: 2500 }]);
  await M.Message.insertMany([{ ...C, name: 'Visitor', phone: '03001234567', subject: 'Hello', body: 'A message for the clinic' }]);
  return { clinic, users, treatment, doctor, otherDoctor, patient, appt };
}

before(async () => {
  await connectDb(process.env.MONGODB_URI);
  await Promise.all([M.User, M.Clinic, M.ClinicSettings, M.Doctor, M.Treatment, M.Patient, M.Appointment, M.Message, M.Activity, M.Counter, M.Asset, M.Encounter, M.RxTemplate, M.PatientDoc, ...Object.values(M.MODULE_MODELS)].map((m) => m.deleteMany({})));
  await M.User.create({ name: 'Owner', email: 'owner@test.example', role: 'super_admin', passwordHash: await bcrypt.hash(PW, 4) });
  ids.A = await makeClinic('alpha', 'Alpha Clinic');
  ids.B = await makeClinic('beta', 'Beta Clinic');
  await new Promise((resolve) => {
    server = createApp().listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await disconnectDb();
  await mem?.stop();
});

describe('Auth and the two portals', () => {
  test('AUTH-01 clinic admin signs in on the clinic login; /me has role, clinic and permissions', async () => {
    const a = await signIn('admin@alpha.test');
    const me = await a.get('/api/auth/me');
    assert.equal(me.data.user.role, 'clinic_admin');
    assert.equal(me.data.user.clinic.slug, 'alpha');
    assert.ok(me.data.user.permissions.includes('settings.edit'));
    assert.ok(!JSON.stringify(me.data).includes('passwordHash'));
  });
  test('AUTH-02 wrong password and unknown email give the same answer', async () => {
    const a = await client().post('/api/auth/login', { email: 'admin@alpha.test', password: 'nope-nope-nope' });
    const b = await client().post('/api/auth/login', { email: 'nobody@alpha.test', password: 'nope-nope-nope' });
    assert.equal(a.status, 401);
    assert.deepEqual(a.data, b.data);
  });
  test('AUTH-03 super admin cannot use the clinic login, clinic admin cannot use the super admin login', async () => {
    assert.equal((await client().post('/api/auth/login', { email: 'owner@test.example', password: PW })).status, 401);
    assert.equal((await client().post('/api/super-admin/auth/login', { email: 'admin@alpha.test', password: PW })).status, 401);
  });
  test('AUTH-04 NoSQL operators in the login body are rejected', async () => {
    const r = await client().post('/api/auth/login', { email: { $gt: '' }, password: { $gt: '' } });
    assert.equal(r.status, 400);
  });
  test('AUTH-05 changes without the CSRF header are refused', async () => {
    const a = await signIn('admin@alpha.test');
    const r = await a.raw('POST', '/api/patients', { name: 'X Y', phone: '03001234500' }, { 'X-HMS-Client': '' });
    assert.equal(r.status, 403);
  });
  test('AUTH-06 an account signs in only on its own clinic address', async () => {
    const r = await client('beta').post('/api/auth/login', { email: 'admin@alpha.test', password: PW });
    assert.equal(r.status, 403);
    assert.equal(r.data.code, 'other_clinic', 'the real owner is told why');
    const guess = await client('beta').post('/api/auth/login', { email: 'admin@alpha.test', password: 'Wrong-pass-1' });
    assert.equal(guess.status, 401, 'a wrong password learns nothing');
    assert.equal(guess.data.error, 'Wrong email or password');
  });
  test('AUTH-07 a disabled account cannot sign in, and is told so only with the right password', async () => {
    await M.User.updateOne({ email: 'lab@beta.test' }, { $set: { active: false } });
    const r = await client().post('/api/auth/login', { email: 'lab@beta.test', password: PW });
    assert.equal(r.status, 403);
    assert.equal(r.data.code, 'disabled');
    assert.match(r.data.error, /disabled/);
    assert.equal((await client().post('/api/auth/login', { email: 'lab@beta.test', password: 'Wrong-pass-1' })).status, 401);
    await M.User.updateOne({ email: 'lab@beta.test' }, { $set: { active: true } });
  });
  test('AUTH-09 a password reset by the admin ends the person’s open sessions', async () => {
    const r = await signIn('rec@beta.test');
    const a = await signIn('admin@beta.test');
    await new Promise((res) => setTimeout(res, 1100)); // sessions are compared to the second
    const reset = await a.post(`/api/staff/${ids.B.users[1]._id}/reset-password`, { password: 'Temp-pass-42' });
    assert.equal(reset.status, 200);
    assert.ok(!JSON.stringify(reset.data).includes('Temp-pass-42'), 'the password is never sent back');
    assert.equal((await r.get('/api/auth/me')).status, 401);
    const again = await signIn('rec@beta.test', 'Temp-pass-42');
    await again.post('/api/auth/password', { current: 'Temp-pass-42', next: PW, repeat: PW });
  });
  test('AUTH-08 sign-out ends the session', async () => {
    const a = await signIn('admin@alpha.test');
    await a.post('/api/auth/logout');
    assert.equal((await a.get('/api/auth/me')).status, 401);
  });
});

describe('Super Admin routes', () => {
  test('SA-01 clinic admin opening a Super Admin URL gets 403', async () => {
    const a = await signIn('admin@alpha.test');
    for (const p of ['/api/super-admin/clinics', '/api/super-admin/overview', '/api/super-admin/auth/me']) {
      const r = await a.get(p);
      assert.equal(r.status, 403, p);
      assert.equal(r.data.code, 'wrong_portal');
    }
  });
  test('SA-02 the super admin cannot open clinic data', async () => {
    const s = await signInSuper();
    for (const p of ['/api/patients', '/api/appointments', '/api/settings', '/api/dashboard/today']) assert.equal((await s.get(p)).status, 401, p);
  });
  test('SA-03 create clinic → its admin signs in → clinic starts empty with default branding', async () => {
    const s = await signInSuper();
    const r = await s.post('/api/super-admin/clinics', { name: 'Gamma Clinic', slug: 'gamma', adminName: 'Gamma Admin', adminEmail: 'admin@gamma.test', adminPassword: 'Gamma-temp-1' });
    assert.equal(r.status, 201);
    assert.equal(r.data.admin.isPrimaryAdmin, true);
    assert.ok(!('temporaryPassword' in r.data));
    const g = await signIn('admin@gamma.test', 'Gamma-temp-1');
    const me = await g.get('/api/auth/me');
    assert.equal(me.data.user.mustChangePassword, true);
    assert.equal(me.data.brand.colors.primary, '#082F6B');
    const blocked = await g.get('/api/patients');
    assert.equal(blocked.status, 403, 'temporary password must be changed first');
    assert.equal(blocked.data.code, 'password_change');
    assert.equal((await g.post('/api/auth/password', { current: 'Gamma-temp-1', next: 'Gamma-New-Pass-1', repeat: 'Gamma-New-Pass-1' })).status, 200);
    assert.equal((await g.get('/api/patients')).data.total, 0, 'this session keeps working after the change');
    const brand = await g.put('/api/settings/branding', { primary: '#0E6E6E', secondary: '#083D3D', accent: '#F59E0B', mode: 'light' });
    assert.equal(brand.status, 200);
    assert.equal((await g.get('/api/auth/me')).data.brand.colors.primary, '#0E6E6E');
    assert.equal((await client('gamma').get('/api/public/site')).data.brand.colors.primary, '#0E6E6E');
  });
  test('SA-04 slug rules: reserved and duplicate addresses are refused', async () => {
    const s = await signInSuper();
    assert.equal((await s.post('/api/super-admin/clinics', { name: 'X', slug: 'admin', adminName: 'A B', adminEmail: 'x1@x.test', adminPassword: 'Temp-pass-1' })).status, 400);
    assert.equal((await s.post('/api/super-admin/clinics', { name: 'Xx', slug: 'alpha', adminName: 'A B', adminEmail: 'x2@x.test', adminPassword: 'Temp-pass-1' })).status, 409);
  });
  test('SA-05 suspend → clinic cannot sign in, gets the suspended message, website offline; activate restores', async () => {
    const s = await signInSuper();
    const id = String(ids.B.clinic._id);
    const b = await signIn('admin@beta.test');
    await s.post(`/api/super-admin/clinics/${id}/status`, { status: 'suspended', reason: 'Test' });
    const r = await client().post('/api/auth/login', { email: 'admin@beta.test', password: PW });
    assert.equal(r.status, 403);
    assert.equal(r.data.error, 'This clinic is suspended. Please contact support.');
    assert.equal(r.data.code, 'suspended');
    assert.equal((await b.get('/api/auth/me')).status, 403, 'an open session is cut off too');
    assert.equal((await client('beta').get('/api/public/site')).status, 503);
    await s.post(`/api/super-admin/clinics/${id}/status`, { status: 'active' });
    assert.equal((await client('beta').get('/api/public/site')).status, 200);
  });
  test('SA-07 deleting a clinic closes it but keeps its medical records', async () => {
    const s = await signInSuper();
    const r = await s.post('/api/super-admin/clinics', { name: 'Delta Clinic', slug: 'delta', adminName: 'Delta Admin', adminEmail: 'admin@delta.test', adminPassword: 'Delta-temp-1' });
    const cid = r.data.clinic.id;
    await M.Patient.create({ clinic: cid, name: 'Kept Patient', phone: '03005550000' });
    assert.equal((await s.del(`/api/super-admin/clinics/${cid}`, { confirm: 'wrong' })).status, 400);
    assert.equal((await s.del(`/api/super-admin/clinics/${cid}`, { confirm: 'delta' })).status, 200);
    assert.equal(await M.Patient.countDocuments({ clinic: cid }), 1, 'patient record kept');
    assert.ok(!(await s.get('/api/super-admin/clinics')).data.some((c) => c.id === cid), 'hidden from the list');
    assert.equal((await client().post('/api/auth/login', { email: 'admin@delta.test', password: 'Delta-temp-1' })).status, 403, 'accounts stop working');
    assert.equal((await client('delta').get('/api/public/site')).status, 404, 'address is freed');
  });
  test('SA-06 modules are set by the super admin only; switching one off blocks it at once', async () => {
    const s = await signInSuper();
    const a = await signIn('admin@alpha.test');
    const id = String(ids.A.clinic._id);
    assert.equal((await a.put('/api/settings/modules', { reports: false })).status, 400);
    const mods = Object.fromEntries((await s.get(`/api/super-admin/clinics/${id}`)).data.modules.map((m) => [m.key, m.on]));
    await s.put(`/api/super-admin/clinics/${id}/modules`, { ...mods, reports: false });
    assert.equal((await a.get('/api/reports/overview')).status, 403);
    await s.put(`/api/super-admin/clinics/${id}/modules`, mods);
    assert.equal((await a.get('/api/reports/overview')).status, 200);
  });
});

describe('Clinic data isolation', () => {
  test('ISO-01 lists only contain the own clinic', async () => {
    const b = await signIn('admin@beta.test');
    const appts = (await b.get('/api/appointments?range=all')).data.items;
    assert.ok(appts.length > 0 && appts.every((x) => x.id !== String(ids.A.appt._id)));
    assert.ok((await b.get('/api/patients')).data.items.every((p) => p.id !== String(ids.A.patient._id)));
    assert.ok((await b.get('/api/staff')).data.every((u) => u.email.endsWith('@beta.test')));
    assert.ok((await b.get('/api/messages')).data.length === 1);
  });
  test('ISO-02 another clinic’s ID in the URL gets 403 for every record type', async () => {
    const b = await signIn('admin@beta.test');
    const A = ids.A;
    const cases = [
      ['GET', `/api/appointments/${A.appt._id}`],
      ['POST', `/api/appointments/${A.appt._id}/actions/approve`],
      ['POST', `/api/appointments/${A.appt._id}/notes`, { text: 'x' }],
      ['GET', `/api/patients/${A.patient._id}`],
      ['PATCH', `/api/patients/${A.patient._id}`, { notes: 'x' }],
      ['PATCH', `/api/doctors/${A.doctor._id}`, { name: 'Hacked' }],
      ['PUT', `/api/doctors/${A.doctor._id}/hours`, { hours: [] }],
      ['PATCH', `/api/treatments/${A.treatment._id}`, { fee: 1 }],
      ['PATCH', `/api/staff/${A.users[1]._id}`, { active: false }],
    ];
    for (const [m, p, body] of cases) {
      const r = await b.raw(m, p, body);
      assert.equal(r.status, 403, `${m} ${p}`);
    }
    assert.equal((await M.Doctor.findById(A.doctor._id).lean()).name, 'Dr. Test', 'nothing changed');
  });
  test('ISO-03 another clinic’s IDs in the request body are refused', async () => {
    const b = await signIn('admin@beta.test');
    const r = await b.post('/api/appointments', { patientId: String(ids.A.patient._id), doctorId: String(ids.A.doctor._id), treatmentId: String(ids.B.treatment._id), date: '2030-01-09', time: '10:00', source: 'Phone' });
    assert.ok(r.status >= 400 && r.status < 500);
    assert.equal(await M.Appointment.countDocuments({ clinic: ids.B.clinic._id, date: '2030-01-09' }), 0);
  });
  test('ISO-04 one clinic’s website cannot book another clinic’s doctor', async () => {
    const r = await client('beta').post('/api/public/booking-requests', { name: 'Web Person', phone: '03009998888', doctorId: String(ids.A.doctor._id), treatmentId: String(ids.A.treatment._id), date: '2030-01-10', time: '09:00' });
    assert.equal(r.status, 400);
  });
  test('ISO-05 a forged token role is refused', async () => {
    const jwt = (await import('jsonwebtoken')).default;
    const rec = ids.A.users[1];
    const token = jwt.sign({ sub: String(rec._id), role: 'clinic_admin', clinic: String(rec.clinic), portal: 'clinic' }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const r = await fetch(`${base}/api/settings`, { headers: { 'X-HMS-Client': 'web', Cookie: `hms_session=${token}` } });
    assert.equal(r.status, 401);
  });
});

describe('Roles and permissions', () => {
  test('ROLE-01 receptionist: appointments yes; settings, reports, staff, audit log no', async () => {
    const r = await signIn('rec@alpha.test');
    assert.equal((await r.get('/api/appointments')).status, 200);
    for (const p of ['/api/settings', '/api/reports/overview', '/api/activity']) assert.equal((await r.get(p)).status, 403, p);
    assert.equal((await r.post('/api/staff', { name: 'New Person', email: 'n@alpha.test', role: 'clinic_admin' })).status, 403);
    assert.equal((await r.post(`/api/patients/${ids.A.patient._id}/erase`, { confirmName: 'Test Patient' })).status, 403);
  });
  test('ROLE-02 lab technician sees no bookings anywhere', async () => {
    const l = await signIn('lab@alpha.test');
    assert.equal((await l.get('/api/appointments')).status, 403);
    const t = (await l.get('/api/dashboard/today')).data;
    assert.equal(t.appointments.length + t.requestCount, 0);
  });
  test('ROLE-03 clinic admin edits a role; change applies straight away; reset restores', async () => {
    const a = await signIn('admin@alpha.test');
    const r = await signIn('rec@alpha.test');
    const roles = (await a.get('/api/staff/roles')).data.roles;
    assert.equal(roles.length, 7);
    const perms = roles.find((x) => x.key === 'receptionist').permissions.filter((p) => p !== 'appointments.view');
    assert.equal((await a.put('/api/staff/roles/receptionist', { permissions: perms })).status, 200);
    assert.equal((await r.get('/api/appointments')).status, 403);
    assert.equal((await r.put('/api/staff/roles/receptionist', { permissions: null })).status, 403, 'staff cannot change roles');
    assert.equal((await a.put('/api/staff/roles/clinic_admin', { permissions: [] })).status, 403, 'clinic admin keeps full access');
    await a.put('/api/staff/roles/receptionist', { permissions: null });
    assert.equal((await r.get('/api/appointments')).status, 200);
  });
});

describe('Validation and edge cases', () => {
  test('VAL-01 patient: bad phone, empty name, very long name, bad email are refused', async () => {
    const a = await signIn('admin@alpha.test');
    for (const body of [{ name: 'Ali Khan', phone: '12345' }, { name: '', phone: '03001231231' }, { name: 'A'.repeat(500), phone: '03001231231' }, { name: 'Ali Khan', phone: '03001231231', email: 'not-an-email' }, {}]) {
      const r = await a.post('/api/patients', body);
      assert.equal(r.status, 400, JSON.stringify(body).slice(0, 60));
      assert.ok(r.data.fields);
    }
  });
  test('VAL-02 duplicate patient (same name and phone) is refused; family members may share a phone', async () => {
    const a = await signIn('admin@alpha.test');
    assert.equal((await a.post('/api/patients', { name: 'Test Patient', phone: '03001111111' })).status, 409);
    assert.equal((await a.post('/api/patients', { name: 'Test Patient Junior', phone: '03001111111' })).status, 201);
  });
  test('VAL-03 special characters are stored as text, not markup', async () => {
    const a = await signIn('admin@alpha.test');
    const name = `<img src=x onerror=alert(1)> O'Brien & "Sons"`;
    const r = await a.post('/api/patients', { name, phone: '03007654321' });
    assert.equal(r.status, 201);
    assert.equal((await a.get(`/api/patients/${r.data.id}`)).data.patient.name, name);
  });
  test('VAL-04 workflow: book → double booking refused → approve → arrive → pay → cancel refused', async () => {
    const a = await signIn('admin@alpha.test');
    const body = { patientId: String(ids.A.patient._id), doctorId: String(ids.A.doctor._id), treatmentId: String(ids.A.treatment._id), date: '2030-02-04', time: '11:00', source: 'Phone' };
    const made = await a.post('/api/appointments', body);
    assert.equal(made.status, 201, JSON.stringify(made.data));
    assert.notEqual(made.data.ref, 'BK-1001', 'skips a reference that already exists');
    assert.equal((await a.post('/api/appointments', body)).status, 409, 'double booking');
    const id = made.data.id;
    assert.equal((await a.post(`/api/appointments/${id}/actions/approve`)).status, 409, 'already confirmed');
    assert.equal((await a.post(`/api/appointments/${id}/actions/arrive`)).status, 409, 'no check-in before the day of the visit');
    assert.equal((await a.post(`/api/appointments/${id}/actions/complete`)).status, 200);
    assert.equal((await a.post(`/api/appointments/${id}/payment`, { amount: -5, method: 'Cash' })).status, 400, 'negative amount');
    assert.equal((await a.post(`/api/appointments/${id}/payment`, { amount: 2500, method: 'Bitcoin' })).status, 400, 'unknown method');
    const paid = await a.post(`/api/appointments/${id}/payment`, { amount: 2500, method: 'Cash' });
    assert.equal(paid.data.appointment.payment.status, 'paid');
    assert.equal((await a.post(`/api/appointments/${id}/payment`, { amount: 2500, method: 'Cash' })).status, 409, 'paid twice');
    assert.equal((await a.post(`/api/appointments/${id}/actions/cancel`)).status, 409, 'cannot cancel a completed visit');
  });
  test('VAL-05 booking in the past or outside hours is refused', async () => {
    const a = await signIn('admin@alpha.test');
    const base2 = { patientId: String(ids.A.patient._id), doctorId: String(ids.A.doctor._id), treatmentId: String(ids.A.treatment._id), source: 'Phone' };
    assert.equal((await a.post('/api/appointments', { ...base2, date: '2020-01-06', time: '10:00' })).status, 409);
    assert.equal((await a.post('/api/appointments', { ...base2, date: '2030-02-04', time: '23:00' })).status, 409);
  });
  test('VAL-06 list limits and bad ids', async () => {
    const a = await signIn('admin@alpha.test');
    assert.equal((await a.get('/api/appointments?limit=100000')).status, 400);
    assert.equal((await a.get('/api/appointments/not-an-id')).status, 400);
    assert.equal((await a.get('/api/appointments/aaaaaaaaaaaaaaaaaaaaaaaa')).status, 404);
  });
  test('VAL-07 uploads: SVG disguised as PNG and oversized files are refused', async () => {
    const a = await signIn('admin@alpha.test');
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    assert.equal((await a.raw('POST', '/api/settings/images/logo', svg)).status, 400);
    const png = new Uint8Array(1024 * 1024 + 10);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal((await a.raw('POST', '/api/settings/images/logo', png)).status, 400);
    const ok = await a.raw('POST', '/api/settings/images/logo', png.slice(0, 64));
    assert.equal(ok.status, 201);
    const img = await fetch(base + ok.data.images.logo);
    assert.equal(img.headers.get('content-type'), 'image/png');
    assert.equal(img.headers.get('x-content-type-options'), 'nosniff');
  });
  test('VAL-08 settings: bad colour, non-Google map link and javascript: social link are refused', async () => {
    const a = await signIn('admin@alpha.test');
    assert.equal((await a.put('/api/settings/branding', { primary: 'red', secondary: '#000000', accent: '#000000', mode: 'light' })).status, 400);
    const contact = { whatsapp: '', phones: [], email: '', address: '', mapUrl: 'https://evil.example/maps', social: { facebook: '', instagram: '', tiktok: '', youtube: '' } };
    assert.equal((await a.put('/api/settings/contact', contact)).status, 400);
    assert.equal((await a.put('/api/settings/contact', { ...contact, mapUrl: '', social: { ...contact.social, facebook: 'javascript:alert(1)' } })).status, 400);
  });
  test('VAL-09 public website: honeypot field blocks bots', async () => {
    const r = await client('alpha').post('/api/public/messages', { name: 'Bot', body: 'Buy now buy now', company: 'spam inc' });
    assert.equal(r.status, 400);
  });
});

describe('No sensitive data in responses', () => {
  test('SEC-01 no password hashes or image data in any list', async () => {
    const a = await signIn('admin@alpha.test');
    const s = await signInSuper();
    const bodies = await Promise.all([a.get('/api/staff'), a.get('/api/auth/me'), a.get('/api/settings'), s.get('/api/super-admin/clinics'), s.get(`/api/super-admin/clinics/${ids.A.clinic._id}`), client('alpha').get('/api/public/site')]);
    for (const b of bodies) {
      const t = JSON.stringify(b.data);
      assert.ok(!/passwordHash|\$2[aby]\$|"data":"[A-Za-z0-9+/]{40}/.test(t));
    }
  });
});

/* ---------------- Phase 2: patients, OPD queue, consultations ---------------- */
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(64).fill(0)]);

describe('Phase 2: patient registration', () => {
  test('P2-01 registration gives MR numbers and checks CNIC, age and duplicates', async () => {
    const a = await signIn('admin@alpha.test');
    const one = await a.post('/api/patients', { name: 'Hassan Ali', guardianName: 'Ali Raza', guardianRelation: 'Father', cnic: '35202-1234567-1', phone: '0321 5550001', ageYears: 40, bloodGroup: 'B+', allergies: ['Penicillin'], conditions: ['Hypertension'] });
    assert.equal(one.status, 201, JSON.stringify(one.data));
    assert.match(one.data.mrNumber, /^MR-\d{6}$/);
    assert.equal(one.data.cnic, '35202-1234567-1');
    assert.equal(one.data.dobEstimated, true);
    assert.ok(one.data.age >= 39 && one.data.age <= 40);
    assert.deepEqual(one.data.allergies, ['Penicillin']);
    const two = await a.post('/api/patients', { name: 'Hina Ali', phone: '03215550001' });
    assert.equal(two.status, 201, 'a family member may share the phone');
    assert.notEqual(two.data.mrNumber, one.data.mrNumber);
    assert.equal(Number(two.data.mrNumber.slice(3)), Number(one.data.mrNumber.slice(3)) + 1, 'MR numbers run in order');
    assert.equal((await a.post('/api/patients', { name: 'Someone', phone: '03215550002', cnic: '3520212345671' })).status, 409, 'same CNIC');
    assert.equal((await a.post('/api/patients', { name: 'Someone', phone: '03215550002', cnic: '12345' })).status, 400, 'short CNIC');
    assert.equal((await a.post('/api/patients', { name: 'Someone', phone: '03215550002', dob: '2999-01-01' })).status, 400, 'birth date in the future');
    assert.equal((await a.post('/api/patients', { name: 'Someone', phone: '03215550002', ageYears: 300 })).status, 400, 'impossible age');
    ids.hassan = one.data.id;
  });

  test('P2-02 search finds patients by MR number, CNIC, phone and name', async () => {
    const a = await signIn('rec@alpha.test');
    const p = (await a.get(`/api/patients/${ids.hassan}`)).data.patient;
    for (const q of [p.mrNumber, p.mrNumber.toLowerCase().replace('-', ''), '1234567', '5550001', 'hassan']) {
      const r = await a.get(`/api/patients?q=${encodeURIComponent(q)}`);
      assert.ok(r.data.items.some((x) => x.id === ids.hassan), `search "${q}"`);
    }
    const b = await signIn('admin@beta.test');
    assert.equal((await b.get(`/api/patients?q=${p.mrNumber}`)).data.items.some((x) => x.id === ids.hassan), false, 'other clinic does not see the patient');
  });

  test('P2-03 patient photos and documents are private', async () => {
    const a = await signIn('admin@alpha.test');
    const up = await a.raw('POST', `/api/patients/${ids.hassan}/photo`, PNG);
    assert.equal(up.status, 201, JSON.stringify(up.data));
    const p = await M.Patient.findById(ids.hassan).lean();
    assert.equal((await client('alpha').get(`/api/assets/${p.photo}`)).status, 404, 'not on the public image address');
    assert.equal((await a.get(`/api/patients/${ids.hassan}/photo`)).status, 200);
    assert.equal((await client('alpha').get(`/api/patients/${ids.hassan}/photo`)).status, 401, 'needs sign-in');
    const b = await signIn('admin@beta.test');
    assert.equal((await b.get(`/api/patients/${ids.hassan}/photo`)).status, 403, 'other clinic');
    const doc = await a.raw('POST', `/api/patients/${ids.hassan}/documents?title=Old%20report&kind=Report`, PNG);
    assert.equal(doc.status, 201);
    assert.equal((await a.get(`/api/patients/${ids.hassan}`)).data.documents.length, 1);
    const bad = await a.raw('POST', `/api/patients/${ids.hassan}/documents?title=Script&kind=Other`, new TextEncoder().encode('<script>alert(1)</script>'));
    assert.equal(bad.status, 400, 'only PDF or images');
  });

  test('P2-04 soft delete hides a patient but keeps the record', async () => {
    const a = await signIn('admin@alpha.test');
    const p = await a.post('/api/patients', { name: 'Duplicate Entry', phone: '03215550009' });
    assert.equal((await signIn('rec@alpha.test')).del ? (await (await signIn('rec@alpha.test')).del(`/api/patients/${p.data.id}`, { reason: 'duplicate' })).status : 0, 403, 'receptionist cannot delete');
    assert.equal((await a.del(`/api/patients/${p.data.id}`, { reason: 'Registered twice' })).status, 200);
    assert.equal((await a.get(`/api/patients/${p.data.id}`)).status, 404);
    assert.ok(await M.Patient.findById(p.data.id), 'record kept in the database');
  });
});

describe('Phase 2: OPD queue and consultation', () => {
  test('P2-05 walk-ins get tokens in order; the same patient cannot queue twice', async () => {
    const r = await signIn('rec@alpha.test');
    const A = ids.A;
    const w1 = await r.post('/api/opd/walkin', { patientId: String(A.patient._id), doctorId: String(A.doctor._id), treatmentId: String(A.treatment._id) });
    assert.equal(w1.status, 201, JSON.stringify(w1.data));
    assert.equal(w1.data.status, 'arrived');
    assert.equal(w1.data.token, 1);
    const w2 = await r.post('/api/opd/walkin', { patientId: ids.hassan, doctorId: String(A.doctor._id), treatmentId: String(A.treatment._id) });
    assert.equal(w2.data.token, 2);
    assert.equal((await r.post('/api/opd/walkin', { patientId: ids.hassan, doctorId: String(A.doctor._id), treatmentId: String(A.treatment._id) })).status, 409);
    const w3 = await r.post('/api/opd/walkin', { patientId: ids.hassan, doctorId: String(A.otherDoctor._id), treatmentId: String(A.treatment._id) });
    assert.equal(w3.data.token, 1, 'tokens count per doctor');
    ids.w1 = w1.data.id;
    ids.w2 = w2.data.id;
    ids.w3 = w3.data.id;
  });

  test('P2-06 a doctor sees only their own queue; reception sees everyone', async () => {
    const d = await signIn('doc@alpha.test');
    const mine = await d.get(`/api/opd/queue?doctor=${ids.A.otherDoctor._id}`);
    assert.equal(mine.data.mine, true);
    assert.ok(mine.data.items.every((a) => a.doctor.id === String(ids.A.doctor._id)), 'asking for another doctor still shows only their own');
    const all = await (await signIn('rec@alpha.test')).get('/api/opd/queue');
    assert.ok(all.data.items.some((a) => a.doctor.id === String(ids.A.otherDoctor._id)));
    const list = await d.get('/api/appointments?range=all&limit=200');
    assert.ok(list.data.items.length && list.data.items.every((a) => a.doctor.id === String(ids.A.doctor._id)), 'appointments list is scoped too');
    assert.equal((await d.get(`/api/appointments/${ids.w3}`)).status, 404, 'another doctor’s appointment');
    const board = await (await signIn('rec@alpha.test')).get('/api/opd/display');
    assert.equal(board.status, 200);
    assert.ok(board.data.board.every((b) => b.next.every((n) => n.name.split(' ').length <= 2 && !/\d{5}/.test(n.name))), 'waiting screen shows short names only');
  });

  test('P2-07 who may write what: nurse records vitals, only the doctor writes and signs', async () => {
    const n = await signIn('nurse@alpha.test');
    const v = await n.put(`/api/emr/visit/${ids.w1}/vitals`, { vitals: { bpSys: 130, bpDia: 85, weightKg: 80, heightCm: 180, tempC: 37 } });
    assert.equal(v.status, 200, JSON.stringify(v.data));
    assert.equal(v.data.encounter.vitals.bmi, 24.7);
    assert.equal((await n.put(`/api/emr/visit/${ids.w1}/vitals`, { vitals: { tempC: 80 } })).status, 400, 'impossible temperature');
    assert.equal((await n.put(`/api/emr/visit/${ids.w1}`, { complaint: 'x' })).status, 403, 'nurse cannot write the consultation');
    const rec = await signIn('rec@alpha.test');
    assert.equal((await rec.get(`/api/emr/visit/${ids.w1}`)).status, 403, 'reception cannot read clinical notes');
    const lab = await signIn('lab@alpha.test');
    assert.equal((await lab.get('/api/emr/icd?q=fever')).status, 403);
    const d = await signIn('doc@alpha.test');
    const other = await d.get(`/api/emr/visit/${ids.w3}`);
    assert.equal(other.status, 403, 'another doctor’s patient');
    assert.equal(other.data.code, 'not_yours');
  });

  test('P2-08 consultation: draft, prescription, sign, then locked', async () => {
    const d = await signIn('doc@alpha.test');
    const empty = await d.post(`/api/emr/visit/${ids.w2}/sign`);
    assert.equal(empty.status, 400, 'nothing written yet');
    const save = await d.put(`/api/emr/visit/${ids.w2}`, {
      complaint: 'Headache for two days',
      diagnoses: [{ code: 'R51', text: 'Headache' }],
      rx: { items: [{ name: 'Paracetamol', strength: '500 mg', form: 'Tablet', dose: '1 tablet', frequency: 'Three times a day', timing: 'After meals', durationDays: 3, instructionsUr: 'دن میں تین بار' }], advice: 'Rest' },
      followUpDate: '2099-01-01',
    });
    assert.equal(save.status, 200, JSON.stringify(save.data));
    assert.equal(save.data.appointmentStatus, 'consult', 'opening the consultation moves the patient in');
    assert.equal((await d.put(`/api/emr/visit/${ids.w2}`, { followUpDate: '2000-01-01' })).status, 400, 'follow-up in the past');
    assert.equal((await d.put(`/api/emr/visit/${ids.w2}`, { rx: { items: [{ name: 'X'.repeat(500) }] } })).status, 400);
    const signed = await d.post(`/api/emr/visit/${ids.w2}/sign`);
    assert.equal(signed.status, 200, JSON.stringify(signed.data));
    assert.match(signed.data.encounter.rx.number, /^RX-\d+$/);
    assert.equal(signed.data.appointment.status, 'done');
    assert.equal((await d.put(`/api/emr/visit/${ids.w2}`, { complaint: 'changed' })).status, 409, 'signed records are locked');
    assert.equal((await d.post(`/api/emr/encounters/${signed.data.encounter.id}/printed`, { via: 'print' })).status, 200);
    const hist = await (await signIn('admin@alpha.test')).get(`/api/patients/${ids.hassan}`);
    assert.equal(hist.data.encounters[0].rx.items[0].instructionsUr, 'دن میں تین بار', 'Urdu instructions kept');
    const rec = await (await signIn('rec@alpha.test')).get(`/api/patients/${ids.hassan}`);
    assert.equal(rec.data.encounters.length, 0, 'reception does not get clinical notes in patient history');
    const b = await signIn('admin@beta.test');
    assert.equal((await b.get(`/api/emr/encounters/${signed.data.encounter.id}`)).status, 403, 'other clinic');
  });

  test('P2-09 check-in only on the day; consultation needs check-in', async () => {
    const a = await signIn('admin@alpha.test');
    assert.equal((await a.post(`/api/appointments/${ids.A.appt._id}/actions/approve`)).status, 200);
    assert.equal((await a.post(`/api/appointments/${ids.A.appt._id}/actions/arrive`)).status, 409);
    assert.equal((await a.put(`/api/emr/visit/${ids.A.appt._id}`, { complaint: 'x' })).status, 409, 'not checked in');
  });

  test('P2-10 doctor leave blocks bookings and walk-ins', async () => {
    const a = await signIn('admin@alpha.test');
    const doc = String(ids.A.doctor._id);
    const l = await a.post(`/api/doctors/${doc}/leaves`, { from: '2030-03-01', to: '2030-03-03', reason: 'Conference' });
    assert.equal(l.status, 201, JSON.stringify(l.data));
    assert.equal((await a.post(`/api/doctors/${doc}/leaves`, { from: '2030-03-03', to: '2030-03-05' })).status, 409, 'overlap');
    assert.equal((await a.post(`/api/doctors/${doc}/leaves`, { from: '2030-03-05', to: '2030-03-01' })).status, 400, 'end before start');
    const book = await a.post('/api/appointments', { patientId: ids.hassan, doctorId: doc, treatmentId: String(ids.A.treatment._id), date: '2030-03-02', time: '10:00' });
    assert.equal(book.status, 409, 'no bookings on leave days');
    assert.equal((await a.del(`/api/doctors/${doc}/leaves/2030-03-01`)).status, 200);
    const tz = (await M.ClinicSettings.findOne({ clinic: ids.A.clinic._id }).lean())?.regional?.timezone || 'Asia/Karachi';
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
    await a.post(`/api/doctors/${String(ids.A.otherDoctor._id)}/leaves`, { from: today, to: today });
    const w = await a.post('/api/opd/walkin', { patientId: String(ids.A.patient._id), doctorId: String(ids.A.otherDoctor._id), treatmentId: String(ids.A.treatment._id) });
    assert.equal(w.status, 409, 'walk-in to a doctor on leave');
  });

  test('P2-11 ICD-10 and medicine search, templates', async () => {
    const d = await signIn('doc@alpha.test');
    assert.ok((await d.get('/api/emr/icd?q=hypert')).data.items.some((x) => x.code === 'I10'));
    assert.ok((await d.get('/api/emr/icd?q=J45')).data.items.some((x) => x.text === 'Asthma'));
    const meds = await d.get('/api/emr/medicines?q=amox');
    assert.ok(meds.data.items.length && meds.data.items.every((m) => /amox/i.test(m.name)));
    assert.ok(meds.data.frequencies.some((f) => f.ur));
    const t = await d.post('/api/emr/templates', { name: 'Headache', items: [{ name: 'Paracetamol', dose: '1 tablet', frequency: 'When needed' }] });
    assert.equal(t.status, 201);
    assert.ok((await d.get('/api/emr/templates')).data.templates.some((x) => x.name === 'Headache'));
  });

  test('P2-12 switching the EMR module off blocks it on the server', async () => {
    const s = await signInSuper();
    const mods = Object.fromEntries((await s.get(`/api/super-admin/clinics/${ids.A.clinic._id}`)).data.modules.map((m) => [m.key, m.on]));
    assert.equal(mods.emr, true, 'phase 2 modules are on for clinics by default');
    const off = await s.put(`/api/super-admin/clinics/${ids.A.clinic._id}/modules`, { ...mods, emr: false });
    assert.equal(off.status, 200, JSON.stringify(off.data));
    const d = await signIn('doc@alpha.test');
    const r = await d.get('/api/emr/icd?q=a');
    assert.equal(r.status, 403);
    assert.ok(!(await d.get('/api/auth/me')).data.user.permissions.some((x) => x.startsWith('emr.')), 'EMR permissions removed while off');
    await s.put(`/api/super-admin/clinics/${ids.A.clinic._id}/modules`, mods);
  });
});

/* ---------------- Phase 3: laboratory ---------------- */
describe('Phase 3: laboratory', () => {
  test('P3-01 test menu: load the standard list; only lab staff and admins change it', async () => {
    const a = await signIn('admin@alpha.test');
    const loaded = await a.post('/api/lab/tests/standard');
    assert.equal(loaded.status, 201);
    assert.ok(loaded.data.added >= 10);
    assert.equal((await a.post('/api/lab/tests/standard')).data.added, 0, 'loading twice adds nothing');
    const rec = await signIn('rec@alpha.test');
    assert.equal((await rec.post('/api/lab/tests', { code: 'X1', name: 'Test', price: 100, parameters: [{ name: 'A' }] })).status, 403);
    assert.equal((await a.post('/api/lab/tests', { code: 'cbc', name: 'Duplicate', price: 1, parameters: [{ name: 'A' }] })).status, 409, 'codes are unique per clinic');
    assert.equal((await a.post('/api/lab/tests', { code: 'BAD', name: 'No params', price: 1, parameters: [] })).status, 400);
    const tests = (await a.get('/api/lab/tests')).data;
    ids.cbc = tests.find((t) => t.code === 'CBC').id;
    ids.ns1 = tests.find((t) => t.code === 'NS1').id;
    assert.equal(tests.find((t) => t.code === 'CBC').parameters[0].refText, '12–17');
  });

  test('P3-02 a doctor orders tests; the order is billed once', async () => {
    const d = await signIn('doc@alpha.test');
    const o = await d.post('/api/lab/orders', { patientId: ids.hassan, testIds: [ids.cbc, ids.ns1], priority: 'urgent' });
    assert.equal(o.status, 201, JSON.stringify(o.data));
    assert.match(o.data.ref, /^LAB-\d+$/);
    assert.equal(o.data.billed, true);
    assert.equal(o.data.total, 1200 + 2200);
    ids.lab = o.data.id;
    const inv = await (await signIn('acc@alpha.test')).get(`/api/billing/invoices?patient=${ids.hassan}`);
    assert.ok(inv.data.items.some((i) => i.items.some((it) => it.kind === 'lab' && it.refId === ids.lab)));
    assert.equal((await d.post('/api/lab/orders', { patientId: ids.hassan, testIds: ['0'.repeat(24)] })).status, 400, 'unknown test');
  });

  test('P3-03 collect → results with flags → verify → locked; report check by QR code', async () => {
    const lab = await signIn('lab@alpha.test');
    assert.equal((await lab.put(`/api/lab/orders/${ids.lab}/results`, { items: [] })).status, 400);
    const o0 = (await lab.get(`/api/lab/orders/${ids.lab}`)).data;
    const cbc = o0.items.find((i) => i.code === 'CBC');
    const ns1 = o0.items.find((i) => i.code === 'NS1');
    const pre = await lab.put(`/api/lab/orders/${ids.lab}/results`, { items: [{ itemId: cbc.id, results: [{ name: 'Haemoglobin', value: '9.8' }] }] });
    assert.equal(pre.status, 409, 'collect first ' + JSON.stringify(pre.data) + cbc.id);
    assert.equal((await lab.post(`/api/lab/orders/${ids.lab}/collect`)).data.status, 'collected');
    assert.equal((await lab.put(`/api/lab/orders/${ids.lab}/results`, { items: [{ itemId: cbc.id, results: [{ name: 'Haemoglobin', value: 'low' }] }] })).status, 400, 'numbers only');
    assert.equal((await lab.put(`/api/lab/orders/${ids.lab}/results`, { items: [{ itemId: ns1.id, results: [{ name: 'Dengue NS1', value: 'Maybe' }] }] })).status, 400, 'choices only');
    const full = cbc.parameters.map((p) => ({ name: p.name, value: p.name === 'Haemoglobin' ? '9.8' : p.name === 'Platelets' ? '95' : '50' }));
    const r1 = await lab.put(`/api/lab/orders/${ids.lab}/results`, { items: [{ itemId: cbc.id, results: full }] });
    assert.equal(r1.status, 200, JSON.stringify(r1.data));
    assert.equal(r1.data.status, 'in_progress');
    const hb = r1.data.items.find((i) => i.code === 'CBC').results.find((x) => x.name === 'Haemoglobin');
    assert.equal(hb.flag, 'L');
    const rec = await signIn('rec@alpha.test');
    assert.equal((await rec.put(`/api/lab/orders/${ids.lab}/results`, { items: [{ itemId: ns1.id, results: [{ name: 'Dengue NS1', value: 'Positive' }] }] })).status, 403, 'reception can’t enter results');
    const r2 = await lab.put(`/api/lab/orders/${ids.lab}/results`, { items: [{ itemId: ns1.id, results: [{ name: 'Dengue NS1', value: 'Positive' }] }] });
    assert.equal(r2.data.items.find((i) => i.code === 'NS1').results[0].flag, 'A');
    assert.equal(r2.data.status, 'resulted');
    const v = await lab.post(`/api/lab/orders/${ids.lab}/verify`);
    assert.equal(v.data.status, 'verified');
    assert.ok(v.data.verifyPath);
    assert.equal((await lab.put(`/api/lab/orders/${ids.lab}/results`, { items: [{ itemId: cbc.id, results: full }] })).status, 409, 'verified results are locked');
    const tokenPath = v.data.verifyPath.replace('/verify/', '/api/public/verify/');
    const pub = await client('alpha').get(tokenPath);
    assert.equal(pub.status, 200, JSON.stringify(pub.data));
    assert.equal(pub.data.genuine, true);
    assert.equal(pub.data.patient, 'H. A.');
    assert.ok(!JSON.stringify(pub.data).includes('9.8'), 'no results on the public check');
    assert.equal((await client('alpha').get('/api/public/verify/lab/ABCDEFGHIJKLMNOPQRST')).status, 404);
    assert.equal((await client('beta').get(tokenPath)).status, 404, 'another clinic’s address doesn’t find it');
    const b = await signIn('admin@beta.test');
    assert.equal((await b.get(`/api/lab/orders/${ids.lab}`)).status, 403);
  });
});

/* ---------------- Phase 4: billing ---------------- */
describe('Phase 4: billing', () => {
  test('P4-01 bill a visit with a discount; part payment; the visit shows paid when settled', async () => {
    const rec = await signIn('rec@alpha.test');
    const ub = await rec.get(`/api/billing/unbilled/${ids.hassan}`);
    const visit = ub.data.items.find((i) => i.kind === 'consultation');
    assert.ok(visit, JSON.stringify(ub.data));
    assert.equal((await rec.post('/api/billing/invoices', { patientId: ids.hassan, items: [visit], discount: { percent: 10 } })).status, 400, 'discount needs a reason');
    const inv = await rec.post('/api/billing/invoices', { patientId: ids.hassan, items: [visit, { kind: 'procedure', description: 'Dressing', qty: 1, unitPrice: 500 }], discount: { percent: 10, reason: 'Staff family' }, payment: { amount: 1000, method: 'Cash' } });
    assert.equal(inv.status, 201, JSON.stringify(inv.data));
    assert.equal(inv.data.total, (2500 + 500) * 0.9);
    assert.equal(inv.data.status, 'partial');
    assert.equal((await rec.post(`/api/billing/invoices/${inv.data.id}/pay`, { amount: 99999, method: 'Cash' })).status, 409, 'no overpayment');
    assert.equal((await rec.post('/api/billing/invoices', { patientId: ids.hassan, items: [visit] })).status, 201, 'a visit line can repeat only through a new bill (not an order)');
    const paid = await rec.post(`/api/billing/invoices/${inv.data.id}/pay`, { amount: inv.data.balance, method: 'Card' });
    assert.equal(paid.data.status, 'paid');
    const appt = await rec.get(`/api/appointments/${visit.refId}`);
    assert.equal(appt.data.payment.status, 'paid');
    assert.equal((await rec.post(`/api/billing/invoices/${inv.data.id}/refund`, { amount: 100, method: 'Cash', note: 'Overcharged' })).status, 403, 'refunds need billing.delete');
    const acc = await signIn('acc@alpha.test');
    assert.equal((await acc.post(`/api/billing/invoices/${inv.data.id}/refund`, { amount: 100, method: 'Cash' })).status, 400, 'refund needs a reason');
    const ref = await acc.post(`/api/billing/invoices/${inv.data.id}/refund`, { amount: 100, method: 'Cash', note: 'Overcharged' });
    assert.equal(ref.data.refunded, 100);
    assert.equal((await acc.post(`/api/billing/invoices/${inv.data.id}/void`, { reason: 'Mistake' })).status, 409, 'refund payments before voiding');
    ids.inv = inv.data.id;
  });

  test('P4-02 advance deposit pays a bill; not more than is held', async () => {
    const rec = await signIn('rec@alpha.test');
    assert.equal((await rec.post('/api/billing/deposits', { patientId: ids.hassan, amount: 3000, method: 'Cash' })).status, 201);
    const inv = await rec.post('/api/billing/invoices', { patientId: ids.hassan, items: [{ kind: 'other', description: 'Nebulisation', unitPrice: 2000 }] });
    assert.equal((await rec.post(`/api/billing/invoices/${inv.data.id}/pay`, { amount: 2000, method: 'Advance deposit' })).data.status, 'paid');
    assert.equal((await rec.get(`/api/billing/unbilled/${ids.hassan}`)).data.deposit, 1000);
    const inv2 = await rec.post('/api/billing/invoices', { patientId: ids.hassan, items: [{ kind: 'other', description: 'Injection', unitPrice: 1500 }] });
    assert.equal((await rec.post(`/api/billing/invoices/${inv2.data.id}/pay`, { amount: 1500, method: 'Advance deposit' })).status, 409);
  });

  test('P4-03 cash session: open, take payments, close and count', async () => {
    const rec = await signIn('rec@alpha.test');
    assert.equal((await rec.post('/api/billing/session/open', { openingFloat: 5000 })).status, 201);
    assert.equal((await rec.post('/api/billing/session/open', { openingFloat: 0 })).status, 409);
    const inv = await rec.post('/api/billing/invoices', { patientId: ids.hassan, items: [{ kind: 'other', description: 'ECG', unitPrice: 1200 }], payment: { amount: 1200, method: 'Cash' } });
    assert.equal(inv.data.status, 'paid');
    const s = await rec.get('/api/billing/session');
    assert.equal(s.data.session.expected.Cash, 1200);
    const closed = await rec.post('/api/billing/session/close', { countedCash: 6100 });
    assert.equal(closed.data.session.expected['Cash in drawer'], 6200);
    assert.equal(closed.data.session.difference, -100);
    assert.equal((await rec.post('/api/billing/session/close', { countedCash: 0 })).status, 409);
  });

  test('P4-04 bills stay inside their clinic; lab staff see no bills', async () => {
    const b = await signIn('admin@beta.test');
    assert.equal((await b.get(`/api/billing/invoices/${ids.inv}`)).status, 403);
    assert.equal((await (await signIn('lab@alpha.test')).get('/api/billing/invoices')).status, 403);
  });
});

/* ---------------- Phase 5: pharmacy and inventory ---------------- */
describe('Phase 5: pharmacy and inventory', () => {
  test('P5-01 receive stock; expired batch refused; stock and alerts', async () => {
    const ph = await signIn('pharm@alpha.test');
    const ad = await signIn('admin@alpha.test');
    assert.equal((await ph.post('/api/pharmacy/items', { name: 'Brufen', form: 'Tablet', salePrice: 5 })).status, 403, 'prices and new medicines are the clinic admin’s');
    const it = await ad.post('/api/pharmacy/items', { name: 'Paracetamol', strength: '500 mg', form: 'Tablet', unit: 'tablet', salePrice: 2, reorderLevel: 50 });
    assert.equal(it.status, 201, JSON.stringify(it.data));
    ids.para = it.data.id;
    assert.equal((await ph.post('/api/pharmacy/suppliers', { name: 'Someone' })).status, 403, 'purchases are the clinic admin’s');
    const sup = await ad.post('/api/pharmacy/suppliers', { name: 'Muller & Phipps' });
    ids.supplier = sup.data.id;
    assert.equal((await ad.post('/api/pharmacy/receipts', { supplierId: sup.data.id, lines: [{ itemId: ids.para, batchNo: 'OLD1', expiry: '2020-01-01', qty: 10, costPrice: 1 }] })).status, 400, 'expired batch refused');
    const g = await ad.post('/api/pharmacy/receipts', { supplierId: sup.data.id, supplierInvoice: 'MP-7781', lines: [{ itemId: ids.para, batchNo: 'B-LATE', expiry: '2031-06-01', qty: 100, costPrice: 1 }, { itemId: ids.para, batchNo: 'B-SOON', expiry: '2030-01-01', qty: 20, costPrice: 1.2 }] });
    assert.equal(g.status, 201, JSON.stringify(g.data));
    const list = await ph.get('/api/pharmacy/items');
    const p = list.data.items.find((x) => x.id === ids.para);
    assert.equal(p.onHand, 120);
    assert.equal(p.low, false);
    assert.equal((await (await signIn('rec@alpha.test')).get('/api/pharmacy/items')).status, 403, 'reception has no pharmacy access');
  });

  test('P5-02 counter sale takes the earliest expiry first, bills and refuses short stock', async () => {
    const ph = await signIn('pharm@alpha.test');
    assert.equal((await ph.post('/api/pharmacy/sales', { patientId: ids.hassan, items: [{ itemId: ids.para, qty: 500 }] })).status, 409, 'short stock');
    const s = await ph.post('/api/pharmacy/sales', { patientId: ids.hassan, items: [{ itemId: ids.para, qty: 30 }], method: 'Cash' });
    assert.equal(s.status, 201, JSON.stringify(s.data));
    assert.deepEqual(s.data.items.map((i) => [i.batchNo, i.qty]), [['B-SOON', 20], ['B-LATE', 10]]);
    assert.equal(s.data.total, 60);
    const inv = await (await signIn('acc@alpha.test')).get(`/api/billing/invoices/${s.data.invoiceId}`);
    assert.equal(inv.data.status, 'paid');
    const after = (await ph.get(`/api/pharmacy/items/${ids.para}`)).data;
    assert.equal(after.item.onHand, 90);
    assert.ok(after.moves.some((m) => m.kind === 'sale' && m.qty === -20));
    ids.sale = s.data.id;
    ids.saleLine = s.data.items[0].id;
  });

  test('P5-03 returns put stock back and refund the bill', async () => {
    const ph = await signIn('pharm@alpha.test');
    assert.equal((await ph.post(`/api/pharmacy/sales/${ids.sale}/return`, { lines: [{ lineId: ids.saleLine, qty: 50 }], reason: 'Unused' })).status, 409, 'more than sold');
    const r = await ph.post(`/api/pharmacy/sales/${ids.sale}/return`, { lines: [{ lineId: ids.saleLine, qty: 5 }], reason: 'Unused strip' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.status, 'partly_returned');
    assert.equal((await ph.get(`/api/pharmacy/items/${ids.para}`)).data.item.onHand, 95);
    const inv = await (await signIn('acc@alpha.test')).get(`/api/billing/invoices/${r.data.invoiceId}`);
    assert.equal(inv.data.refunded, 10);
  });

  test('P5-04 dispensing a signed prescription, once', async () => {
    const ph = await signIn('pharm@alpha.test');
    const q = await ph.get('/api/pharmacy/prescriptions?days=30');
    const rx = q.data.find((e) => e.patient.id === ids.hassan);
    assert.ok(rx, 'Hassan’s signed prescription is waiting');
    assert.equal(rx.lines[0].match?.id, ids.para, 'matched to the catalog');
    assert.equal(rx.lines[0].qty, 9, '1 tablet × 3 a day × 3 days');
    const d = await ph.post('/api/pharmacy/sales', { patientId: ids.hassan, encounterId: rx.id, items: [{ itemId: ids.para, qty: rx.lines[0].qty }] });
    assert.equal(d.status, 201, JSON.stringify(d.data));
    assert.equal((await ph.post('/api/pharmacy/sales', { patientId: ids.hassan, encounterId: rx.id, items: [{ itemId: ids.para, qty: 1 }] })).status, 409, 'already dispensed');
    assert.equal((await ph.get('/api/pharmacy/prescriptions?days=30')).data.find((e) => e.id === rx.id).dispensed, true);
  });

  test('P5-05 inventory: adjust with a reason, issue to a ward, ledger', async () => {
    const a = await signIn('admin@alpha.test');
    const it = await a.post('/api/inventory/items', { name: 'Surgical gloves (M)', form: 'Supply', unit: 'box', reorderLevel: 5 });
    await a.post('/api/inventory/receipts', { lines: [{ itemId: it.data.id, batchNo: 'G1', expiry: '2030-01-01', qty: 8, costPrice: 900 }] });
    assert.equal((await a.post('/api/inventory/issue', { itemId: it.data.id, qty: 4, to: 'Ward A' })).status, 200);
    const detail = (await a.get(`/api/inventory/items/${it.data.id}`)).data;
    assert.equal(detail.item.onHand, 4);
    assert.equal(detail.item.low, true, 'at or under the reorder level');
    assert.equal((await a.post(`/api/inventory/batches/${detail.batches[0].id}/adjust`, { change: -10, reason: 'Count' })).status, 409, 'can’t go below zero');
    assert.equal((await a.post(`/api/inventory/batches/${detail.batches[0].id}/adjust`, { change: -1 })).status, 400, 'reason needed');
    assert.equal((await a.post(`/api/inventory/batches/${detail.batches[0].id}/adjust`, { change: -1, reason: 'Torn box' })).status, 200);
    assert.equal((await a.get(`/api/pharmacy/items/${it.data.id}`)).status, 404, 'stores are separate');
  });
});

/* ---------------- Phase 6: IPD ---------------- */
describe('Phase 6: wards, admission and discharge', () => {
  test('P6-01 admit to a free bed with a deposit; the bed can’t be taken twice', async () => {
    const a = await signIn('admin@alpha.test');
    assert.equal((await a.post('/api/ipd/wards', { name: 'General A', dailyRate: 3000, beds: 2, prefix: 'A' })).status, 201);
    assert.equal((await a.post('/api/ipd/wards', { name: 'Private', kind: 'Private', dailyRate: 8000, beds: 1, prefix: 'P' })).status, 201);
    const w = (await a.get('/api/ipd/wards')).data;
    assert.equal(w.total, 3);
    ids.bedA1 = w.wards.find((x) => x.name === 'General A').beds[0].id;
    ids.bedP1 = w.wards.find((x) => x.name === 'Private').beds[0].id;
    const rec = await signIn('rec@alpha.test');
    const adm = await rec.post('/api/ipd/admissions', { patientId: ids.hassan, bedId: ids.bedA1, doctorId: String(ids.A.doctor._id), reason: 'Dengue fever with low platelets', deposit: { amount: 10000, method: 'Cash' } });
    assert.equal(adm.status, 201, JSON.stringify(adm.data));
    assert.equal(adm.data.bed, 'General A · A1');
    ids.adm = adm.data.id;
    assert.equal((await rec.post('/api/ipd/admissions', { patientId: ids.hassan, bedId: ids.bedP1, reason: 'Again' })).status, 409, 'already admitted');
    assert.equal((await rec.post('/api/ipd/admissions', { patientId: String(ids.A.patient._id), bedId: ids.bedA1, reason: 'Fever' })).status, 409, 'bed taken');
    assert.equal((await a.patch(`/api/ipd/beds/${ids.bedA1}`, { status: 'cleaning' })).status, 409, 'occupied bed can’t be set to cleaning');
  });

  test('P6-02 nurse charts vitals and gives doses; only doctors order medicines and write doctor’s notes', async () => {
    const n = await signIn('nurse@alpha.test');
    const d = await signIn('doc@alpha.test');
    assert.equal((await n.post(`/api/ipd/admissions/${ids.adm}/vitals`, {})).status, 400, 'empty reading');
    assert.equal((await n.post(`/api/ipd/admissions/${ids.adm}/vitals`, { tempC: 38.9, pulse: 104, bpSys: 100, bpDia: 60 })).status, 201);
    assert.equal((await n.post(`/api/ipd/admissions/${ids.adm}/med-orders`, { drug: 'Paracetamol', dose: '1 g', frequency: 'Every 6 hours' })).status, 403);
    assert.equal((await n.post(`/api/ipd/admissions/${ids.adm}/notes`, { kind: 'doctor', text: 'Plan…' })).status, 403);
    const o = await d.post(`/api/ipd/admissions/${ids.adm}/med-orders`, { drug: 'Paracetamol IV', dose: '1 g', route: 'IV', frequency: 'Every 6 hours' });
    assert.equal(o.status, 201, JSON.stringify(o.data));
    const order = o.data.medOrders[0].id;
    assert.equal((await n.post(`/api/ipd/admissions/${ids.adm}/mar`, { orderId: order, status: 'held' })).status, 400, 'reason for a held dose');
    const g = await n.post(`/api/ipd/admissions/${ids.adm}/mar`, { orderId: order, status: 'given' });
    assert.equal(g.data.mar.length, 1);
    assert.equal(g.data.mar[0].byName ?? g.data.mar[0].by ?? 'x', 'Alpha Clinic Nurse');
    const lab = await d.post('/api/lab/orders', { patientId: ids.hassan, testIds: [ids.cbc], admissionId: ids.adm });
    assert.equal(lab.data.billed, false, 'inpatient tests go on the stay, not a separate bill');
    const ph = await signIn('pharm@alpha.test');
    assert.equal((await ph.post('/api/pharmacy/sales', { patientId: ids.hassan, admissionId: ids.adm, items: [{ itemId: ids.para, qty: 10 }] })).status, 201);
    const full = (await d.get(`/api/ipd/admissions/${ids.adm}`)).data;
    assert.deepEqual(full.charges.map((c) => c.kind).sort(), ['lab', 'pharmacy']);
  });

  test('P6-03 transfer charges the first bed; discharge makes one bill paid from the deposit', async () => {
    const d = await signIn('doc@alpha.test');
    const t = await d.post(`/api/ipd/admissions/${ids.adm}/transfer`, { bedId: ids.bedP1 });
    assert.equal(t.status, 200, JSON.stringify(t.data));
    assert.equal(t.data.bed, 'Private · P1');
    assert.ok(t.data.charges.some((c) => c.kind === 'room' && c.amount === 3000));
    const w = (await d.get('/api/ipd/wards')).data;
    assert.equal(w.wards.find((x) => x.name === 'General A').beds[0].status, 'cleaning');
    const n = await signIn('nurse@alpha.test');
    assert.equal((await n.post(`/api/ipd/admissions/${ids.adm}/discharge`, { condition: 'Recovered', diagnosis: 'Dengue fever', summary: 'Improved with fluids and rest.' })).status, 403, 'nurses don’t discharge');
    const dis = await d.post(`/api/ipd/admissions/${ids.adm}/discharge`, { condition: 'Recovered', diagnosis: 'Dengue fever', summary: 'Platelets recovered with supportive care.', advice: 'Fluids, rest', medicines: [{ name: 'Paracetamol', dose: '1 tablet', frequency: 'When needed' }], followUp: '2099-01-01' });
    assert.equal(dis.status, 200, JSON.stringify(dis.data));
    assert.equal(dis.data.status, 'discharged');
    const rec = await signIn('rec@alpha.test');
    const inv = (await rec.get(`/api/billing/invoices/${dis.data.invoiceId}`)).data;
    assert.ok(inv.items.some((i) => i.kind === 'room' && i.unitPrice === 8000));
    assert.equal(inv.total, 3000 + 8000 + 1200 + 20);
    const paid = await rec.post(`/api/billing/invoices/${inv.id}/pay`, { amount: 10000, method: 'Advance deposit' });
    assert.equal(paid.data.status, 'partial');
    assert.equal(paid.data.balance, 2220);
    assert.equal((await d.post(`/api/ipd/admissions/${ids.adm}/vitals`, { pulse: 80 })).status, 409, 'closed after discharge');
    assert.equal((await (await signIn('admin@beta.test')).get(`/api/ipd/admissions/${ids.adm}`)).status, 403);
  });
});

describe('Phase 7: reports, messages, reminders and the patient portal', () => {
  const setModules = async (slug, change) => {
    const s = await signInSuper();
    const id = String(ids[slug === 'alpha' ? 'A' : 'B'].clinic._id);
    const mods = Object.fromEntries((await s.get(`/api/super-admin/clinics/${id}`)).data.modules.map((m) => [m.key, m.on]));
    assert.equal((await s.put(`/api/super-admin/clinics/${id}/modules`, { ...mods, ...change })).status, 200);
  };

  test('P7-01 department report adds up billing, lab, pharmacy and wards; receptionists can’t open it', async () => {
    const a = await signIn('admin@alpha.test');
    const r = await a.get('/api/reports/departments?from=2000-01-01&to=2099-12-31');
    assert.equal((await a.get('/api/reports/departments?from=2000-01-01&to=2099-12-31')).status, 400, 'over a year');
    const ok = await a.get(`/api/reports/departments`);
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.ok(ok.data.money.billed > 0, 'this month’s bills');
    assert.ok(ok.data.lab.orders >= 1);
    assert.ok(ok.data.pharmacy.sales >= 1);
    assert.equal(ok.data.wards.discharged, 1);
    assert.equal(r.status, 400);
    assert.equal((await (await signIn('rec@alpha.test')).get('/api/reports/departments')).status, 403);
  });

  test('P7-02 confirming a booking logs a message; the log never shows sign-in codes; resend works', async () => {
    const rec = await signIn('rec@alpha.test');
    const appt = await M.Appointment.create({ clinic: ids.A.clinic._id, ref: 'BK-7001', patient: ids.A.patient._id, doctor: ids.A.doctor._id, treatment: ids.A.treatment._id, treatmentName: 'Consultation', date: '2030-01-09', time: '11:00', status: 'await', fee: 2500 });
    const ok = await rec.post(`/api/appointments/${appt._id}/actions/approve`, {});
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    const log = await rec.get('/api/notifications');
    assert.equal(log.status, 200);
    const note = log.data.list.find((n) => n.ref === 'BK-7001');
    assert.equal(note.template, 'appointment_confirmed');
    assert.equal(note.status, 'not_configured', 'no gateway in tests');
    assert.equal(log.data.configured, false);
    const again = await rec.post(`/api/notifications/${note.id}/resend`);
    assert.equal(again.status, 201);
    assert.equal((await (await signIn('lab@alpha.test')).get('/api/notifications')).status, 403);
    assert.equal((await (await signIn('admin@beta.test')).post(`/api/notifications/${note.id}/resend`)).status, 403, 'other clinic');
  });

  test('P7-03 reminders go once per appointment, for tomorrow only', async () => {
    const a = await signIn('admin@alpha.test');
    const tomorrow = new Date(Date.now() + 5 * 3600000 + 86400000).toISOString().slice(0, 10);
    await M.Appointment.create({ clinic: ids.A.clinic._id, ref: 'BK-7002', patient: ids.A.patient._id, doctor: ids.A.doctor._id, treatment: ids.A.treatment._id, treatmentName: 'Consultation', date: tomorrow, time: '12:00', status: 'conf', fee: 2500 });
    const due = await a.get('/api/notifications/reminders');
    assert.equal(due.data.due, 1);
    assert.equal((await a.post('/api/notifications/reminders')).data.sent, 1);
    assert.equal((await a.post('/api/notifications/reminders')).data.sent, 0, 'not twice');
  });

  test('P7-04 portal: off by default; one-time code; wrong codes limited; sees only own records', async () => {
    const site = client('alpha');
    assert.equal((await site.post('/api/portal/otp', { phone: '03001111111' })).status, 403, 'portal is off by default');
    await setModules('alpha', { portal: true });
    assert.equal((await site.post('/api/portal/otp', { phone: '12345' })).status, 400);
    const unknown = await site.post('/api/portal/otp', { phone: '03009999999' });
    assert.equal(unknown.status, 200, 'same answer for numbers that aren’t registered');
    assert.equal(unknown.data.devCode, undefined);
    assert.equal((await site.get('/api/portal/me')).status, 401);
    const sent = await site.post('/api/portal/otp', { phone: '0300-1111111' });
    assert.equal(sent.status, 200);
    const code = sent.data.devCode;
    assert.match(code, /^\d{6}$/);
    const logged = await M.Notification.findOne({ template: 'portal_otp' }).lean();
    assert.ok(!logged.body.includes(code), 'code not stored');
    const wrong = code === '000000' ? '111111' : '000000';
    assert.equal((await site.post('/api/portal/verify', { phone: '03001111111', code: wrong })).status, 400);
    assert.equal((await site.post('/api/portal/verify', { phone: '+923001111111', code })).status, 200);
    assert.equal((await site.post('/api/portal/verify', { phone: '03001111111', code })).status, 400, 'a code works once');
    const me = await site.get('/api/portal/me');
    assert.equal(me.status, 200, JSON.stringify(me.data));
    assert.deepEqual(me.data.patients.map((p) => p.name), ['Test Patient', 'Test Patient Junior'], 'family members on one phone');
    assert.ok(!me.data.patients.some((p) => p.name === 'Hassan Ali'), 'other patients are not shown');
    assert.ok(me.data.patients[0].appointments.some((x) => x.ref === 'BK-7001'));
    // The same cookie on another clinic's site shows nothing.
    await setModules('beta', { portal: true });
    const betaMe = await fetch(`${base}/api/portal/me`, { headers: { 'X-Clinic': 'beta', Cookie: sent.headers.get('set-cookie') ?? '' } });
    assert.equal(betaMe.status, 401);
    // Five wrong tries lock a code.
    const c2 = (await site.post('/api/portal/otp', { phone: '03001111111' })).data.devCode;
    const bad = c2 === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i += 1) await site.post('/api/portal/verify', { phone: '03001111111', code: bad });
    assert.equal((await site.post('/api/portal/verify', { phone: '03001111111', code: c2 })).status, 400, 'locked after 5 wrong tries');
    assert.equal((await site.post('/api/portal/logout')).status, 200);
    assert.equal((await site.get('/api/portal/me')).status, 401);
    await setModules('alpha', { portal: false });
  });

  test('P7-05 staff alerts follow the role', async () => {
    const ph = await signIn('pharm@alpha.test');
    const al = await ph.get('/api/dashboard/alerts');
    assert.equal(al.status, 200);
    assert.ok(al.data.every((x) => !x.to.startsWith('/lab') && !x.to.startsWith('/billing')));
    const a = (await (await signIn('admin@alpha.test')).get('/api/dashboard/alerts')).data;
    assert.ok(a.some((x) => x.to === '/ipd'), 'a bed waiting after cleaning');
  });
});

describe('Phase 8: radiology, theatre and emergency, accounts and HR', () => {
  const setModules = async (slug, change) => {
    const s = await signInSuper();
    const id = String(ids[slug === 'alpha' ? 'A' : 'B'].clinic._id);
    const mods = Object.fromEntries((await s.get(`/api/super-admin/clinics/${id}`)).data.modules.map((m) => [m.key, m.on]));
    assert.equal((await s.put(`/api/super-admin/clinics/${id}/modules`, { ...mods, ...change })).status, 200);
  };
  const PNG8 = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(64).fill(0)]);

  test('P8-01 radiology: off until switched on; order → bill; done → report → signed and locked; images private', async () => {
    const a = await signIn('admin@alpha.test');
    assert.equal((await a.get('/api/radiology/exams')).status, 403, 'optional module starts off');
    await setModules('alpha', { radiology: true, ot: true, accounts: true });
    assert.equal((await a.post('/api/radiology/exams/standard')).status, 201);
    const exams = (await a.get('/api/radiology/exams')).data;
    const cxr = exams.find((e) => e.name === 'Chest X-ray PA view');
    const d = await signIn('doc@alpha.test');
    const made = await d.post('/api/radiology/orders', { patientId: ids.hassan, examIds: [cxr.id], clinicalNotes: 'Cough for 3 weeks' });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const o = made.data[0];
    assert.ok(o.invoiceId, 'outpatient exam is billed');
    const lab = await signIn('lab@alpha.test');
    assert.equal((await lab.put(`/api/radiology/orders/${o.id}/report`, { findings: 'Clear lungs', impression: 'Normal', sign: true })).status, 409, 'not done yet');
    assert.equal((await lab.post(`/api/radiology/orders/${o.id}/done`)).status, 200);
    assert.equal((await lab.raw('POST', `/api/radiology/orders/${o.id}/images`, PNG8)).status, 201);
    assert.equal((await lab.put(`/api/radiology/orders/${o.id}/report`, { findings: '', impression: '', sign: true })).status, 400, 'empty report can’t be signed');
    const signed = await lab.put(`/api/radiology/orders/${o.id}/report`, { findings: 'Both lung fields are clear. Heart size normal.', impression: 'Normal chest X-ray', sign: true });
    assert.equal(signed.status, 200, JSON.stringify(signed.data));
    assert.equal(signed.data.status, 'reported');
    assert.match(signed.data.verifyToken, /^[A-Za-z0-9]{16,40}$/);
    assert.equal((await lab.put(`/api/radiology/orders/${o.id}/report`, { findings: 'Changed later', impression: 'x', sign: false })).status, 409, 'locked after signing');
    const img = await lab.get(`/api/radiology/orders/${o.id}/images/${signed.data.images[0]}`);
    assert.equal(img.status, 200);
    assert.equal((await (await signIn('admin@beta.test')).get(`/api/radiology/orders/${o.id}`)).status, 403);
    const check = await client('alpha').get(`/api/public/verify/radiology/${signed.data.verifyToken}`);
    assert.equal(check.data.genuine, true);
    assert.equal(JSON.stringify(check.data).includes('lung'), false, 'no findings on the public check');
  });

  test('P8-02 theatre: clashes refused; can’t start before the checklist; finishing bills the fee', async () => {
    const d = await signIn('doc@alpha.test');
    const day = new Date(Date.now() + 5 * 3600000 + 2 * 86400000).toISOString().slice(0, 10);
    const one = await d.post('/api/ot/bookings', { patientId: ids.hassan, surgeonId: String(ids.A.doctor._id), procedure: 'Laparoscopic cholecystectomy', date: day, start: '09:00', durationMin: 90, fee: 60000 });
    assert.equal(one.status, 201, JSON.stringify(one.data));
    assert.equal((await d.post('/api/ot/bookings', { patientId: String(ids.A.patient._id), procedure: 'Hernia repair', date: day, start: '10:00', durationMin: 60 })).status, 409, 'same theatre overlaps');
    assert.equal((await d.post('/api/ot/bookings', { patientId: String(ids.A.patient._id), procedure: 'Hernia repair', theatre: 'OT 2', surgeonId: String(ids.A.doctor._id), date: day, start: '10:00', durationMin: 60 })).status, 409, 'surgeon busy');
    assert.equal((await d.post('/api/ot/bookings', { patientId: String(ids.A.patient._id), procedure: 'Hernia repair', date: day, start: '10:30', durationMin: 60 })).status, 201, 'right after is fine');
    const id = one.data.id;
    const early = await d.post(`/api/ot/bookings/${id}/start`);
    assert.equal(early.status, 409);
    assert.match(early.data.error, /Consent signed/);
    const rec = await signIn('rec@alpha.test');
    assert.equal((await rec.patch(`/api/ot/bookings/${id}/checklist`, { consent: true })).status, 403, 'reception books but doesn’t tick the checklist');
    const n = await signIn('nurse@alpha.test');
    assert.equal((await n.patch(`/api/ot/bookings/${id}/checklist`, { consent: true, siteMarked: true, allergiesChecked: true, fasting: true })).status, 200);
    assert.equal((await d.post(`/api/ot/bookings/${id}/start`)).status, 200);
    assert.equal((await n.patch(`/api/ot/bookings/${id}/checklist`, { consent: false })).status, 409, 'locked once started');
    const fin = await d.post(`/api/ot/bookings/${id}/finish`, { notes: 'Gall bladder removed laparoscopically. No complications.' });
    assert.equal(fin.status, 200, JSON.stringify(fin.data));
    const bills = (await rec.get(`/api/billing/invoices?patient=${ids.hassan}`)).data;
    assert.ok((bills.items ?? bills).some((b) => b.total === 60000), 'theatre fee billed');
  });

  test('P8-03 emergency: most urgent first; unknown patients can’t be billed until identified', async () => {
    const rec = await signIn('rec@alpha.test');
    assert.equal((await rec.post('/api/ot/er', { triage: 3, complaint: 'Chest pain' })).status, 400, 'who is it?');
    const u = await rec.post('/api/ot/er', { unknownName: 'Unknown male, about 40', triage: 2, complaint: 'Road accident, head injury', vitals: { pulse: 118, gcs: 13 } });
    assert.equal(u.status, 201, JSON.stringify(u.data));
    const k = await rec.post('/api/ot/er', { patientId: String(ids.A.patient._id), triage: 4, complaint: 'Sprained ankle' });
    assert.equal(k.status, 201);
    const i = await rec.post('/api/ot/er', { patientId: ids.hassan, triage: 1, complaint: 'Not breathing well' });
    const board = (await rec.get('/api/ot/er')).data.items.map((x) => x.ref);
    assert.deepEqual(board.slice(0, 3), [i.data.ref, u.data.ref, k.data.ref], 'by triage, then arrival');
    const d = await signIn('doc@alpha.test');
    assert.equal((await d.post(`/api/ot/er/${u.data.id}/close`, { disposition: 'Discharged', fee: 2000 })).status, 400, 'identify before billing');
    assert.equal((await d.patch(`/api/ot/er/${u.data.id}`, { patientId: String(ids.A.patient._id), doctorId: String(ids.A.doctor._id) })).data.identified, true);
    assert.equal((await d.post(`/api/ot/er/${u.data.id}/notes`, { text: 'CT brain advised' })).status, 201);
    const closed = await d.post(`/api/ot/er/${u.data.id}/close`, { disposition: 'Referred', fee: 2000 });
    assert.equal(closed.status, 200);
    assert.equal((await d.post(`/api/ot/er/${u.data.id}/notes`, { text: 'late' })).status, 409);
    assert.equal((await (await signIn('lab@alpha.test')).get('/api/ot/er')).status, 403);
  });

  test('P8-04 accounts: expenses, attendance, payroll once (books salaries), profit & loss; accountant only', async () => {
    const acc = await signIn('acc@alpha.test');
    assert.equal((await (await signIn('rec@alpha.test')).get('/api/accounts/expenses')).status, 403);
    const today = new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10);
    const month = today.slice(0, 7);
    assert.equal((await acc.post('/api/accounts/expenses', { date: '2099-01-01', category: 'Rent', description: 'Rent', amount: 100000 })).status, 400);
    assert.equal((await acc.post('/api/accounts/expenses', { date: today, category: 'Rent', description: 'Building rent', amount: 150000 })).status, 201);
    const e1 = await acc.post('/api/accounts/employees', { name: 'Asma Khan', designation: 'Staff nurse', salary: 60000, allowances: 5000 });
    assert.equal(e1.status, 201);
    assert.equal((await acc.post('/api/accounts/employees', { name: 'X', salary: -5 })).status, 400);
    assert.equal((await acc.put('/api/accounts/attendance', { date: today, entries: [{ employeeId: e1.data.id, status: 'absent' }] })).status, 200);
    assert.equal((await acc.put('/api/accounts/attendance', { date: today, entries: [{ employeeId: e1.data.id, status: 'absent' }] })).status, 200, 'marking again updates');
    const prev = (await acc.get(`/api/accounts/payroll/${month}`)).data;
    assert.equal(prev.status, 'preview');
    assert.equal(prev.lines[0].absentDays, 1);
    const paid = await acc.post(`/api/accounts/payroll/${month}/pay`, { method: 'Bank transfer' });
    assert.equal(paid.status, 201, JSON.stringify(paid.data));
    assert.equal((await acc.post(`/api/accounts/payroll/${month}/pay`, {})).status, 409, 'only once');
    assert.equal((await acc.put('/api/accounts/attendance', { date: today, entries: [{ employeeId: e1.data.id, status: 'present' }] })).status, 409, 'locked after payroll');
    const ex = (await acc.get(`/api/accounts/expenses?month=${month}`)).data;
    assert.equal(ex.total, 150000 + paid.data.total);
    const sal = ex.items.find((x) => x.fromPayroll);
    assert.equal((await (await signIn('admin@alpha.test')).del(`/api/accounts/expenses/${sal.id}`, { reason: 'mistake' })).status, 409);
    const pnl = (await acc.get(`/api/accounts/pnl?month=${month}`)).data;
    assert.equal(pnl.expenses.total, ex.total);
    assert.equal(pnl.net, Math.round((pnl.income.collected - ex.total) * 100) / 100);
    assert.equal((await (await signIn('admin@beta.test')).patch(`/api/accounts/employees/${e1.data.id}`, { salary: 1 })).status, 403);
  });
});

describe('Hosting', () => {
  test('HOST-01 HTTPS certificates only for the platform address and existing clinics', async () => {
    const c = client();
    assert.equal((await c.get('/api/domain-check?domain=clinics.test')).status, 200, 'platform address');
    assert.equal((await c.get('/api/domain-check?domain=alpha.clinics.test')).status, 200, 'a clinic');
    assert.equal((await c.get('/api/domain-check?domain=nobody.clinics.test')).status, 404, 'unknown clinic');
    assert.equal((await c.get('/api/domain-check?domain=evil.example')).status, 404, 'foreign domain');
  });
});

/* ---------------- Staff accounts, passwords and the Primary Clinic Admin ---------------- */
describe('Staff management and passwords', () => {
  test('PW-01 password rules; a new staff member signs in straight away', async () => {
    const a = await signIn('admin@alpha.test');
    const base = { name: 'Sara Khan', email: 'sara@alpha.test', role: 'receptionist', phone: '0300 1234567' };
    for (const [pw, why] of [['short1', 'too short'], ['onlyletters', 'no number'], ['123456789', 'no letter']]) {
      const r = await a.post('/api/staff', { ...base, password: pw });
      assert.equal(r.status, 400, why);
      assert.ok(r.data.fields.password, why);
    }
    const r = await a.post('/api/staff', { ...base, password: 'Welcome-2026', mustChangePassword: false });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.ok(!JSON.stringify(r.data).includes('Welcome-2026'), 'never sent back');
    const stored = await M.User.findOne({ email: 'sara@alpha.test' }).select('+passwordHash').lean();
    assert.match(stored.passwordHash, /^\$2[aby]\$/, 'bcrypt hash');
    const sara = await signIn('sara@alpha.test', 'Welcome-2026');
    assert.equal((await sara.get('/api/patients')).status, 200, 'works at once, no forced change');
    ids.sara = r.data.staff.id;
    // With "must change", only the password page works until it is changed.
    const t = await a.post('/api/staff', { name: 'Temp Person', email: 'temp@alpha.test', role: 'nurse', password: 'Temp-pass-7' });
    const tp = await signIn('temp@alpha.test', 'Temp-pass-7');
    assert.equal((await tp.get('/api/patients')).data.code, 'password_change');
    ids.temp = t.data.staff.id;
  });

  test('PW-02 changing your own password needs the current one', async () => {
    const sara = await signIn('sara@alpha.test', 'Welcome-2026');
    assert.equal((await sara.post('/api/auth/password', { current: 'nope', next: 'Brand-new-9', repeat: 'Brand-new-9' })).status, 400, 'wrong current password');
    assert.equal((await sara.post('/api/auth/password', { current: 'Welcome-2026', next: 'Welcome-2026', repeat: 'Welcome-2026' })).status, 400, 'same password');
    assert.equal((await sara.post('/api/auth/password', { current: 'Welcome-2026', next: 'abcdefgh', repeat: 'abcdefgh' })).status, 400, 'rules apply');
    assert.equal((await sara.post('/api/auth/password', { current: 'Welcome-2026', next: 'Brand-new-9', repeat: 'Brand-new-9' })).status, 200);
    assert.equal((await client().post('/api/auth/login', { email: 'sara@alpha.test', password: 'Welcome-2026' })).status, 401, 'old password stops working');
    await signIn('sara@alpha.test', 'Brand-new-9');
  });

  test('STAFF-01 list with search and filters, only the own clinic', async () => {
    const a = await signIn('admin@alpha.test');
    const all = (await a.get('/api/staff')).data;
    assert.ok(all.every((s) => s.email.endsWith('@alpha.test')), 'own clinic only');
    assert.ok(all.every((s) => 'phone' in s && 'createdAt' in s && 'lastSignInAt' in s && 'status' in s));
    assert.ok(!JSON.stringify(all).match(/passwordHash|Welcome-2026/));
    assert.deepEqual((await a.get('/api/staff?q=sara')).data.map((s) => s.email), ['sara@alpha.test']);
    assert.ok((await a.get('/api/staff?role=nurse')).data.every((s) => s.role === 'nurse'));
    assert.equal((await a.get(`/api/staff/${ids.B.users[1]._id}`)).status, 403, 'another clinic’s staff');
    assert.equal((await a.patch(`/api/staff/${ids.B.users[1]._id}`, { active: false })).status, 403);
    assert.equal((await (await signIn('rec@alpha.test')).get('/api/staff')).status, 403, 'reception can’t see staff');
  });

  test('STAFF-02 edit, disable, delete (soft) and restore', async () => {
    const a = await signIn('admin@alpha.test');
    assert.equal((await a.patch(`/api/staff/${ids.sara}`, { email: 'admin@beta.test' })).status, 409, 'email in use');
    const e = await a.patch(`/api/staff/${ids.sara}`, { name: 'Sara Ahmed', phone: '0301 7654321', role: 'accountant' });
    assert.equal(e.status, 200);
    assert.equal(e.data.roleLabel, 'Accountant');
    assert.equal((await a.patch(`/api/staff/${ids.sara}`, { active: false })).status, 200);
    const blocked = await client().post('/api/auth/login', { email: 'sara@alpha.test', password: 'Brand-new-9' });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.data.code, 'disabled');
    assert.ok((await a.get('/api/staff?status=disabled')).data.some((s) => s.id === ids.sara));
    assert.equal((await a.del(`/api/staff/${ids.temp}`)).status, 200);
    assert.ok(!(await a.get('/api/staff')).data.some((s) => s.id === ids.temp), 'hidden from the list');
    assert.ok((await a.get('/api/staff?status=deleted')).data.some((s) => s.id === ids.temp));
    assert.ok(await M.User.exists({ _id: ids.temp }), 'record kept');
    assert.equal((await client().post('/api/auth/login', { email: 'temp@alpha.test', password: 'Temp-pass-7' })).status, 403);
    assert.equal((await a.post(`/api/staff/${ids.temp}/restore`)).status, 200);
    assert.equal((await a.del(`/api/staff/${ids.temp}`)).status, 200);
    const nurse = await signIn('nurse@alpha.test');
    assert.equal((await nurse.del(`/api/staff/${ids.sara}`)).status, 403, 'needs staff.delete');
    await a.patch(`/api/staff/${ids.sara}`, { active: true });
  });

  test('STAFF-03 activity: sign-ins, failed sign-ins and important actions', async () => {
    await client().post('/api/auth/login', { email: 'sara@alpha.test', password: 'Wrong-pass-1' });
    await signIn('sara@alpha.test', 'Brand-new-9');
    const a = await signIn('admin@alpha.test');
    const log = (await a.get(`/api/staff/${ids.sara}/activity?kind=signin`)).data;
    assert.ok(log.some((x) => x.action === 'auth.signin'));
    assert.ok(log.some((x) => x.action === 'auth.failed'));
    const mine = (await a.get(`/api/staff/${String(ids.A.users[0]._id)}/activity?kind=important`)).data;
    assert.ok(mine.some((x) => x.action.startsWith('staff.')), 'the admin’s staff changes');
  });
});

describe('Primary Clinic Admin lock', () => {
  test('PRIM-01 nobody in the clinic can change the primary admin, even through the API', async () => {
    const s = await signInSuper();
    const add = await s.post(`/api/super-admin/clinics/${ids.A.clinic._id}/admins`, { name: 'Second Admin', email: 'admin2@alpha.test', password: 'Second-pass-1' });
    assert.equal(add.status, 201, JSON.stringify(add.data));
    const second = await signIn('admin2@alpha.test', 'Second-pass-1');
    await second.post('/api/auth/password', { current: 'Second-pass-1', next: PW, repeat: PW });
    const primaryId = String(ids.A.users[0]._id);
    const list = (await second.get('/api/staff')).data;
    assert.equal(list.find((x) => x.id === primaryId).isPrimaryAdmin, true, 'oldest clinic admin became the primary admin');
    assert.equal(list.filter((x) => x.isPrimaryAdmin).length, 1);
    for (const [name, call] of [
      ['edit', () => second.patch(`/api/staff/${primaryId}`, { name: 'Hacked' })],
      ['role', () => second.patch(`/api/staff/${primaryId}`, { role: 'receptionist' })],
      ['disable', () => second.patch(`/api/staff/${primaryId}`, { active: false })],
      ['delete', () => second.del(`/api/staff/${primaryId}`)],
      ['reset', () => second.post(`/api/staff/${primaryId}/reset-password`, { password: 'Taken-over-1' })],
    ]) {
      const r = await call();
      assert.equal(r.status, 403, name);
      assert.equal(r.data.code, 'primary_admin', name);
    }
    const p = await M.User.findById(primaryId).lean();
    assert.equal(p.role, 'clinic_admin');
    assert.equal(p.active, true);
    assert.ok(await M.Activity.exists({ clinic: ids.A.clinic._id, action: 'security.blocked' }), 'attempts are logged');
  });

  test('PRIM-02 the primary admin cannot downgrade or delete themselves; nobody can make a Clinic Admin', async () => {
    const a = await signIn('admin@alpha.test');
    const me = String(ids.A.users[0]._id);
    assert.ok([403, 409].includes((await a.patch(`/api/staff/${me}`, { role: 'doctor' })).status));
    assert.ok([403, 409].includes((await a.del(`/api/staff/${me}`)).status));
    const mk = await a.post('/api/staff', { name: 'New Boss', email: 'boss@alpha.test', role: 'clinic_admin', password: 'Boss-pass-1' });
    assert.equal(mk.status, 403);
    assert.equal(mk.data.code, 'admin_role');
    const up = await a.patch(`/api/staff/${ids.sara}`, { role: 'clinic_admin' });
    assert.equal(up.status, 403);
    assert.ok(!(await a.get('/api/staff/roles')).data.roles.find((r) => r.key === 'clinic_admin').assignable);
  });

  test('PRIM-03 the Super Admin resets, disables and replaces the primary admin; every change is audited', async () => {
    const s = await signInSuper();
    const cid = String(ids.A.clinic._id);
    const primaryId = String(ids.A.users[0]._id);
    const detail = (await s.get(`/api/super-admin/clinics/${cid}`)).data;
    assert.equal(detail.users.find((u) => u.isPrimaryAdmin).id, primaryId);
    assert.equal((await s.post(`/api/super-admin/clinics/${cid}/users/${primaryId}/reset-password`, { password: 'Reset-by-owner-1', mustChangePassword: false })).status, 200);
    await signIn('admin@alpha.test', 'Reset-by-owner-1');
    assert.equal((await s.patch(`/api/super-admin/clinics/${cid}/users/${primaryId}`, { active: false })).status, 200, 'another admin is still active');
    assert.equal((await client().post('/api/auth/login', { email: 'admin@alpha.test', password: 'Reset-by-owner-1' })).data.code, 'disabled');
    assert.equal((await s.patch(`/api/super-admin/clinics/${cid}/users/${primaryId}`, { active: true })).status, 200);
    const second = await M.User.findOne({ email: 'admin2@alpha.test' }).lean();
    const ch = await s.post(`/api/super-admin/clinics/${cid}/primary-admin`, { userId: String(second._id) });
    assert.equal(ch.status, 200, JSON.stringify(ch.data));
    assert.equal(await M.User.countDocuments({ clinic: cid, isPrimaryAdmin: true }), 1);
    assert.equal((await M.User.findById(primaryId).lean()).isPrimaryAdmin, false, 'old primary keeps Clinic Admin but loses the lock');
    const audit = await M.Activity.find({ action: { $in: ['clinic.primary', 'security.primary'] } }).lean();
    for (const label of ['Reset Primary Clinic Admin password', 'Disabled Primary Clinic Admin', 'Re-enabled Primary Clinic Admin', 'Changed Primary Clinic Admin']) assert.ok(audit.some((x) => x.label.startsWith(label)), label);
    // Put things back for the tests after this one.
    await s.post(`/api/super-admin/clinics/${cid}/primary-admin`, { userId: primaryId });
    await M.User.updateOne({ _id: primaryId }, { $set: { passwordHash: await bcrypt.hash(PW, 4), mustChangePassword: false } });
  });

  test('PRIM-04 the database allows one primary admin per clinic', async () => {
    await assert.rejects(M.User.create({ clinic: ids.A.clinic._id, name: 'Second Primary', email: 'p2@alpha.test', role: 'clinic_admin', isPrimaryAdmin: true, passwordHash: 'x' }), (e) => e.code === 11000);
  });
});

/* ---------------- Pharmacy: medicines, purchases, POS and reports ---------------- */
describe('Pharmacy system', () => {
  test('PH-01 medicine details, duplicate checks, barcode lookup and Excel/CSV import', async () => {
    const a = await signIn('admin@alpha.test');
    const it = await a.post('/api/pharmacy/items', { name: 'Augmentin', generic: 'Amoxicillin + Clavulanic acid', manufacturer: 'GSK', form: 'Tablet', strength: '625 mg', packSize: 6, unit: 'tablet', barcode: '8964000123456', rack: 'A-3', purchasePrice: 50, salePrice: 62.5, discountLimit: 10, reorderLevel: 30 });
    assert.equal(it.status, 201, JSON.stringify(it.data));
    assert.equal(it.data.margin, 20);
    ids.aug = it.data.id;
    assert.equal((await a.post('/api/pharmacy/items', { name: ' augmentin ', form: 'Tablet', strength: '625MG' })).status, 409, 'same brand, strength, form');
    assert.equal((await a.post('/api/pharmacy/items', { name: 'Other', barcode: '8964000123456' })).status, 409, 'barcode in use');
    assert.equal((await a.get('/api/pharmacy/lookup?code=8964000123456')).data.id, ids.aug);
    const rows = [
      { 'Brand name': 'Amoxil', Generic: 'Amoxicillin', Company: 'GSK', Form: 'Cap', Strength: '500 mg', 'Pack size': '20', 'Purchase price': '18', 'Sale price': '22', 'Min level': '40', Rack: 'B-1' },
      { 'Brand name': 'Augmentin', Form: 'Tablet', Strength: '625 mg' },
      { 'Brand name': '', Form: 'Tablet' },
      { 'Brand name': 'Weird', Form: 'Spray-gun' },
      { 'Brand name': 'Amoxil', Form: 'Capsule', Strength: '500mg' },
    ];
    const dry = await a.post('/api/pharmacy/items/import', { rows, dryRun: true });
    assert.equal(dry.data.created, 1);
    assert.equal(await M.Item.countDocuments({ name: 'Amoxil' }), 0, 'dry run saves nothing');
    const imp = await a.post('/api/pharmacy/items/import', { rows });
    assert.equal(imp.status, 200, JSON.stringify(imp.data));
    assert.equal(imp.data.created, 1);
    assert.deepEqual(imp.data.skipped.map((x) => x.row), [3, 6], 'already in the list; repeated in the file');
    assert.deepEqual(imp.data.errors.map((x) => x.row), [4, 5]);
    const amox = await M.Item.findOne({ name: 'Amoxil' }).lean();
    assert.equal(amox.form, 'Capsule');
    assert.equal(amox.packSize, 20);
    ids.amox = String(amox._id);
    assert.equal((await (await signIn('pharm@alpha.test')).post('/api/pharmacy/items/import', { rows })).status, 403);
  });

  test('PH-02 purchase order → receive (partly) → supplier invoice, payment and purchase return', async () => {
    const a = await signIn('admin@alpha.test');
    const po = await a.post('/api/pharmacy/orders', { supplierId: ids.supplier, lines: [{ itemId: ids.aug, qty: 100, costPrice: 50 }, { itemId: ids.amox, qty: 200, costPrice: 18 }] });
    assert.equal(po.status, 201, JSON.stringify(po.data));
    assert.equal(po.data.total, 8600);
    const g = await a.post('/api/pharmacy/receipts', { purchaseOrderId: po.data.id, supplierInvoice: 'GSK-1', paid: 2000, lines: [{ itemId: ids.aug, batchNo: 'AUG-1', expiry: '2031-01-01', qty: 60, costPrice: 50 }, { itemId: ids.amox, batchNo: 'AMX-1', expiry: '2030-06-01', qty: 200, costPrice: 18 }] });
    assert.equal(g.status, 201, JSON.stringify(g.data));
    assert.equal(g.data.purchaseOrder.status, 'partly_received');
    let sup = (await a.get(`/api/pharmacy/suppliers/${ids.supplier}`)).data;
    const before = sup.supplier.balance;
    assert.ok(sup.txns.some((t) => t.kind === 'invoice' && t.amount === 6600));
    assert.equal((await a.post(`/api/pharmacy/suppliers/${ids.supplier}/payments`, { amount: 1000, method: 'Bank transfer' })).status, 201);
    const batch = (await a.get(`/api/pharmacy/items/${ids.amox}`)).data.batches[0];
    assert.equal((await a.post('/api/pharmacy/purchase-returns', { supplierId: ids.supplier, reason: 'Damaged cartons', lines: [{ batchId: batch.id, qty: 500 }] })).status, 409, 'more than the batch has');
    assert.equal((await a.post('/api/pharmacy/purchase-returns', { supplierId: ids.supplier, reason: 'Damaged cartons', lines: [{ batchId: batch.id, qty: 10 }] })).status, 201);
    sup = (await a.get(`/api/pharmacy/suppliers/${ids.supplier}`)).data;
    assert.equal(sup.supplier.balance, before - 1000 - 180);
    assert.equal((await a.get(`/api/pharmacy/items/${ids.amox}`)).data.item.onHand, 190);
    const g2 = await a.post('/api/pharmacy/receipts', { purchaseOrderId: po.data.id, lines: [{ itemId: ids.aug, batchNo: 'AUG-2', expiry: '2029-03-01', qty: 40, costPrice: 50 }] });
    assert.equal(g2.data.purchaseOrder.status, 'received');
    assert.equal((await a.post('/api/pharmacy/receipts', { purchaseOrderId: po.data.id, lines: [{ itemId: ids.aug, batchNo: 'AUG-3', expiry: '2031-01-01', qty: 1, costPrice: 50 }] })).status, 409, 'order is closed');
  });

  test('PH-03 POS: FEFO, discount limits, price changes, payments and change', async () => {
    const ph = await signIn('pharm@alpha.test');
    const s = await ph.post('/api/pharmacy/sales', { customerName: 'Walk-in', customerPhone: '0300 5556667', items: [{ itemId: ids.aug, qty: 50 }], method: 'Cash', tendered: 3200 });
    assert.equal(s.status, 201, JSON.stringify(s.data));
    assert.deepEqual(s.data.items.map((i) => [i.batchNo, i.qty]), [['AUG-2', 40], ['AUG-1', 10]], 'first expiry first out');
    assert.equal(s.data.total, 3125);
    assert.equal(s.data.change, 75);
    const over = await ph.post('/api/pharmacy/sales', { items: [{ itemId: ids.aug, qty: 2 }], discount: 13 });
    assert.equal(over.status, 403, '10% of 125 is 12.5');
    assert.equal(over.data.code, 'discount_limit');
    assert.equal((await ph.post('/api/pharmacy/sales', { items: [{ itemId: ids.aug, qty: 2 }], discount: 12.5, method: 'JazzCash' })).status, 201);
    assert.equal((await ph.post('/api/pharmacy/sales', { items: [{ itemId: ids.amox, qty: 1 }], discount: 1 })).status, 403, 'no discount allowed on this one');
    assert.equal((await ph.post('/api/pharmacy/sales', { items: [{ itemId: ids.aug, qty: 1, unitPrice: 1 }] })).status, 403, 'can’t change the price');
    assert.equal((await ph.post('/api/pharmacy/sales', { items: [{ itemId: ids.aug, qty: 1 }], method: 'Cash', tendered: 10 })).status, 400, 'not enough cash');
    ids.posSale = s.data.id;
    ids.posLine = s.data.items[0].id;
  });

  test('PH-04 expired and out-of-stock medicine cannot be sold', async () => {
    const a = await signIn('admin@alpha.test');
    const it = await a.post('/api/pharmacy/items', { name: 'Old Syrup', form: 'Syrup', salePrice: 100 });
    await M.Batch.create({ clinic: ids.A.clinic._id, item: it.data.id, batchNo: 'EXP-1', expiry: '2020-01-01', qty: 5, received: 5 });
    const ph = await signIn('pharm@alpha.test');
    const r = await ph.post('/api/pharmacy/sales', { items: [{ itemId: it.data.id, qty: 1 }] });
    assert.equal(r.status, 409, 'only expired stock');
    assert.match(r.data.error, /Only 0/);
    assert.equal(await M.Batch.countDocuments({ item: it.data.id, qty: 5 }), 1, 'expired batch untouched');
    assert.equal((await ph.post('/api/pharmacy/sales', { items: [{ itemId: ids.amox, qty: 10000 }] })).status, 409, 'more than in stock');
    const exp = (await a.get('/api/pharmacy/items?show=expired')).data.items;
    assert.ok(exp.some((x) => x.id === it.data.id));
  });

  test('PH-05 hold a bill and finish it later; alternatives; allergy warnings', async () => {
    const ph = await signIn('pharm@alpha.test');
    const h = await ph.post('/api/pharmacy/holds', { label: 'Lady in blue', items: [{ itemId: ids.amox, qty: 2 }] });
    assert.equal(h.status, 201);
    assert.ok((await ph.get('/api/pharmacy/holds')).data.some((x) => x.id === h.data.id));
    assert.equal((await ph.post('/api/pharmacy/sales', { holdId: h.data.id, items: [{ itemId: ids.amox, qty: 2 }] })).status, 201);
    assert.ok(!(await ph.get('/api/pharmacy/holds')).data.some((x) => x.id === h.data.id), 'resumed bill is gone');
    const a = await signIn('admin@alpha.test');
    const gen = await a.post('/api/pharmacy/items', { name: 'Moxilin', generic: 'amoxicillin', form: 'Capsule', strength: '500 mg', salePrice: 15 });
    await a.post('/api/pharmacy/receipts', { lines: [{ itemId: gen.data.id, batchNo: 'MX-1', expiry: '2030-02-01', qty: 50, costPrice: 10 }] });
    assert.deepEqual((await ph.get(`/api/pharmacy/items/${ids.amox}/alternatives`)).data.map((x) => x.name), ['Moxilin']);
    const p = await M.Patient.create({ clinic: ids.A.clinic._id, name: 'Allergic Patient', phone: '03009998887', allergies: ['Amoxicillin'] });
    const chk = (await ph.get(`/api/pharmacy/allergy-check?patientId=${p._id}&items=${ids.amox},${ids.aug}`)).data;
    assert.deepEqual(chk.warnings.map((w) => w.name).sort(), ['Amoxil', 'Augmentin']);
  });

  test('PH-06 returns need permission; refunds share the discount', async () => {
    const a = await signIn('admin@alpha.test');
    const ph = await signIn('pharm@alpha.test');
    const roles = (await a.get('/api/staff/roles')).data.roles.find((r) => r.key === 'pharmacist');
    await a.put('/api/staff/roles/pharmacist', { permissions: roles.permissions.filter((p) => p !== 'pharmacy.return') });
    assert.equal((await ph.post(`/api/pharmacy/sales/${ids.posSale}/return`, { lines: [{ lineId: ids.posLine, qty: 1 }], reason: 'Changed mind' })).status, 403);
    await a.put('/api/staff/roles/pharmacist', { permissions: null });
    const s = await ph.post('/api/pharmacy/sales', { items: [{ itemId: ids.aug, qty: 2 }], discount: 12.5 });
    const r = await ph.post(`/api/pharmacy/sales/${s.data.id}/return`, { lines: [{ lineId: s.data.items[0].id, qty: 1 }], reason: 'One strip unused' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.refund, 56.25, '62.5 less 10% discount');
  });

  test('PH-07 stock adjustments record a reason and who made them', async () => {
    const a = await signIn('admin@alpha.test');
    const b = (await a.get(`/api/pharmacy/items/${ids.amox}`)).data.batches[0];
    assert.equal((await a.post(`/api/pharmacy/batches/${b.id}/adjust`, { change: 2, reason: 'Found', kind: 'damaged' })).status, 400, 'damaged only takes out');
    assert.equal((await a.post(`/api/pharmacy/batches/${b.id}/adjust`, { change: -2, reason: 'Crushed strip', kind: 'damaged' })).status, 200);
    const moves = (await a.get(`/api/pharmacy/items/${ids.amox}`)).data.moves;
    assert.ok(moves.some((m) => m.kind === 'damaged' && m.note === 'Crushed strip' && m.by === 'Alpha Clinic Admin'));
    assert.equal((await (await signIn('pharm@alpha.test')).post(`/api/pharmacy/batches/${b.id}/adjust`, { change: -1, reason: 'x x x' })).status, 403, 'pharmacist can’t adjust');
  });

  test('PH-08 reports: admin yes, pharmacist no; figures add up', async () => {
    const a = await signIn('admin@alpha.test');
    const ph = await signIn('pharm@alpha.test');
    for (const k of ['sales', 'monthly', 'profit', 'valuation', 'top', 'slow', 'expiry', 'lowstock', 'purchases', 'suppliers', 'pharmacists', 'cashclose']) {
      const r = await a.get(`/api/pharmacy/reports/${k}`);
      assert.equal(r.status, 200, `${k}: ${JSON.stringify(r.data).slice(0, 200)}`);
      assert.ok(Array.isArray(r.data.rows) && Array.isArray(r.data.columns), k);
    }
    assert.equal((await ph.get('/api/pharmacy/reports/sales')).status, 403);
    const sales = (await a.get('/api/pharmacy/reports/sales')).data;
    const byDay = sales.rows.reduce((s, x) => s + x.net, 0);
    assert.ok(Math.abs(byDay - sales.totals.net) < 0.01, 'days add up to the total');
    const close = (await a.get('/api/pharmacy/reports/cashclose')).data;
    assert.ok(close.rows.some((x) => x.pharmacist === 'Alpha Clinic Pharmacy'));
    const exp = (await a.get('/api/pharmacy/reports/expiry?days=30')).data;
    assert.ok(exp.rows.some((x) => x.bucket === 'Expired'));
    assert.equal((await a.get('/api/pharmacy/reports/sales?from=2030-01-02&to=2030-01-01')).status, 400);
  });
});
