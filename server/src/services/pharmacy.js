/**
 * Pharmacy rules and report maths. Pure functions (no database), so they are unit-tested
 * directly (test/pharmacy.test.js); the routes in routes/stock.js feed them documents.
 */

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
export { r2 };

/** Profit margin on the sale price, in %: (sale − cost) / sale. */
export const marginPercent = (cost, sale) => (sale > 0 ? r2(((sale - (cost || 0)) / sale) * 100) : 0);

/**
 * The most discount a counter sale may get: each line's amount × its medicine's discount limit.
 * @param {{amount:number, limit:number}[]} lines  limit in %
 */
export const discountAllowance = (lines) => r2(lines.reduce((s, l) => s + (l.amount * Math.min(100, Math.max(0, l.limit || 0))) / 100, 0));

/**
 * Medicines that may clash with a patient's recorded allergies. A match is a case-insensitive
 * word overlap between an allergy and the brand or generic name (e.g. "Penicillin" ↔ amoxicillin
 * is NOT guessed: only names that contain the allergy word, or the other way round).
 * @returns {{ itemId: string, name: string, allergy: string }[]}
 */
export function allergyWarnings(allergies = [], items = []) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim();
  const al = allergies.map((a) => ({ raw: a, n: norm(a) })).filter((a) => a.n.length >= 3);
  const out = [];
  for (const it of items) {
    const names = [norm(it.name), norm(it.generic)].filter(Boolean);
    const hit = al.find((a) => names.some((n) => n.includes(a.n) || (n.length >= 4 && a.n.includes(n))));
    if (hit) out.push({ itemId: String(it._id ?? it.id), name: it.name, allergy: hit.raw });
  }
  return out;
}

/** Supplier balance: opening + invoices − payments − returns. */
export function supplierBalance(opening = 0, txns = []) {
  return r2(txns.reduce((s, t) => s + (t.kind === 'invoice' ? t.amount : -t.amount), opening || 0));
}

/** Expiry bucket of a batch: 'expired', '30', '60', '90' (days) or null when later. */
export function expiryBucket(days) {
  if (days < 0) return 'expired';
  if (days <= 30) return '30';
  if (days <= 60) return '60';
  if (days <= 90) return '90';
  return null;
}

/** Net quantity, revenue and cost of one sale line after returns. */
export function lineNet(l) {
  const qty = (l.qty || 0) - (l.returned || 0);
  return { qty, revenue: r2(qty * (l.unitPrice || 0)), cost: r2(qty * (l.costPrice || 0)) };
}

/**
 * Sales figures for a set of sales. Discounts are spread over a sale's lines in proportion to
 * their amounts, so profit per medicine adds up to the sale's profit.
 */
export function salesSummary(sales) {
  let gross = 0;
  let discount = 0;
  let refunds = 0;
  let cost = 0;
  let net = 0;
  for (const s of sales) {
    const lines = s.items.map(lineNet);
    const kept = lines.reduce((a, l) => a + l.revenue, 0);
    const share = s.subtotal > 0 ? kept / s.subtotal : 0;
    gross += s.subtotal;
    discount += s.discount * share;
    refunds += s.subtotal - kept;
    cost += lines.reduce((a, l) => a + l.cost, 0);
    net += kept - s.discount * share;
  }
  return { count: sales.length, gross: r2(gross), discount: r2(discount), returns: r2(refunds), net: r2(net), cost: r2(cost), profit: r2(net - cost), margin: net > 0 ? r2(((net - cost) / net) * 100) : 0 };
}

/** Per-day rows (YYYY-MM-DD) for the sales report. */
export function salesByDay(sales) {
  const days = new Map();
  for (const s of sales) {
    if (!days.has(s.date)) days.set(s.date, []);
    days.get(s.date).push(s);
  }
  return [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, list]) => ({ date, ...salesSummary(list) }));
}

/** Units sold and revenue per medicine, most sold first. */
export function itemsSold(sales) {
  const m = new Map();
  for (const s of sales) {
    const share = s.subtotal > 0 ? 1 - s.discount / s.subtotal : 1;
    for (const l of s.items) {
      const k = String(l.item);
      const n = lineNet(l);
      const row = m.get(k) ?? { itemId: k, name: l.name, qty: 0, revenue: 0, cost: 0 };
      row.qty += n.qty;
      row.revenue = r2(row.revenue + n.revenue * share);
      row.cost = r2(row.cost + n.cost);
      m.set(k, row);
    }
  }
  return [...m.values()].map((x) => ({ ...x, profit: r2(x.revenue - x.cost) })).sort((a, b) => b.qty - a.qty || b.revenue - a.revenue);
}

/** Counter takings per pharmacist and payment method, for daily cash closing. */
export function cashClosing(sales) {
  const m = new Map();
  for (const s of sales) {
    const who = s.byName || 'Unknown';
    const row = m.get(who) ?? { pharmacist: who, sales: 0, total: 0, refunds: 0, byMethod: {} };
    row.sales += 1;
    row.total = r2(row.total + s.total);
    row.refunds = r2(row.refunds + (s.refunded || 0));
    const method = s.method || (s.invoice ? 'Billed' : 'Cash');
    row.byMethod[method] = r2((row.byMethod[method] || 0) + s.total - (s.refunded || 0));
    m.set(who, row);
  }
  return [...m.values()].map((r) => ({ ...r, net: r2(r.total - r.refunds) })).sort((a, b) => b.net - a.net);
}

/** Stock valuation per medicine: units on hand at cost and at sale price. */
export function valuation(items, batches, today) {
  return items
    .map((it) => {
      const good = batches.filter((b) => String(b.item) === String(it._id) && b.qty > 0 && b.expiry >= today);
      const qty = good.reduce((s, b) => s + b.qty, 0);
      const cost = r2(good.reduce((s, b) => s + b.qty * (b.costPrice || 0), 0));
      return { itemId: String(it._id), name: `${it.name}${it.strength ? ` ${it.strength}` : ''}`, qty, cost, retail: r2(qty * (it.salePrice || 0)) };
    })
    .filter((r) => r.qty > 0)
    .sort((a, b) => b.cost - a.cost);
}

/**
 * Normalises one row of an Excel/CSV medicine import. Column names are matched loosely
 * ("Brand name", "brand", "Name" all work). Returns { ok, value } or { ok:false, error }.
 */
const COLS = {
  name: ['name', 'brand', 'brand name', 'medicine', 'medicine name', 'item'],
  generic: ['generic', 'generic name', 'salt', 'formula'],
  manufacturer: ['manufacturer', 'company', 'brand company', 'mfr'],
  form: ['form', 'category', 'type', 'dosage form'],
  category: ['class', 'group', 'therapeutic class', 'drug class'],
  strength: ['strength', 'dose', 'potency'],
  packSize: ['pack size', 'pack', 'packsize', 'units per pack'],
  unit: ['unit', 'uom'],
  barcode: ['barcode', 'bar code', 'ean', 'upc'],
  rack: ['rack', 'shelf', 'location', 'rack location', 'shelf location'],
  purchasePrice: ['purchase price', 'cost', 'cost price', 'purchase', 'trade price', 'tp'],
  salePrice: ['sale price', 'price', 'retail price', 'mrp', 'rp', 'selling price'],
  discountLimit: ['discount limit', 'max discount', 'discount %', 'discount'],
  reorderLevel: ['minimum level', 'min level', 'reorder level', 'minimum', 'min stock', 'reorder'],
};
const FORM_ALIASES = { tab: 'Tablet', tabs: 'Tablet', tablet: 'Tablet', cap: 'Capsule', caps: 'Capsule', capsule: 'Capsule', syp: 'Syrup', syrup: 'Syrup', susp: 'Suspension', suspension: 'Suspension', inj: 'Injection', injection: 'Injection', drop: 'Drops', drops: 'Drops', inhaler: 'Inhaler', cream: 'Cream', oint: 'Ointment', ointment: 'Ointment', sachet: 'Sachet', infusion: 'Infusion', drip: 'Infusion', supply: 'Supply' };

export function importRow(raw, forms) {
  const keyed = Object.fromEntries(Object.entries(raw || {}).map(([k, v]) => [String(k).trim().toLowerCase().replace(/[_\s]+/g, ' '), v]));
  const get = (field) => {
    for (const c of COLS[field]) if (keyed[c] !== undefined && String(keyed[c]).trim() !== '') return String(keyed[c]).trim();
    return '';
  };
  const num = (field, { min = 0, max = 10_000_000, int = false } = {}) => {
    const v = get(field);
    if (v === '') return undefined;
    const n = Number(v.replace(/[,\s]|rs\.?/gi, ''));
    if (!Number.isFinite(n) || n < min || n > max || (int && !Number.isInteger(n))) return NaN;
    return n;
  };
  const name = get('name');
  if (name.length < 2) return { ok: false, error: 'Brand name is missing' };
  const formRaw = get('form');
  const form = formRaw ? forms.find((f) => f.toLowerCase() === formRaw.toLowerCase()) ?? FORM_ALIASES[formRaw.toLowerCase().replace(/\.$/, '')] : 'Tablet';
  if (!form) return { ok: false, error: `Unknown form “${formRaw}”. Use one of: ${forms.join(', ')}` };
  const value = {
    name: name.slice(0, 120),
    generic: get('generic').slice(0, 120) || undefined,
    manufacturer: get('manufacturer').slice(0, 120) || undefined,
    form,
    category: get('category').slice(0, 60) || undefined,
    strength: get('strength').slice(0, 40) || undefined,
    unit: get('unit').slice(0, 20) || undefined,
    barcode: get('barcode').slice(0, 40) || undefined,
    rack: get('rack').slice(0, 40) || undefined,
    packSize: num('packSize', { min: 1, max: 100000, int: true }),
    purchasePrice: num('purchasePrice'),
    salePrice: num('salePrice'),
    discountLimit: num('discountLimit', { max: 100 }),
    reorderLevel: num('reorderLevel', { max: 1_000_000, int: true }),
  };
  for (const k of ['packSize', 'purchasePrice', 'salePrice', 'discountLimit', 'reorderLevel']) if (Number.isNaN(value[k])) return { ok: false, error: `Check “${k.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`)}”` };
  for (const k of Object.keys(value)) if (value[k] === undefined) delete value[k];
  return { ok: true, value };
}

/** Key used to spot duplicate medicines: brand name + strength + form, ignoring case and spaces. */
export const dupKey = (it) => [it.name, it.strength, it.form].map((x) => String(x || '').toLowerCase().replace(/\s+/g, '')).join('|');
