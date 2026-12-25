import { useEffect, useId, useRef } from 'react';
import { STATUS, PAY } from '../lib/format.js';

/** Small presentational building blocks used across screens. */

export const Icon = ({ d, size = 18, stroke = 1.8 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
export const ICONS = {
  today: 'M4 10.5 12 4l8 6.5V20H4zM10 20v-5h4v5',
  requests: 'M4 13.5 6.5 5h11l2.5 8.5V19H4zM4 13.5h4.5l1.5 2.5h4l1.5-2.5H20',
  schedule: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM8 2v4M16 2v4M3 10h18',
  appointments: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  patients: 'M3.5 19.5c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M15.5 5.6a3 3 0 0 1 0 5.8M17.5 14.8c1.6.7 2.6 2.2 3 4.7',
  doctors: 'M12 2a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM8.5 11.5 7 22l5-3 5 3-1.5-10.5',
  inbox: 'M3 6h18v12H3zM3 7l9 6 9-6',
  reports: 'M4 20h16M7 16v-5M12 16V7M17 16v-8',
  monthly: 'M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18M8 17v-3M12 17v-5M16 17v-2',
  activity: 'M19 12a7 7 0 1 1-2.1-5M19 4.5V9h-4.5',
  account: 'M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5M6 10.5h12v9H6z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  spark: 'M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6',
  plus: 'M12 5v14M5 12h14',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-3.5-3.5',
  menu: 'M4 7h16M4 12h16M4 17h16',
  logout: 'M14 4H6v16h8M10 12h10M16.5 8.5 20 12l-3.5 3.5',
  settings: 'M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4',
  clinics: 'M4 21V8l8-5 8 5v13M9 21v-6h6v6M10.5 10h3M12 8.5v3',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3.5 9h17M3.5 15h17M12 3c2.5 2.6 3.5 5.6 3.5 9s-1 6.4-3.5 9c-2.5-2.6-3.5-5.6-3.5-9s1-6.4 3.5-9z',
  back: 'M15 6l-6 6 6 6',
  whatsapp: 'M4 20l1.3-3.9A8 8 0 1 1 8 19zM9 8.5c0 3.5 3 6.5 6.5 6.5l1-1.5-2-1-1 1c-1.2-.5-2.5-1.8-3-3l1-1-1-2z',
  phone: 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2',
  pin: 'M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21zM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  mail: 'M3 6h18v12H3zM3 7l9 6 9-6',
  upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
  print: 'M7 9V3h10v6M7 17H4v-7h16v7h-3M7 14h10v7H7z',
  queue: 'M4 5h16M4 12h10M4 19h6M17 15v6M14 18h6',
  stetho: 'M6 3v6a4 4 0 0 0 8 0V3M10 13v3a5 5 0 0 0 10 0v-2M20 12a2 2 0 1 0 0-.01',
  alert: 'M12 3 2 20h20zM12 10v4M12 17h.01',
  tv: 'M3 5h18v12H3zM8 21h8M12 17v4',
  lab: 'M9 3h6M10 3v6L4.5 19a1.5 1.5 0 0 0 1.3 2h12.4a1.5 1.5 0 0 0 1.3-2L14 9V3M7 15h10',
  billing: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6M9 16h3',
  radiology: 'M4 4h16v16H4zM12 7v10M9 9h6M9 12h6M9 15h6',
  pharmacy: 'M10.5 3.5a5 5 0 0 1 7 7l-7 7a5 5 0 0 1-7-7zM7 10l7 7',
  inventory: 'M3 7l9-4 9 4-9 4zM3 7v10l9 4 9-4V7M12 11v10',
  ipd: 'M3 18V7M3 13h18v5M21 18v-3a3 3 0 0 0-3-3h-7v1M7 12a2 2 0 1 0 0-.01',
  emergency: 'M12 3v18M3 12h18M7 7l10 10M17 7 7 17',
  ot: 'M14.5 4.5l5 5L9 20H4v-5zM12 7l5 5',
  accounts: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
};

export const StatusPill = ({ status }) => <span className={`pill ${STATUS[status]?.[1] ?? ''}`}>{STATUS[status]?.[0] ?? status}</span>;
export const PayPill = ({ status }) => <span className={`pill ${PAY[status]?.[1] ?? ''}`}>{PAY[status]?.[0] ?? status}</span>;

/** Allergy and condition alerts, shown wherever a patient is about to be treated. */
export function Alerts({ patient, compact = false }) {
  const a = patient?.allergies ?? [];
  const c = patient?.conditions ?? [];
  if (!a.length && !c.length) return compact ? null : <span className="meta">No known allergies</span>;
  return (
    <span className="alerts">
      {a.map((x) => (
        <span key={`a${x}`} className="alert-chip bad" title="Allergy">
          <Icon d={ICONS.alert} size={13} stroke={2.2} /> {compact ? x : `Allergy: ${x}`}
        </span>
      ))}
      {c.map((x) => (
        <span key={`c${x}`} className="alert-chip warn" title="Long-term condition">
          {x}
        </span>
      ))}
    </span>
  );
}

/** Coloured status label. tone: ok | warn | info | bad | muted | strong */
export const Pill = ({ tone = 'info', children }) => <span className={`pill t-${tone}`}>{children}</span>;

export function Empty({ title, children }) {
  return (
    <div className="empty">
      <b>{title}</b>
      {children}
    </div>
  );
}

export function ErrorBanner({ error, onRetry }) {
  if (!error) return null;
  return (
    <div className="banner err row" role="alert">
      <span className="grow">{error.message}</span>
      {onRetry && (
        <button className="btn sm" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

/** Labelled control; `children` receives id + aria props. */
export function Field({ label, error, hint, children, className = '' }) {
  const id = useId();
  return (
    <label className={`field ${className}`} htmlFor={id}>
      {label}
      {children({ id, 'aria-invalid': Boolean(error) || undefined, 'aria-describedby': error || hint ? `${id}-m` : undefined })}
      {(error || hint) && (
        <span id={`${id}-m`} className={error ? 'err' : 'note'}>
          {error || hint}
        </span>
      )}
    </label>
  );
}

/** Search input with icon and clear button. */
export function SearchBox({ label = 'Search', value, onChange, placeholder }) {
  return (
    <label className="field sbox grow" style={{ minWidth: 220 }}>
      {label}
      <Icon d={ICONS.search} size={16} stroke={2} />
      <input className="in" type="search" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      {value && (
        <button type="button" className="clr" aria-label="Clear search" onClick={() => onChange('')}>
          ✕
        </button>
      )}
    </label>
  );
}

export function Pager({ page, pages, total, noun, onPage, newer = 'Previous', older = 'Next' }) {
  return (
    <div className="pager">
      <span>
        {total} {noun} · page {page} of {pages}
      </span>
      <span className="row">
        <button className="btn sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          {newer}
        </button>
        <button className="btn sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          {older}
        </button>
      </span>
    </div>
  );
}

export function Kpi({ label, value, sub, children, as: Tag = 'div', ...rest }) {
  return (
    <Tag className="card kpi" {...rest}>
      <span>{label}</span>
      <b>{value}</b>
      {sub && <small>{sub}</small>}
      {children}
    </Tag>
  );
}

/** Native <dialog> with focus handling and Esc to close. */
export function Dialog({ open, onClose, children, label, wide = false }) {
  const ref = useRef();
  useEffect(() => {
    const d = ref.current;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className={`dlg${wide ? ' wide' : ''}`} aria-label={label} onClose={onClose} onCancel={onClose}>
      {open && children}
    </dialog>
  );
}

/** Vertical bar chart (HTML bars so it scales cleanly), with a table alternative. */
export function Bars({ values, labels, futureFrom = Infinity, format = (v) => v, label }) {
  const max = Math.max(1, ...values);
  return (
    <>
      <div className="bars" role="img" aria-label={label}>
        {values.map((v, i) => (
          <span key={i} className={`bar ${i >= futureFrom ? 'fut' : ''}`} style={{ height: `${(v / max) * 100}%` }} title={`${labels[i]}: ${format(v)}`} />
        ))}
      </div>
      <div className="row meta" style={{ justifyContent: 'space-between' }}>
        <span>{labels[0]}</span>
        <span>{labels[labels.length - 1]}</span>
      </div>
      <details style={{ marginTop: 10 }}>
        <summary className="meta" style={{ cursor: 'pointer' }}>
          Show the figures as a table
        </summary>
        <div className="scroll" style={{ maxHeight: 240, overflowY: 'auto' }}>
          <table>
            <tbody>
              {values.map((v, i) => (
                <tr key={i}>
                  <td>{labels[i]}</td>
                  <td className="num">{format(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}

/** Horizontal bars for breakdowns: [{ key, value }]. */
export function HBars({ rows, format = (v) => v }) {
  if (!rows?.length) return <p className="meta">No data for this period.</p>;
  const max = Math.max(1, ...rows.map((r) => r.value));
  return rows.map((r) => (
    <div className="hb" key={r.key}>
      <span>{r.key}</span>
      <span className="t">
        <i style={{ width: `${(r.value / max) * 100}%` }} />
      </span>
      <b className="num" style={{ color: 'var(--ink)', whiteSpace: 'nowrap' }}>
        {format(r.value)}
      </b>
    </div>
  ));
}
