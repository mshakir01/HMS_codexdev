import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { effectiveStatus, trialView, leftText, claimKeys, purgeDate, newCode, hashCode, sameHash, localTime, DEFAULT_TRIAL_SETTINGS } from '../src/services/trial.js';
import { trialGuard } from '../src/middleware/index.js';

const H = 3600 * 1000;
const S = DEFAULT_TRIAL_SETTINGS;

test('TRIAL-1 an active trial counts as expired once its end has passed', () => {
  const now = new Date('2026-12-25T12:00:00Z');
  assert.equal(effectiveStatus({ status: 'active', end: new Date(now.getTime() + H) }, now), 'active');
  assert.equal(effectiveStatus({ status: 'active', end: new Date(now.getTime() - 1) }, now), 'expired');
  assert.equal(effectiveStatus({ status: 'converted', end: new Date(now.getTime() - H) }, now), 'converted');
  assert.equal(effectiveStatus({ status: 'blocked', end: new Date(now.getTime() + H) }, now), 'blocked');
});

test('TRIAL-2 view: time left, read-only after the end, data kept for the retention days', () => {
  const now = new Date('2026-12-25T12:00:00Z');
  const start = new Date(now.getTime() - 19 * H);
  const active = trialView({ trial: { status: 'active', start, end: new Date(start.getTime() + 72 * H) } }, S, now);
  assert.equal(active.status, 'active');
  assert.equal(active.msLeft, 53 * H);
  assert.equal(active.readOnly, false);
  const ended = trialView({ trial: { status: 'active', start, end: new Date(now.getTime() - H) } }, S, now);
  assert.equal(ended.readOnly, true);
  assert.equal(ended.msLeft, 0);
  assert.equal(new Date(ended.purgeAt).getTime(), now.getTime() - H + 15 * 24 * H);
  assert.equal(purgeDate({ end: now, purgeAt: new Date('2027-01-01T00:00:00Z') }, S).toISOString(), '2027-01-01T00:00:00.000Z');
});

test('TRIAL-3 banner text: days and hours, then hours and minutes', () => {
  assert.equal(leftText(53 * H), '2 days 5 hours');
  assert.equal(leftText(72 * H), '3 days');
  assert.equal(leftText(3 * H + 10 * 60000), '3 hours 10 minutes');
  assert.equal(leftText(H), '1 hour');
  assert.equal(leftText(12 * 60000), '12 minutes');
  assert.equal(leftText(-5), '0 minutes');
});

test('TRIAL-4 one trial per email, phone and clinic name: details are compared normalised', () => {
  const a = claimKeys({ email: ' Owner@Clinic.PK ', phone: '0300-123 4567', clinicName: 'City Care Clinic' });
  const b = claimKeys({ email: 'owner@clinic.pk', phone: '+92 300 1234567', clinicName: 'city-care  CLINIC!' });
  assert.deepEqual(a, b);
  assert.deepEqual(a, { email: 'owner@clinic.pk', phone: '923001234567', name: 'citycareclinic' });
});

test('TRIAL-5 codes: six digits, stored hashed, compared safely', () => {
  const code = newCode();
  assert.match(code, /^\d{6}$/);
  const h = hashCode(code, 'abc');
  assert.ok(sameHash(hashCode(code, 'abc'), h));
  assert.ok(!sameHash(hashCode(code, 'other-signup'), h));
  assert.ok(!sameHash(hashCode(String((Number(code) + 1) % 1e6).padStart(6, '0'), 'abc'), h));
});

test('TRIAL-6 times are shown in the clinic time zone', () => {
  assert.equal(localTime('2026-12-28T16:30:00Z', 'Asia/Karachi'), 'Mon 28 Dec, 9:30 pm');
  assert.equal(localTime('2026-12-28T16:30:00Z', 'Asia/Dubai'), 'Mon 28 Dec, 8:30 pm');
});

const req = (method, url) => ({ method, originalUrl: url });
const clinicWith = (trial) => ({ trial });
const err = (fn) => {
  try {
    fn();
    return null;
  } catch (e) {
    return e.details?.code ?? 'error';
  }
};

test('TRIAL-7 guard: an ended trial can read but not write; paying and signing out still work', () => {
  const ended = clinicWith({ status: 'active', end: new Date(Date.now() - H) });
  assert.equal(err(() => trialGuard(req('GET', '/api/patients'), ended)), null);
  assert.equal(err(() => trialGuard(req('POST', '/api/patients'), ended)), 'trial_readonly');
  assert.equal(err(() => trialGuard(req('PATCH', '/api/settings/profile'), ended)), 'trial_readonly');
  assert.equal(err(() => trialGuard(req('POST', '/api/trial/payment'), ended)), null);
  assert.equal(err(() => trialGuard(req('POST', '/api/auth/logout'), ended)), null);
  const active = clinicWith({ status: 'active', end: new Date(Date.now() + H) });
  assert.equal(err(() => trialGuard(req('POST', '/api/patients'), active)), null);
});

test('TRIAL-8 guard: no export or bulk messaging during a trial; none of the limits after converting', () => {
  const active = clinicWith({ status: 'active', end: new Date(Date.now() + H) });
  assert.equal(err(() => trialGuard(req('GET', '/api/appointments/export.csv?from=1'), active)), 'trial_limit');
  assert.equal(err(() => trialGuard(req('GET', '/api/reports/monthly.csv'), active)), 'trial_limit');
  assert.equal(err(() => trialGuard(req('POST', '/api/notifications/reminders'), active)), 'trial_limit');
  const paid = clinicWith({ status: 'converted', end: new Date(Date.now() - 99 * H) });
  assert.equal(err(() => trialGuard(req('GET', '/api/reports/monthly.csv'), paid)), null);
  assert.equal(err(() => trialGuard(req('POST', '/api/patients'), paid)), null);
  assert.equal(err(() => trialGuard(req('GET', '/api/patients'), clinicWith({ status: 'blocked', end: new Date(Date.now() + H) }))), 'trial_blocked');
  assert.equal(err(() => trialGuard(req('POST', '/api/patients'), {})), null); // not a trial clinic
});

test('TRIAL-9 email: talks SMTP with STARTTLS refused cleanly and AUTH on a TLS-less test server', async () => {
  // A tiny fake SMTP server without STARTTLS: the sender must refuse to send credentials in clear.
  const server = net.createServer((s) => {
    s.write('220 test ESMTP\r\n');
    s.on('data', (d) => {
      const line = d.toString();
      if (/^EHLO/i.test(line)) s.write('250-test\r\n250 AUTH LOGIN\r\n');
      else if (/^QUIT/i.test(line)) s.end('221 bye\r\n');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { config } = await import('../src/config.js');
  Object.assign(config, { SMTP_HOST: '127.0.0.1', SMTP_PORT: server.address().port, SMTP_USER: 'u@x.test', SMTP_PASS: 'secret' });
  const { sendMail } = await import('../src/services/mail.js');
  const out = await sendMail({ to: 'a@b.test', subject: 'Hi', text: 'Body' });
  assert.equal(out.status, 'failed');
  assert.match(out.error, /STARTTLS/);
  Object.assign(config, { SMTP_HOST: undefined, SMTP_USER: undefined, SMTP_PASS: undefined });
  assert.equal((await sendMail({ to: 'a@b.test', subject: 'Hi', text: 'x' })).status, 'not_configured');
  server.close();
});
