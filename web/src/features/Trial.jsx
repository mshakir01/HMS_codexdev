import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/context.jsx';
import { Link, useRouter } from '../lib/router.jsx';
import { useAsync } from '../lib/hooks.js';
import { Dialog, Field, ErrorBanner, Icon, ICONS } from '../components/ui.jsx';

/* Free trial, clinic side: the banner on every page, the welcome guide, the upgrade page. */

/** "2 days 5 hours", "3 hours 10 minutes", "12 minutes" (same wording as the server's reminders). */
export function leftText(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const min = m % 60;
  const pl = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (d) return h ? `${pl(d, 'day')} ${pl(h, 'hour')}` : pl(d, 'day');
  if (h) return min ? `${pl(h, 'hour')} ${pl(min, 'minute')}` : pl(h, 'hour');
  return pl(min, 'minute');
}

export const inTrial = (user) => Boolean(user?.trial && user.trial.status !== 'converted');

const fmtDate = (d, tz) => (d ? new Intl.DateTimeFormat('en-GB', { timeZone: tz || undefined, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(d)) : '');
const fmtDateTime = (d, tz) => (d ? new Intl.DateTimeFormat('en-GB', { timeZone: tz || undefined, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(d)) : '');

/** Banner at the top of every dashboard page while the clinic is on a trial. */
export function TrialBanner({ onGuide }) {
  const { user } = useAuth();
  const t = user?.trial;
  const [loadedAt] = useState(() => Date.now());
  const [, tick] = useState(0);
  useEffect(() => {
    const i = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(i);
  }, []);
  // Trial limits and the read-only state come back from the server as errors: show them at the top.
  useEffect(() => {
    const on = (e) => window.dispatchEvent(new CustomEvent('hms:notice', { detail: e.detail?.error }));
    window.addEventListener('hms:trial', on);
    return () => window.removeEventListener('hms:trial', on);
  }, []);
  // Printouts carry a "TRIAL" mark (see styles.css).
  useEffect(() => {
    document.body.classList.toggle('trial-print', inTrial(user));
    return () => document.body.classList.remove('trial-print');
  }, [user]);
  if (!inTrial(user)) return null;
  const admin = user.role === 'clinic_admin';
  const tz = t?.timezone;
  if (t.status === 'expired')
    return (
      <div className="banner err trialbar" role="status">
        <span>
          <b>Your free trial has ended.</b> The account is read-only: you can view everything but not add or change anything.
          {t.purgeAt ? ` Your data is kept until ${fmtDate(t.purgeAt, tz)}.` : ''}
        </span>
        {admin ? (
          <Link to="/upgrade" className="btn sm pri">
            Upgrade to continue
          </Link>
        ) : (
          <span>Ask your clinic admin to upgrade.</span>
        )}
      </div>
    );
  const left = Math.max(0, t.msLeft - (Date.now() - loadedAt));
  const soon = left < 24 * 3600 * 1000;
  return (
    <div className={`banner trialbar ${soon ? '' : 'info'}`} role="status">
      <span>
        <b>Free trial: {leftText(left)} left</b>
        {soon ? ` · ends ${fmtDateTime(Date.now() + left, tz)}` : ''}
      </span>
      <span className="row" style={{ gap: 8 }}>
        {admin && onGuide && (
          <button type="button" className="btn sm ghost" onClick={onGuide}>
            Getting started
          </button>
        )}
        {admin ? (
          <Link to="/upgrade" className="btn sm pri">
            Upgrade now
          </Link>
        ) : null}
      </span>
    </div>
  );
}

/** Short welcome guide for the owner: four first steps and the sample data switch. */
export function WelcomeGuide({ open, onClose }) {
  const { refresh } = useAuth();
  const { navigate } = useRouter();
  const { data, error, reload } = useAsync(() => (open ? api.get('/trial') : Promise.resolve(null)), [open]);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const dismiss = async () => {
    onClose();
    await api.post('/trial/guide/dismiss').catch(() => {});
    refresh();
  };
  const sample = async (load) => {
    if (!load && !confirm('Remove the sample doctors, patients and appointments, and anything you added for them?')) return;
    setBusy(load ? 'load' : 'clear');
    setMsg('');
    try {
      if (load) await api.post('/trial/sample');
      else await api.del('/trial/sample');
      setMsg(load ? 'Sample data added.' : 'Sample data cleared.');
      reload();
      refresh();
    } catch (e) {
      setMsg(e.message);
    } finally {
      setBusy('');
    }
  };
  const go = (to) => {
    onClose();
    navigate(to);
  };
  return (
    <Dialog open={open} onClose={onClose} label="Getting started">
      <div className="pad stack" style={{ gap: 16, padding: 24 }}>
        <div>
          <span className="eyebrow">Welcome to HMS</span>
          <h2 style={{ fontSize: 24, marginTop: 6 }}>Four steps to get going</h2>
          {data && <p style={{ margin: '6px 0 0' }}>Your free trial ends {fmtDateTime(data.end, data.timezone)}. Everything you set up now stays when you upgrade.</p>}
        </div>
        {error && <ErrorBanner error={error} onRetry={reload} />}
        {data && (
          <ol className="guide">
            {data.guide.map((g, i) => (
              <li key={g.key} className={g.done ? 'done' : ''}>
                <span className="gnum" aria-hidden="true">
                  {g.done ? <Icon d={ICONS.check} size={16} stroke={2.6} /> : i + 1}
                </span>
                <span className="grow">
                  {g.label}
                  {g.done && <span className="sr"> (done)</span>}
                </span>
                <button type="button" className="btn sm" onClick={() => go(g.to)}>
                  {g.done ? 'Open' : 'Start'}
                </button>
              </li>
            ))}
          </ol>
        )}
        {data && data.status === 'active' && (
          <div className="card pad row" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <span>
              <b style={{ color: 'var(--ink)' }}>Sample data</b>
              <br />
              <span className="note">{data.sampleLoaded ? 'Demo doctors, patients and appointments are loaded so you can explore.' : 'Add demo doctors, patients and appointments to explore.'}</span>
            </span>
            {data.sampleLoaded ? (
              <button type="button" className="btn sm danger" disabled={!!busy} onClick={() => sample(false)}>
                {busy === 'clear' ? 'Clearing…' : 'Clear sample data'}
              </button>
            ) : (
              <button type="button" className="btn sm" disabled={!!busy} onClick={() => sample(true)}>
                {busy === 'load' ? 'Adding…' : 'Load sample data'}
              </button>
            )}
          </div>
        )}
        {msg && (
          <p className="note" role="status">
            {msg}
          </p>
        )}
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn" onClick={onClose}>
            Later
          </button>
          <button type="button" className="btn pri" onClick={dismiss}>
            Got it
          </button>
        </div>
      </div>
    </Dialog>
  );
}

const priceText = (p) => (p.price == null ? 'Price on request' : `Rs ${Number(p.price).toLocaleString('en-US')} / ${p.period}`);
const METHODS = [
  ['Bank transfer', 'bank'],
  ['JazzCash', 'jazzcash'],
  ['Easypaisa', 'easypaisa'],
];

/** Plans, how to pay, and the form to send the transaction id. */
export function UpgradePage() {
  const { user, refresh } = useAuth();
  const { data, error, reload } = useAsync(() => api.get('/trial'), []);
  const [f, setF] = useState({ plan: '', method: 'Bank transfer', reference: '', payerName: '', note: '' });
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data && !f.plan && data.plans?.length) setF((x) => ({ ...x, plan: data.plans[0].name }));
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const admin = user.role === 'clinic_admin';
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    const miss = {};
    if (!f.plan) miss.plan = 'Choose a plan';
    if (f.reference.trim().length < 4) miss.reference = 'Enter the transaction ID';
    setErrors(miss);
    setFormError('');
    if (Object.keys(miss).length) return;
    setBusy(true);
    try {
      await api.post('/trial/payment', f);
      reload();
      refresh();
    } catch (err) {
      setErrors(err.fields || {});
      if (!Object.keys(err.fields || {}).length) setFormError(err.message);
    } finally {
      setBusy(false);
    }
  };
  if (error) return <ErrorBanner error={error} onRetry={reload} />;
  if (!data) return <p className="note">Loading…</p>;
  const tz = data.timezone;
  const ways = METHODS.filter(([, k]) => data.payment?.[k]);
  return (
    <div className="stack" style={{ gap: 20 }}>
      {data.status === 'converted' ? (
        <div className="banner ok" role="status">
          <b>You’re on the {data.plan} plan.</b> Thank you! All trial limits are removed.
        </div>
      ) : (
        <section className="card pad upg-head">
          <div>
            <span className="eyebrow">{data.status === 'expired' ? 'Trial ended' : 'Free trial'}</span>
            <h2 style={{ fontSize: 26, marginTop: 6 }}>{data.status === 'expired' ? 'Upgrade to continue' : 'Keep everything when your trial ends'}</h2>
            <p style={{ margin: '6px 0 0' }}>
              {data.status === 'expired'
                ? `Your trial ended ${fmtDateTime(data.end, tz)}. Your account is read-only, and your data is kept until ${fmtDate(data.purgeAt, tz)}.`
                : `Your trial ends ${fmtDateTime(data.end, tz)} (${leftText(data.msLeft)} left). Upgrade any time: nothing you entered is lost.`}
            </p>
          </div>
          <dl className="upg-usage">
            <div>
              <dt>Patients</dt>
              <dd>
                {data.usage.patients} / {data.limits.patients}
              </dd>
            </div>
            <div>
              <dt>Staff accounts</dt>
              <dd>
                {data.usage.staff} / {data.limits.staff}
              </dd>
            </div>
          </dl>
        </section>
      )}

      <div className="upg-plans">
        {data.plans.map((p) => (
          <label key={p.name} className={`card pad upg-plan ${f.plan === p.name ? 'on' : ''}`}>
            {data.status !== 'converted' && admin && !data.pendingPayment && <input type="radio" name="plan" value={p.name} checked={f.plan === p.name} onChange={set('plan')} />}
            <span className="grow">
              <b>{p.name}</b>
              <span className="upg-price">{priceText(p)}</span>
              <ul>
                {p.features.map((x) => (
                  <li key={x}>
                    <Icon d={ICONS.check} size={14} stroke={2.6} /> {x}
                  </li>
                ))}
              </ul>
            </span>
          </label>
        ))}
      </div>

      {data.status !== 'converted' &&
        (!admin ? (
          <div className="banner">Ask your clinic admin to upgrade the clinic.</div>
        ) : data.pendingPayment ? (
          <div className="banner ok" role="status">
            <b>We received your payment details</b> ({data.pendingPayment.method}, transaction {data.pendingPayment.reference}) on {fmtDateTime(data.pendingPayment.at, tz)}. We’ll switch your {data.pendingPayment.plan} plan on as soon as it’s confirmed, usually within one working day.
          </div>
        ) : (
          <div className="upg-pay">
            <section className="card pad stack">
              <h3>1. Send the payment</h3>
              {ways.length ? (
                ways.map(([label, k]) => (
                  <div key={k}>
                    <b style={{ color: 'var(--ink)' }}>{label}</b>
                    <p style={{ margin: '4px 0 0', whiteSpace: 'pre-line' }}>{data.payment[k]}</p>
                  </div>
                ))
              ) : (
                <p className="note">Payment details will be shared by our team. Contact support for the account to pay into.</p>
              )}
              {data.payment?.note && <p className="note">{data.payment.note}</p>}
            </section>
            <form className="card pad stack" onSubmit={submit} noValidate>
              <h3>2. Tell us you’ve paid</h3>
              {data.rejectedPayment && (
                <div className="banner err">
                  We couldn’t confirm your last payment ({data.rejectedPayment.reference}).{data.rejectedPayment.note ? ` ${data.rejectedPayment.note}` : ''} Please check and send it again.
                </div>
              )}
              <div className="mk-two" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <Field label="Plan" error={errors.plan}>
                  {(p) => (
                    <select {...p} className="in" value={f.plan} onChange={set('plan')}>
                      {data.plans.map((x) => (
                        <option key={x.name}>{x.name}</option>
                      ))}
                    </select>
                  )}
                </Field>
                <Field label="Paid by" error={errors.method}>
                  {(p) => (
                    <select {...p} className="in" value={f.method} onChange={set('method')}>
                      {METHODS.map(([m]) => (
                        <option key={m}>{m}</option>
                      ))}
                    </select>
                  )}
                </Field>
              </div>
              <Field label="Transaction ID" error={errors.reference} hint="From your bank or wallet receipt">
                {(p) => <input {...p} className="in" value={f.reference} onChange={set('reference')} />}
              </Field>
              <Field label="Paid from (name on account)" error={errors.payerName}>
                {(p) => <input {...p} className="in" value={f.payerName} onChange={set('payerName')} />}
              </Field>
              <Field label="Note (optional)" error={errors.note}>
                {(p) => <input {...p} className="in" value={f.note} onChange={set('note')} />}
              </Field>
              {formError && (
                <div className="banner err" role="alert">
                  {formError}
                </div>
              )}
              <button className="btn pri" disabled={busy} aria-busy={busy}>
                {busy ? 'Sending…' : 'Send payment details'}
              </button>
            </form>
          </div>
        ))}
    </div>
  );
}
