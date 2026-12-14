import { Router } from 'express';
import { z } from 'zod';
import { ITEM_FORMS, POS_METHODS } from '../models/index.js';
import { ah, notFound, badRequest, conflict, escapeRegex, addDays, newId, subById, HttpError } from '../lib/http.js';
import { guardClinicId, requirePermission, validate } from '../middleware/index.js';
import { toPatient } from '../lib/serialize.js';
import { logActivity, nextRef } from '../services/activity.js';
import { createInvoice, pay, openSession } from '../services/billing.js';
import { takeStock, putBack, summarise, suggestQty, daysTo } from '../services/stock.js';
import { FREQUENCIES } from '../data/medicines.js';
import { r2 as round2, marginPercent, discountAllowance, allergyWarnings, supplierBalance, expiryBucket, salesSummary, salesByDay, itemsSold, cashClosing, valuation, importRow, dupKey } from '../services/pharmacy.js';

/**
 * Stock for one store. Mounted twice: /api/pharmacy (medicines, sales and dispensing; pharmacy.*)
 * and /api/inventory (consumables and supplies issued to departments; inventory.*).
 */
export function stockRouter(store) {
  const mod = store === 'pharmacy' ? 'pharmacy' : 'inventory';
  // Pharmacy has finer permissions (auth/permissions.js EXTRA_PERMISSIONS); the general store maps them to its four.
  const ACT = store === 'pharmacy' ? {} : { return: 'edit', purchase: 'create', reports: 'view' };
  const permName = (a) => `${mod}.${ACT[a] ?? a}`;
  const perm = (a) => requirePermission(permName(a));
  const has = (req, a) => req.user.permissions.includes(permName(a));
  const r = Router();
  for (const p of ['id', 'itemId', 'batchId', 'saleId', 'supplierId', 'orderId', 'holdId', 'patientId']) r.param(p, guardClinicId);
  const oid = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
  const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date');
  const qty = z.coerce.number().positive('Enter a quantity above zero').max(1_000_000);
  const r2 = (n) => Math.round(n * 100) / 100;

  /* ---------- items ---------- */
  const itemBody = z.object({
    name: z.string().trim().min(2, 'Enter the name').max(120),
    generic: z.string().trim().max(120).optional(),
    manufacturer: z.string().trim().max(120).optional(),
    strength: z.string().trim().max(40).optional(),
    form: z.enum(ITEM_FORMS).default(store === 'pharmacy' ? 'Tablet' : 'Supply'),
    category: z.string().trim().max(60).optional(),
    unit: z.string().trim().min(1).max(20).default('unit'),
    packSize: z.coerce.number().int().min(1, 'At least 1 per pack').max(100000).default(1),
    purchasePrice: z.coerce.number().min(0, 'Price can’t be negative').max(10_000_000).default(0),
    salePrice: z.coerce.number().min(0, 'Price can’t be negative').max(10_000_000).default(0),
    discountLimit: z.coerce.number().min(0).max(100, 'At most 100%').default(0),
    reorderLevel: z.coerce.number().int().min(0).max(1_000_000).default(10),
    barcode: z.string().trim().max(40).optional(),
    rack: z.string().trim().max(40).optional(),
    active: z.boolean().optional(),
  });
  /** Same brand + strength + form, or the same barcode, is a duplicate. */
  async function findDuplicate(req, body, selfId) {
    const others = await req.db.Item.find({ store, ...(selfId ? { _id: { $ne: selfId } } : {}), $or: [{ name: new RegExp(`^\\s*${escapeRegex(body.name.trim())}\\s*$`, 'i') }, ...(body.barcode ? [{ barcode: body.barcode }] : [])] }).lean();
    const byBarcode = body.barcode && others.find((o) => o.barcode === body.barcode);
    if (byBarcode) return `Barcode ${body.barcode} is already used by ${byBarcode.name}`;
    const same = others.find((o) => dupKey(o) === dupKey(body));
    return same ? `${same.name}${same.strength ? ` ${same.strength}` : ''} (${same.form}) is already in the list` : null;
  }
  const toItem = (s) => ({ id: String(s.item._id), name: s.item.name, generic: s.item.generic || '', manufacturer: s.item.manufacturer || '', strength: s.item.strength || '', form: s.item.form, category: s.item.category || '', unit: s.item.unit, packSize: s.item.packSize ?? 1, purchasePrice: s.item.purchasePrice ?? 0, salePrice: s.item.salePrice, margin: marginPercent(s.item.purchasePrice, s.item.salePrice), discountLimit: s.item.discountLimit ?? 0, reorderLevel: s.item.reorderLevel, barcode: s.item.barcode || '', rack: s.item.rack || '', active: s.item.active, onHand: s.onHand, expiredQty: s.expiredQty, nearestExpiry: s.nearestExpiry, low: s.low, expiringSoon: s.expiringSoon, stockValue: s.stockValue });

  async function listItems(req, filter = {}, soonDays = 90) {
    const items = await req.db.Item.find({ store, ...filter }).sort({ name: 1 }).lean();
    const batches = await req.db.Batch.find({ item: { $in: items.map((i) => i._id) }, qty: { $gt: 0 } }).lean();
    return summarise(items, batches, req.today, soonDays);
  }

  r.get(
    '/items',
    perm('view'),
    validate({ query: z.object({ q: z.string().trim().max(80).default(''), show: z.enum(['all', 'low', 'expiring', 'expired', 'in_stock', 'inactive']).default('all'), days: z.coerce.number().refine((n) => [30, 60, 90].includes(n), 'Use 30, 60 or 90').default(90) }) }),
    ah(async (req, res) => {
      const { q, show, days } = req.q;
      const f = q ? { $or: [{ name: new RegExp(escapeRegex(q), 'i') }, { generic: new RegExp(escapeRegex(q), 'i') }, { manufacturer: new RegExp(escapeRegex(q), 'i') }, { barcode: q }] } : {};
      if (show === 'inactive') f.active = false;
      let rows = await listItems(req, f, days);
      if (show === 'low') rows = rows.filter((s) => s.item.active && s.low);
      if (show === 'expiring') rows = rows.filter((s) => s.expiringSoon);
      if (show === 'expired') rows = rows.filter((s) => s.expiredQty > 0);
      if (show === 'in_stock') rows = rows.filter((s) => s.onHand > 0);
      const all = await listItems(req);
      res.json({
        items: rows.map(toItem),
        alerts: { low: all.filter((s) => s.item.active && s.low).length, expiring: all.filter((s) => s.expiringSoon).length, expired: all.filter((s) => s.expiredQty > 0).length },
        stockValue: all.reduce((s, x) => s + x.stockValue, 0),
      });
    }),
  );
  r.post('/items', perm('edit'), validate({ body: itemBody }), ah(async (req, res) => {
    const dup = await findDuplicate(req, req.body);
    if (dup) throw conflict(dup);
    const it = await req.db.Item.create({ ...req.body, store });
    await logActivity(req, { action: 'stock.item', label: `Added ${store === 'pharmacy' ? 'medicine' : 'stock item'}`, detail: `${it.name} ${it.strength || ''}`.trim() });
    res.status(201).json(toItem({ item: it.toObject(), onHand: 0, expiredQty: 0, nearestExpiry: null, low: true, expiringSoon: false, stockValue: 0 }));
  }));
  r.patch('/items/:itemId', perm('edit'), validate({ params: z.object({ itemId: oid }), body: itemBody.partial() }), ah(async (req, res) => {
    const it = await req.db.Item.findOne({ _id: req.params.itemId, store });
    if (!it) throw notFound('Item not found');
    const dup = await findDuplicate(req, { ...it.toObject(), ...req.body }, it._id);
    if (dup) throw conflict(dup);
    const priceBefore = it.salePrice;
    Object.assign(it, req.body);
    await it.save();
    await logActivity(req, { action: 'stock.item', label: 'Edited stock item', detail: `${it.name}${priceBefore !== it.salePrice ? ` · price ${priceBefore} → ${it.salePrice}` : ''}` });
    res.json(toItem((await listItems(req, { _id: it._id }))[0]));
  }));
  r.get('/items/:itemId', perm('view'), validate({ params: z.object({ itemId: oid }) }), ah(async (req, res) => {
    const it = await req.db.Item.findOne({ _id: req.params.itemId, store }).lean();
    if (!it) throw notFound('Item not found');
    const [batches, moves] = await Promise.all([req.db.Batch.find({ item: it._id }).sort({ expiry: 1 }).lean(), req.db.StockMove.find({ item: it._id }).sort({ createdAt: -1 }).limit(100).lean()]);
    res.json({
      item: toItem((await listItems(req, { _id: it._id }))[0]),
      batches: batches.map((b) => ({ id: String(b._id), batchNo: b.batchNo, expiry: b.expiry, qty: b.qty, received: b.received, costPrice: b.costPrice, daysToExpiry: daysTo(req.today, b.expiry) })),
      moves: moves.map((m) => ({ at: m.createdAt, qty: m.qty, kind: m.kind, ref: m.ref || '', note: m.note || '', by: m.byName || '' })),
    });
  }));

  /** Same generic, in stock: offered when a medicine runs out. */
  r.get('/items/:itemId/alternatives', perm('view'), validate({ params: z.object({ itemId: oid }) }), ah(async (req, res) => {
    const it = await req.db.Item.findOne({ _id: req.params.itemId, store }).lean();
    if (!it) throw notFound('Item not found');
    if (!it.generic) return res.json([]);
    const rows = await listItems(req, { _id: { $ne: it._id }, active: true, generic: new RegExp(`^\\s*${escapeRegex(it.generic.trim())}\\s*$`, 'i') });
    res.json(rows.filter((x) => x.onHand > 0).map(toItem).sort((a, b) => (a.strength === it.strength ? -1 : 0) - (b.strength === it.strength ? -1 : 0) || a.salePrice - b.salePrice));
  }));

  /** Barcode scanner / exact code lookup for the POS. */
  r.get('/lookup', perm('view'), validate({ query: z.object({ code: z.string().trim().min(1).max(40) }) }), ah(async (req, res) => {
    const it = await req.db.Item.findOne({ store, active: true, barcode: req.q.code }).lean();
    if (!it) throw notFound(`No medicine has barcode ${req.q.code}`);
    res.json(toItem((await listItems(req, { _id: it._id }))[0]));
  }));

  /** Deactivate (kept for history; hidden from the counter). */
  r.delete('/items/:itemId', perm('delete'), validate({ params: z.object({ itemId: oid }) }), ah(async (req, res) => {
    const it = await req.db.Item.findOneAndUpdate({ _id: req.params.itemId, store }, { $set: { active: false } }, { new: true }).lean();
    if (!it) throw notFound('Item not found');
    await logActivity(req, { action: 'stock.item', label: 'Deactivated stock item', detail: it.name });
    res.json({ ok: true });
  }));

  /**
   * Import medicines from an Excel or CSV sheet (read in the browser, sent as rows).
   * Duplicates (same brand + strength + form, or barcode) are skipped, or updated with mode "update".
   */
  r.post(
    '/items/import',
    perm('edit'),
    validate({ body: z.object({ rows: z.array(z.record(z.any())).min(1, 'The file has no rows').max(3000, 'Import at most 3,000 rows at a time'), mode: z.enum(['skip', 'update']).default('skip'), dryRun: z.boolean().default(false) }) }),
    ah(async (req, res) => {
      const existing = await req.db.Item.find({ store }).lean();
      const byKey = new Map(existing.map((e) => [dupKey(e), e]));
      const byCode = new Map(existing.filter((e) => e.barcode).map((e) => [e.barcode, e]));
      const out = { created: 0, updated: 0, skipped: [], errors: [] };
      const seen = new Set();
      for (const [i, raw] of req.body.rows.entries()) {
        const rowNo = i + 2; // row 1 is the header
        const parsed = importRow(raw, ITEM_FORMS);
        if (!parsed.ok) {
          out.errors.push({ row: rowNo, error: parsed.error });
          continue;
        }
        const v = parsed.value;
        const key = dupKey(v);
        if (seen.has(key)) {
          out.skipped.push({ row: rowNo, name: v.name, reason: 'Repeated in the file' });
          continue;
        }
        seen.add(key);
        const dup = byKey.get(key) || (v.barcode && byCode.get(v.barcode));
        if (dup && req.body.mode === 'skip') {
          out.skipped.push({ row: rowNo, name: v.name, reason: 'Already in the list' });
          continue;
        }
        if (req.body.dryRun) {
          out[dup ? 'updated' : 'created']++;
          continue;
        }
        if (dup) {
          await req.db.Item.updateOne({ _id: dup._id }, { $set: v });
          out.updated++;
        } else {
          const doc = await req.db.Item.create({ ...v, store });
          byKey.set(key, doc.toObject());
          if (v.barcode) byCode.set(v.barcode, doc.toObject());
          out.created++;
        }
      }
      if (!req.body.dryRun) await logActivity(req, { action: 'stock.import', label: 'Imported medicines', detail: `${out.created} new · ${out.updated} updated · ${out.skipped.length} skipped · ${out.errors.length} errors` });
      res.json(out);
    }),
  );

  /* ---------- suppliers and their accounts ---------- */
  const supplierBody = z.object({ name: z.string().trim().min(2, 'Enter the supplier’s name').max(120), phone: z.string().trim().max(20).optional(), email: z.union([z.literal(''), z.string().trim().toLowerCase().email('Check the email')]).optional(), contact: z.string().trim().max(80).optional(), address: z.string().trim().max(200).optional(), ntn: z.string().trim().max(40).optional(), openingBalance: z.coerce.number().min(0).max(1_000_000_000).optional(), active: z.boolean().optional() });
  const toSupplier = (s, balance) => ({ id: String(s._id), name: s.name, phone: s.phone || '', email: s.email || '', contact: s.contact || '', address: s.address || '', ntn: s.ntn || '', openingBalance: s.openingBalance || 0, active: s.active, ...(balance !== undefined ? { balance } : {}) });
  async function balances(req, ids) {
    const txns = await req.db.SupplierTxn.find({ supplier: { $in: ids } }).select('supplier kind amount').lean();
    const m = new Map();
    for (const t of txns) {
      const k = String(t.supplier);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(t);
    }
    return m;
  }
  // Names only, for pickers (anyone who can see stock); balances need the purchase permission.
  r.get('/suppliers', perm('view'), ah(async (req, res) => {
    const list = await req.db.Supplier.find().sort({ active: -1, name: 1 }).lean();
    if (!has(req, 'purchase')) return res.json(list.map((x) => ({ id: String(x._id), name: x.name, active: x.active })));
    const m = await balances(req, list.map((x) => x._id));
    res.json(list.map((x) => toSupplier(x, supplierBalance(x.openingBalance, m.get(String(x._id)) ?? []))));
  }));
  r.post('/suppliers', perm('purchase'), validate({ body: supplierBody }), ah(async (req, res) => {
    if (await req.db.Supplier.exists({ name: new RegExp(`^\\s*${escapeRegex(req.body.name)}\\s*$`, 'i') })) throw conflict('This supplier is already in the list');
    const s = await req.db.Supplier.create(req.body);
    await logActivity(req, { action: 'stock.supplier', label: 'Added supplier', detail: s.name });
    res.status(201).json(toSupplier(s.toObject(), s.openingBalance || 0));
  }));
  r.patch('/suppliers/:supplierId', perm('purchase'), validate({ params: z.object({ supplierId: oid }), body: supplierBody.partial() }), ah(async (req, res) => {
    const s = await req.db.Supplier.findById(req.params.supplierId);
    if (!s) throw notFound('Supplier not found');
    Object.assign(s, req.body);
    await s.save();
    await logActivity(req, { action: 'stock.supplier', label: 'Edited supplier', detail: s.name });
    const m = await balances(req, [s._id]);
    res.json(toSupplier(s.toObject(), supplierBalance(s.openingBalance, m.get(String(s._id)) ?? [])));
  }));
  /** Supplier account: invoices, payments and returns, newest first, with the running balance. */
  r.get('/suppliers/:supplierId', perm('purchase'), validate({ params: z.object({ supplierId: oid }) }), ah(async (req, res) => {
    const s = await req.db.Supplier.findById(req.params.supplierId).lean();
    if (!s) throw notFound('Supplier not found');
    const txns = await req.db.SupplierTxn.find({ supplier: s._id }).sort({ createdAt: 1 }).lean();
    let run = s.openingBalance || 0;
    const rows = txns.map((t) => {
      run = round2(run + (t.kind === 'invoice' ? t.amount : -t.amount));
      return { id: String(t._id), date: t.date, kind: t.kind, ref: t.ref || '', amount: t.amount, method: t.method || '', note: t.note || '', by: t.byName || '', balance: run };
    });
    res.json({ supplier: toSupplier(s, run), txns: rows.reverse() });
  }));
  r.post(
    '/suppliers/:supplierId/payments',
    perm('purchase'),
    validate({ params: z.object({ supplierId: oid }), body: z.object({ amount: z.coerce.number().positive('Enter the amount').max(1_000_000_000), method: z.enum(['Cash', 'Cheque', 'Bank transfer', 'JazzCash', 'Easypaisa']).default('Cash'), note: z.string().trim().max(200).optional() }) }),
    ah(async (req, res) => {
      const s = await req.db.Supplier.findById(req.params.supplierId).lean();
      if (!s) throw notFound('Supplier not found');
      const ref = await nextRef(req.clinicId, 'SP');
      await req.db.SupplierTxn.create({ supplier: s._id, kind: 'payment', amount: round2(req.body.amount), ref, method: req.body.method, note: req.body.note, byName: req.user.name, date: req.today });
      await logActivity(req, { action: 'stock.payment', label: 'Paid supplier', ref, detail: `${s.name} · ${req.body.amount} · ${req.body.method}` });
      const m = await balances(req, [s._id]);
      res.status(201).json({ ref, balance: supplierBalance(s.openingBalance, m.get(String(s._id)) ?? []) });
    }),
  );

  /* ---------- purchase orders ---------- */
  const toOrder = (o) => ({ id: String(o._id), ref: o.ref, date: o.date, supplierId: String(o.supplier), supplier: o.supplierName || '', status: o.status, expected: o.expected || '', note: o.note || '', total: o.total, by: o.byName || '', lines: o.lines.map((l) => ({ id: String(l._id), itemId: String(l.item), name: l.name, qty: l.qty, costPrice: l.costPrice, received: l.received || 0 })) });
  r.get('/orders', perm('purchase'), validate({ query: z.object({ status: z.enum(['open', 'all']).default('open') }) }), ah(async (req, res) => {
    const f = { store, ...(req.q.status === 'open' ? { status: { $in: ['ordered', 'partly_received'] } } : {}) };
    res.json((await req.db.PurchaseOrder.find(f).sort({ createdAt: -1 }).limit(200).lean()).map(toOrder));
  }));
  r.get('/orders/:orderId', perm('purchase'), validate({ params: z.object({ orderId: oid }) }), ah(async (req, res) => {
    const o = await req.db.PurchaseOrder.findOne({ _id: req.params.orderId, store }).lean();
    if (!o) throw notFound('Purchase order not found');
    res.json(toOrder(o));
  }));
  r.post(
    '/orders',
    perm('purchase'),
    validate({ body: z.object({ supplierId: oid, expected: ymd.optional(), note: z.string().trim().max(300).optional(), lines: z.array(z.object({ itemId: oid, qty, costPrice: z.coerce.number().min(0).max(10_000_000) })).min(1, 'Add at least one medicine').max(200) }) }),
    ah(async (req, res) => {
      const sup = await req.db.Supplier.findById(req.body.supplierId).lean();
      if (!sup) throw badRequest('Choose a supplier from the list');
      const items = await req.db.Item.find({ _id: { $in: req.body.lines.map((l) => l.itemId) }, store }).lean();
      const lines = req.body.lines.map((l) => {
        const it = items.find((i) => String(i._id) === l.itemId);
        if (!it) throw badRequest('Choose items from this store’s list');
        return { _id: newId(), item: it._id, name: `${it.name}${it.strength ? ` ${it.strength}` : ''}`, qty: l.qty, costPrice: l.costPrice, received: 0 };
      });
      const o = await req.db.PurchaseOrder.create({ store, ref: await nextRef(req.clinicId, 'PO'), supplier: sup._id, supplierName: sup.name, lines, total: round2(lines.reduce((s, l) => s + l.qty * l.costPrice, 0)), expected: req.body.expected, note: req.body.note, byName: req.user.name, date: req.today });
      await logActivity(req, { action: 'stock.order', label: 'Purchase order', ref: o.ref, detail: `${sup.name} · ${lines.length} lines · ${o.total}` });
      res.status(201).json(toOrder(o.toObject()));
    }),
  );
  r.post('/orders/:orderId/cancel', perm('purchase'), validate({ params: z.object({ orderId: oid }) }), ah(async (req, res) => {
    const o = await req.db.PurchaseOrder.findOne({ _id: req.params.orderId, store });
    if (!o) throw notFound('Purchase order not found');
    if (o.status === 'received') throw conflict('This order is fully received');
    o.status = 'cancelled';
    await o.save();
    await logActivity(req, { action: 'stock.order', label: 'Cancelled purchase order', ref: o.ref });
    res.json(toOrder(o.toObject()));
  }));

  /* ---------- receive stock (goods received note) ---------- */
  r.get('/receipts', perm('purchase'), ah(async (req, res) => {
    const list = await req.db.StockReceipt.find({ 'lines.0': { $exists: true } }).sort({ createdAt: -1 }).limit(60).lean();
    const mine = [];
    for (const g of list) {
      const its = await req.db.Item.find({ _id: { $in: g.lines.map((l) => l.item) }, store }).select('_id').lean();
      if (its.length) mine.push({ id: String(g._id), ref: g.ref, date: g.date, supplier: g.supplierName || '', supplierInvoice: g.supplierInvoice || '', lines: g.lines.length, total: g.total, paid: g.paid || 0, by: g.byName || '' });
    }
    res.json(mine);
  }));
  r.post(
    '/receipts',
    perm('purchase'),
    validate({ body: z.object({ supplierId: oid.optional(), purchaseOrderId: oid.optional(), supplierInvoice: z.string().trim().max(40).optional(), paid: z.coerce.number().min(0).max(1_000_000_000).default(0), payMethod: z.enum(['Cash', 'Cheque', 'Bank transfer', 'JazzCash', 'Easypaisa']).default('Cash'), lines: z.array(z.object({ itemId: oid, orderLineId: oid.optional(), batchNo: z.string().trim().min(1, 'Enter the batch number').max(40), expiry: ymd, qty, costPrice: z.coerce.number().min(0).max(10_000_000), salePrice: z.coerce.number().min(0).max(10_000_000).optional() })).min(1, 'Add at least one line').max(100) }) }),
    ah(async (req, res) => {
      const b = req.body;
      const po = b.purchaseOrderId ? await req.db.PurchaseOrder.findOne({ _id: b.purchaseOrderId, store }) : null;
      if (b.purchaseOrderId && !po) throw badRequest('Purchase order not found');
      if (po && ['received', 'cancelled'].includes(po.status)) throw conflict(`Purchase order ${po.ref} is ${po.status}`);
      if (po && b.supplierId && String(po.supplier) !== b.supplierId) throw badRequest('This purchase order is from another supplier');
      const supplierId = b.supplierId || (po ? String(po.supplier) : undefined);
      const sup = supplierId ? await req.db.Supplier.findById(supplierId).lean() : null;
      if (supplierId && !sup) throw badRequest('Choose a supplier from the list');
      const items = await req.db.Item.find({ _id: { $in: b.lines.map((l) => l.itemId) }, store }).lean();
      for (const l of b.lines) {
        const it = items.find((i) => String(i._id) === l.itemId);
        if (!it) throw badRequest('Choose items from this store’s list');
        if (l.expiry <= req.today) throw badRequest(`${it.name}: batch ${l.batchNo} is already expired`);
      }
      const total = r2(b.lines.reduce((s, l) => s + l.qty * l.costPrice, 0));
      if (b.paid > total) throw badRequest('Paid can’t be more than the invoice total');
      if (b.paid > 0 && !sup) throw badRequest('Choose the supplier you paid');
      const g = await req.db.StockReceipt.create({ ref: await nextRef(req.clinicId, 'GRN'), supplier: sup?._id, supplierName: sup?.name, supplierInvoice: b.supplierInvoice, purchaseOrder: po?._id, paid: b.paid, date: req.today, byName: req.user.name, total, lines: b.lines.map((l) => ({ _id: newId(), item: l.itemId, name: items.find((i) => String(i._id) === l.itemId).name, batchNo: l.batchNo, expiry: l.expiry, qty: l.qty, costPrice: l.costPrice })) });
      for (const l of b.lines) {
        const batch = await req.db.Batch.create({ item: l.itemId, batchNo: l.batchNo, expiry: l.expiry, qty: l.qty, received: l.qty, costPrice: l.costPrice, supplier: sup?._id, receipt: g._id });
        await req.db.StockMove.create({ item: l.itemId, batch: batch._id, qty: l.qty, kind: 'receive', ref: g.ref, byName: req.user.name });
        await req.db.Item.updateOne({ _id: l.itemId }, { $set: { purchasePrice: l.costPrice, ...(l.salePrice !== undefined ? { salePrice: l.salePrice } : {}) } });
      }
      if (po) {
        for (const l of b.lines) {
          const ol = (l.orderLineId && po.lines.id(l.orderLineId)) || po.lines.find((x) => String(x.item) === l.itemId && (x.received || 0) < x.qty);
          if (ol) ol.received = (ol.received || 0) + l.qty;
        }
        po.status = po.lines.every((x) => (x.received || 0) >= x.qty) ? 'received' : 'partly_received';
        await po.save();
      }
      // Purchase invoice on the supplier's account, and what was paid on the spot.
      if (sup) {
        await req.db.SupplierTxn.create({ supplier: sup._id, kind: 'invoice', amount: total, ref: g.ref, note: b.supplierInvoice ? `Invoice ${b.supplierInvoice}` : undefined, byName: req.user.name, date: req.today });
        if (b.paid > 0) await req.db.SupplierTxn.create({ supplier: sup._id, kind: 'payment', amount: round2(b.paid), ref: g.ref, method: b.payMethod, note: 'Paid on receipt', byName: req.user.name, date: req.today });
      }
      await logActivity(req, { action: 'stock.receive', label: 'Received stock', ref: g.ref, detail: `${sup?.name || 'No supplier'}${po ? ` · ${po.ref}` : ''} · ${b.lines.length} lines · ${g.total}` });
      res.status(201).json({ id: String(g._id), ref: g.ref, total: g.total, paid: g.paid || 0, purchaseOrder: po ? { ref: po.ref, status: po.status } : null });
    }),
  );

  /** Correct a count, or write off damaged or expired stock. Needs a reason; logged in the ledger. */
  r.post(
    '/batches/:batchId/adjust',
    perm('edit'),
    validate({ params: z.object({ batchId: oid }), body: z.object({ change: z.coerce.number().int().refine((n) => n !== 0, 'Enter how many to add or remove'), reason: z.string().trim().min(3, 'Give a reason').max(200), kind: z.enum(['count', 'damaged', 'lost', 'expired']).optional(), expired: z.boolean().optional() }) }),
    ah(async (req, res) => {
      const bt = await req.db.Batch.findById(req.params.batchId).lean();
      const it = bt && (await req.db.Item.findOne({ _id: bt.item, store }).lean());
      if (!it) throw notFound('Batch not found');
      const { change } = req.body;
      const kind = req.body.kind ?? (req.body.expired ? 'expired' : 'count');
      if (kind !== 'count' && change > 0) throw badRequest('Damaged, lost or expired stock can only be taken out');
      if (change < 0) {
        const r0 = await req.db.Batch.updateOne({ _id: bt._id, qty: { $gte: -change } }, { $inc: { qty: change } });
        if (!r0.modifiedCount) throw conflict(`Batch ${bt.batchNo} has only ${bt.qty}`);
      } else await req.db.Batch.updateOne({ _id: bt._id }, { $inc: { qty: change } });
      const LABEL = { count: 'Adjusted stock', damaged: 'Wrote off damaged stock', lost: 'Wrote off lost stock', expired: 'Wrote off expired stock' };
      await req.db.StockMove.create({ item: it._id, batch: bt._id, qty: change, kind: kind === 'count' ? 'adjust' : kind, note: req.body.reason, byName: req.user.name });
      await logActivity(req, { action: 'stock.adjust', label: LABEL[kind], detail: `${it.name} · batch ${bt.batchNo} · ${change > 0 ? '+' : ''}${change} · ${req.body.reason}` });
      res.json({ ok: true });
    }),
  );

  /* ---------- purchase returns (stock sent back to the supplier) ---------- */
  r.get('/purchase-returns', perm('purchase'), ah(async (req, res) => {
    const list = await req.db.PurchaseReturn.find().sort({ createdAt: -1 }).limit(100).lean();
    res.json(list.map((x) => ({ id: String(x._id), ref: x.ref, date: x.date, supplier: x.supplierName || '', total: x.total, reason: x.reason || '', by: x.byName || '', lines: x.lines.map((l) => ({ name: l.name, batchNo: l.batchNo, qty: l.qty, costPrice: l.costPrice })) })));
  }));
  r.post(
    '/purchase-returns',
    perm('purchase'),
    validate({ body: z.object({ supplierId: oid, reason: z.string().trim().min(3, 'Give a reason').max(200), lines: z.array(z.object({ batchId: oid, qty })).min(1, 'Add at least one batch').max(100) }) }),
    ah(async (req, res) => {
      const sup = await req.db.Supplier.findById(req.body.supplierId).lean();
      if (!sup) throw badRequest('Choose a supplier from the list');
      const ref = await nextRef(req.clinicId, 'PR');
      const lines = [];
      const done = [];
      try {
        for (const l of req.body.lines) {
          const bt = await req.db.Batch.findById(l.batchId).lean();
          const it = bt && (await req.db.Item.findOne({ _id: bt.item, store }).lean());
          if (!it) throw notFound('Batch not found');
          // Expired stock may go back to the supplier, so this takes from the batch directly (not FEFO).
          const r0 = await req.db.Batch.updateOne({ _id: bt._id, qty: { $gte: l.qty } }, { $inc: { qty: -l.qty } });
          if (!r0.modifiedCount) throw conflict(`Batch ${bt.batchNo} of ${it.name} has only ${bt.qty}`);
          done.push({ bt, qty: l.qty });
          await req.db.StockMove.create({ item: it._id, batch: bt._id, qty: -l.qty, kind: 'purchase_return', ref, note: req.body.reason, byName: req.user.name });
          lines.push({ _id: newId(), item: it._id, name: `${it.name}${it.strength ? ` ${it.strength}` : ''}`, batch: bt._id, batchNo: bt.batchNo, expiry: bt.expiry, qty: l.qty, costPrice: bt.costPrice || 0 });
        }
      } catch (e) {
        for (const d of done) {
          await req.db.Batch.updateOne({ _id: d.bt._id }, { $inc: { qty: d.qty } });
          await req.db.StockMove.create({ item: d.bt.item, batch: d.bt._id, qty: d.qty, kind: 'adjust', ref, note: 'Purchase return not completed', byName: req.user.name });
        }
        throw e;
      }
      const total = round2(lines.reduce((s, l) => s + l.qty * l.costPrice, 0));
      const pr = await req.db.PurchaseReturn.create({ ref, supplier: sup._id, supplierName: sup.name, lines, total, reason: req.body.reason, byName: req.user.name, date: req.today });
      await req.db.SupplierTxn.create({ supplier: sup._id, kind: 'return', amount: total, ref, note: req.body.reason, byName: req.user.name, date: req.today });
      await logActivity(req, { action: 'stock.return', label: 'Returned stock to supplier', ref, detail: `${sup.name} · ${lines.length} lines · ${total} · ${req.body.reason}` });
      res.status(201).json({ id: String(pr._id), ref, total });
    }),
  );

  /* ---------- inventory: issue to a department ---------- */
  if (store === 'general') {
    r.post(
      '/issue',
      perm('edit'),
      validate({ body: z.object({ itemId: oid, qty, to: z.string().trim().min(2, 'Say where it goes, e.g. Ward A').max(60), note: z.string().trim().max(200).optional() }) }),
      ah(async (req, res) => {
        const it = await req.db.Item.findOne({ _id: req.body.itemId, store }).lean();
        if (!it) throw notFound('Item not found');
        const taken = await takeStock(req, it, req.body.qty, { kind: 'issue', note: `To ${req.body.to}${req.body.note ? ` · ${req.body.note}` : ''}` });
        await logActivity(req, { action: 'stock.issue', label: 'Issued stock', detail: `${it.name} × ${req.body.qty} → ${req.body.to}` });
        res.json({ taken });
      }),
    );
    return r;
  }

  /* ---------- pharmacy: prescriptions waiting, sales and returns ---------- */
  const perDay = Object.fromEntries(FREQUENCIES.map((f) => [f.en, f.perDay]));
  r.get('/prescriptions', perm('view'), validate({ query: z.object({ days: z.coerce.number().int().min(1).max(30).default(3) }) }), ah(async (req, res) => {
    const from = addDays(req.today, -(req.q.days - 1));
    const encs = await req.db.Encounter.find({ status: 'signed', date: { $gte: from }, 'rx.items.0': { $exists: true } }).sort({ signedAt: -1 }).limit(100).populate({ path: 'patient', select: 'name mrNumber phone gender dob allergies conditions' }).populate({ path: 'doctor', select: 'name' }).lean();
    const dispensed = new Set((await req.db.Sale.find({ encounter: { $in: encs.map((e) => e._id) } }).select('encounter').lean()).map((s) => String(s.encounter)));
    const catalog = (await listItems(req, { active: true })).map(toItem);
    const match = (name) => catalog.find((c) => c.name.toLowerCase() === name.toLowerCase()) || catalog.find((c) => c.name.toLowerCase().startsWith(name.toLowerCase().split(' ')[0]));
    res.json(
      encs.map((e) => ({
        id: String(e._id),
        rxNumber: e.rx.number,
        date: e.date,
        signedAt: e.signedAt,
        doctor: e.doctor?.name || '',
        patient: toPatient(e.patient),
        dispensed: dispensed.has(String(e._id)),
        lines: e.rx.items.map((l) => {
          const m = match(l.name);
          return { name: l.name, strength: l.strength || '', dose: l.dose || '', frequency: l.frequency || '', durationDays: l.durationDays ?? null, instructionsUr: l.instructionsUr || '', match: m ? { id: m.id, name: m.name, strength: m.strength, onHand: m.onHand, salePrice: m.salePrice, unit: m.unit } : null, qty: m && ['Tablet', 'Capsule'].includes(m.form) ? suggestQty(l, perDay) : 1 };
        }),
      })),
    );
  }));

  const toSale = (s) => ({ id: String(s._id), ref: s.ref, date: s.date, customer: s.patient?.name || s.customerName || 'Walk-in customer', customerPhone: s.customerPhone || s.patient?.phone || '', method: s.method || (s.invoice ? 'Billed' : ''), tendered: s.tendered || 0, refunded: s.refunded || 0, patientId: s.patient?._id ? String(s.patient._id) : s.patient ? String(s.patient) : null, encounterId: s.encounter ? String(s.encounter) : null, admissionId: s.admission ? String(s.admission) : null, items: s.items.map((i) => ({ id: String(i._id), name: i.name, batchNo: i.batchNo, expiry: i.expiry, qty: i.qty, returned: i.returned || 0, unitPrice: i.unitPrice, amount: i.amount })), subtotal: s.subtotal, discount: s.discount, total: s.total, status: s.status, invoiceId: s.invoice ? String(s.invoice) : null, by: s.byName || '', at: s.createdAt });
  r.get('/sales', perm('view'), validate({ query: z.object({ days: z.coerce.number().int().min(1).max(366).default(7), q: z.string().trim().max(40).default('') }) }), ah(async (req, res) => {
    const f = { date: { $gte: addDays(req.today, -(req.q.days - 1)) } };
    if (req.q.q) f.$or = [{ ref: new RegExp(escapeRegex(req.q.q), 'i') }, { customerName: new RegExp(escapeRegex(req.q.q), 'i') }, { customerPhone: new RegExp(escapeRegex(req.q.q)) }];
    const list = await req.db.Sale.find(f).sort({ createdAt: -1 }).limit(200).populate({ path: 'patient', select: 'name phone' }).lean();
    res.json({ items: list.map(toSale), total: r2(list.reduce((s, x) => s + x.total, 0)) });
  }));
  r.get('/sales/:saleId', perm('view'), validate({ params: z.object({ saleId: oid }) }), ah(async (req, res) => {
    const s = await req.db.Sale.findById(req.params.saleId).populate({ path: 'patient', select: 'name phone' }).lean();
    if (!s) throw notFound('Sale not found');
    res.json(toSale(s));
  }));

  r.post(
    '/sales',
    perm('create'),
    validate({ body: z.object({ patientId: oid.optional(), customerName: z.string().trim().max(80).optional(), customerPhone: z.union([z.literal(''), z.string().trim().regex(/^\+?[\d\s-]{7,20}$/, 'Check the phone number')]).optional(), encounterId: oid.optional(), admissionId: oid.optional(), holdId: oid.optional(), items: z.array(z.object({ itemId: oid, qty, unitPrice: z.coerce.number().min(0).max(10_000_000).optional() })).min(1, 'Add at least one medicine').max(60), discount: z.coerce.number().min(0).max(100_000_000).default(0), method: z.enum(POS_METHODS).default('Cash'), tendered: z.coerce.number().min(0).max(100_000_000).optional() }) }),
    ah(async (req, res) => {
      const b = req.body;
      // Only someone who may set prices can sell at a price other than the list price.
      if (b.items.some((l) => l.unitPrice !== undefined) && !has(req, 'edit')) throw new HttpError(403, 'Your role can’t change prices at the counter', { code: 'permission' });
      const patient = b.patientId ? await req.db.Patient.findOne({ _id: b.patientId, deletedAt: { $exists: false } }).lean() : null;
      if (b.patientId && !patient) throw notFound('Patient not found');
      if (b.encounterId) {
        const e = await req.db.Encounter.findOne({ _id: b.encounterId, status: 'signed' }).lean();
        if (!e || (patient && String(e.patient) !== String(patient._id))) throw badRequest('That prescription is not this patient’s');
        if (await req.db.Sale.exists({ encounter: e._id })) throw conflict('This prescription is already dispensed');
      }
      let admission = null;
      if (b.admissionId) {
        admission = await req.db.Admission.findOne({ _id: b.admissionId, status: 'admitted', ...(patient ? { patient: patient._id } : {}) }).lean();
        if (!admission) throw badRequest('The patient is not admitted');
      }
      const items = await req.db.Item.find({ _id: { $in: b.items.map((i) => i.itemId) }, store, active: true }).lean();
      if (items.length !== new Set(b.items.map((i) => i.itemId)).size) throw badRequest('Choose medicines from the pharmacy list');
      // Discount: within each medicine's discount limit, unless the person may set prices (Clinic Admin).
      if (b.discount > 0 && !has(req, 'edit')) {
        const allowed = discountAllowance(b.items.map((l) => {
          const it = items.find((i) => String(i._id) === l.itemId);
          return { amount: l.qty * (l.unitPrice ?? it.salePrice), limit: it.discountLimit ?? 0 };
        }));
        if (b.discount > allowed + 0.001) throw new HttpError(403, allowed > 0 ? `The most discount you can give on this bill is ${allowed}` : 'These medicines have no discount allowed', { code: 'discount_limit', field: 'discount' });
      }
      const ref = await nextRef(req.clinicId, 'PH');
      const lines = [];
      const takenAll = [];
      try {
        for (const l of b.items) {
          const it = items.find((i) => String(i._id) === l.itemId);
          const taken = await takeStock(req, it, l.qty, { kind: b.encounterId ? 'dispense' : 'sale', ref });
          takenAll.push({ it, taken });
          const price = l.unitPrice ?? it.salePrice;
          for (const t of taken) lines.push({ _id: newId(), item: it._id, name: `${it.name}${it.strength ? ` ${it.strength}` : ''}`, batch: t.batch, batchNo: t.batchNo, expiry: t.expiry, qty: t.qty, unitPrice: price, costPrice: t.costPrice || 0, amount: r2(t.qty * price) });
        }
      } catch (e) {
        // Put back anything taken before the line that was short.
        for (const { it, taken } of takenAll) for (const t of taken) await putBack(req, it._id, t.batch, t.qty, { kind: 'return', ref, note: 'Sale not completed' });
        throw e;
      }
      const subtotal = r2(lines.reduce((s, l) => s + l.amount, 0));
      const total = r2(Math.max(0, subtotal - b.discount));
      if (b.method === 'Cash' && b.tendered !== undefined && b.tendered + 0.001 < total && !admission) {
        for (const { it, taken } of takenAll) for (const t of taken) await putBack(req, it._id, t.batch, t.qty, { kind: 'return', ref, note: 'Sale not completed' });
        throw badRequest(`Cash received is less than the total (${total})`);
      }
      const sale = await req.db.Sale.create({ ref, patient: patient?._id, customerName: b.customerName, customerPhone: b.customerPhone || undefined, encounter: b.encounterId, admission: admission?._id, items: lines, subtotal, discount: b.discount, total, method: admission ? 'IPD bill' : b.method, tendered: b.tendered, byId: req.user.id, byName: req.user.name, date: req.today });
      if (b.holdId) await req.db.HeldBill.deleteOne({ _id: b.holdId });
      if (admission) {
        await req.db.Admission.updateOne({ _id: admission._id }, { $push: { charges: { _id: newId(), date: req.today, kind: 'pharmacy', description: `Pharmacy ${ref}`, amount: total, byName: req.user.name } } });
      } else if (patient) {
        const inv = await createInvoice(req, { patient: patient._id, items: [{ kind: 'pharmacy', refId: sale._id, description: `Pharmacy ${ref}: ${lines.map((l) => `${l.name} × ${l.qty}`).join(', ')}`.slice(0, 200), qty: 1, unitPrice: subtotal }], discount: b.discount ? { amount: b.discount, reason: 'Pharmacy discount', byName: req.user.name } : undefined });
        if (inv.total > 0) {
          const s = await openSession(req);
          await pay(req, inv, { amount: inv.total, method: b.method, session: s?._id });
        }
        sale.invoice = inv._id;
        await sale.save();
      }
      await logActivity(req, { action: b.encounterId ? 'pharmacy.dispense' : 'pharmacy.sale', label: b.encounterId ? 'Dispensed prescription' : 'Pharmacy sale', ref, detail: `${patient?.name || b.customerName || 'Walk-in'} · ${total}` });
      res.status(201).json({ ...toSale({ ...sale.toObject(), patient }), change: b.tendered !== undefined && b.method === 'Cash' ? r2(Math.max(0, b.tendered - total)) : 0 });
    }),
  );

  r.post(
    '/sales/:saleId/return',
    perm('return'),
    validate({ params: z.object({ saleId: oid }), body: z.object({ lines: z.array(z.object({ lineId: oid, qty })).min(1).max(60), reason: z.string().trim().min(3, 'Give a reason').max(200), method: z.enum(['Cash', 'Card', 'JazzCash', 'Easypaisa', 'Bank transfer']).default('Cash') }) }),
    ah(async (req, res) => {
      const s = await req.db.Sale.findById(req.params.saleId);
      if (!s) throw notFound('Sale not found');
      let refund = 0;
      for (const rl of req.body.lines) {
        const line = subById(s.items, rl.lineId);
        if (!line) throw badRequest('That medicine is not on this sale');
        if (rl.qty > line.qty - (line.returned || 0)) throw conflict(`Only ${line.qty - (line.returned || 0)} of ${line.name} can be returned`);
        line.returned = (line.returned || 0) + rl.qty;
        refund = r2(refund + rl.qty * line.unitPrice);
        await putBack(req, line.item, line.batch, rl.qty, { kind: 'return', ref: s.ref, note: req.body.reason });
      }
      // Refund is what the customer paid for these units: the discount is shared over the lines.
      if (s.subtotal > 0 && s.discount > 0) refund = r2(refund * (1 - s.discount / s.subtotal));
      s.refunded = r2((s.refunded || 0) + refund);
      s.status = s.items.every((l) => (l.returned || 0) >= l.qty) ? 'returned' : 'partly_returned';
      s.markModified?.('items');
      await s.save();
      if (s.invoice) {
        const inv = await req.db.Invoice.findById(s.invoice);
        const can = r2(inv.paid - inv.refunded);
        if (inv && can > 0) {
          const sess = await openSession(req);
          await pay(req, inv, { kind: 'refund', amount: Math.min(refund, can), method: req.body.method, note: `Return: ${req.body.reason}`, session: sess?._id });
        }
      } else if (s.admission) {
        await req.db.Admission.updateOne({ _id: s.admission }, { $push: { charges: { _id: newId(), date: req.today, kind: 'pharmacy', description: `Return to pharmacy ${s.ref}`, amount: -refund, byName: req.user.name } } });
      }
      await logActivity(req, { action: 'pharmacy.refund', label: 'Medicines returned and refunded', ref: s.ref, detail: `${refund} · ${req.body.method} · ${req.body.reason}` });
      res.json({ ...toSale(await req.db.Sale.findById(s._id).populate({ path: 'patient', select: 'name phone' }).lean()), refund });
    }),
  );

  /* ---------- held bills ---------- */
  const toHold = (h) => ({ id: String(h._id), label: h.label || '', patientId: h.patient ? String(h.patient._id ?? h.patient) : null, patientName: h.patient?.name || '', customerName: h.customerName || '', customerPhone: h.customerPhone || '', encounterId: h.encounter ? String(h.encounter) : null, items: h.items.map((i) => ({ itemId: String(i.item), qty: i.qty, unitPrice: i.unitPrice })), discount: h.discount || 0, by: h.byName || '', at: h.createdAt });
  r.get('/holds', perm('create'), ah(async (req, res) => res.json((await req.db.HeldBill.find().sort({ createdAt: -1 }).limit(50).populate({ path: 'patient', select: 'name' }).lean()).map(toHold))));
  r.post(
    '/holds',
    perm('create'),
    validate({ body: z.object({ label: z.string().trim().max(80).optional(), patientId: oid.optional(), customerName: z.string().trim().max(80).optional(), customerPhone: z.string().trim().max(20).optional(), encounterId: oid.optional(), items: z.array(z.object({ itemId: oid, qty, unitPrice: z.coerce.number().min(0).max(10_000_000).optional() })).min(1, 'Add at least one medicine').max(60), discount: z.coerce.number().min(0).max(100_000_000).default(0) }) }),
    ah(async (req, res) => {
      const b = req.body;
      if (b.patientId && !(await req.db.Patient.exists({ _id: b.patientId }))) throw notFound('Patient not found');
      if ((await req.db.Item.countDocuments({ _id: { $in: b.items.map((i) => i.itemId) }, store })) !== new Set(b.items.map((i) => i.itemId)).size) throw badRequest('Choose medicines from the pharmacy list');
      const h = await req.db.HeldBill.create({ label: b.label, patient: b.patientId, customerName: b.customerName, customerPhone: b.customerPhone, encounter: b.encounterId, items: b.items.map((i) => ({ _id: newId(), item: i.itemId, qty: i.qty, unitPrice: i.unitPrice })), discount: b.discount, byName: req.user.name });
      res.status(201).json(toHold(h.toObject()));
    }),
  );
  r.delete('/holds/:holdId', perm('create'), validate({ params: z.object({ holdId: oid }) }), ah(async (req, res) => {
    await req.db.HeldBill.deleteOne({ _id: req.params.holdId });
    res.json({ ok: true });
  }));

  /** Allergy warnings for a patient and the medicines in the cart (advice only; the pharmacist decides). */
  r.get('/allergy-check', perm('view'), validate({ query: z.object({ patientId: oid, items: z.string().trim().max(2000).default('') }) }), ah(async (req, res) => {
    const p = await req.db.Patient.findById(req.q.patientId).select('allergies').lean();
    if (!p) throw notFound('Patient not found');
    const ids = req.q.items.split(',').filter((x) => /^[a-f\d]{24}$/i.test(x));
    const items = ids.length ? await req.db.Item.find({ _id: { $in: ids }, store }).select('name generic').lean() : [];
    res.json({ allergies: p.allergies ?? [], warnings: allergyWarnings(p.allergies ?? [], items) });
  }));

  /* ---------- reports ---------- */
  /**
   * Every report answers { title, columns, rows, totals } so the web app can show, print (PDF)
   * and export (Excel) any of them the same way.
   */
  const money = (key, label) => ({ key, label, type: 'money' });
  const num = (key, label) => ({ key, label, type: 'number' });
  const text = (key, label) => ({ key, label });
  r.get(
    '/reports/:kind',
    perm('reports'),
    validate({ params: z.object({ kind: z.enum(['sales', 'monthly', 'profit', 'valuation', 'top', 'slow', 'expiry', 'lowstock', 'purchases', 'suppliers', 'pharmacists', 'cashclose']) }), query: z.object({ from: ymd.optional(), to: ymd.optional(), days: z.coerce.number().int().min(1).max(365).default(90) }) }),
    ah(async (req, res) => {
      const to = req.q.to ?? req.today;
      const from = req.q.from ?? (req.params.kind === 'cashclose' ? to : addDays(to, -29));
      if (from > to) throw badRequest('“From” must be before “To”');
      const period = { from, to };
      const salesIn = () => req.db.Sale.find({ date: { $gte: from, $lte: to } }).lean();
      const k = req.params.kind;
      if (k === 'sales') {
        const sales = await salesIn();
        const rows = salesByDay(sales);
        return res.json({ title: 'Sales by day', period, columns: [text('date', 'Date'), num('count', 'Sales'), money('gross', 'Gross'), money('discount', 'Discount'), money('returns', 'Returns'), money('net', 'Net sales')], rows, totals: salesSummary(sales) });
      }
      if (k === 'monthly') {
        const sales = await req.db.Sale.find({ date: { $gte: `${from.slice(0, 7)}-01`, $lte: to } }).lean();
        const by = new Map();
        for (const x of sales) (by.get(x.date.slice(0, 7)) ?? by.set(x.date.slice(0, 7), []).get(x.date.slice(0, 7))).push(x);
        const rows = [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, list]) => ({ month, ...salesSummary(list) }));
        return res.json({ title: 'Sales by month', period, columns: [text('month', 'Month'), num('count', 'Sales'), money('net', 'Net sales'), money('cost', 'Cost'), money('profit', 'Profit'), num('margin', 'Margin %')], rows, totals: salesSummary(sales) });
      }
      if (k === 'profit') {
        const sales = await salesIn();
        // Old sales saved before cost was kept on each line: use the batch's cost.
        const missing = sales.flatMap((x) => x.items.filter((l) => l.costPrice === undefined && l.batch).map((l) => l.batch));
        if (missing.length) {
          const costs = new Map((await req.db.Batch.find({ _id: { $in: missing } }).select('costPrice').lean()).map((b) => [String(b._id), b.costPrice || 0]));
          for (const x of sales) for (const l of x.items) if (l.costPrice === undefined) l.costPrice = costs.get(String(l.batch)) ?? 0;
        }
        const rows = itemsSold(sales).sort((a, b) => b.profit - a.profit);
        const t = salesSummary(sales);
        return res.json({ title: 'Profit and loss', period, columns: [text('name', 'Medicine'), num('qty', 'Units sold'), money('revenue', 'Sales'), money('cost', 'Cost'), money('profit', 'Profit')], rows, totals: { ...t, revenue: t.net } });
      }
      if (k === 'top' || k === 'slow') {
        const sales = await salesIn();
        const sold = itemsSold(sales);
        if (k === 'top') return res.json({ title: 'Top-selling medicines', period, columns: [text('name', 'Medicine'), num('qty', 'Units sold'), money('revenue', 'Sales'), money('profit', 'Profit')], rows: sold.slice(0, 50) });
        const all = await listItems(req, { active: true });
        const qty = new Map(sold.map((x) => [x.itemId, x.qty]));
        const rows = all.filter((x) => x.onHand > 0).map((x) => ({ name: `${x.item.name}${x.item.strength ? ` ${x.item.strength}` : ''}`, onHand: x.onHand, sold: qty.get(String(x.item._id)) ?? 0, stockValue: x.stockValue, nearestExpiry: x.nearestExpiry || '' })).sort((a, b) => a.sold - b.sold || b.stockValue - a.stockValue).slice(0, 100);
        return res.json({ title: 'Slow-moving medicines', period, columns: [text('name', 'Medicine'), num('sold', 'Units sold'), num('onHand', 'In stock'), money('stockValue', 'Stock value'), text('nearestExpiry', 'Nearest expiry')], rows });
      }
      if (k === 'valuation') {
        const items = await req.db.Item.find({ store }).lean();
        const batches = await req.db.Batch.find({ item: { $in: items.map((i) => i._id) }, qty: { $gt: 0 } }).lean();
        const rows = valuation(items, batches, req.today);
        return res.json({ title: 'Stock valuation', period: { from: req.today, to: req.today }, columns: [text('name', 'Medicine'), num('qty', 'Units'), money('cost', 'At cost'), money('retail', 'At sale price')], rows, totals: { qty: rows.reduce((s, x) => s + x.qty, 0), cost: round2(rows.reduce((s, x) => s + x.cost, 0)), retail: round2(rows.reduce((s, x) => s + x.retail, 0)) } });
      }
      if (k === 'expiry') {
        const items = await req.db.Item.find({ store }).lean();
        const batches = await req.db.Batch.find({ item: { $in: items.map((i) => i._id) }, qty: { $gt: 0 }, expiry: { $lte: addDays(req.today, req.q.days) } }).sort({ expiry: 1 }).lean();
        const rows = batches.map((b) => {
          const it = items.find((i) => String(i._id) === String(b.item));
          const d = daysTo(req.today, b.expiry);
          return { name: `${it.name}${it.strength ? ` ${it.strength}` : ''}`, batchNo: b.batchNo, expiry: b.expiry, days: d, bucket: expiryBucket(d) === 'expired' ? 'Expired' : `Within ${expiryBucket(d) ?? req.q.days} days`, qty: b.qty, value: round2(b.qty * (b.costPrice || 0)) };
        });
        return res.json({ title: `Expired and expiring within ${req.q.days} days`, period: { from: req.today, to: addDays(req.today, req.q.days) }, columns: [text('name', 'Medicine'), text('batchNo', 'Batch'), text('expiry', 'Expiry'), num('days', 'Days left'), text('bucket', 'Status'), num('qty', 'Units'), money('value', 'Value at cost')], rows, totals: { qty: rows.reduce((s, x) => s + x.qty, 0), value: round2(rows.reduce((s, x) => s + x.value, 0)), expiredValue: round2(rows.filter((x) => x.days < 0).reduce((s, x) => s + x.value, 0)) } });
      }
      if (k === 'lowstock') {
        const rows = (await listItems(req, { active: true })).filter((x) => x.low).map((x) => ({ name: `${x.item.name}${x.item.strength ? ` ${x.item.strength}` : ''}`, generic: x.item.generic || '', onHand: x.onHand, reorderLevel: x.item.reorderLevel, suggested: Math.max(0, x.item.reorderLevel * 2 - x.onHand), rack: x.item.rack || '' }));
        return res.json({ title: 'Low stock', period: { from: req.today, to: req.today }, columns: [text('name', 'Medicine'), text('generic', 'Generic'), num('onHand', 'In stock'), num('reorderLevel', 'Minimum'), num('suggested', 'Suggested order'), text('rack', 'Rack')], rows });
      }
      if (k === 'purchases') {
        const list = await req.db.StockReceipt.find({ date: { $gte: from, $lte: to } }).sort({ date: 1 }).lean();
        const rows = list.map((g) => ({ date: g.date, ref: g.ref, supplier: g.supplierName || '—', invoice: g.supplierInvoice || '', lines: g.lines.length, total: g.total, paid: g.paid || 0 }));
        return res.json({ title: 'Purchases', period, columns: [text('date', 'Date'), text('ref', 'GRN'), text('supplier', 'Supplier'), text('invoice', 'Supplier invoice'), num('lines', 'Lines'), money('total', 'Total'), money('paid', 'Paid on receipt')], rows, totals: { total: round2(rows.reduce((s, x) => s + x.total, 0)), paid: round2(rows.reduce((s, x) => s + x.paid, 0)) } });
      }
      if (k === 'suppliers') {
        const sups = await req.db.Supplier.find().sort({ name: 1 }).lean();
        const txns = await req.db.SupplierTxn.find({ supplier: { $in: sups.map((x) => x._id) } }).lean();
        const rows = sups.map((x) => {
          const mine = txns.filter((t) => String(t.supplier) === String(x._id));
          const inPeriod = mine.filter((t) => t.date >= from && t.date <= to);
          const sum = (kind) => round2(inPeriod.filter((t) => t.kind === kind).reduce((s, t) => s + t.amount, 0));
          return { name: x.name, phone: x.phone || '', purchased: sum('invoice'), paid: sum('payment'), returned: sum('return'), balance: supplierBalance(x.openingBalance, mine) };
        });
        return res.json({ title: 'Suppliers: purchases, payments and dues', period, columns: [text('name', 'Supplier'), text('phone', 'Phone'), money('purchased', 'Purchased'), money('paid', 'Paid'), money('returned', 'Returned'), money('balance', 'Balance due')], rows, totals: { purchased: round2(rows.reduce((s, x) => s + x.purchased, 0)), paid: round2(rows.reduce((s, x) => s + x.paid, 0)), balance: round2(rows.reduce((s, x) => s + x.balance, 0)) } });
      }
      // pharmacists and cash closing
      const sales = await salesIn();
      const rows = cashClosing(sales).map((x) => ({ ...x, methods: Object.entries(x.byMethod).map(([m, v]) => `${m} Rs ${v.toLocaleString('en-PK')}`).join(' · ') }));
      const methods = {};
      for (const x of rows) for (const [m, v] of Object.entries(x.byMethod)) methods[m] = round2((methods[m] || 0) + v);
      return res.json({ title: k === 'cashclose' ? `Cash closing · ${from === to ? from : `${from} to ${to}`}` : 'Sales by pharmacist', period, columns: [text('pharmacist', 'Pharmacist'), num('sales', 'Sales'), money('total', 'Sold'), money('refunds', 'Refunds'), money('net', 'Net'), text('methods', 'By payment method')], rows, totals: { sales: rows.reduce((s, x) => s + x.sales, 0), total: round2(rows.reduce((s, x) => s + x.total, 0)), refunds: round2(rows.reduce((s, x) => s + x.refunds, 0)), net: round2(rows.reduce((s, x) => s + x.net, 0)), byMethod: methods } });
    }),
  );

  return r;
}
