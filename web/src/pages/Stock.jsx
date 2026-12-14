import { useEffect, useState } from 'react';
import { api, qs } from '../lib/api.js';
import { useAuth, useUi } from '../lib/context.jsx';
import { useAsync, useDebounced } from '../lib/hooks.js';
import { fmtDateTime, fmtDay, pkr } from '../lib/format.js';
import { Layout } from '../components/Layout.jsx';
import { Empty, ErrorBanner, Field, Dialog, Pill, SearchBox, Kpi, Alerts, Icon, ICONS } from '../components/ui.jsx';
import { PosCounter, Purchases, PharmacyReports, ImportDialog, ReceiptActions, POS_METHODS } from './Pharmacy.jsx';

const FORMS = ['Tablet', 'Capsule', 'Syrup', 'Suspension', 'Injection', 'Drops', 'Inhaler', 'Cream', 'Ointment', 'Sachet', 'Infusion', 'Supply', 'Other'];

export function Pharmacy() {
  return <StockPage store="pharmacy" />;
}
export function Inventory() {
  return <StockPage store="general" />;
}

function StockPage({ store }) {
  const base = store === 'pharmacy' ? '/pharmacy' : '/inventory';
  const mod = store === 'pharmacy' ? 'pharmacy' : 'inventory';
  const { user } = useAuth();
  const can = (a) => Boolean(user?.permissions?.includes(`${mod}.${a}`));
  const tabs =
    store === 'pharmacy'
      ? [...(can('create') ? [['sale', 'Counter (POS)']] : []), ['rx', 'Prescriptions'], ['stock', 'Stock'], ...(can('purchase') ? [['purchases', 'Purchases']] : []), ['sales', 'Sales'], ...(can('reports') ? [['reports', 'Reports']] : [])]
      : [['stock', 'Stock'], ...(can('create') ? [['receive', 'Receive stock']] : []), ...(can('edit') ? [['issue', 'Issue to department']] : [])];
  const [tab, setTab] = useState(tabs[0][0]);
  return (
    <Layout title={store === 'pharmacy' ? 'Pharmacy' : 'Inventory'} sub={store === 'pharmacy' ? 'Dispense prescriptions, counter sales and medicine stock, earliest expiry first.' : 'Consumables and supplies: receive, issue to departments and track stock.'}>
      <div className="stack">
        <StockKpis base={base} />
        <div className="tabs" role="tablist" style={{ alignSelf: 'flex-start', maxWidth: '100%', overflowX: 'auto' }}>
          {tabs.map(([k, l]) => (
            <button key={k} className="tab" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
              {l}
            </button>
          ))}
        </div>
        {tab === 'rx' && <RxQueue />}
        {tab === 'sale' && <PosCounter />}
        {tab === 'purchases' && <Purchases base={base} Receive={Receive} />}
        {tab === 'reports' && <PharmacyReports />}
        {tab === 'stock' && <StockList base={base} store={store} can={can} />}
        {tab === 'receive' && <Receive base={base} store={store} onDone={() => setTab('stock')} />}
        {tab === 'sales' && <Sales can={can} />}
        {tab === 'issue' && <Issue base={base} />}
      </div>
    </Layout>
  );
}

function StockKpis({ base }) {
  const ui = useUi();
  const { data } = useAsync(() => api.get(`${base}/items`), [base, ui.version]);
  return (
    <div className="kpis">
      <Kpi label="Items" value={data?.items.length ?? '—'} />
      <Kpi label="Low stock" value={data?.alerts.low ?? '—'} sub="At or under the reorder level" />
      <Kpi label="Expiring in 90 days" value={data?.alerts.expiring ?? '—'} />
      <Kpi label="Stock value (cost)" value={pkr(data?.stockValue ?? 0)} sub={data?.alerts.expired ? `${data.alerts.expired} items with expired batches` : 'No expired batches'} />
    </div>
  );
}

function StockList({ base, store, can }) {
  const ui = useUi();
  const [show, setShow] = useState('all');
  const [search, setSearch] = useState('');
  const q = useDebounced(search);
  const [kind, days] = show.startsWith('expiring') ? ['expiring', show.split(':')[1] || 90] : [show, 90];
  const { data, error, reload } = useAsync(() => api.get(`${base}/items${qs({ q, show: kind, days })}`), [base, q, show, ui.version]);
  const [open, setOpen] = useState(null);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  return (
    <>
      <div className="row">
        <SearchBox value={search} onChange={setSearch} placeholder="Brand, generic, company or barcode" />
        <Field label="Show">
          {(p) => (
            <select {...p} className="in" value={show} onChange={(e) => setShow(e.target.value)}>
              <option value="all">Everything</option>
              <option value="in_stock">In stock</option>
              <option value="low">Low stock</option>
              <option value="expiring:30">Expiring in 30 days</option>
              <option value="expiring:60">Expiring in 60 days</option>
              <option value="expiring:90">Expiring in 90 days</option>
              <option value="expired">Has expired batches</option>
              <option value="inactive">Not stocked any more</option>
            </select>
          )}
        </Field>
        {can('edit') && store === 'pharmacy' && (
          <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={() => setImporting(true)}>
            Import Excel / CSV
          </button>
        )}
        {can('edit') && (
          <button className="btn navy" style={{ alignSelf: 'flex-end' }} onClick={() => setAdding(true)}>
            <Icon d={ICONS.plus} size={16} /> {store === 'pharmacy' ? 'New medicine' : 'New item'}
          </button>
        )}
      </div>
      <ErrorBanner error={error} onRetry={reload} />
      <section className="card">
        <div className="scroll">
          <table className="stackt">
            <thead>
              <tr>
                <th>Item</th>
                <th>Form</th>
                <th>Rack</th>
                <th className="num">On hand</th>
                <th>Earliest expiry</th>
                <th className="num">Sale price</th>
                <th>Alerts</th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((i) => (
                <tr key={i.id} className="click" tabIndex={0} onClick={() => setOpen(i.id)} onKeyDown={(e) => e.key === 'Enter' && setOpen(i.id)}>
                  <td data-l="Item">
                    <b>{i.name} {i.strength}</b> {!i.active && <Pill tone="muted">Not stocked</Pill>}
                    <div className="meta">{[i.generic, i.manufacturer, i.category].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td data-l="Form">
                    {i.form}
                    {i.packSize > 1 && <div className="meta">Pack of {i.packSize}</div>}
                  </td>
                  <td data-l="Rack">{i.rack || '—'}</td>
                  <td data-l="On hand" className="num">
                    {i.onHand} <span className="meta">{i.unit}</span>
                  </td>
                  <td data-l="Earliest expiry" className="nw">{i.nearestExpiry ? fmtDay(i.nearestExpiry) : '—'}</td>
                  <td data-l="Sale price" className="num">{pkr(i.salePrice)}</td>
                  <td data-l="Alerts">
                    <span className="alerts">
                      {i.low && <Pill tone="warn">Low</Pill>}
                      {i.expiringSoon && <Pill tone="warn">Expiring</Pill>}
                      {i.expiredQty > 0 && <Pill tone="bad">{i.expiredQty} expired</Pill>}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && !data.items.length && <Empty title="Nothing here">{show === 'all' ? `Add ${store === 'pharmacy' ? 'medicines' : 'items'}, then receive stock against a supplier invoice.` : 'No items match.'}</Empty>}
          {!data && !error && <div className="skeleton" style={{ margin: 16 }} />}
        </div>
      </section>
      <ItemDialog base={base} id={open} onClose={() => setOpen(null)} can={can} />
      <NewItemDialog base={base} store={store} open={adding} onClose={() => setAdding(false)} />
      {store === 'pharmacy' && <ImportDialog base={base} open={importing} onClose={() => setImporting(false)} />}
    </>
  );
}

const ADJ_KINDS = [
  ['count', 'Count correction (+ or −)'],
  ['damaged', 'Damaged'],
  ['lost', 'Lost / missing'],
  ['expired', 'Expired: write off'],
];

function ItemDialog({ base, id, onClose, can }) {
  const ui = useUi();
  const { data } = useAsync(() => (id ? api.get(`${base}/items/${id}`) : Promise.resolve(null)), [id, ui.version]);
  const [adj, setAdj] = useState(null);
  const [editing, setEditing] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => setEditing(false), [id]);
  const doAdjust = async () => {
    try {
      const n = Math.abs(Number(adj.change));
      const change = adj.kind === 'count' ? Number(adj.change) : -n;
      await api.post(`${base}/batches/${adj.batch.id}/adjust`, { change, reason: adj.reason, kind: adj.kind });
      ui.bump();
      ui.toast('Stock adjusted');
      setAdj(null);
      setErr('');
    } catch (e) {
      setErr(e.fields?.reason || e.fields?.change || e.message);
    }
  };
  const deactivate = async () => {
    if (!window.confirm(`Stop stocking ${data.item.name}? It stays in reports and history.`)) return;
    try {
      await api.del(`${base}/items/${id}`);
      ui.bump();
      ui.toast('Medicine deactivated');
    } catch (e) {
      ui.toast(e.message);
    }
  };
  const it = data?.item;
  return (
    <Dialog open={Boolean(id)} onClose={onClose} label="Stock item" wide>
      {data && editing ? (
        <ItemForm base={base} store={base === '/pharmacy' ? 'pharmacy' : 'general'} item={it} onClose={() => setEditing(false)} />
      ) : (
        data && (
          <div className="pad stack">
            <div className="row">
              <h2 style={{ fontSize: 20 }} className="grow">
                {it.name} {it.strength} <span className="meta">· {it.form}</span> {!it.active && <Pill tone="muted">Not stocked</Pill>}
              </h2>
              {can('edit') && (
                <button className="btn sm" onClick={() => setEditing(true)}>
                  Edit details & prices
                </button>
              )}
              {can('delete') && it.active && (
                <button className="btn sm ghost danger" onClick={deactivate}>
                  Deactivate
                </button>
              )}
              <button className="btn sm ghost" onClick={onClose}>
                Close
              </button>
            </div>
            <dl className="kv">
              <dt>Generic</dt>
              <dd>{it.generic || '—'}</dd>
              <dt>Company</dt>
              <dd>{it.manufacturer || '—'}</dd>
              <dt>Pack</dt>
              <dd>
                {it.packSize} {it.unit}
                {it.packSize > 1 ? 's' : ''} a pack
              </dd>
              <dt>Barcode · rack</dt>
              <dd>
                {it.barcode || '—'} · {it.rack || '—'}
              </dd>
              <dt>Prices</dt>
              <dd>
                Cost {pkr(it.purchasePrice)} · sale {pkr(it.salePrice)} · margin {it.margin}% · discount up to {it.discountLimit}%
              </dd>
              <dt>Minimum level</dt>
              <dd>
                {it.reorderLevel} {it.unit}
              </dd>
            </dl>
            <div className="row">
              <Kpi label="On hand" value={`${it.onHand} ${it.unit}`} sub={it.low ? 'Below the minimum level' : undefined} />
              <Kpi label="Stock value (cost)" value={pkr(it.stockValue)} />
            </div>
            <b style={{ color: 'var(--ink)' }}>Batches (sold earliest expiry first)</b>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Batch</th>
                    <th>Expiry</th>
                    <th className="num">Left</th>
                    <th className="num">Received</th>
                    <th className="num">Cost</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.batches.map((b) => (
                    <tr key={b.id}>
                      <td>{b.batchNo}</td>
                      <td>
                        {fmtDay(b.expiry)} {b.daysToExpiry < 0 ? <Pill tone="bad">Expired</Pill> : b.daysToExpiry <= 90 ? <Pill tone="warn">{b.daysToExpiry} days</Pill> : null}
                      </td>
                      <td className="num">{b.qty}</td>
                      <td className="num">{b.received}</td>
                      <td className="num">{pkr(b.costPrice)}</td>
                      <td>
                        {can('edit') && b.qty > 0 && (
                          <button className="btn sm ghost" onClick={() => (setAdj({ batch: b, kind: b.daysToExpiry < 0 ? 'expired' : 'count', change: b.daysToExpiry < 0 ? String(b.qty) : '', reason: b.daysToExpiry < 0 ? 'Expired' : '' }), setErr(''))}>
                            {b.daysToExpiry < 0 ? 'Write off' : 'Adjust'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {adj && (
              <div className="card pad stack" style={{ gap: 10 }}>
                <b style={{ color: 'var(--ink)' }}>Adjust batch {adj.batch.batchNo}</b>
                <div className="row">
                  <Field label="Why">
                    {(p) => (
                      <select {...p} className="in" value={adj.kind} onChange={(e) => setAdj({ ...adj, kind: e.target.value })}>
                        {ADJ_KINDS.map(([k, l]) => (
                          <option key={k} value={k}>
                            {l}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                  <Field label={adj.kind === 'count' ? 'Change (+ add, − remove)' : 'Units to remove'}>{(p) => <input {...p} className="in" type="number" value={adj.change} onChange={(e) => setAdj({ ...adj, change: e.target.value })} style={{ width: 120 }} />}</Field>
                  <Field label="Details" className="grow">{(p) => <input {...p} className="in" value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} placeholder="e.g. Broken bottle, monthly count" />}</Field>
                </div>
                <p className="note" style={{ margin: 0 }}>Saved in the stock ledger with your name.</p>
                {err && <div className="banner err">{err}</div>}
                <div className="row">
                  <button className="btn" onClick={() => setAdj(null)}>
                    Cancel
                  </button>
                  <button className="btn pri" onClick={doAdjust}>
                    Save
                  </button>
                </div>
              </div>
            )}
            <b style={{ color: 'var(--ink)' }}>Recent movements</b>
            <div className="list card" style={{ maxHeight: 240, overflow: 'auto' }}>
              {data.moves.length ? (
                data.moves.map((m, i) => (
                  <div key={i} className="li" style={{ padding: '8px 14px' }}>
                    <span className="grow">
                      <b style={{ color: m.qty < 0 ? 'var(--bad)' : 'var(--ok)' }}>
                        {m.qty > 0 ? '+' : ''}
                        {m.qty}
                      </b>{' '}
                      · {m.kind.replace('_', ' ')}
                      {m.ref ? ` · ${m.ref}` : ''}
                      {m.note ? ` · ${m.note}` : ''}
                    </span>
                    <span className="meta">
                      {fmtDateTime(m.at)} · {m.by}
                    </span>
                  </div>
                ))
              ) : (
                <Empty title="No movements yet" />
              )}
            </div>
          </div>
        )
      )}
    </Dialog>
  );
}

function NewItemDialog({ base, store, open, onClose }) {
  return (
    <Dialog open={open} onClose={onClose} label="New item">
      {open && <ItemForm base={base} store={store} onClose={onClose} />}
    </Dialog>
  );
}

/** Add or edit a medicine / stock item, with prices and margin. */
function ItemForm({ base, store, item, onClose }) {
  const ui = useUi();
  const pharmacy = store === 'pharmacy';
  const blank = { name: '', generic: '', manufacturer: '', strength: '', form: pharmacy ? 'Tablet' : 'Supply', category: '', unit: pharmacy ? 'tablet' : 'unit', packSize: 1, purchasePrice: '', salePrice: '', discountLimit: 0, reorderLevel: 10, barcode: '', rack: '' };
  const [v, setV] = useState(() => (item ? Object.fromEntries(Object.keys(blank).map((k) => [k, item[k] ?? blank[k]])) : blank));
  const [errors, setErrors] = useState({});
  const set = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const cost = Number(v.purchasePrice) || 0;
  const sale = Number(v.salePrice) || 0;
  const margin = sale > 0 ? Math.round(((sale - cost) / sale) * 1000) / 10 : 0;
  const save = async (e) => {
    e.preventDefault();
    const body = { ...v, packSize: Number(v.packSize || 1), purchasePrice: cost, salePrice: sale, discountLimit: Number(v.discountLimit || 0), reorderLevel: Number(v.reorderLevel || 0) };
    for (const k of ['generic', 'manufacturer', 'strength', 'category', 'barcode', 'rack']) if (!body[k]) delete body[k];
    try {
      if (item) await api.patch(`${base}/items/${item.id}`, body);
      else await api.post(`${base}/items`, body);
      ui.bump();
      ui.toast(item ? 'Saved' : 'Added. Receive stock to put it on the shelf.');
      onClose();
    } catch (x) {
      setErrors({ ...x.fields, form: x.message });
    }
  };
  return (
    <form className="pad stack" onSubmit={save} noValidate>
      <h2 style={{ fontSize: 20 }}>{item ? `Edit ${item.name}` : pharmacy ? 'New medicine' : 'New stock item'}</h2>
      <div className="formgrid">
        <Field label={pharmacy ? 'Brand name' : 'Name'} error={errors.name} className="span2">{(p) => <input {...p} className="in" value={v.name} onChange={set('name')} placeholder={pharmacy ? 'e.g. Panadol' : 'e.g. Surgical gloves (M)'} />}</Field>
        {pharmacy && <Field label="Generic name" hint="Used to suggest alternatives">{(p) => <input {...p} className="in" value={v.generic} onChange={set('generic')} placeholder="Paracetamol" />}</Field>}
        <Field label="Company / manufacturer">{(p) => <input {...p} className="in" value={v.manufacturer} onChange={set('manufacturer')} />}</Field>
        <Field label="Form">
          {(p) => (
            <select {...p} className="in" value={v.form} onChange={set('form')}>
              {FORMS.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Strength">{(p) => <input {...p} className="in" value={v.strength} onChange={set('strength')} placeholder="500 mg" />}</Field>
        <Field label="Counted in" hint="e.g. tablet, bottle, vial">{(p) => <input {...p} className="in" value={v.unit} onChange={set('unit')} />}</Field>
        <Field label="Pack size" error={errors.packSize} hint="Units in one pack / strip">{(p) => <input {...p} className="in" type="number" min="1" value={v.packSize} onChange={set('packSize')} />}</Field>
        <Field label="Class (optional)">{(p) => <input {...p} className="in" value={v.category} onChange={set('category')} placeholder="e.g. Antibiotic" />}</Field>
        <Field label="Barcode" error={errors.barcode}>{(p) => <input {...p} className="in" value={v.barcode} onChange={set('barcode')} placeholder="Scan or type" />}</Field>
        <Field label="Rack / shelf">{(p) => <input {...p} className="in" value={v.rack} onChange={set('rack')} placeholder="e.g. A-3" />}</Field>
        <Field label="Purchase price per unit" error={errors.purchasePrice}>{(p) => <input {...p} className="in" type="number" min="0" step="any" value={v.purchasePrice} onChange={set('purchasePrice')} />}</Field>
        <Field label="Sale price per unit" error={errors.salePrice} hint={sale > 0 ? `Profit margin ${margin}%` : undefined}>{(p) => <input {...p} className="in" type="number" min="0" step="any" value={v.salePrice} onChange={set('salePrice')} />}</Field>
        {pharmacy && <Field label="Discount limit (%)" error={errors.discountLimit} hint="Most a pharmacist may give">{(p) => <input {...p} className="in" type="number" min="0" max="100" value={v.discountLimit} onChange={set('discountLimit')} />}</Field>}
        <Field label="Minimum level" hint="Low-stock alert at or below this">{(p) => <input {...p} className="in" type="number" min="0" value={v.reorderLevel} onChange={set('reorderLevel')} />}</Field>
      </div>
      {cost > 0 && sale > 0 && sale < cost && <div className="banner">The sale price is below the purchase price.</div>}
      {errors.form && <div className="banner err">{errors.form}</div>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn pri">{item ? 'Save' : 'Add item'}</button>
      </div>
    </form>
  );
}

function Receive({ base, onDone }) {
  const ui = useUi();
  const items = useAsync(() => api.get(`${base}/items`), [base, ui.version]);
  const sups = useAsync(() => api.get(`${base}/suppliers`), [base, ui.version]);
  const [sup, setSup] = useState('');
  const [newSup, setNewSup] = useState('');
  const [inv, setInv] = useState('');
  const orders = useAsync(() => (base === '/pharmacy' ? api.get(`${base}/orders?status=open`) : Promise.resolve([])), [base, ui.version]);
  const [poId, setPoId] = useState('');
  const [paid, setPaid] = useState('');
  const [payMethod, setPayMethod] = useState('Cash');
  const line = () => ({ itemId: '', batchNo: '', expiry: '', qty: '', costPrice: '', salePrice: '' });
  const [lines, setLines] = useState([line()]);
  const pickOrder = (id) => {
    setPoId(id);
    const o = (orders.data ?? []).find((x) => x.id === id);
    if (!o) return;
    setSup(o.supplierId);
    setLines(o.lines.filter((l) => l.received < l.qty).map((l) => ({ itemId: l.itemId, orderLineId: l.id, batchNo: '', expiry: '', qty: String(l.qty - l.received), costPrice: String(l.costPrice), salePrice: '' })));
  };
  const [err, setErr] = useState('');
  const setL = (i, k, v) => setLines(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const total = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.costPrice) || 0), 0);
  const save = async () => {
    try {
      let supplierId = sup || undefined;
      if (!sup && newSup.trim()) supplierId = (await api.post(`${base}/suppliers`, { name: newSup.trim() })).id;
      const g = await api.post(`${base}/receipts`, { supplierId, purchaseOrderId: poId || undefined, supplierInvoice: inv || undefined, paid: Number(paid || 0), payMethod, lines: lines.filter((l) => l.itemId).map((l) => ({ itemId: l.itemId, ...(l.orderLineId ? { orderLineId: l.orderLineId } : {}), batchNo: l.batchNo, expiry: l.expiry, qty: Number(l.qty), costPrice: Number(l.costPrice || 0), ...(l.salePrice !== '' ? { salePrice: Number(l.salePrice) } : {}) })) });
      ui.bump();
      ui.toast(`Stock received · ${g.ref}${g.purchaseOrder ? ` · ${g.purchaseOrder.ref} ${g.purchaseOrder.status.replace('_', ' ')}` : ''}`);
      onDone();
    } catch (e) {
      const f = Object.entries(e.fields ?? {})[0];
      setErr(f ? `${f[0].replace(/lines\.(\d+)\./, (_, n) => `Line ${Number(n) + 1}: `)} ${f[1]}` : e.message);
    }
  };
  return (
    <section className="card pad stack">
      <div className="formgrid">
        {(orders.data ?? []).length > 0 && (
          <Field label="Against purchase order (optional)" className="span2">
            {(p) => (
              <select {...p} className="in" value={poId} onChange={(e) => pickOrder(e.target.value)}>
                <option value="">No purchase order</option>
                {orders.data.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.ref} · {o.supplier} · {pkr(o.total)}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        <Field label="Supplier">
          {(p) => (
            <select {...p} className="in" value={sup} onChange={(e) => setSup(e.target.value)} disabled={Boolean(poId)}>
              <option value="">New supplier / none</option>
              {(sups.data ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        {!sup && <Field label="New supplier name (optional)">{(p) => <input {...p} className="in" value={newSup} onChange={(e) => setNewSup(e.target.value)} />}</Field>}
        <Field label="Supplier’s invoice no. (optional)">{(p) => <input {...p} className="in" value={inv} onChange={(e) => setInv(e.target.value)} />}</Field>
        <Field label="Paid now (optional)" hint="The rest goes on the supplier’s account">{(p) => <input {...p} className="in" type="number" min="0" value={paid} onChange={(e) => setPaid(e.target.value)} />}</Field>
        {Number(paid) > 0 && (
          <Field label="Paid by">
            {(p) => (
              <select {...p} className="in" value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                {['Cash', 'Cheque', 'Bank transfer', 'JazzCash', 'Easypaisa'].map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            )}
          </Field>
        )}
      </div>
      <div className="scroll">
        <table className="resgrid">
          <thead>
            <tr>
              <th>Item</th>
              <th>Batch</th>
              <th>Expiry</th>
              <th>Qty</th>
              <th>Cost / unit</th>
              <th>New sale price</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td>
                  <select className="in" aria-label="Item" value={l.itemId} onChange={(e) => setL(i, 'itemId', e.target.value)} style={{ maxWidth: 260 }}>
                    <option value="">Choose</option>
                    {(items.data?.items ?? []).filter((x) => x.active).map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name} {x.strength} ({x.form})
                      </option>
                    ))}
                  </select>
                </td>
                <td><input className="in" aria-label="Batch number" value={l.batchNo} onChange={(e) => setL(i, 'batchNo', e.target.value)} style={{ width: 110 }} /></td>
                <td><input className="in" aria-label="Expiry" type="date" value={l.expiry} onChange={(e) => setL(i, 'expiry', e.target.value)} /></td>
                <td><input className="in" aria-label="Quantity" type="number" min="1" value={l.qty} onChange={(e) => setL(i, 'qty', e.target.value)} style={{ width: 90 }} /></td>
                <td><input className="in" aria-label="Cost per unit" type="number" min="0" step="any" value={l.costPrice} onChange={(e) => setL(i, 'costPrice', e.target.value)} style={{ width: 100 }} /></td>
                <td><input className="in" aria-label="Sale price" type="number" min="0" step="any" value={l.salePrice} onChange={(e) => setL(i, 'salePrice', e.target.value)} style={{ width: 100 }} placeholder="keep" /></td>
                <td>
                  <button className="btn sm ghost danger" aria-label="Remove line" onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row">
        <button className="btn sm" onClick={() => setLines([...lines, line()])}>
          <Icon d={ICONS.plus} size={15} /> Add line
        </button>
        <span className="grow" />
        <b style={{ color: 'var(--ink)' }}>Total cost {pkr(total)}</b>
      </div>
      {err && <div className="banner err" role="alert">{err}</div>}
      <button className="btn pri" style={{ alignSelf: 'flex-end' }} onClick={save} disabled={!lines.some((l) => l.itemId)}>
        Receive stock
      </button>
    </section>
  );
}


function RxQueue() {
  const ui = useUi();
  const { data, error, reload } = useAsync(() => api.get('/pharmacy/prescriptions?days=3'), [ui.version]);
  const [show, setShow] = useState('waiting');
  const list = (data ?? []).filter((e) => (show === 'waiting' ? !e.dispensed : true));
  return (
    <>
      <div className="row">
        <div className="tabs">
          <button className="tab" aria-selected={show === 'waiting'} onClick={() => setShow('waiting')}>Waiting ({(data ?? []).filter((e) => !e.dispensed).length})</button>
          <button className="tab" aria-selected={show === 'all'} onClick={() => setShow('all')}>Last 3 days</button>
        </div>
      </div>
      <ErrorBanner error={error} onRetry={reload} />
      {list.map((e) => <RxCard key={e.id} rx={e} />)}
      {data && !list.length && <section className="card"><Empty title="No prescriptions waiting">Signed prescriptions from doctors appear here to dispense.</Empty></section>}
    </>
  );
}

function RxCard({ rx }) {
  const ui = useUi();
  const [qty, setQty] = useState(() => rx.lines.map((l) => l.qty));
  const [skip, setSkip] = useState(() => rx.lines.map((l) => !l.match || l.match.onHand <= 0));
  const [method, setMethod] = useState('Cash');
  const [err, setErr] = useState('');
  const total = rx.lines.reduce((s, l, i) => s + (skip[i] || !l.match ? 0 : (Number(qty[i]) || 0) * l.match.salePrice), 0);
  const dispense = async () => {
    try {
      const items = rx.lines.map((l, i) => (!skip[i] && l.match ? { itemId: l.match.id, qty: Number(qty[i]) } : null)).filter(Boolean);
      const s = await api.post('/pharmacy/sales', { patientId: rx.patient.id, encounterId: rx.id, items, method });
      ui.bump();
      ui.toast(`Dispensed · ${s.ref} · ${pkr(s.total)}`);
    } catch (e) {
      setErr(e.message);
    }
  };
  return (
    <section className="card">
      <div className="h">
        <span>
          <b style={{ color: 'var(--ink)' }}>{rx.patient.name}</b> <span className="meta">{rx.patient.mrNumber} · {rx.rxNumber} · {rx.doctor} · {fmtDateTime(rx.signedAt)}</span>
          <div><Alerts patient={rx.patient} compact /></div>
        </span>
        {rx.dispensed ? <Pill tone="ok">Dispensed</Pill> : <Pill tone="warn">Waiting</Pill>}
      </div>
      <div className="scroll">
        <table>
          <thead><tr><th>Prescribed</th><th>From stock</th><th className="num">Qty</th><th className="num">Amount</th><th>Give</th></tr></thead>
          <tbody>
            {rx.lines.map((l, i) => (
              <tr key={i}>
                <td><b>{l.name} {l.strength}</b><div className="meta">{[l.dose, l.frequency, l.durationDays ? `${l.durationDays} days` : ''].filter(Boolean).join(' · ')}</div>{l.instructionsUr && <div className="urdu" lang="ur" dir="rtl">{l.instructionsUr}</div>}</td>
                <td>{l.match ? <>{l.match.name} {l.match.strength}<div className="meta">{l.match.onHand} {l.match.unit} in stock</div></> : <Pill tone="warn">Not in stock list</Pill>}</td>
                <td className="num">{l.match && !rx.dispensed ? <input className="in" aria-label={`Quantity of ${l.name}`} type="number" min="1" value={qty[i]} onChange={(e) => setQty(qty.map((q, j) => (j === i ? e.target.value : q)))} style={{ width: 80 }} /> : '—'}</td>
                <td className="num">{l.match && !skip[i] ? pkr((Number(qty[i]) || 0) * l.match.salePrice) : '—'}</td>
                <td>{l.match && !rx.dispensed && <input type="checkbox" aria-label={`Give ${l.name}`} checked={!skip[i]} onChange={() => setSkip(skip.map((s, j) => (j === i ? !s : s)))} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rx.dispensed && (
        <div className="pad row">
          <Field label="Paid by">{(p) => <select {...p} className="in" value={method} onChange={(e) => setMethod(e.target.value)}>{POS_METHODS.map((m) => <option key={m}>{m}</option>)}</select>}</Field>
          <span className="grow" />
          {err && <span className="err">{err}</span>}
          <b style={{ color: 'var(--ink)' }}>{pkr(total)}</b>
          <button className="btn pri" onClick={dispense} disabled={!total && !skip.some((s) => !s)}>Dispense &amp; take payment</button>
        </div>
      )}
    </section>
  );
}

function Sales({ can }) {
  const ui = useUi();
  const [days, setDays] = useState(7);
  const [search, setSearch] = useState('');
  const q = useDebounced(search);
  const { data, error, reload } = useAsync(() => api.get(`/pharmacy/sales${qs({ days, q })}`), [ui.version, days, q]);
  const [receipt, setReceipt] = useState(null);
  const [method, setMethod] = useState('Cash');
  const [ret, setRet] = useState(null);
  const [qty, setQty] = useState({});
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const doReturn = async () => {
    try {
      const r = await api.post(`/pharmacy/sales/${ret.id}/return`, { lines: Object.entries(qty).filter(([, n]) => Number(n) > 0).map(([lineId, n]) => ({ lineId, qty: Number(n) })), reason, method });
      ui.bump();
      ui.toast(`Return recorded, stock put back · refund ${pkr(r.refund)}`);
      setRet(null);
    } catch (e) {
      setErr(e.fields?.reason || e.message);
    }
  };
  return (
    <section className="card">
      <ErrorBanner error={error} onRetry={reload} />
      <div className="h" style={{ flexWrap: 'wrap', gap: 8 }}>
        <span className="row" style={{ gap: 8 }}>
          <select className="in" aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ height: 36 }}>
            <option value={1}>Today</option>
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
          </select>
          <SearchBox value={search} onChange={setSearch} placeholder="Receipt no., name or phone" />
        </span>
        <b style={{ color: 'var(--ink)' }}>{pkr(data?.total ?? 0)}</b>
      </div>
      <div className="scroll">
        <table className="stackt">
          <thead><tr><th>Ref</th><th>When</th><th>Customer</th><th>Items</th><th className="num">Total</th><th /></tr></thead>
          <tbody>
            {data?.items.map((s) => (
              <tr key={s.id}>
                <td data-l="Ref"><span className="code">{s.ref}</span>{s.encounterId && <div className="meta">Prescription</div>}</td>
                <td data-l="When" className="nw">{fmtDateTime(s.at)}<div className="meta">{s.by}</div></td>
                <td data-l="Customer">{s.customer}</td>
                <td data-l="Items">{s.items.map((i) => `${i.name} × ${i.qty}${i.returned ? ` (${i.returned} returned)` : ''}`).join(', ')}</td>
                <td data-l="Total" className="num">{pkr(s.total)}{s.method && <div className="meta">{s.method}</div>}{s.refunded > 0 && <div className="meta">Refunded {pkr(s.refunded)}</div>}</td>
                <td className="nw">
                  <span className="row" style={{ gap: 6 }}>
                    <button className="btn sm" onClick={() => setReceipt(s)}>Receipt</button>
                    {can('return') && s.status !== 'returned' && <button className="btn sm ghost" onClick={() => (setRet(s), setQty({}), setReason(''), setErr(''))}>Return</button>}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !data.items.length && <Empty title="No sales in this period" />}
      </div>
      <Dialog open={Boolean(ret)} onClose={() => setRet(null)} label="Return medicines">
        {ret && (
          <div className="pad stack">
            <h2 style={{ fontSize: 20 }}>Return from {ret.ref}</h2>
            {ret.items.map((i) => (
              <div key={i.id} className="row">
                <span className="grow">{i.name} · batch {i.batchNo} · sold {i.qty}{i.returned ? `, ${i.returned} returned` : ''}</span>
                <input className="in" aria-label={`Return quantity for ${i.name}`} type="number" min="0" max={i.qty - i.returned} value={qty[i.id] ?? ''} onChange={(e) => setQty({ ...qty, [i.id]: e.target.value })} style={{ width: 90 }} />
              </div>
            ))}
            <Field label="Reason">{(p) => <input {...p} className="in" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Doctor changed the medicine" />}</Field>
            <Field label="Refund by">{(p) => <select {...p} className="in" value={method} onChange={(e) => setMethod(e.target.value)}>{['Cash', 'Card', 'JazzCash', 'Easypaisa', 'Bank transfer'].map((m) => <option key={m}>{m}</option>)}</select>}</Field>
            {err && <div className="banner err">{err}</div>}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setRet(null)}>Cancel</button>
              <button className="btn pri" onClick={doReturn}>Record return &amp; refund</button>
            </div>
          </div>
        )}
      </Dialog>
      <Dialog open={Boolean(receipt)} onClose={() => setReceipt(null)} label="Receipt">
        {receipt && (
          <div className="pad stack">
            <h2 style={{ fontSize: 20, margin: 0 }}>Receipt {receipt.ref}</h2>
            <p style={{ margin: 0 }}>{receipt.customer} · {pkr(receipt.total)} · {fmtDateTime(receipt.at)}</p>
            <ReceiptActions sale={receipt} />
            <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={() => setReceipt(null)}>Close</button>
          </div>
        )}
      </Dialog>
    </section>
  );
}

function Issue({ base }) {
  const ui = useUi();
  const items = useAsync(() => api.get(`${base}/items?show=in_stock`), [base, ui.version]);
  const [v, setV] = useState({ itemId: '', qty: '', to: '', note: '' });
  const [err, setErr] = useState('');
  const save = async () => {
    try {
      await api.post(`${base}/issue`, { ...v, qty: Number(v.qty) });
      ui.bump();
      ui.toast('Issued');
      setV({ itemId: '', qty: '', to: v.to, note: '' });
      setErr('');
    } catch (e) {
      setErr(Object.values(e.fields ?? {})[0] || e.message);
    }
  };
  return (
    <section className="card pad stack" style={{ maxWidth: 720 }}>
      <Field label="Item">
        {(p) => (
          <select {...p} className="in" value={v.itemId} onChange={(e) => setV({ ...v, itemId: e.target.value })}>
            <option value="">Choose</option>
            {(items.data?.items ?? []).map((i) => <option key={i.id} value={i.id}>{i.name} {i.strength} · {i.onHand} {i.unit}</option>)}
          </select>
        )}
      </Field>
      <div className="row">
        <Field label="Quantity">{(p) => <input {...p} className="in" type="number" min="1" value={v.qty} onChange={(e) => setV({ ...v, qty: e.target.value })} />}</Field>
        <Field label="To (department or ward)" className="grow">{(p) => <input {...p} className="in" value={v.to} onChange={(e) => setV({ ...v, to: e.target.value })} placeholder="e.g. Ward A, Lab, OT" />}</Field>
      </div>
      <Field label="Note (optional)">{(p) => <input {...p} className="in" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} />}</Field>
      {err && <div className="banner err">{err}</div>}
      <button className="btn pri" style={{ alignSelf: 'flex-start' }} onClick={save}>Issue stock</button>
    </section>
  );
}
