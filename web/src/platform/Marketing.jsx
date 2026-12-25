import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../lib/api.js';
import { Link, useRouter } from '../lib/router.jsx';
import { Field, Icon, ICONS } from '../components/ui.jsx';
import { PasswordInput, StrengthMeter } from '../components/PasswordInput.jsx';
import { applyBrand, DEFAULT_BRAND } from '../theme/theme.js';
import './marketing.css';

/**
 * The platform's own website (the address with no clinic): landing page, pricing and the
 * free-trial sign-up. Trial length, limits and plans come from the Super Admin's settings.
 */
export function PlatformSite() {
  const { path } = useRouter();
  const [cfg, setCfg] = useState(null);
  useEffect(() => {
    api.get('/signup/config').then(setCfg, () => setCfg({ enabled: false, days: 3, limits: { staff: 3, patients: 50 }, plans: [], verifyBy: [] }));
  }, []);
  useEffect(() => {
    const titles = { '/pricing': 'Pricing · HMS', '/start-trial': 'Start your free trial · HMS' };
    applyBrand(DEFAULT_BRAND, { title: titles[path] ?? 'HMS · Hospital Management System' });
    window.scrollTo(0, 0);
  }, [path]);
  if (!cfg) return <div className="app-loading">Loading…</div>;
  const page = path === '/pricing' ? <Pricing cfg={cfg} /> : path === '/start-trial' ? <StartTrial cfg={cfg} /> : <Landing cfg={cfg} />;
  return (
    <div className="mk">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <MkHeader cfg={cfg} />
      <main id="main">{page}</main>
      <MkFooter />
    </div>
  );
}

const trialLabel = (cfg) => `Start Free ${cfg.days}-Day Trial`;

function TrialButton({ cfg, big = false }) {
  if (!cfg.enabled) return null;
  return (
    <Link to="/start-trial" className={`btn pri ${big ? 'mk-big' : ''}`}>
      {trialLabel(cfg)}
    </Link>
  );
}

function MkHeader({ cfg }) {
  const { path } = useRouter();
  return (
    <header className="mk-head">
      <div className="mk-wrap mk-headin">
        <Link to="/" className="mk-brand" aria-label="HMS home">
          <span className="mark" aria-hidden="true">
            H
          </span>
          <b>HMS</b>
        </Link>
        <nav className="mk-nav" aria-label="Main">
          <Link to="/" aria-current={path === '/' ? 'page' : undefined}>
            Features
          </Link>
          <Link to="/pricing" aria-current={path === '/pricing' ? 'page' : undefined}>
            Pricing
          </Link>
          <Link to="/login">Sign in</Link>
        </nav>
        {path !== '/start-trial' && <TrialButton cfg={cfg} />}
      </div>
    </header>
  );
}

function MkFooter() {
  return (
    <footer className="mk-foot">
      <div className="mk-wrap mk-footin">
        <span>© {new Date().getFullYear()} HMS · Hospital Management System by CodexDev</span>
        <span className="mk-footlinks">
          <Link to="/pricing">Pricing</Link>
          <Link to="/login">Clinic sign in</Link>
          <a href="/super-admin/login">Platform owner</a>
        </span>
      </div>
    </footer>
  );
}

const FEATURES = [
  ['appointments', 'Appointments & OPD', 'Online booking, walk-ins, tokens and a waiting-room screen.'],
  ['patients', 'Patients & records', 'Registration, history, documents and allergies in one place.'],
  ['stetho', 'Consultation & e-prescription', 'Vitals, diagnosis with ICD-10 and printed prescriptions.'],
  ['billing', 'Billing', 'Invoices, payments, deposits and daily cash closing.'],
  ['lab', 'Laboratory', 'Orders, results and reports patients can verify.'],
  ['pharmacy', 'Pharmacy', 'Point of sale, stock with expiry, purchases and suppliers.'],
  ['reports', 'Reports', 'Daily and monthly numbers by doctor and department.'],
  ['account', 'Staff & roles', 'Each person sees only what their role allows.'],
];

function Landing({ cfg }) {
  return (
    <>
      <section className="mk-hero">
        <div className="mk-wrap mk-herogrid">
          <div className="mk-herotext">
            <span className="mk-eb">For clinics, hospitals, labs and pharmacies</span>
            <h1>Run your whole clinic from one calm dashboard</h1>
            <p className="mk-lead">Appointments, patients, prescriptions, billing, lab and pharmacy, with your own clinic website and online booking.</p>
            <div className="mk-cta">
              <TrialButton cfg={cfg} big />
              <Link to="/pricing" className="btn mk-big">
                See pricing
              </Link>
            </div>
            {cfg.enabled && (
              <p className="mk-fine">
                Full access for {cfg.days} days · No payment needed · Set up in 2 minutes
              </p>
            )}
          </div>
          <div className="mk-heroart" aria-hidden="true">
            <div className="mk-mock">
              <div className="mk-mockrail">
                <span className="mark">C</span>
                {[1, 2, 3, 4, 5, 6].map((i) => (
                  <i key={i} className={i === 1 ? 'on' : ''} />
                ))}
              </div>
              <div className="mk-mockmain">
                <b>Today</b>
                <div className="mk-mockkpis">
                  {['12', '5', '27'].map((n, i) => (
                    <span key={i}>
                      <em>{n}</em>
                      <i />
                    </span>
                  ))}
                </div>
                {[0, 1, 2].map((i) => (
                  <div key={i} className="mk-mockrow">
                    <i />
                    <i />
                    <span className={i === 1 ? 'lime' : ''} />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="mk-sec" id="features">
        <div className="mk-wrap">
          <h2>Everything a clinic needs, already connected</h2>
          <p className="mk-sub">One system instead of registers, spreadsheets and separate apps.</p>
          <div className="mk-grid">
            {FEATURES.map(([icon, t, d]) => (
              <div key={t} className="mk-feat">
                <span className="mk-ic">
                  <Icon d={ICONS[icon] ?? ICONS.check} />
                </span>
                <h3>{t}</h3>
                <p>{d}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {cfg.enabled && (
        <section className="mk-sec mk-alt">
          <div className="mk-wrap">
            <h2>Try it free for {cfg.days} days</h2>
            <ol className="mk-steps">
              <li>
                <b>Sign up</b>
                <span>Your clinic name, your details and a password. We send a code to confirm your email or WhatsApp.</span>
              </li>
              <li>
                <b>Explore with sample data</b>
                <span>Demo doctors, patients and appointments are ready, or start empty. Clear the samples with one click.</span>
              </li>
              <li>
                <b>Upgrade when you’re ready</b>
                <span>Choose a plan and pay by bank transfer, JazzCash or Easypaisa. Everything you entered stays.</span>
              </li>
            </ol>
            <TrialButton cfg={cfg} big />
          </div>
        </section>
      )}
    </>
  );
}

export const priceText = (p) => (p.price == null ? 'Contact us' : `Rs ${Number(p.price).toLocaleString('en-US')}`);

function Pricing({ cfg }) {
  return (
    <section className="mk-sec">
      <div className="mk-wrap">
        <span className="mk-eb">Pricing</span>
        <h1 className="mk-h1">Simple plans for every size of practice</h1>
        <p className="mk-sub">{cfg.enabled ? `Start with a free ${cfg.days}-day trial with every module. Choose a plan when you’re ready.` : 'Every plan includes every module and your own clinic website.'}</p>
        <div className="mk-plans">
          {cfg.plans.map((p, i) => (
            <div key={p.id || p.name} className={`mk-plan ${i === 0 ? 'hi' : ''}`}>
              <h3>{p.name}</h3>
              <p className="mk-price">
                <b>{priceText(p)}</b>
                {p.price != null && <span> / {p.period}</span>}
              </p>
              <ul>
                {p.features.map((f) => (
                  <li key={f}>
                    <Icon d={ICONS.check} size={16} stroke={2.4} />
                    {f}
                  </li>
                ))}
              </ul>
              {cfg.enabled ? (
                <Link to="/start-trial" className={`btn ${i === 0 ? 'pri' : ''}`}>
                  {trialLabel(cfg)}
                </Link>
              ) : null}
            </div>
          ))}
        </div>
        {cfg.enabled && (
          <div className="mk-faq">
            <h2>About the free trial</h2>
            <dl>
              <dt>What’s included?</dt>
              <dd>
                Every module for {cfg.days} days, for up to {cfg.limits.staff} staff accounts besides you and {cfg.limits.patients} patient records. Printouts show a “TRIAL” mark, and data export and bulk WhatsApp/SMS open after you upgrade.
              </dd>
              <dt>What happens when it ends?</dt>
              <dd>Your account becomes read-only: you can sign in and see everything, but not add or change anything. We keep your data for {cfg.retentionDays} days, so upgrade within that time to carry on where you left off.</dd>
              <dt>How do I pay?</dt>
              <dd>By bank transfer, JazzCash or Easypaisa. Enter the transaction ID in your dashboard and we switch your plan on, usually within one working day.</dd>
            </dl>
          </div>
        )}
      </div>
    </section>
  );
}

/* ---------- trial sign-up ---------- */
const TYPES = ['Clinic', 'Hospital', 'Lab', 'Pharmacy'];

/** Cloudflare Turnstile widget; calls onToken with the token (or '' when it expires). */
function Turnstile({ siteKey, onToken, resetKey }) {
  const box = useRef(null);
  useEffect(() => {
    let id = null;
    let cancelled = false;
    const render = () => {
      if (cancelled || !box.current || !window.turnstile) return;
      box.current.innerHTML = '';
      id = window.turnstile.render(box.current, { sitekey: siteKey, callback: onToken, 'expired-callback': () => onToken(''), 'error-callback': () => onToken('') });
    };
    if (window.turnstile) render();
    else {
      let s = document.querySelector('script[data-turnstile]');
      if (!s) {
        s = Object.assign(document.createElement('script'), { src: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', async: true });
        s.dataset.turnstile = '1';
        document.head.append(s);
      }
      s.addEventListener('load', render);
    }
    return () => {
      cancelled = true;
      if (id != null) window.turnstile?.remove?.(id);
    };
  }, [siteKey, resetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div ref={box} className="mk-captcha" />;
}

function StartTrial({ cfg }) {
  const [f, setF] = useState({ clinicName: '', ownerName: '', email: '', phone: '', city: '', clinicType: 'Clinic', password: '', sampleData: true, website: '' });
  const [captcha, setCaptcha] = useState('');
  const [captchaKey, setCaptchaKey] = useState(0);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(null); // { id, sentTo, minutes, devCode }
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  if (!cfg.enabled)
    return (
      <section className="mk-sec">
        <div className="mk-wrap mk-narrow">
          <h1 className="mk-h1">Free trials are paused</h1>
          <p className="mk-sub">We aren’t taking new trial sign-ups right now. Please contact us and we’ll set up your clinic.</p>
          <Link to="/pricing" className="btn">
            See pricing
          </Link>
        </div>
      </section>
    );
  if (step) return <VerifyCode cfg={cfg} step={step} sampleData={f.sampleData} onBack={() => setStep(null)} />;

  const submit = async (e) => {
    e.preventDefault();
    const miss = {};
    if (f.clinicName.trim().length < 2) miss.clinicName = 'Enter the clinic or hospital name';
    if (f.ownerName.trim().length < 2) miss.ownerName = 'Enter the owner’s name';
    if (!/^\S+@\S+\.\S+$/.test(f.email.trim())) miss.email = 'Check the email';
    if (f.phone.replace(/\D/g, '').length < 10) miss.phone = 'Enter a mobile number with WhatsApp';
    if (f.city.trim().length < 2) miss.city = 'Enter the city';
    if (f.password.length < 8 || !/[A-Za-z]/.test(f.password) || !/\d/.test(f.password)) miss.password = 'Use at least 8 characters, with letters and numbers';
    if (cfg.captchaSiteKey && !captcha) miss.captcha = 'Please complete the security check';
    setErrors(miss);
    setError('');
    if (Object.keys(miss).length) return;
    setBusy(true);
    try {
      const out = await api.post('/signup/start', { ...f, captcha });
      setStep(out);
    } catch (err) {
      const fields = err instanceof ApiError ? err.fields || {} : {};
      setErrors(fields);
      setError(Object.keys(fields).length ? '' : err.message);
      setCaptcha('');
      setCaptchaKey((k) => k + 1);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mk-sec">
      <div className="mk-wrap mk-signup">
        <div className="mk-signside">
          <span className="mk-eb">Free {cfg.days}-day trial</span>
          <h1 className="mk-h1">Set up your clinic in 2 minutes</h1>
          <ul className="mk-ticks">
            <li>Every module: OPD, appointments, patients, billing, lab, pharmacy, reports and staff</li>
            <li>
              Up to {cfg.limits.staff} staff accounts besides you and {cfg.limits.patients} patient records
            </li>
            <li>No payment details needed</li>
            <li>Upgrade any time and keep everything you entered</li>
          </ul>
          <p className="mk-fine">Printouts during the trial carry a “TRIAL” mark. Data export and bulk messages open after you upgrade.</p>
        </div>
        <form className="mk-form card" onSubmit={submit} noValidate>
          <Field label="Clinic or hospital name" error={errors.clinicName}>
            {(p) => <input {...p} className="in" autoComplete="organization" value={f.clinicName} onChange={set('clinicName')} />}
          </Field>
          <div className="mk-two">
            <Field label="Type" error={errors.clinicType}>
              {(p) => (
                <select {...p} className="in" value={f.clinicType} onChange={set('clinicType')}>
                  {TYPES.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="City" error={errors.city}>
              {(p) => <input {...p} className="in" autoComplete="address-level2" value={f.city} onChange={set('city')} />}
            </Field>
          </div>
          <Field label="Owner’s name" error={errors.ownerName}>
            {(p) => <input {...p} className="in" autoComplete="name" value={f.ownerName} onChange={set('ownerName')} />}
          </Field>
          <div className="mk-two">
            <Field label="Email" error={errors.email}>
              {(p) => <input {...p} className="in" type="email" autoComplete="email" value={f.email} onChange={set('email')} />}
            </Field>
            <Field label="Phone (WhatsApp)" error={errors.phone} hint="e.g. 0300 1234567">
              {(p) => <input {...p} className="in" type="tel" inputMode="tel" autoComplete="tel" value={f.phone} onChange={set('phone')} />}
            </Field>
          </div>
          <Field label="Password" error={errors.password} hint="You’ll sign in with your email and this password">
            {(p) => (
              <>
                <PasswordInput {...p} autoComplete="new-password" value={f.password} onChange={set('password')} />
                <StrengthMeter value={f.password} />
              </>
            )}
          </Field>
          <label className="check">
            <input type="checkbox" checked={f.sampleData} onChange={set('sampleData')} />
            Add sample doctors, patients and appointments to explore (you can clear them later)
          </label>
          <input className="mk-hp" tabIndex={-1} autoComplete="off" aria-hidden="true" name="website" value={f.website} onChange={set('website')} />
          {cfg.captchaSiteKey && (
            <div>
              <Turnstile siteKey={cfg.captchaSiteKey} onToken={setCaptcha} resetKey={captchaKey} />
              {errors.captcha && <span className="err">{errors.captcha}</span>}
            </div>
          )}
          {error && (
            <div className="banner err" role="alert">
              {error}
            </div>
          )}
          <button className="btn pri mk-big" disabled={busy} aria-busy={busy}>
            {busy ? (
              <>
                <span className="spin" aria-hidden="true" />
                Sending your code…
              </>
            ) : (
              trialLabel(cfg)
            )}
          </button>
          <p className="note">
            Already have an account? <Link to="/login">Sign in</Link>
          </p>
        </form>
      </div>
    </section>
  );
}

function VerifyCode({ cfg, step, sampleData, onBack }) {
  const [code, setCode] = useState(step.devCode ?? '');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(60);
  useEffect(() => {
    const t = setInterval(() => setWait((w) => Math.max(0, w - 1)), 1000);
    return () => clearInterval(t);
  }, []);
  const where = step.sentTo?.length ? step.sentTo.map((s) => (s.channel === 'email' ? `your email ${s.to}` : `WhatsApp ${s.to}`)).join(' and ') : null;

  const verify = async (e) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code.trim())) return setError('Enter the 6-digit code');
    setBusy(true);
    setError('');
    try {
      const out = await api.post('/signup/verify', { id: step.id, code: code.trim(), sampleData });
      setInfo('Your clinic is ready. Opening your dashboard…');
      location.href = out.redirect;
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  const resend = async () => {
    setError('');
    setInfo('');
    try {
      const out = await api.post('/signup/resend', { id: step.id });
      setWait(60);
      if (out.devCode) setCode(out.devCode);
      setInfo('We sent a new code.');
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <section className="mk-sec">
      <div className="mk-wrap mk-narrow">
        <form className="mk-form card" onSubmit={verify} noValidate>
          <span className="mk-eb">Step 2 of 2</span>
          <h1 className="mk-h1" style={{ fontSize: 30 }}>
            Enter your code
          </h1>
          <p style={{ margin: 0 }}>{where ? `We sent a 6-digit code to ${where}. It expires in ${step.minutes} minutes.` : 'Enter the 6-digit code.'}</p>
          {step.devCode && <div className="banner">Development mode: email and WhatsApp aren’t set up, so the code is filled in for you.</div>}
          <Field label="Code">{(p) => <input {...p} className="in mk-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />}</Field>
          {error && (
            <div className="banner err" role="alert">
              {error}
            </div>
          )}
          {info && (
            <div className="banner ok" role="status">
              {info}
            </div>
          )}
          <button className="btn pri mk-big" disabled={busy} aria-busy={busy}>
            {busy ? (
              <>
                <span className="spin" aria-hidden="true" />
                Creating your clinic…
              </>
            ) : (
              `Verify and start my ${cfg.days}-day trial`
            )}
          </button>
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <button type="button" className="linkish" onClick={onBack}>
              Change my details
            </button>
            <button type="button" className="linkish" onClick={resend} disabled={wait > 0}>
              {wait > 0 ? `Send a new code in ${wait}s` : 'Send a new code'}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
