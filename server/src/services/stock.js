/**
 * Stock rules: first-expiry-first-out, never below zero, every change in the ledger (StockMove).
 * Quantities are taken with conditional updates ({ qty ≥ n } → −n), so two counters selling the
 * last strip at once can't both succeed.
 */
import { HttpError, addDays } from '../lib/http.js';

/** Days from today to a YYYY-MM-DD expiry (negative = expired). */
export const daysTo = (today, expiry) => Math.round((new Date(`${expiry}T00:00:00`) - new Date(`${today}T00:00:00`)) / 86400000);

/** Plan a FEFO pick from batches sorted by expiry; pure, unit-tested. Returns [{ batch, take }] or null when short. */
export function planPick(batches, qty, today) {
  const usable = batches.filter((b) => b.qty > 0 && b.expiry >= today).sort((a, b) => a.expiry.localeCompare(b.expiry));
  const out = [];
  let left = qty;
  for (const b of usable) {
    if (left <= 0) break;
    const take = Math.min(b.qty, left);
    out.push({ batch: b, take });
    left -= take;
  }
  return left > 0 ? null : out;
}

/** Takes qty of an item, oldest expiry first. Returns the batch lines taken. Throws 409 when short. */
export async function takeStock(req, item, qty, { kind, ref, note }) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const batches = await req.db.Batch.find({ item: item._id, qty: { $gt: 0 } }).lean();
    const plan = planPick(batches, qty, req.today);
    if (!plan) {
      const have = batches.filter((b) => b.expiry >= req.today).reduce((s, b) => s + b.qty, 0);
      throw new HttpError(409, `Only ${have} ${item.unit || 'units'} of ${item.name} in stock`);
    }
    const done = [];
    let ok = true;
    for (const { batch, take } of plan) {
      const r = await req.db.Batch.updateOne({ _id: batch._id, qty: { $gte: take } }, { $inc: { qty: -take } });
      if (!r.modifiedCount) {
        ok = false;
        break;
      }
      done.push({ batch, take });
    }
    if (!ok) {
      // Someone took stock meanwhile: put back what we took and try again with fresh numbers.
      for (const { batch, take } of done) await req.db.Batch.updateOne({ _id: batch._id }, { $inc: { qty: take } });
      continue;
    }
    for (const { batch, take } of done) await req.db.StockMove.create({ item: item._id, batch: batch._id, qty: -take, kind, ref, note, byName: req.user?.name });
    return done.map(({ batch, take }) => ({ batch: batch._id, batchNo: batch.batchNo, expiry: batch.expiry, qty: take, costPrice: batch.costPrice }));
  }
  throw new HttpError(409, 'Stock changed while saving. Please try again.');
}

/** Puts stock back into a batch (returns). */
export async function putBack(req, itemId, batchId, qty, { kind = 'return', ref, note }) {
  await req.db.Batch.updateOne({ _id: batchId }, { $inc: { qty } });
  await req.db.StockMove.create({ item: itemId, batch: batchId, qty, kind, ref, note, byName: req.user?.name });
}

/** Stock summary per item: on hand (unexpired), expired, nearest expiry, low and expiring flags. */
export function summarise(items, batches, today, soonDays = 90) {
  const soon = addDays(today, soonDays);
  return items.map((it) => {
    const mine = batches.filter((b) => String(b.item) === String(it._id) && b.qty > 0);
    const good = mine.filter((b) => b.expiry >= today);
    const onHand = good.reduce((s, b) => s + b.qty, 0);
    const expiredQty = mine.filter((b) => b.expiry < today).reduce((s, b) => s + b.qty, 0);
    const nearest = good.map((b) => b.expiry).sort()[0] ?? null;
    const value = good.reduce((s, b) => s + b.qty * (b.costPrice || 0), 0);
    return { item: it, onHand, expiredQty, nearestExpiry: nearest, low: onHand <= (it.reorderLevel ?? 0), expiringSoon: Boolean(nearest && nearest <= soon), stockValue: Math.round(value) };
  });
}

/** Units to dispense for a prescription line: dose count × times a day × days, when all are numbers. */
export function suggestQty(line, perDayByFreq = {}) {
  const dose = parseFloat(String(line.dose || '').replace(',', '.'));
  const perDay = perDayByFreq[line.frequency] ?? 0;
  const days = Number(line.durationDays) || 0;
  if (!(dose > 0) || !(perDay > 0) || !(days > 0)) return 1;
  return Math.ceil(dose * perDay * days);
}
