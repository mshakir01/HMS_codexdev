import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, qs } from '../lib/api.js';
import { useAuth, useUi } from '../lib/context.jsx';
import { useAsync } from '../lib/hooks.js';
import { fmtDateTime, fmtDay, pkr, ymd, addDays } from '../lib/format.js';
import { Empty, ErrorBanner, Field, Dialog, Pill, Kpi, Icon, ICONS } from '../components/ui.jsx';
import { PatientPicker } from '../features/PatientForm.jsx';
import { usePrint } from '../features/Print.jsx';

/**
 * Pharmacy screens added for the full pharmacy system: the POS counter (barcode, prescriptions,
 * holds, discounts within limits, cash and wallets, receipts), purchases (orders, receiving,
 * returns to suppliers, supplier accounts), reports with PDF and Excel export, and medicine import.
 */
export const POS_METHODS = ['Cash', 'Card', 'JazzCash', 'Easypaisa'];
const SUPPLIER_METHODS = ['Cash', 'Cheque', 'Bank transfer', 'JazzCash', 'Easypaisa'];
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/* ======================= receipts ======================= */

/** WhatsApp text for a sale. */
export function receiptText(sale, brand) {
  const lines = sale.items.map((i) => `${i.name} × ${i.qty - (i.returned || 0)} = ${pkr((i.qty - (i.returned || 0)) * i.unitPrice)}`);
  return [
    `*${brand?.name ?? 'Pharmacy'}* · Receipt ${sale.ref}`,
    fmtDateTime(sale.at),
    sale.customer && sale.customer !== 'Walk-in customer' ? sale.customer : '',
    '',
    ...lines,
    '',
    sale.discount ? `Discount: ${pkr(sale.discount)}` : '',
    `*Total: ${pkr(sale.total)}*${sale.method ? ` (${sale.method})` : ''}`,
    sale.refunded ? `Refunded: ${pkr(sale.refunded)}` : '',
    '',
    'Thank you. Please keep this receipt for returns.',
  ]
    .filter((x, i, a) => x !== '' || a[i - 1] !== '')
    .join('\n');
}
const waLink = (phone, text) => {
  let p = String(phone || '').replace(/\D/g, '');
  if (p.startsWith('0')) p = `92${p.slice(1)}`; // Pakistan numbers written as 03xx…
  return `https://wa.me/${p}?text=${encodeURIComponent(text)}`;
};

/** Printed receipt: thermal 80 mm roll or A4, on the clinic's branding. */
function ReceiptPrint({ sale, brand, size }) {
  const lines = sale.items;
  return createPortal(
    <div className={`print-only ${size === 'thermal' ? 'thermal' : 'doc'}`}>
      <style>{size === 'thermal' ? '@page{size:80mm auto;margin:3mm}' : '@page{size:A4;margin:16mm}'}</style>
      <header>
        {brand?.logoUrl && <img src={api.url(brand.logoUrl)} alt="" />}
        <div>
          <h1>{brand?.name}</h1>
          {[brand?.contact?.address, brand?.contact?.phone].filter(Boolean).map((x) => (
            <p key={x}>{x}</p>
          ))}
        </div>
      </header>
      <h2>Pharmacy receipt {sale.ref}</h2>
      <div className="meta2">
        <span>{fmtDateTime(sale.at)}</span>
        <span>{sale.customer}</span>
        {sale.by && <span>Served by {sale.by}</span>}
      </div>
      <table>
        <thead>
          <tr>
            <th>Medicine</th>
            <th className="num">Qty</th>
            <th className="num">Price</th>
            <th className="num">Amount</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.id}>
              <td>
                {l.name}
                {size !== 'thermal' && <div style={{ fontSize: '8.5pt' }}>Batch {l.batchNo} · exp {l.expiry}</div>}
              </td>
              <td className="num">
                {l.qty}
                {l.returned ? ` (−${l.returned})` : ''}
              </td>
              <td className="num">{pkr(l.unitPrice)}</td>
              <td className="num">{pkr(l.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="totals">
        <tbody>
          <tr>
            <td>Subtotal</td>
            <td className="num">{pkr(sale.subtotal)}</td>
          </tr>
          {sale.discount > 0 && (
            <tr>
              <td>Discount</td>
              <td className="num">−{pkr(sale.discount)}</td>
            </tr>
          )}
          {sale.refunded > 0 && (
            <tr>
              <td>Refunded</td>
              <td className="num">−{pkr(sale.refunded)}</td>
            </tr>
          )}
          <tr>
            <td>
              Total{sale.method ? ` · ${sale.method}` : ''}
            </td>
            <td className="num">{pkr(sale.total - (sale.refunded || 0))}</td>
          </tr>
          {sale.tendered > 0 && sale.method === 'Cash' && (
            <tr>
              <td>Cash received / change</td>
              <td className="num">
                {pkr(sale.tendered)} / {pkr(Math.max(0, sale.tendered - sale.total))}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <footer>Medicines once sold are returned only with this receipt and in good condition.{brand?.documents?.footer ? ` ${brand.documents.footer}` : ''}</footer>
    </div>,
    document.body,
  );
}

/** After a sale (and from the sales list): print 80 mm / A4 or send by WhatsApp. */
export function ReceiptActions({ sale, compact = false }) {
  const { brand } = useAuth();
  const [size, setSize] = useState('thermal');
  const [printing, print] = usePrint();
  const [phone, setPhone] = useState(sale.customerPhone || '');
  return (
    <span className="row" style={{ gap: 6, alignItems: 'flex-end' }}>
      <button className="btn sm" onClick={() => (setSize('thermal'), print())}>
        <Icon d={ICONS.print ?? ICONS.file} size={15} /> Print 80 mm
      </button>
      <button className="btn sm" onClick={() => (setSize('a4'), print())}>
        Print A4
      </button>
      {!compact && <input className="in" style={{ width: 150, height: 34 }} aria-label="WhatsApp number" placeholder="WhatsApp number" value={phone} onChange={(e) => setPhone(e.target.value)} />}
      <a className={`btn sm${phone ? '' : ' disabled'}`} aria-disabled={!phone} href={phone ? waLink(phone, receiptText(sale, brand)) : undefined} target="_blank" rel="noreferrer">
        WhatsApp
      </a>
      {printing && <ReceiptPrint sale={sale} brand={brand} size={size} />}
    </span>
  );
}

/* ======================= POS counter ======================= */

export function PosCounter() {
  const ui = useUi();
  const { user } = useAuth();
  const can = (p) => user?.permissions?.includes(`pharmacy.${p}`);
  const cat = useAsync(() => api.get('/pharmacy/items'), [ui.version]);
  const holds = useAsync(() => api.get('/pharmacy/holds'), [ui.version]);
  const [patient, setPatient] = useState(null);
  const [customer, setCustomer] = useState({ name: '', phone: '' });
  const [encounterId, setEncounterId] = useState(null);
  const [holdId, setHoldId] = useState(null);
  const [find, setFind] = useState('');
  const [cart, setCart] = useState([]);
  const [discount, setDiscount] = useState('');
  const [method, setMethod] = useState('Cash');
  const [tendered, setTendered] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const [alts, setAlts] = useState(null); // { item, list }
  const [rxOpen, setRxOpen] = useState(false);
  const [warn, setWarn] = useState([]);
  const findRef = useRef();
  const items = cat.data?.items ?? [];
  const hits = useMemo(() => {
    const t = find.trim().toLowerCase();
    if (t.length < 2) return [];
    return items.filter((i) => i.active && (`${i.name} ${i.generic} ${i.strength}`.toLowerCase().includes(t) || i.barcode === find.trim())).slice(0, 10);
  }, [find, items]);
  const subtotal = r2(cart.reduce((s, l) => s + (Number(l.qty) || 0) * l.salePrice, 0));
  const allowance = r2(cart.reduce((s, l) => s + ((Number(l.qty) || 0) * l.salePrice * (l.discountLimit || 0)) / 100, 0));
  const total = Math.max(0, r2(subtotal - (Number(discount) || 0)));
  const change = method === 'Cash' && tendered !== '' ? r2(Number(tendered) - total) : null;

  // Allergy check whenever the patient or the cart changes.
  const cartKey = cart.map((l) => l.id).join(',');
  useEffect(() => {
    if (!patient || !cart.length) return setWarn([]);
    let live = true;
    api.get(`/pharmacy/allergy-check${qs({ patientId: patient.id, items: cartKey })}`).then((r) => live && setWarn(r.warnings), () => {});
    return () => {
      live = false;
    };
  }, [patient?.id, cartKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const add = async (i, qty = 1) => {
    setFind('');
    if (i.onHand <= 0) {
      const list = await api.get(`/pharmacy/items/${i.id}/alternatives`).catch(() => []);
      setAlts({ item: i, list });
      return;
    }
    setCart((c) => (c.some((x) => x.id === i.id) ? c.map((x) => (x.id === i.id ? { ...x, qty: Math.min(x.onHand, Number(x.qty) + qty) } : x)) : [...c, { ...i, qty: Math.min(i.onHand, qty) }]));
    findRef.current?.focus();
  };
  // Enter in the search box: an exact barcode adds straight away (scanners type and press Enter).
  const onEnter = async (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const code = find.trim();
    if (!code) return;
    const local = items.find((i) => i.barcode && i.barcode === code);
    if (local) return add(local);
    if (/^\d{6,}$/.test(code)) {
      try {
        return add(await api.get(`/pharmacy/lookup${qs({ code })}`));
      } catch (x) {
        setErr(x.message);
        return;
      }
    }
    if (hits.length === 1) add(hits[0]);
  };
  const reset = () => {
    setCart([]);
    setDiscount('');
    setTendered('');
    setPatient(null);
    setCustomer({ name: '', phone: '' });
    setEncounterId(null);
    setHoldId(null);
    setErr('');
    setWarn([]);
  };
  const hold = async () => {
    try {
      await api.post('/pharmacy/holds', { label: patient?.name || customer.name || undefined, patientId: patient?.id, customerName: customer.name || undefined, customerPhone: customer.phone || undefined, encounterId: encounterId || undefined, items: cart.map((l) => ({ itemId: l.id, qty: Number(l.qty) })), discount: Number(discount) || 0 });
      if (holdId) await api.del(`/pharmacy/holds/${holdId}`);
      ui.toast('Bill on hold');
      reset();
      ui.bump();
    } catch (x) {
      setErr(x.message);
    }
  };
  const resume = async (h) => {
    const lines = h.items.map((l) => ({ ...items.find((i) => i.id === l.itemId), qty: l.qty })).filter((l) => l.id);
    setCart(lines);
    setDiscount(h.discount ? String(h.discount) : '');
    setCustomer({ name: h.customerName, phone: h.customerPhone });
    setPatient(h.patientId ? { id: h.patientId, name: h.patientName } : null);
    setEncounterId(h.encounterId);
    setHoldId(h.id);
  };
  const loadRx = (rx) => {
    setPatient(rx.patient);
    setEncounterId(rx.id);
    setCart(
      rx.lines
        .filter((l) => l.match && l.match.onHand > 0)
        .map((l) => {
          const it = items.find((i) => i.id === l.match.id) ?? { ...l.match, discountLimit: 0 };
          return { ...it, qty: Math.min(l.qty, it.onHand) };
        }),
    );
    setRxOpen(false);
    const missing = rx.lines.filter((l) => !l.match || l.match.onHand <= 0).map((l) => l.name);
    if (missing.length) setErr(`Not in stock: ${missing.join(', ')}. Check alternatives with the same generic.`);
  };
  const sell = async () => {
    if (warn.length && !window.confirm(`Allergy warning:\n${warn.map((w) => `${w.name}: patient is allergic to ${w.allergy}`).join('\n')}\n\nSell anyway?`)) return;
    setBusy(true);
    setErr('');
    try {
      const s = await api.post('/pharmacy/sales', {
        patientId: patient?.id,
        customerName: patient ? undefined : customer.name || undefined,
        customerPhone: patient ? undefined : customer.phone || undefined,
        encounterId: encounterId || undefined,
        holdId: holdId || undefined,
        items: cart.map((l) => ({ itemId: l.id, qty: Number(l.qty) })),
        discount: Number(discount) || 0,
        method,
        tendered: method === 'Cash' && tendered !== '' ? Number(tendered) : undefined,
      });
      setDone({ ...s, customerPhone: s.customerPhone || customer.phone || patient?.phone || '' });
      reset();
      ui.bump();
    } catch (x) {
      setErr(x.message);
    }
    setBusy(false);
  };

  return (
    <div className="grid2">
      <section className="card pad stack">
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <div className="picker grow">
            <Field label="Scan barcode or type a name" hint="Generic names work too. Press Enter after a barcode.">
              {(p) => <input {...p} ref={findRef} className="in" value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={onEnter} placeholder="e.g. Panadol, paracetamol or 896…" autoComplete="off" autoFocus />}
            </Field>
            {hits.length > 0 && (
              <div className="gres card" role="listbox">
                {hits.map((i) => (
                  <button key={i.id} type="button" role="option" aria-selected="false" onClick={() => add(i)}>
                    <span className="grow">
                      <b style={{ color: 'var(--ink)' }}>
                        {i.name} {i.strength}
                      </b>{' '}
                      <span className="meta">{i.form}</span>
                      <span className="meta" style={{ display: 'block' }}>
                        {i.generic && `${i.generic} · `}
                        {i.onHand > 0 ? `${i.onHand} ${i.unit} in stock` : 'Out of stock: see alternatives'} · {pkr(i.salePrice)}
                        {i.rack && ` · Rack ${i.rack}`}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <button className="btn" onClick={() => setRxOpen(true)}>
            Load prescription
          </button>
        </div>
        {encounterId && <Pill tone="info">Dispensing a prescription</Pill>}
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Medicine</th>
                <th className="num">Qty</th>
                <th className="num">Price</th>
                <th className="num">Amount</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {cart.map((l, i) => (
                <tr key={l.id}>
                  <td>
                    {l.name} {l.strength}
                    <div className="meta">
                      {l.onHand} in stock{l.rack ? ` · Rack ${l.rack}` : ''}
                      {l.discountLimit ? ` · up to ${l.discountLimit}% off` : ''}
                    </div>
                  </td>
                  <td className="num">
                    <input className="in" aria-label={`Quantity of ${l.name}`} type="number" min="1" max={l.onHand} value={l.qty} onChange={(e) => setCart(cart.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} style={{ width: 80 }} />
                  </td>
                  <td className="num">{pkr(l.salePrice)}</td>
                  <td className="num">{pkr((Number(l.qty) || 0) * l.salePrice)}</td>
                  <td>
                    <button className="btn sm ghost danger" aria-label={`Remove ${l.name}`} onClick={() => setCart(cart.filter((_, j) => j !== i))}>
                      ✕
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!cart.length && <Empty title="Basket is empty">Scan a barcode, search, or load a doctor’s prescription.</Empty>}
        {(holds.data ?? []).length > 0 && (
          <div className="stack" style={{ gap: 6 }}>
            <b style={{ color: 'var(--ink)' }}>Bills on hold</b>
            {holds.data.map((h) => (
              <div key={h.id} className="row" style={{ gap: 8 }}>
                <span className="grow">
                  {h.label || h.patientName || h.customerName || 'Walk-in'} · {h.items.length} items <span className="meta">· {h.by} · {fmtDateTime(h.at)}</span>
                </span>
                <button className="btn sm" disabled={cart.length > 0} title={cart.length ? 'Finish or hold the current bill first' : ''} onClick={() => resume(h)}>
                  Resume
                </button>
                <button className="btn sm ghost danger" aria-label="Remove held bill" onClick={() => api.del(`/pharmacy/holds/${h.id}`).then(() => ui.bump())}>
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
      <section className="card pad stack">
        <PatientPicker value={patient} onChange={(p) => (setPatient(p), setEncounterId(null))} label="Registered patient (optional)" />
        {!patient && (
          <div className="row">
            <Field label="Walk-in name (optional)" className="grow">{(p) => <input {...p} className="in" value={customer.name} onChange={(e) => setCustomer({ ...customer, name: e.target.value })} />}</Field>
            <Field label="Phone for receipt (optional)" className="grow">{(p) => <input {...p} className="in" type="tel" value={customer.phone} onChange={(e) => setCustomer({ ...customer, phone: e.target.value })} />}</Field>
          </div>
        )}
        {warn.length > 0 && (
          <div className="banner err" role="alert">
            <b>Allergy warning.</b> {warn.map((w) => `${w.name}: allergic to ${w.allergy}`).join(' · ')}
          </div>
        )}
        <Field label="Discount (amount)" hint={can('edit') ? 'You may give any discount.' : allowance > 0 ? `Up to ${pkr(allowance)} on this bill` : 'No discount allowed on these medicines'}>
          {(p) => <input {...p} className="in" type="number" min="0" max={can('edit') ? undefined : allowance} value={discount} onChange={(e) => setDiscount(e.target.value)} disabled={!can('edit') && allowance <= 0} />}
        </Field>
        <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={{ marginBottom: 6 }}>Paid by</legend>
          <div className="chips" role="radiogroup" aria-label="Paid by">
            {POS_METHODS.map((m) => (
              <button key={m} type="button" className="chip" role="radio" aria-checked={method === m} aria-pressed={method === m} onClick={() => setMethod(m)}>
                {m}
              </button>
            ))}
          </div>
        </fieldset>
        {method === 'Cash' && <Field label="Cash received">{(p) => <input {...p} className="in" type="number" min="0" value={tendered} onChange={(e) => setTendered(e.target.value)} />}</Field>}
        <div className="sumrow">
          <span>Subtotal</span>
          <span>{pkr(subtotal)}</span>
        </div>
        {Number(discount) > 0 && (
          <div className="sumrow">
            <span>Discount</span>
            <span>−{pkr(discount)}</span>
          </div>
        )}
        <div className="sumrow total">
          <span>Total</span>
          <span>{pkr(total)}</span>
        </div>
        {change !== null && (
          <div className="sumrow">
            <span>{change < 0 ? 'Still to pay' : 'Change to give'}</span>
            <b style={{ color: change < 0 ? 'var(--bad)' : 'var(--ok)' }}>{pkr(Math.abs(change))}</b>
          </div>
        )}
        {err && (
          <div className="banner err" role="alert">
            {err}
          </div>
        )}
        <div className="row">
          <button className="btn" disabled={!cart.length} onClick={hold}>
            Hold bill
          </button>
          <button className="btn ghost" disabled={!cart.length && !patient} onClick={reset}>
            Clear
          </button>
          <span className="grow" />
          <button className="btn pri" disabled={!cart.length || busy || (change !== null && change < 0)} onClick={sell}>
            {busy ? 'Saving…' : `Complete sale · ${pkr(total)}`}
          </button>
        </div>
      </section>
      <Dialog open={Boolean(done)} onClose={() => setDone(null)} label="Sale complete">
        {done && (
          <div className="pad stack">
            <h2 style={{ fontSize: 20, margin: 0 }}>
              Sale {done.ref} · {pkr(done.total)}
            </h2>
            {done.change > 0 && (
              <div className="banner" role="status">
                Give back <b>{pkr(done.change)}</b> change.
              </div>
            )}
            <ReceiptActions sale={done} />
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn pri" onClick={() => (setDone(null), findRef.current?.focus())}>
                Next customer
              </button>
            </div>
          </div>
        )}
      </Dialog>
      <Dialog open={Boolean(alts)} onClose={() => setAlts(null)} label="Alternatives">
        {alts && (
          <div className="pad stack">
            <h2 style={{ fontSize: 18, margin: 0 }}>
              {alts.item.name} {alts.item.strength} is out of stock
            </h2>
            <p style={{ margin: 0 }}>{alts.item.generic ? `Same generic (${alts.item.generic}) in stock:` : 'This medicine has no generic name saved, so alternatives can’t be found.'}</p>
            {alts.list.map((a) => (
              <div key={a.id} className="row">
                <span className="grow">
                  <b>
                    {a.name} {a.strength}
                  </b>{' '}
                  <span className="meta">
                    {a.form} · {a.manufacturer || 'no company'} · {a.onHand} in stock · {pkr(a.salePrice)}
                  </span>
                </span>
                <button className="btn sm pri" onClick={() => (add(a), setAlts(null))}>
                  Add
                </button>
              </div>
            ))}
            {alts.item.generic && !alts.list.length && <Empty title="No alternatives in stock" />}
            <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={() => setAlts(null)}>
              Close
            </button>
          </div>
        )}
      </Dialog>
      <Dialog open={rxOpen} onClose={() => setRxOpen(false)} label="Load prescription" wide>
        {rxOpen && <RxPicker onPick={loadRx} onClose={() => setRxOpen(false)} />}
      </Dialog>
    </div>
  );
}

function RxPicker({ onPick, onClose }) {
  const { data, error, reload } = useAsync(() => api.get('/pharmacy/prescriptions?days=3'), []);
  const list = (data ?? []).filter((e) => !e.dispensed);
  return (
    <div className="pad stack">
      <h2 style={{ fontSize: 18, margin: 0 }}>Prescriptions waiting (last 3 days)</h2>
      <ErrorBanner error={error} onRetry={reload} />
      {list.map((rx) => (
        <div key={rx.id} className="row card pad" style={{ gap: 10 }}>
          <span className="grow">
            <b>{rx.patient.name}</b> <span className="meta">{rx.patient.mrNumber} · {rx.rxNumber} · {rx.doctor}</span>
            <div className="meta">{rx.lines.map((l) => `${l.name}${l.match ? '' : ' (not stocked)'}`).join(', ')}</div>
          </span>
          <button className="btn sm pri" onClick={() => onPick(rx)}>
            Load
          </button>
        </div>
      ))}
      {data && !list.length && <Empty title="No prescriptions waiting" />}
      <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={onClose}>
        Close
      </button>
    </div>
  );
}

/* ======================= purchases ======================= */

export function Purchases({ base, Receive }) {
  const [tab, setTab] = useState('orders');
  return (
    <div className="stack">
      <div className="chips" role="tablist" aria-label="Purchases" style={{ flexWrap: 'wrap' }}>
        {[
          ['orders', 'Purchase orders'],
          ['receive', 'Receive stock'],
          ['returns', 'Returns to supplier'],
          ['suppliers', 'Suppliers & dues'],
        ].map(([k, l]) => (
          <button key={k} className="chip" role="tab" aria-selected={tab === k} aria-pressed={tab === k} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'orders' && <Orders base={base} onReceive={() => setTab('receive')} />}
      {tab === 'receive' && <Receive base={base} onDone={() => setTab('orders')} />}
      {tab === 'returns' && <SupplierReturns base={base} />}
      {tab === 'suppliers' && <Suppliers base={base} />}
    </div>
  );
}

const STATUS_TONE = { ordered: 'info', partly_received: 'warn', received: 'ok', cancelled: 'muted' };
const STATUS_LABEL = { ordered: 'Ordered', partly_received: 'Partly received', received: 'Received', cancelled: 'Cancelled' };

function Orders({ base, onReceive }) {
  const ui = useUi();
  const [show, setShow] = useState('open');
  const { data, error, reload } = useAsync(() => api.get(`${base}/orders${qs({ status: show })}`), [show, ui.version]);
  const [creating, setCreating] = useState(false);
  const cancel = async (o) => {
    if (!window.confirm(`Cancel ${o.ref}?`)) return;
    try {
      await api.post(`${base}/orders/${o.id}/cancel`);
      ui.bump();
    } catch (x) {
      ui.toast(x.message);
    }
  };
  return (
    <section className="card">
      <div className="h">
        <div className="tabs">
          <button className="tab" aria-selected={show === 'open'} onClick={() => setShow('open')}>
            Open
          </button>
          <button className="tab" aria-selected={show === 'all'} onClick={() => setShow('all')}>
            All
          </button>
        </div>
        <button className="btn navy" onClick={() => setCreating(true)}>
          <Icon d={ICONS.plus} size={16} /> New purchase order
        </button>
      </div>
      <ErrorBanner error={error} onRetry={reload} />
      <div className="scroll">
        <table className="stackt">
          <thead>
            <tr>
              <th>Order</th>
              <th>Supplier</th>
              <th>Lines</th>
              <th className="num">Total</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data?.map((o) => (
              <tr key={o.id}>
                <td data-l="Order">
                  <span className="code">{o.ref}</span>
                  <div className="meta">
                    {fmtDay(o.date)} · {o.by}
                    {o.expected && ` · expected ${fmtDay(o.expected)}`}
                  </div>
                </td>
                <td data-l="Supplier">{o.supplier}</td>
                <td data-l="Lines">{o.lines.map((l) => `${l.name} ${l.received}/${l.qty}`).join(', ')}</td>
                <td data-l="Total" className="num">
                  {pkr(o.total)}
                </td>
                <td data-l="Status">
                  <Pill tone={STATUS_TONE[o.status]}>{STATUS_LABEL[o.status]}</Pill>
                </td>
                <td className="nw">
                  {['ordered', 'partly_received'].includes(o.status) && (
                    <span className="row" style={{ gap: 6 }}>
                      <button className="btn sm" onClick={onReceive}>
                        Receive
                      </button>
                      <button className="btn sm ghost danger" onClick={() => cancel(o)}>
                        Cancel
                      </button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !data.length && <Empty title="No purchase orders">Make one to order medicines from a supplier, then receive them against it.</Empty>}
      </div>
      <Dialog open={creating} onClose={() => setCreating(false)} label="New purchase order" wide>
        {creating && <NewOrder base={base} onClose={() => setCreating(false)} />}
      </Dialog>
    </section>
  );
}

function NewOrder({ base, onClose }) {
  const ui = useUi();
  const items = useAsync(() => api.get(`${base}/items`), []);
  const sups = useAsync(() => api.get(`${base}/suppliers`), []);
  const low = useAsync(() => api.get(`${base}/items?show=low`), []);
  const [v, setV] = useState({ supplierId: '', expected: '', note: '' });
  const [lines, setLines] = useState([{ itemId: '', qty: '', costPrice: '' }]);
  const [err, setErr] = useState('');
  const setL = (i, k, val) => setLines(lines.map((l, j) => (j === i ? { ...l, [k]: val, ...(k === 'itemId' ? { costPrice: String(items.data?.items.find((x) => x.id === val)?.purchasePrice || '') } : {}) } : l)));
  const fillLow = () => setLines((low.data?.items ?? []).filter((x) => x.active).map((x) => ({ itemId: x.id, qty: String(Math.max(1, x.reorderLevel * 2 - x.onHand)), costPrice: String(x.purchasePrice || '') })));
  const total = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.costPrice) || 0), 0);
  const save = async () => {
    try {
      const o = await api.post(`${base}/orders`, { supplierId: v.supplierId, expected: v.expected || undefined, note: v.note || undefined, lines: lines.filter((l) => l.itemId).map((l) => ({ itemId: l.itemId, qty: Number(l.qty), costPrice: Number(l.costPrice || 0) })) });
      ui.bump();
      ui.toast(`Purchase order ${o.ref} saved`);
      onClose();
    } catch (x) {
      setErr(Object.values(x.fields ?? {})[0] || x.message);
    }
  };
  return (
    <div className="pad stack">
      <h2 style={{ fontSize: 20, margin: 0 }}>New purchase order</h2>
      <div className="formgrid">
        <Field label="Supplier">
          {(p) => (
            <select {...p} className="in" value={v.supplierId} onChange={(e) => setV({ ...v, supplierId: e.target.value })}>
              <option value="">Choose</option>
              {(sups.data ?? []).filter((s) => s.active).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Expected on (optional)">{(p) => <input {...p} className="in" type="date" value={v.expected} onChange={(e) => setV({ ...v, expected: e.target.value })} />}</Field>
        <Field label="Note (optional)" className="span2">{(p) => <input {...p} className="in" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} />}</Field>
      </div>
      <div className="row">
        <b style={{ color: 'var(--ink)' }} className="grow">
          Medicines
        </b>
        {(low.data?.items ?? []).length > 0 && (
          <button className="btn sm" onClick={fillLow}>
            Add all low-stock items ({low.data.items.length})
          </button>
        )}
      </div>
      <div className="scroll">
        <table className="resgrid">
          <thead>
            <tr>
              <th>Medicine</th>
              <th>Qty</th>
              <th>Cost / unit</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td>
                  <select className="in" aria-label="Medicine" value={l.itemId} onChange={(e) => setL(i, 'itemId', e.target.value)} style={{ maxWidth: 320 }}>
                    <option value="">Choose</option>
                    {(items.data?.items ?? []).filter((x) => x.active).map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name} {x.strength} ({x.form}) · {x.onHand} in stock
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <input className="in" aria-label="Quantity" type="number" min="1" value={l.qty} onChange={(e) => setL(i, 'qty', e.target.value)} style={{ width: 90 }} />
                </td>
                <td>
                  <input className="in" aria-label="Cost per unit" type="number" min="0" step="any" value={l.costPrice} onChange={(e) => setL(i, 'costPrice', e.target.value)} style={{ width: 110 }} />
                </td>
                <td>
                  <button className="btn sm ghost danger" aria-label="Remove line" onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                    ✕
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row">
        <button className="btn sm" onClick={() => setLines([...lines, { itemId: '', qty: '', costPrice: '' }])}>
          <Icon d={ICONS.plus} size={15} /> Add line
        </button>
        <span className="grow" />
        <b style={{ color: 'var(--ink)' }}>Total {pkr(total)}</b>
      </div>
      {err && <div className="banner err">{err}</div>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn pri" onClick={save} disabled={!v.supplierId || !lines.some((l) => l.itemId)}>
          Save order
        </button>
      </div>
    </div>
  );
}

function SupplierReturns({ base }) {
  const ui = useUi();
  const list = useAsync(() => api.get(`${base}/purchase-returns`), [ui.version]);
  const sups = useAsync(() => api.get(`${base}/suppliers`), [ui.version]);
  const items = useAsync(() => api.get(`${base}/items?show=all`), [ui.version]);
  const [v, setV] = useState({ supplierId: '', reason: '', itemId: '' });
  const detail = useAsync(() => (v.itemId ? api.get(`${base}/items/${v.itemId}`) : Promise.resolve(null)), [v.itemId, ui.version]);
  const [lines, setLines] = useState({}); // batchId → qty
  const [err, setErr] = useState('');
  const save = async () => {
    try {
      const r = await api.post(`${base}/purchase-returns`, { supplierId: v.supplierId, reason: v.reason, lines: Object.entries(lines).filter(([, q]) => Number(q) > 0).map(([batchId, q]) => ({ batchId, qty: Number(q) })) });
      ui.bump();
      ui.toast(`Return ${r.ref} saved · ${pkr(r.total)} off the supplier’s balance`);
      setLines({});
      setErr('');
    } catch (x) {
      setErr(Object.values(x.fields ?? {})[0] || x.message);
    }
  };
  return (
    <div className="grid2">
      <section className="card pad stack">
        <h2 style={{ fontSize: 18, margin: 0 }}>Send stock back</h2>
        <Field label="Supplier">
          {(p) => (
            <select {...p} className="in" value={v.supplierId} onChange={(e) => setV({ ...v, supplierId: e.target.value })}>
              <option value="">Choose</option>
              {(sups.data ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Medicine">
          {(p) => (
            <select {...p} className="in" value={v.itemId} onChange={(e) => setV({ ...v, itemId: e.target.value })}>
              <option value="">Choose</option>
              {(items.data?.items ?? []).filter((x) => x.onHand > 0 || x.expiredQty > 0).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name} {x.strength}
                  {x.expiredQty ? ` · ${x.expiredQty} expired` : ''}
                </option>
              ))}
            </select>
          )}
        </Field>
        {detail.data?.batches
          .filter((b) => b.qty > 0)
          .map((b) => (
            <div key={b.id} className="row">
              <span className="grow">
                Batch {b.batchNo} · exp {fmtDay(b.expiry)} {b.daysToExpiry < 0 && <Pill tone="bad">Expired</Pill>} · {b.qty} left · cost {pkr(b.costPrice)}
              </span>
              <input className="in" aria-label={`Return from batch ${b.batchNo}`} type="number" min="0" max={b.qty} value={lines[b.id] ?? ''} onChange={(e) => setLines({ ...lines, [b.id]: e.target.value })} style={{ width: 90 }} />
            </div>
          ))}
        <Field label="Reason">{(p) => <input {...p} className="in" value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} placeholder="e.g. Expired, damaged in transit, wrong item" />}</Field>
        {err && <div className="banner err">{err}</div>}
        <button className="btn pri" style={{ alignSelf: 'flex-start' }} disabled={!v.supplierId || !Object.values(lines).some((q) => Number(q) > 0)} onClick={save}>
          Save return
        </button>
      </section>
      <section className="card">
        <div className="h">
          <h2>Recent returns</h2>
        </div>
        <ErrorBanner error={list.error} onRetry={list.reload} />
        <div className="list">
          {list.data?.map((x) => (
            <div key={x.id} className="li" style={{ padding: '10px 14px' }}>
              <span className="grow">
                <span className="code">{x.ref}</span> {x.supplier} · {pkr(x.total)}
                <div className="meta">
                  {x.lines.map((l) => `${l.name} × ${l.qty} (${l.batchNo})`).join(', ')} · {x.reason}
                </div>
              </span>
              <span className="meta nw">
                {fmtDay(x.date)} · {x.by}
              </span>
            </div>
          ))}
          {list.data && !list.data.length && <Empty title="No returns yet" />}
        </div>
      </section>
    </div>
  );
}

function Suppliers({ base }) {
  const ui = useUi();
  const { data, error, reload } = useAsync(() => api.get(`${base}/suppliers`), [ui.version]);
  const [open, setOpen] = useState(null);
  const [edit, setEdit] = useState(null);
  const due = (data ?? []).reduce((s, x) => s + (x.balance || 0), 0);
  return (
    <section className="card">
      <div className="h">
        <h2>Suppliers</h2>
        <span className="row" style={{ gap: 10 }}>
          <span className="meta">Total due {pkr(due)}</span>
          <button className="btn navy" onClick={() => setEdit({ name: '', phone: '', email: '', contact: '', address: '', ntn: '', openingBalance: '' })}>
            <Icon d={ICONS.plus} size={16} /> Add supplier
          </button>
        </span>
      </div>
      <ErrorBanner error={error} onRetry={reload} />
      <div className="scroll">
        <table className="stackt">
          <thead>
            <tr>
              <th>Supplier</th>
              <th>Contact</th>
              <th className="num">Balance due</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data?.map((s) => (
              <tr key={s.id}>
                <td data-l="Supplier">
                  <b>{s.name}</b> {!s.active && <Pill tone="muted">Inactive</Pill>}
                  {s.ntn && <div className="meta">NTN {s.ntn}</div>}
                </td>
                <td data-l="Contact">
                  {[s.contact, s.phone, s.email].filter(Boolean).join(' · ') || '—'}
                  {s.address && <div className="meta">{s.address}</div>}
                </td>
                <td data-l="Balance due" className="num">
                  <b style={{ color: s.balance > 0 ? 'var(--bad)' : 'var(--ink)' }}>{pkr(s.balance)}</b>
                </td>
                <td className="nw">
                  <span className="row" style={{ gap: 6 }}>
                    <button className="btn sm" onClick={() => setOpen(s.id)}>
                      Account
                    </button>
                    <button className="btn sm ghost" onClick={() => setEdit({ ...s, openingBalance: String(s.openingBalance || '') })}>
                      Edit
                    </button>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !data.length && <Empty title="No suppliers yet" />}
      </div>
      <Dialog open={Boolean(open)} onClose={() => setOpen(null)} label="Supplier account" wide>
        {open && <SupplierAccount base={base} id={open} onClose={() => setOpen(null)} />}
      </Dialog>
      <Dialog open={Boolean(edit)} onClose={() => setEdit(null)} label="Supplier">
        {edit && <SupplierForm base={base} v0={edit} onClose={() => setEdit(null)} />}
      </Dialog>
    </section>
  );
}

function SupplierForm({ base, v0, onClose }) {
  const ui = useUi();
  const [v, setV] = useState(v0);
  const [err, setErr] = useState({});
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const save = async (e) => {
    e.preventDefault();
    const body = { name: v.name, phone: v.phone, email: v.email, contact: v.contact, address: v.address, ntn: v.ntn, openingBalance: Number(v.openingBalance || 0), ...(v.id ? { active: v.active } : {}) };
    try {
      if (v.id) await api.patch(`${base}/suppliers/${v.id}`, body);
      else await api.post(`${base}/suppliers`, body);
      ui.bump();
      onClose();
    } catch (x) {
      setErr({ ...x.fields, form: x.message });
    }
  };
  return (
    <form className="pad stack" onSubmit={save} noValidate>
      <h2 style={{ fontSize: 18, margin: 0 }}>{v.id ? `Edit ${v0.name}` : 'Add supplier'}</h2>
      <div className="formgrid">
        <Field label="Name" error={err.name} className="span2">{(p) => <input {...p} className="in" value={v.name} onChange={set('name')} />}</Field>
        <Field label="Contact person">{(p) => <input {...p} className="in" value={v.contact} onChange={set('contact')} />}</Field>
        <Field label="Phone">{(p) => <input {...p} className="in" type="tel" value={v.phone} onChange={set('phone')} />}</Field>
        <Field label="Email" error={err.email}>{(p) => <input {...p} className="in" type="email" value={v.email} onChange={set('email')} />}</Field>
        <Field label="NTN / tax no.">{(p) => <input {...p} className="in" value={v.ntn} onChange={set('ntn')} />}</Field>
        <Field label="Address" className="span2">{(p) => <input {...p} className="in" value={v.address} onChange={set('address')} />}</Field>
        <Field label="Opening balance (owed to them)" hint="What you owed before using HMS">{(p) => <input {...p} className="in" type="number" min="0" value={v.openingBalance} onChange={set('openingBalance')} />}</Field>
        {v.id && (
          <label className="check" style={{ alignSelf: 'end' }}>
            <input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} /> Active
          </label>
        )}
      </div>
      {err.form && <div className="banner err">{err.form}</div>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn pri">Save</button>
      </div>
    </form>
  );
}

function SupplierAccount({ base, id, onClose }) {
  const ui = useUi();
  const { data, error, reload } = useAsync(() => api.get(`${base}/suppliers/${id}`), [id, ui.version]);
  const [pay, setPay] = useState({ amount: '', method: 'Cash', note: '' });
  const [err, setErr] = useState('');
  const KIND = { invoice: 'Purchase invoice', payment: 'Payment', return: 'Return' };
  const submit = async () => {
    try {
      await api.post(`${base}/suppliers/${id}/payments`, { ...pay, amount: Number(pay.amount) });
      ui.bump();
      ui.toast('Payment recorded');
      setPay({ amount: '', method: pay.method, note: '' });
      setErr('');
    } catch (x) {
      setErr(Object.values(x.fields ?? {})[0] || x.message);
    }
  };
  return (
    <div className="pad stack">
      <ErrorBanner error={error} onRetry={reload} />
      {data && (
        <>
          <div className="row">
            <h2 style={{ fontSize: 20, margin: 0 }} className="grow">
              {data.supplier.name}
            </h2>
            <Kpi label="Balance due" value={pkr(data.supplier.balance)} />
          </div>
          <div className="row card pad" style={{ alignItems: 'flex-end' }}>
            <Field label="Pay amount">{(p) => <input {...p} className="in" type="number" min="0" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} style={{ width: 130 }} />}</Field>
            <Field label="Method">
              {(p) => (
                <select {...p} className="in" value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>
                  {SUPPLIER_METHODS.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="Note" className="grow">{(p) => <input {...p} className="in" value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} placeholder="Cheque no., reference…" />}</Field>
            <button className="btn pri" onClick={submit} disabled={!(Number(pay.amount) > 0)}>
              Record payment
            </button>
          </div>
          {err && <div className="banner err">{err}</div>}
          <div className="scroll" style={{ maxHeight: 360 }}>
            <table className="stackt">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Entry</th>
                  <th className="num">Amount</th>
                  <th className="num">Balance</th>
                </tr>
              </thead>
              <tbody>
                {data.txns.map((t) => (
                  <tr key={t.id}>
                    <td data-l="Date" className="nw">
                      {fmtDay(t.date)}
                    </td>
                    <td data-l="Entry">
                      {KIND[t.kind]} <span className="code">{t.ref}</span>
                      <div className="meta">{[t.method, t.note, t.by].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td data-l="Amount" className="num">
                      {t.kind === 'invoice' ? '+' : '−'}
                      {pkr(t.amount)}
                    </td>
                    <td data-l="Balance" className="num">
                      {pkr(t.balance)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!data.txns.length && <Empty title="No entries yet" />}
          </div>
        </>
      )}
      <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={onClose}>
        Close
      </button>
    </div>
  );
}

/* ======================= reports ======================= */

const REPORTS = [
  ['sales', 'Daily sales'],
  ['monthly', 'Monthly sales'],
  ['profit', 'Profit / loss'],
  ['valuation', 'Stock valuation'],
  ['top', 'Top-selling'],
  ['slow', 'Slow-moving'],
  ['expiry', 'Expiry'],
  ['lowstock', 'Low stock'],
  ['purchases', 'Purchases'],
  ['suppliers', 'Suppliers'],
  ['pharmacists', 'By pharmacist'],
  ['cashclose', 'Daily cash closing'],
];
const fmtCell = (c, v) => (c.type === 'money' ? pkr(v) : c.type === 'number' ? (typeof v === 'number' ? v.toLocaleString() : v) : v ?? '');

export function PharmacyReports() {
  const { brand, user } = useAuth();
  const today = ymd();
  const [kind, setKind] = useState('sales');
  const [range, setRange] = useState({ from: addDays(today, -29), to: today, days: 90 });
  const query = kind === 'cashclose' ? { from: range.to, to: range.to } : kind === 'expiry' ? { days: range.days } : { from: range.from, to: range.to };
  const { data, error, reload } = useAsync(() => api.get(`/pharmacy/reports/${kind}${qs(query)}`), [kind, range.from, range.to, range.days]);
  const [printing, print] = usePrint();
  const preset = (days) => setRange({ ...range, from: addDays(today, -(days - 1)), to: today });
  const toExcel = async () => {
    if (user?.trial && user.trial.status !== 'converted') {
      window.dispatchEvent(new CustomEvent('hms:notice', { detail: 'Data export isn’t available during the free trial. Upgrade to export your data.' }));
      return;
    }
    const { default: writeXlsxFile } = await import('write-excel-file');
    const head = data.columns.map((c) => ({ value: c.label, fontWeight: 'bold' }));
    const rows = data.rows.map((r) => data.columns.map((c) => {
      const v = r[c.key];
      return typeof v === 'number' ? { type: Number, value: v } : { type: String, value: v == null ? '' : String(v) };
    }));
    await writeXlsxFile([[{ value: `${brand?.name ?? ''} · ${data.title}`, fontWeight: 'bold' }], [{ value: `${data.period.from} to ${data.period.to}` }], [], head, ...rows], { fileName: `${kind}-${data.period.from}-${data.period.to}.xlsx`, columns: data.columns.map(() => ({ width: 18 })) });
  };
  const totals = data?.totals ?? null;
  return (
    <div className="stack">
      <section className="card pad stack">
        <div className="chips" role="tablist" aria-label="Report" style={{ flexWrap: 'wrap' }}>
          {REPORTS.map(([k, l]) => (
            <button key={k} className="chip" role="tab" aria-selected={kind === k} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {l}
            </button>
          ))}
        </div>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          {kind === 'expiry' ? (
            <Field label="Expiring within">
              {(p) => (
                <select {...p} className="in" value={range.days} onChange={(e) => setRange({ ...range, days: Number(e.target.value) })}>
                  {[30, 60, 90, 180].map((d) => (
                    <option key={d} value={d}>
                      {d} days (and expired)
                    </option>
                  ))}
                </select>
              )}
            </Field>
          ) : kind === 'cashclose' ? (
            <Field label="Day">{(p) => <input {...p} className="in" type="date" value={range.to} max={today} onChange={(e) => setRange({ ...range, to: e.target.value })} />}</Field>
          ) : !['valuation', 'lowstock'].includes(kind) ? (
            <>
              <Field label="From">{(p) => <input {...p} className="in" type="date" value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} />}</Field>
              <Field label="To">{(p) => <input {...p} className="in" type="date" value={range.to} max={today} onChange={(e) => setRange({ ...range, to: e.target.value })} />}</Field>
              <span className="row" style={{ gap: 4 }}>
                <button className="btn sm ghost" onClick={() => preset(1)}>
                  Today
                </button>
                <button className="btn sm ghost" onClick={() => preset(7)}>
                  7 days
                </button>
                <button className="btn sm ghost" onClick={() => preset(30)}>
                  30 days
                </button>
                <button className="btn sm ghost" onClick={() => setRange({ ...range, from: `${today.slice(0, 7)}-01`, to: today })}>
                  This month
                </button>
              </span>
            </>
          ) : (
            <span className="meta">As of today</span>
          )}
          <span className="grow" />
          <button className="btn" disabled={!data} onClick={print}>
            PDF / print
          </button>
          <button className="btn" disabled={!data} onClick={toExcel}>
            Excel
          </button>
        </div>
      </section>
      <ErrorBanner error={error} onRetry={reload} />
      {data && (
        <section className="card">
          <div className="h">
            <h2>{data.title}</h2>
            <span className="meta">{data.period.from === data.period.to ? fmtDay(data.period.from) : `${fmtDay(data.period.from)} – ${fmtDay(data.period.to)}`}</span>
          </div>
          {totals && (
            <div className="kpis" style={{ padding: 16 }}>
              {['net', 'profit', 'cost', 'value', 'expiredValue', 'retail', 'total', 'paid', 'balance', 'refunds'].filter((k) => typeof totals[k] === 'number').slice(0, 4).map((k) => (
                <Kpi key={k} label={{ net: 'Net sales', profit: 'Profit', cost: 'Cost', value: 'Value at cost', expiredValue: 'Expired value', retail: 'At sale price', total: 'Total', paid: 'Paid', balance: 'Balance due', refunds: 'Refunds' }[k]} value={pkr(totals[k])} sub={k === 'profit' && totals.margin ? `${totals.margin}% margin` : undefined} />
              ))}
            </div>
          )}
          {totals?.byMethod && (
            <p className="pad" style={{ margin: 0 }}>
              {Object.entries(totals.byMethod).map(([m, v]) => `${m}: ${pkr(v)}`).join(' · ')}
            </p>
          )}
          <ReportTable data={data} />
          {!data.rows.length && <Empty title="Nothing in this period" />}
        </section>
      )}
      {printing && data && <ReportPrint data={data} brand={brand} />}
    </div>
  );
}

function ReportTable({ data }) {
  return (
    <div className="scroll">
      <table className="stackt">
        <thead>
          <tr>
            {data.columns.map((c) => (
              <th key={c.key} className={c.type ? 'num' : ''}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r, i) => (
            <tr key={i}>
              {data.columns.map((c) => (
                <td key={c.key} data-l={c.label} className={c.type ? 'num' : ''}>
                  {fmtCell(c, r[c.key])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ReportPrint({ data, brand }) {
  return createPortal(
    <div className="print-only doc">
      <style>{'@page{size:A4 landscape;margin:12mm}'}</style>
      <header>
        {brand?.logoUrl && <img src={api.url(brand.logoUrl)} alt="" />}
        <div>
          <h1>{brand?.name}</h1>
          <p>Pharmacy report</p>
        </div>
      </header>
      <h2>{data.title}</h2>
      <div className="meta2">
        <span>{data.period.from === data.period.to ? data.period.from : `${data.period.from} to ${data.period.to}`}</span>
        <span>Printed {fmtDateTime(new Date())}</span>
      </div>
      <table>
        <thead>
          <tr>
            {data.columns.map((c) => (
              <th key={c.key} className={c.type ? 'num' : ''}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((r, i) => (
            <tr key={i}>
              {data.columns.map((c) => (
                <td key={c.key} className={c.type ? 'num' : ''}>
                  {fmtCell(c, r[c.key])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>,
    document.body,
  );
}

/* ======================= import ======================= */

/** Reads an .xlsx or .csv into objects keyed by the header row. */
async function readSheet(file) {
  let rows;
  if (/\.csv$/i.test(file.name) || file.type === 'text/csv') {
    rows = parseCsv(await file.text());
  } else {
    const { default: readXlsxFile } = await import('read-excel-file');
    rows = await readXlsxFile(file);
  }
  const [head, ...body] = rows.filter((r) => r.some((c) => c !== null && String(c).trim() !== ''));
  if (!head) return [];
  return body.map((r) => Object.fromEntries(head.map((h, i) => [String(h ?? '').trim(), r[i] == null ? '' : String(r[i])])));
}

/** RFC 4180-ish CSV: quotes, doubled quotes, commas and new lines inside quotes. */
export function parseCsv(text) {
  const out = [];
  let row = [];
  let cell = '';
  let q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') row.push(cell), (cell = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      out.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) (row.push(cell), out.push(row));
  return out;
}

export function ImportDialog({ base, open, onClose }) {
  const ui = useUi();
  const [rows, setRows] = useState(null);
  const [file, setFile] = useState('');
  const [mode, setMode] = useState('skip');
  const [result, setResult] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) (setRows(null), setFile(''), setResult(null), setErr(''));
  }, [open]);
  const pick = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setErr('');
    setResult(null);
    try {
      const r = await readSheet(f);
      if (!r.length) throw new Error('The file has no rows under the header');
      setRows(r);
      setFile(f.name);
      setBusy(true);
      setResult({ dry: true, ...(await api.post(`${base}/items/import`, { rows: r, mode, dryRun: true })) });
    } catch (x) {
      setErr(x.message || 'Could not read the file');
    }
    setBusy(false);
  };
  const run = async () => {
    setBusy(true);
    try {
      setResult(await api.post(`${base}/items/import`, { rows, mode }));
      ui.bump();
    } catch (x) {
      setErr(x.message);
    }
    setBusy(false);
  };
  const template = async () => {
    const { default: writeXlsxFile } = await import('write-excel-file');
    const cols = ['Brand name', 'Generic name', 'Company', 'Form', 'Strength', 'Pack size', 'Unit', 'Barcode', 'Rack', 'Purchase price', 'Sale price', 'Discount limit', 'Min level'];
    await writeXlsxFile([cols.map((value) => ({ value, fontWeight: 'bold' })), ['Panadol', 'Paracetamol', 'GSK', 'Tablet', '500 mg', 10, 'tablet', '8964000000001', 'A-1', 1.6, 2, 5, 100].map((v) => ({ type: typeof v === 'number' ? Number : String, value: v }))], { fileName: 'medicines-template.xlsx', columns: cols.map(() => ({ width: 16 })) });
  };
  return (
    <Dialog open={open} onClose={onClose} label="Import medicines" wide>
      {open && (
        <div className="pad stack">
          <h2 style={{ fontSize: 20, margin: 0 }}>Import medicines from Excel or CSV</h2>
          <p style={{ margin: 0 }}>
            First row = column names. Columns used: Brand name, Generic name, Company, Form (Tablet, Syrup, Injection…), Strength, Pack size, Unit, Barcode, Rack, Purchase price, Sale price, Discount limit (%), Min level.{' '}
            <button className="linkish" onClick={template}>
              Download a template
            </button>
          </p>
          <div className="row">
            <label className="btn">
              {file ? 'Choose another file' : 'Choose file'}
              <input type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={pick} />
            </label>
            {file && (
              <span className="meta">
                {file} · {rows?.length} rows
              </span>
            )}
            <span className="grow" />
            <Field label="Medicines already in the list">
              {(p) => (
                <select {...p} className="in" value={mode} onChange={(e) => (setMode(e.target.value), setResult(null))}>
                  <option value="skip">Skip them</option>
                  <option value="update">Update them</option>
                </select>
              )}
            </Field>
          </div>
          {err && <div className="banner err">{err}</div>}
          {result && (
            <div className={`banner${result.errors.length ? ' err' : ''}`} role="status">
              {result.dry ? 'Check: ' : 'Done: '}
              {result.created} new · {result.updated} updated · {result.skipped.length} skipped · {result.errors.length} with problems
            </div>
          )}
          {result && (result.errors.length > 0 || result.skipped.length > 0) && (
            <div className="scroll" style={{ maxHeight: 220 }}>
              <table>
                <tbody>
                  {result.errors.map((x) => (
                    <tr key={`e${x.row}`}>
                      <td>Row {x.row}</td>
                      <td style={{ color: 'var(--bad)' }}>{x.error}</td>
                    </tr>
                  ))}
                  {result.skipped.map((x) => (
                    <tr key={`s${x.row}`}>
                      <td>Row {x.row}</td>
                      <td className="meta">
                        {x.name}: {x.reason}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" onClick={onClose}>
              {result && !result.dry ? 'Close' : 'Cancel'}
            </button>
            {result?.dry && (
              <button className="btn pri" disabled={busy || !(result.created + result.updated)} onClick={run}>
                {busy ? 'Importing…' : `Import ${result.created + result.updated} medicines`}
              </button>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
