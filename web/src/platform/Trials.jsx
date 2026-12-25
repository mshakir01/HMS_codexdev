import { useEffect, useState } from 'react';
import { api, qs } from '../lib/api.js';
import { useAsync, useDebounced } from '../lib/hooks.js';
import { Link } from '../lib/router.jsx';
import { relTime } from '../lib/format.js';
import { Field, Kpi, SearchBox, Empty, ErrorBanner, Dialog } from '../components/ui.jsx';
import { PlatformLayout } from './Platform.jsx';
import { leftText } from '../features/Trial.jsx';

/** Super Admin → Trials: numbers, every trial clinic with its actions, upgrade payments, settings. */
const TONE = { active: ['Active', 't-info'], expired: ['Expired', 't-warn'], converted: ['Converted', 't-ok'], blocked: ['Blocked', 't-bad'] };
const TrialTag = ({ status }) => <span className={`pill ${TONE[status]?.[1] ?? ''}`}>{TONE[status]?.[0] ?? status}</span>;
const when = (d) => (d ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(d)) : '—');
const day = (d) => (d ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(d)) : '—');

export function SaTrials() {
  const [tab, setTab] = useState('trials');
  const pending = useAsync(() => api.get('/super-admin/payments?status=pending'), [tab]);
  const n = pending.data?.length ?? 0;
  return (
    <PlatformLayout title="Trials" sub="Free trial sign-ups, upgrades and trial settings.">
      <div className="stack">
        <div className="tabs" role="tablist" aria-label="Trials" style={{ alignSelf: 'flex-start' }}>
          {[
            ['trials', 'Trial accounts'],
            ['payments', `Upgrade payments${n ? ` (${n})` : ''}`],
            ['settings', 'Settings'],
          ].map(([k, l]) => (
            <button key={k} role="tab" className="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
              {l}
            </button>
          ))}
        </div>
        {tab === 'trials' && <TrialList onPayments={() => setTab('payments')} />}
        {tab === 'payments' && <Payments onChange={pending.reload} />}
        {tab === 'settings' && <TrialSettings />}
      </div>
    </PlatformLayout>
  );
}

function TrialList({ onPayments }) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const q = useDebounced(search);
  const { data, error, reload } = useAsync(() => api.get(`/super-admin/trials${qs({ q, status })}`), [q, status]);
  const [act, setAct] = useState(null); // { kind, trial }
  const s = data?.summary;
  return (
    <>
      {s && (
        <div className="kpis">
          <Kpi label="Sign-ups (last 7 days)" value={s.last7} sub={`${s.last30} in 30 days · ${s.total} in all`} />
          <Kpi label="Active trials" value={s.active} sub={`${s.expired} expired · ${s.blocked} blocked`} />
          <Kpi label="Converted to paid" value={s.converted} sub={s.conversionRate == null ? 'No finished trials yet' : `${s.conversionRate}% of finished trials`} />
          <Kpi as="button" type="button" label="Payments to confirm" value={s.pendingPayments} sub="Open upgrade payments" onClick={onPayments} style={{ textAlign: 'left', cursor: 'pointer' }} />
        </div>
      )}
      <div className="row">
        <SearchBox value={search} onChange={setSearch} placeholder="Clinic, owner, email or phone" />
        <Field label="Status">
          {(p) => (
            <select {...p} className="in" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">All</option>
              <option value="active">Active</option>
              <option value="expired">Expired</option>
              <option value="converted">Converted</option>
              <option value="blocked">Blocked</option>
            </select>
          )}
        </Field>
      </div>
      <ErrorBanner error={error} onRetry={reload} />
      <section className="card">
        <div className="scroll">
          <table className="stackt">
            <thead>
              <tr>
                <th>Clinic</th>
                <th>Contact</th>
                <th>Trial period</th>
                <th>Usage</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data?.list.map((t) => (
                <tr key={t.id}>
                  <td data-l="Clinic">
                    <Link to={`/super-admin/clinics/${t.id}`}>
                      <b>{t.name}</b>
                    </Link>
                    <div className="meta">
                      {t.contact.type} · {t.contact.city} · <span className="code">{t.slug}</span>
                    </div>
                  </td>
                  <td data-l="Contact">
                    {t.contact.ownerName}
                    <div className="meta">
                      {t.contact.email}
                      <br />
                      {t.contact.phone}
                    </div>
                  </td>
                  <td data-l="Trial period" className="nw">
                    {t.status === 'active' ? <b>{leftText(t.msLeft)} left</b> : t.status === 'expired' && t.purgeAt ? <b>Data kept until {day(t.purgeAt)}</b> : null}
                    <div className="meta">
                      {when(t.start)} → {when(t.end)}
                      {t.extendedDays ? ` · extended +${t.extendedDays}d` : ''}
                    </div>
                  </td>
                  <td data-l="Usage" className="nw">
                    {t.usage.logins} sign-in{t.usage.logins === 1 ? '' : 's'}
                    <div className="meta">
                      {t.usage.patients} patients · {t.usage.staff} staff
                      {t.usage.lastLoginAt ? ` · last ${relTime(t.usage.lastLoginAt)}` : ''}
                    </div>
                  </td>
                  <td data-l="Status">
                    <TrialTag status={t.status} />
                    {t.plan && <div className="meta">{t.plan}</div>}
                    {t.pendingPayment && <div className="meta">Payment waiting</div>}
                    <div style={{ marginTop: 8 }}>
                      <TrialActions trial={t} onAct={(kind) => setAct({ kind, trial: t })} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && !data.list.length && <Empty title={q || status !== 'all' ? 'No trials match' : 'No trials yet'}>{q || status !== 'all' ? 'Try another search or status.' : 'Trial sign-ups from the website will appear here.'}</Empty>}
          {!data && !error && <div className="skeleton" style={{ margin: 16 }} />}
        </div>
      </section>
      <ActionDialog act={act} plans={data?.plans ?? []} onClose={() => setAct(null)} onDone={() => (setAct(null), reload())} />
    </>
  );
}

function TrialActions({ trial: t, onAct }) {
  const opts = [];
  if (['active', 'expired'].includes(t.status)) opts.push(['extend', 'Extend trial…']);
  if (t.status === 'active') opts.push(['end', 'End trial now…']);
  if (t.status !== 'converted') opts.push(['convert', 'Convert to paid…']);
  if (['active', 'expired'].includes(t.status)) opts.push(['block', 'Block…']);
  if (t.status === 'blocked') opts.push(['unblock', 'Unblock']);
  if (t.status !== 'converted') opts.push(['delete', 'Delete trial…']);
  if (!opts.length) return null;
  return (
    <select className="in" aria-label={`Actions for ${t.name}`} value="" onChange={(e) => e.target.value && onAct(e.target.value)} style={{ width: 112 }}>
      <option value="">Actions</option>
      {opts.map(([k, l]) => (
        <option key={k} value={k}>
          {l}
        </option>
      ))}
    </select>
  );
}

function ActionDialog({ act, plans, onClose, onDone }) {
  const [days, setDays] = useState(3);
  const [plan, setPlan] = useState('');
  const [reason, setReason] = useState('');
  const [confirmSlug, setConfirmSlug] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setDays(3);
    setPlan(plans[0] ?? '');
    setReason('');
    setConfirmSlug('');
    setError('');
  }, [act]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!act) return <Dialog open={false} onClose={onClose} label="Trial action" />;
  const t = act.trial;
  const base = `/super-admin/trials/${t.id}`;
  const run = async () => {
    setBusy(true);
    setError('');
    try {
      if (act.kind === 'extend') await api.post(`${base}/extend`, { days: Number(days) });
      if (act.kind === 'end') await api.post(`${base}/end`);
      if (act.kind === 'convert') await api.post(`${base}/convert`, { plan });
      if (act.kind === 'block') await api.post(`${base}/block`, { reason });
      if (act.kind === 'unblock') await api.post(`${base}/unblock`);
      if (act.kind === 'delete') await api.del(base, { confirm: confirmSlug });
      onDone();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const copy = {
    extend: ['Extend trial', `Give ${t.name} more time. ${t.status === 'expired' ? 'The trial starts again from now and the account can be used normally.' : 'Days are added to the current end.'}`, 'Extend'],
    end: ['End trial now', `${t.name} becomes read-only straight away. The owner gets the “trial ended” message and data is kept for the retention period.`, 'End trial'],
    convert: ['Convert to paid', `Move ${t.name} to a paid plan. All trial limits are removed at once and nothing is deleted.`, 'Convert'],
    block: ['Block trial', `Nobody at ${t.name} can sign in until you unblock it. Use this for abuse or fake sign-ups.`, 'Block'],
    unblock: ['Unblock trial', `${t.name} can sign in again.`, 'Unblock'],
    delete: ['Delete trial', `This deletes ${t.name} and all its data for good. It can’t be undone. The email, phone and name stay used, so they can’t start another trial.`, 'Delete for good'],
  }[act.kind];
  return (
    <Dialog open onClose={onClose} label={copy[0]}>
      <div className="pad stack" style={{ padding: 24 }}>
        <h2 style={{ fontSize: 22 }}>{copy[0]}</h2>
        <p style={{ margin: 0 }}>{copy[1]}</p>
        {act.kind === 'extend' && (
          <Field label="Extra days">
            {(p) => (
              <select {...p} className="in" value={days} onChange={(e) => setDays(e.target.value)}>
                {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                  <option key={d} value={d}>
                    +{d} day{d > 1 ? 's' : ''}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        {act.kind === 'convert' && (
          <Field label="Plan">
            {(p) => (
              <select {...p} className="in" value={plan} onChange={(e) => setPlan(e.target.value)}>
                {plans.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            )}
          </Field>
        )}
        {act.kind === 'block' && <Field label="Reason (for the log)">{(p) => <input {...p} className="in" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />}</Field>}
        {act.kind === 'delete' && (
          <Field label={`Type ${t.slug} to confirm`}>
            {(p) => <input {...p} className="in" value={confirmSlug} onChange={(e) => setConfirmSlug(e.target.value)} autoComplete="off" />}
          </Field>
        )}
        {error && (
          <div className="banner err" role="alert">
            {error}
          </div>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className={`btn ${['delete', 'block', 'end'].includes(act.kind) ? 'danger' : 'pri'}`} disabled={busy || (act.kind === 'delete' && confirmSlug.trim().toLowerCase() !== t.slug)} onClick={run}>
            {busy ? 'Working…' : copy[2]}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function Payments({ onChange }) {
  const [status, setStatus] = useState('pending');
  const { data, error, reload } = useAsync(() => api.get(`/super-admin/payments${qs({ status })}`), [status]);
  const [msg, setMsg] = useState('');
  const decide = async (p, ok) => {
    let note = '';
    if (!ok) {
      note = prompt(`Why can’t you confirm transaction ${p.reference}? (shown to the clinic)`, 'We couldn’t find this transaction.');
      if (note === null) return;
    } else if (!confirm(`Confirm ${p.method} payment ${p.reference} from ${p.clinic?.name} and switch them to the ${p.plan} plan?`)) return;
    try {
      await api.post(`/super-admin/payments/${p.id}/${ok ? 'approve' : 'reject'}`, ok ? {} : { note });
      setMsg(ok ? `${p.clinic?.name} is now on the ${p.plan} plan.` : 'Payment rejected; the clinic sees your note.');
      reload();
      onChange();
    } catch (e) {
      setMsg(e.message);
    }
  };
  return (
    <>
      <div className="row">
        <Field label="Show">
          {(p) => (
            <select {...p} className="in" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="pending">Waiting to confirm</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
              <option value="all">All</option>
            </select>
          )}
        </Field>
      </div>
      {msg && (
        <div className="banner ok" role="status">
          {msg}
        </div>
      )}
      <ErrorBanner error={error} onRetry={reload} />
      <section className="card">
        <div className="scroll">
          <table className="stackt">
            <thead>
              <tr>
                <th>Clinic</th>
                <th>Plan</th>
                <th>Paid by</th>
                <th>Transaction ID</th>
                <th>Sent</th>
                <th>Status</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {data?.map((p) => (
                <tr key={p.id}>
                  <td data-l="Clinic">
                    <b>{p.clinic?.name ?? 'Deleted clinic'}</b>
                    <div className="meta">
                      {p.clinic?.owner} {p.clinic?.phone}
                    </div>
                  </td>
                  <td data-l="Plan">
                    {p.plan}
                    {p.amount != null && <div className="meta">Rs {Number(p.amount).toLocaleString('en-US')}</div>}
                  </td>
                  <td data-l="Paid by">
                    {p.method}
                    {p.payerName && <div className="meta">{p.payerName}</div>}
                  </td>
                  <td data-l="Transaction ID">
                    <span className="code">{p.reference}</span>
                    {p.note && <div className="meta">{p.note}</div>}
                  </td>
                  <td data-l="Sent" className="nw">
                    {when(p.at)}
                  </td>
                  <td data-l="Status">
                    <span className={`pill ${p.status === 'approved' ? 't-ok' : p.status === 'rejected' ? 't-bad' : 't-warn'}`}>{p.status === 'pending' ? 'Waiting' : p.status === 'approved' ? 'Approved' : 'Rejected'}</span>
                    {p.decisionNote && <div className="meta">{p.decisionNote}</div>}
                  </td>
                  <td className="nw">
                    {p.status === 'pending' && (
                      <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                        <button className="btn sm pri" onClick={() => decide(p, true)}>
                          Approve
                        </button>
                        <button className="btn sm danger" onClick={() => decide(p, false)}>
                          Reject
                        </button>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && !data.length && <Empty title={status === 'pending' ? 'Nothing to confirm' : 'No payments'}>{status === 'pending' ? 'When a trial clinic sends its transaction ID, it appears here.' : 'Try another filter.'}</Empty>}
          {!data && !error && <div className="skeleton" style={{ margin: 16 }} />}
        </div>
      </section>
    </>
  );
}

function TrialSettings() {
  const { data, error, reload } = useAsync(() => api.get('/super-admin/trial-settings'), []);
  const [f, setF] = useState(null);
  const [errors, setErrors] = useState({});
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data) setF(structuredClone(data.settings));
  }, [data]);
  if (error) return <ErrorBanner error={error} onRetry={reload} />;
  if (!f) return <div className="skeleton" />;
  const sv = data.services;
  const set = (path, v) => {
    const next = structuredClone(f);
    let o = next;
    const keys = path.split('.');
    keys.slice(0, -1).forEach((k) => (o = o[k]));
    o[keys.at(-1)] = v;
    setF(next);
  };
  const setPlan = (i, k, v) => set(`plans.${i}.${k}`, v);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setMsg('');
    setErrors({});
    try {
      const body = { ...f, plans: f.plans.map((p) => ({ ...p, price: p.price === '' || p.price == null ? null : Number(p.price), features: (Array.isArray(p.features) ? p.features : String(p.features).split('\n')).map((x) => x.trim()).filter(Boolean) })) };
      const saved = await api.put('/super-admin/trial-settings', body);
      setF(structuredClone(saved));
      setMsg('Trial settings saved.');
    } catch (err) {
      setErrors(err.fields || {});
      setMsg(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="stack" onSubmit={save} noValidate>
      <section className="card pad stack">
        <h3>Services</h3>
        <ul className="svc">
          <li className={sv.email ? 'ok' : 'off'}>Email (codes and reminders): {sv.email ? 'set up' : 'not set up — add SMTP_HOST, SMTP_USER, SMTP_PASS in hPanel'}</li>
          <li className={sv.whatsapp ? 'ok' : 'off'}>WhatsApp (codes and reminders): {sv.whatsapp ? 'set up' : 'not set up — add NOTIFY_WEBHOOK_URL'}</li>
          <li className={sv.captcha ? 'ok' : 'off'}>CAPTCHA (Cloudflare Turnstile): {sv.captcha ? 'on' : 'off — add TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY'}</li>
        </ul>
        {!sv.email && !sv.whatsapp && <div className="banner err">Neither email nor WhatsApp is set up, so new sign-ups can’t get their verification code. Trials can’t start until one of them is added.</div>}
      </section>
      <section className="card pad stack">
        <h3>Trials</h3>
        <label className="check">
          <input type="checkbox" checked={f.enabled} onChange={(e) => set('enabled', e.target.checked)} />
          Free trials are on (the “Start Free Trial” buttons show on the website)
        </label>
        <div className="grid-auto">
          <Field label="Trial length (days)" error={errors.days}>
            {(p) => <input {...p} className="in" type="number" min={1} max={30} value={f.days} onChange={(e) => set('days', e.target.value)} />}
          </Field>
          <Field label="Staff accounts" hint="Besides the owner" error={errors['limits.staff']}>
            {(p) => <input {...p} className="in" type="number" min={0} value={f.limits.staff} onChange={(e) => set('limits.staff', e.target.value)} />}
          </Field>
          <Field label="Patient records" error={errors['limits.patients']}>
            {(p) => <input {...p} className="in" type="number" min={0} value={f.limits.patients} onChange={(e) => set('limits.patients', e.target.value)} />}
          </Field>
          <Field label="Keep data (days)" hint="After the trial ends" error={errors.retentionDays}>
            {(p) => <input {...p} className="in" type="number" min={1} max={365} value={f.retentionDays} onChange={(e) => set('retentionDays', e.target.value)} />}
          </Field>
          <Field label="Warn before deleting" hint="Days before the data is deleted" error={errors.purgeWarnDays}>
            {(p) => <input {...p} className="in" type="number" min={1} max={30} value={f.purgeWarnDays} onChange={(e) => set('purgeWarnDays', e.target.value)} />}
          </Field>
        </div>
        <p className="note">New limits apply to trials that start after you save. Running trials keep the limits they started with.</p>
      </section>
      <section className="card pad stack">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h3>Plans</h3>
          {f.plans.length < 6 && (
            <button type="button" className="btn sm" onClick={() => set('plans', [...f.plans, { name: '', price: null, period: 'month', features: [] }])}>
              Add plan
            </button>
          )}
        </div>
        <p className="note" style={{ marginTop: -8 }}>
          Shown on the pricing page and the clinic’s upgrade page. Leave the price empty to show “Contact us”.
        </p>
        {errors.plans && <div className="banner err">{errors.plans}</div>}
        <div className="plans-ed">
          {f.plans.map((p, i) => (
            <div key={i} className="card pad stack" style={{ gap: 10 }}>
              <div className="grid-auto">
                <Field label="Name">{(x) => <input {...x} className="in" value={p.name} onChange={(e) => setPlan(i, 'name', e.target.value)} />}</Field>
                <Field label="Price (Rs)">{(x) => <input {...x} className="in" type="number" min={0} value={p.price ?? ''} placeholder="Contact us" onChange={(e) => setPlan(i, 'price', e.target.value)} />}</Field>
                <Field label="Per">
                  {(x) => (
                    <select {...x} className="in" value={p.period} onChange={(e) => setPlan(i, 'period', e.target.value)}>
                      <option value="month">month</option>
                      <option value="year">year</option>
                    </select>
                  )}
                </Field>
              </div>
              <Field label="Features (one per line)">{(x) => <textarea {...x} className="in" rows={6} value={Array.isArray(p.features) ? p.features.join('\n') : p.features} onChange={(e) => setPlan(i, 'features', e.target.value)} />}</Field>
              {f.plans.length > 1 && (
                <button type="button" className="btn sm danger" style={{ alignSelf: 'flex-start' }} onClick={() => set('plans', f.plans.filter((_, j) => j !== i))}>
                  Remove plan
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
      <section className="card pad stack">
        <h3>How clinics pay</h3>
        <p className="note" style={{ marginTop: -8 }}>
          Shown on the clinic’s upgrade page. Clinics then enter the transaction ID, and you approve it under Upgrade payments.
        </p>
        <Field label="Bank transfer details" hint="Bank, account title, account number / IBAN">
          {(p) => <textarea {...p} className="in" rows={3} value={f.payment.bank} onChange={(e) => set('payment.bank', e.target.value)} />}
        </Field>
        <div className="grid-auto">
          <Field label="JazzCash" hint="Number and account name">
            {(p) => <input {...p} className="in" value={f.payment.jazzcash} onChange={(e) => set('payment.jazzcash', e.target.value)} />}
          </Field>
          <Field label="Easypaisa" hint="Number and account name">
            {(p) => <input {...p} className="in" value={f.payment.easypaisa} onChange={(e) => set('payment.easypaisa', e.target.value)} />}
          </Field>
        </div>
        <Field label="Note to clinics">{(p) => <input {...p} className="in" value={f.payment.note} onChange={(e) => set('payment.note', e.target.value)} />}</Field>
      </section>
      {msg && (
        <div className={`banner ${Object.keys(errors).length ? 'err' : 'ok'}`} role="status">
          {msg}
        </div>
      )}
      <div>
        <button className="btn pri" disabled={busy}>
          {busy ? 'Saving…' : 'Save trial settings'}
        </button>
      </div>
    </form>
  );
}
