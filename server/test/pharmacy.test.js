import { test } from 'node:test';
import assert from 'node:assert/strict';
import { passwordProblem, passwordStrength } from '../src/lib/password.js';
import { marginPercent, discountAllowance, allergyWarnings, supplierBalance, expiryBucket, salesSummary, salesByDay, itemsSold, cashClosing, valuation, importRow, dupKey } from '../src/services/pharmacy.js';
import { planPick } from '../src/services/stock.js';
import { ITEM_FORMS } from '../src/models/modules.js';
import { ALL_PERMISSIONS, DEFAULT_ROLE_PERMISSIONS, permissionsFor } from '../src/auth/permissions.js';

test('password rules: 8+ characters with letters and numbers', () => {
  assert.equal(passwordProblem('Abc12345'), null);
  assert.match(passwordProblem('Ab1'), /8 characters/);
  assert.match(passwordProblem('abcdefgh'), /number/);
  assert.match(passwordProblem('12345678'), /letter/);
  assert.match(passwordProblem(' abc12345'), /spaces/);
  assert.equal(passwordStrength(''), 0);
  assert.ok(passwordStrength('Correct-Horse-42') > passwordStrength('abcd1234'));
  assert.equal(passwordStrength('aaaaaaaa'), 0);
});

test('pharmacist defaults: counter sales, stock view and returns; not prices, purchases or reports', () => {
  const p = permissionsFor('pharmacist', { modules: {} });
  for (const x of ['pharmacy.view', 'pharmacy.create', 'pharmacy.return']) assert.ok(p.includes(x), x);
  for (const x of ['pharmacy.edit', 'pharmacy.purchase', 'pharmacy.reports', 'pharmacy.delete']) assert.ok(!p.includes(x), x);
  const admin = permissionsFor('clinic_admin', { modules: {} });
  for (const x of ['pharmacy.edit', 'pharmacy.purchase', 'pharmacy.reports', 'pharmacy.return']) assert.ok(admin.includes(x), x);
  assert.ok(!permissionsFor('clinic_admin', { modules: { pharmacy: false } }).some((x) => x.startsWith('pharmacy.')), 'module off removes them');
  for (const list of Object.values(DEFAULT_ROLE_PERMISSIONS)) for (const x of list) assert.ok(ALL_PERMISSIONS.includes(x), x);
});

test('FEFO pick skips expired batches and takes the earliest expiry first', () => {
  const b = [
    { _id: 1, qty: 5, expiry: '2020-01-01' },
    { _id: 2, qty: 10, expiry: '2031-01-01' },
    { _id: 3, qty: 4, expiry: '2030-01-01' },
  ];
  assert.deepEqual(planPick(b, 6, '2026-12-13').map((x) => [x.batch._id, x.take]), [[3, 4], [2, 2]]);
  assert.equal(planPick(b, 15, '2026-12-13'), null, 'expired 5 never count');
});

test('prices, discounts and supplier balances', () => {
  assert.equal(marginPercent(50, 62.5), 20);
  assert.equal(marginPercent(10, 0), 0);
  assert.equal(discountAllowance([{ amount: 125, limit: 10 }, { amount: 100, limit: 0 }]), 12.5);
  assert.equal(discountAllowance([{ amount: 100, limit: 250 }]), 100, 'limit capped at 100%');
  assert.equal(supplierBalance(500, [{ kind: 'invoice', amount: 6600 }, { kind: 'payment', amount: 2000 }, { kind: 'return', amount: 180 }]), 4920);
  assert.deepEqual([-1, 0, 30, 31, 60, 61, 90, 91].map(expiryBucket), ['expired', '30', '30', '60', '60', '90', '90', null]);
});

test('allergy warnings match brand or generic names', () => {
  const items = [{ _id: 'a', name: 'Augmentin', generic: 'Amoxicillin + Clavulanic acid' }, { _id: 'b', name: 'Panadol', generic: 'Paracetamol' }];
  assert.deepEqual(allergyWarnings(['amoxicillin'], items).map((w) => w.itemId), ['a']);
  assert.deepEqual(allergyWarnings(['Panadol'], items).map((w) => w.itemId), ['b']);
  assert.deepEqual(allergyWarnings(['Dust', 'x'], items), []);
});

test('sales maths: discounts shared, returns removed, profit and cash closing', () => {
  const sales = [
    { date: '2026-12-01', subtotal: 200, discount: 20, total: 180, refunded: 0, method: 'Cash', byName: 'Ali', items: [{ item: 'p', name: 'Panadol', qty: 10, returned: 0, unitPrice: 20, costPrice: 12 }] },
    { date: '2026-12-01', subtotal: 100, discount: 0, total: 100, refunded: 25, method: 'JazzCash', byName: 'Sana', items: [{ item: 'a', name: 'Augmentin', qty: 4, returned: 1, unitPrice: 25, costPrice: 20 }] },
    { date: '2026-12-02', subtotal: 50, discount: 0, total: 50, refunded: 0, method: 'Cash', byName: 'Ali', items: [{ item: 'p', name: 'Panadol', qty: 2, returned: 0, unitPrice: 25, costPrice: 12 }] },
  ];
  const t = salesSummary(sales);
  assert.deepEqual({ gross: t.gross, discount: t.discount, returns: t.returns, net: t.net, cost: t.cost, profit: t.profit }, { gross: 350, discount: 20, returns: 25, net: 305, cost: 204, profit: 101 });
  const days = salesByDay(sales);
  assert.deepEqual(days.map((d) => [d.date, d.net]), [['2026-12-01', 255], ['2026-12-02', 50]]);
  assert.equal(days.reduce((s, d) => s + d.net, 0), t.net);
  const sold = itemsSold(sales);
  assert.deepEqual(sold.map((x) => [x.name, x.qty, x.revenue]), [['Panadol', 12, 230], ['Augmentin', 3, 75]]);
  const close = cashClosing(sales);
  assert.deepEqual(close.find((x) => x.pharmacist === 'Ali').byMethod, { Cash: 230 });
  assert.equal(close.find((x) => x.pharmacist === 'Sana').net, 75);
});

test('stock valuation leaves out expired stock', () => {
  const items = [{ _id: 'x', name: 'Panadol', salePrice: 3 }];
  const batches = [{ item: 'x', qty: 10, expiry: '2030-01-01', costPrice: 2 }, { item: 'x', qty: 5, expiry: '2020-01-01', costPrice: 2 }];
  assert.deepEqual(valuation(items, batches, '2026-12-13'), [{ itemId: 'x', name: 'Panadol', qty: 10, cost: 20, retail: 30 }]);
});

test('import rows: loose column names, form aliases, number checks', () => {
  const r = importRow({ 'Brand Name': ' Amoxil ', Company: 'GSK', TYPE: 'caps', 'Pack size': '20', MRP: 'Rs. 1,250', 'min level': '40' }, ITEM_FORMS);
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, { name: 'Amoxil', manufacturer: 'GSK', form: 'Capsule', packSize: 20, salePrice: 1250, reorderLevel: 40 });
  assert.equal(importRow({ Name: 'X' }, ITEM_FORMS).ok, false, 'name too short');
  assert.match(importRow({ Name: 'Xyz', Form: 'Spray-gun' }, ITEM_FORMS).error, /Unknown form/);
  assert.match(importRow({ Name: 'Xyz', 'Discount limit': '150' }, ITEM_FORMS).error, /discount limit/);
  assert.equal(dupKey({ name: 'Augmentin ', strength: '625 MG', form: 'Tablet' }), dupKey({ name: 'augmentin', strength: '625mg', form: 'tablet' }));
});
