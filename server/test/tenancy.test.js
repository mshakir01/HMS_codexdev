import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { scopeModel } from '../src/tenancy/scoped.js';
import { parseHost } from '../src/tenancy/resolve.js';
import { withDefaults, DEFAULT_SETTINGS } from '../src/models/settings-defaults.js';

const A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbb';

/** A fake model that records what the scoped wrapper sends to the database. */
function spyModel() {
  const calls = [];
  const rec = (name) => (...args) => (calls.push([name, ...args]), Promise.resolve(null));
  return { calls, modelName: 'Spy', ...Object.fromEntries(['find', 'findOne', 'countDocuments', 'exists', 'distinct', 'create', 'insertMany', 'findOneAndUpdate', 'updateOne', 'updateMany', 'deleteOne', 'deleteMany', 'aggregate'].map((n) => [n, rec(n)])) };
}

test('every read is limited to the clinic, even if the filter names another clinic', async () => {
  const M = spyModel();
  const db = scopeModel(M, A);
  await db.find({ status: 'await', clinic: B });
  await db.findById(B);
  await db.countDocuments();
  await db.distinct('time', { date: '2026-12-01' });
  await db.exists({ phone: '1' });
  for (const [, filter, second] of M.calls) {
    const f = typeof filter === 'string' ? second : filter;
    assert.equal(f.clinic, A);
  }
  assert.deepEqual(M.calls[1][1], { _id: B, clinic: A }, 'findById looks for the id inside this clinic only');
});

test('writes are stamped with the clinic and updates cannot move a record to another clinic', async () => {
  const M = spyModel();
  const db = scopeModel(M, A);
  await db.create({ name: 'x', clinic: B });
  await db.insertMany([{ name: 'y', clinic: B }]);
  await db.findByIdAndUpdate('id1', { name: 'z', clinic: B, $set: { clinic: B, a: 1 } }, { new: true });
  await db.updateMany({}, { $set: { clinic: B } });
  assert.equal(M.calls[0][1].clinic, A);
  assert.equal(M.calls[1][1][0].clinic, A);
  assert.deepEqual(M.calls[2][1], { _id: 'id1', clinic: A });
  assert.deepEqual(M.calls[2][2], { name: 'z', $set: { a: 1 } });
  assert.deepEqual(M.calls[3][2], { $set: {} });
});

test('aggregations start by matching the clinic', async () => {
  const M = spyModel();
  await scopeModel(M, A).aggregate([{ $group: { _id: '$patient' } }]);
  const [first] = M.calls[0][1];
  assert.equal(String(first.$match.clinic), A);
  assert.equal(M.calls[0][1].length, 2);
});

test('a clinic id is required', () => {
  assert.throws(() => scopeModel(spyModel(), undefined));
});

test('clinic route files only reach the database through req.db', () => {
  const dir = path.join(import.meta.dirname, '../src/routes');
  const tenantModels = ['Doctor', 'Treatment', 'Patient', 'Appointment', 'Message', 'Activity', 'Asset'];
  const allowed = { 'platform.js': 'all', 'platform-trials.js': 'all', 'auth.js': ['User'], 'staff.js': ['User'], 'signup.js': ['User'] };
  for (const file of fs.readdirSync(dir)) {
    if (allowed[file] === 'all') continue;
    const src = fs.readFileSync(path.join(dir, file), 'utf8');
    const imports = [...src.matchAll(/import \{([^}]*)\} from '\.\.\/models\/index\.js'/g)].flatMap((m) => m[1].split(',').map((s) => s.trim()));
    const bad = imports.filter((n) => tenantModels.includes(n) || (n === 'User' && !(allowed[file] || []).includes('User')));
    assert.deepEqual(bad, [], `${file} imports tenant models directly: ${bad.join(', ')}`);
  }
});

test('addresses map to clinics', () => {
  assert.deepEqual(parseHost('citycare.clinics.pk', 'clinics.pk'), { slug: 'citycare' });
  assert.deepEqual(parseHost('CityCare.Clinics.pk:443', 'clinics.pk'), { slug: 'citycare' });
  assert.deepEqual(parseHost('clinics.pk', 'clinics.pk'), {});
  assert.deepEqual(parseHost('www.clinics.pk', 'clinics.pk'), {}, 'reserved subdomain is the platform');
  assert.deepEqual(parseHost('admin.clinics.pk', 'clinics.pk'), {});
  assert.deepEqual(parseHost('a.b.clinics.pk', 'clinics.pk'), {}, 'nested subdomains are not clinics');
  assert.deepEqual(parseHost('www.citycare.pk', 'clinics.pk'), { domain: 'www.citycare.pk' });
  assert.deepEqual(parseHost('citycare.localhost', 'localhost'), { slug: 'citycare' });
  assert.deepEqual(parseHost('127.0.0.1', 'localhost'), {});
});

test('missing settings fall back to defaults; set values win', () => {
  const s = withDefaults({ branding: { primary: '#112233', accent: '' }, contact: { phones: ['1'] } });
  assert.equal(s.branding.primary, '#112233');
  assert.equal(s.branding.accent, DEFAULT_SETTINGS.branding.accent, 'empty string uses the default');
  assert.equal(s.regional.currency, 'PKR');
  assert.equal(s.regional.timezone, 'Asia/Karachi');
  assert.deepEqual(s.contact.phones, ['1']);
  assert.equal(s.modules.appointments, true);
  assert.equal(s.modules.pharmacy, true);
  assert.equal(s.modules.radiology, false, 'optional modules start off');
  assert.equal(withDefaults(null).operations.slotMinutes, 20);
});

test('roles: clinic admin has everything, others only their defaults, switched-off modules remove permissions', async () => {
  const { permissionsFor, ALL_PERMISSIONS, CLINIC_ROLES } = await import('../src/auth/permissions.js');
  assert.equal(permissionsFor('clinic_admin').length, ALL_PERMISSIONS.length);
  const rec = permissionsFor('receptionist');
  assert.ok(rec.includes('appointments.create') && rec.includes('billing.create'));
  assert.ok(!rec.includes('settings.edit') && !rec.includes('staff.create') && !rec.includes('reports.view'));
  assert.ok(!permissionsFor('lab_technician').includes('appointments.view'));
  assert.ok(!permissionsFor('receptionist', { modules: { billing: false } }).some((x) => x.startsWith('billing.')));
  assert.ok(!permissionsFor('clinic_admin', { modules: { reports: false } }).includes('reports.view'));
  assert.deepEqual(permissionsFor('doctor', { rolePermissions: { doctor: ['patients.view', 'bogus.view'] } }), ['patients.view'], 'clinic overrides apply; unknown ones are dropped');
  assert.deepEqual(permissionsFor('super_admin'), [], 'the super admin has no clinic permissions');
  assert.ok(CLINIC_ROLES.includes('pharmacist') && CLINIC_ROLES.includes('nurse'));
});
