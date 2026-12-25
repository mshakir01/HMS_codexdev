import { useEffect, useState } from 'react';
import { useAuth } from '../lib/context.jsx';
import { api, clinicOverride } from '../lib/api.js';
import { Field } from '../components/ui.jsx';
import { PasswordInput } from '../components/PasswordInput.jsx';
import { applyBrand, DEFAULT_BRAND } from '../theme/theme.js';
import { initials } from '../lib/format.js';

/**
 * Sign-in for clinic staff and the platform owner. On a clinic's address it shows that
 * clinic's name, logo and colours; on the platform address it shows the platform.
 */
export function Login() {
  const { login, notice, refresh } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(() => {
    try {
      return localStorage.getItem('hms-remember') === '1';
    } catch {
      return false;
    }
  });
  const [forgot, setForgot] = useState(false);
  const [error, setError] = useState(notice || '');
  useEffect(() => setError(notice || ''), [notice]);
  const [busy, setBusy] = useState(false);
  const [site, setSite] = useState(undefined);
  const [trial, setTrial] = useState(null); // trial sign-up config, shown on the platform's sign-in only

  // Arriving from the trial sign-up: a one-time link signs the new owner in.
  useEffect(() => {
    const token = new URLSearchParams(location.search).get('handoff');
    if (!token) return;
    const u = new URL(location.href);
    u.searchParams.delete('handoff');
    history.replaceState(null, '', u);
    setBusy(true);
    api.post('/auth/handoff', { token }).then(
      () => refresh(),
      (e) => {
        setError(e.message);
        setBusy(false);
      },
    );
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    api.get('/public/site').then(
      (s) => {
        setSite(s);
        applyBrand(s.brand, { title: `Sign in · ${s.clinic.name}` });
      },
      () => {
        setSite(null);
        applyBrand(DEFAULT_BRAND, { title: 'Sign in · HMS' });
        api.get('/signup/config').then((c) => c.enabled && setTrial(c), () => {});
      },
    );
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    if (!email || !password) return setError('Enter your email and password');
    setBusy(true);
    setError('');
    try {
      try {
        localStorage.setItem('hms-remember', remember ? '1' : '0');
      } catch {
        /* private mode */
      }
      await login(email, password, remember);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  const leaveClinic = () => {
    try {
      sessionStorage.removeItem('hms-clinic');
    } catch {
      /* ignore */
    }
    const u = new URL(location.href);
    u.searchParams.delete('clinic');
    location.replace(u);
  };

  const name = site?.clinic.name ?? 'HMS';
  return (
    <div className="login">
      <div className="art">
        {site?.brand.logoUrl ? <img className="mark logo" src={api.url(site.brand.logoUrl)} alt="" style={{ width: 56, height: 56 }} /> : <span className="mark" aria-hidden="true">{initials(name).slice(0, 1)}</span>}
        <h2>
          {site ? name : 'Clinic care,'}
          <br />
          <span>{site ? 'Staff dashboard' : 'calmly run.'}</span>
        </h2>
        <span className="code" style={{ background: 'transparent', color: 'var(--railMuted)', padding: 0 }}>
          {site ? site.clinic.slug.toUpperCase() : 'HMS · PLATFORM'}
        </span>
      </div>
      <form onSubmit={submit} noValidate>
        <span className="eb" style={{ font: "500 12px 'JetBrains Mono',monospace", letterSpacing: '.12em', color: 'var(--navy)' }}>
          {site ? 'CLINIC SIGN IN' : 'CLINIC SIGN IN'}
        </span>
        <h1 style={{ fontSize: 32 }}>Sign in</h1>
        <p style={{ margin: 0 }}>{site ? `For ${name} staff only. Patient details are confidential.` : 'For clinic admins and staff. Use your clinic’s own address if you have one.'}</p>
        <Field label="Email">{(p) => <input {...p} className="in" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field label="Password">{(p) => <PasswordInput {...p} value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <label className="check">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            Remember me for 14 days
          </label>
          <button type="button" className="linkish" aria-expanded={forgot} onClick={() => setForgot((f) => !f)}>
            Forgot password?
          </button>
        </div>
        {forgot && (
          <div className="banner" role="status">
            Ask your clinic admin to reset your password from <b>Staff management</b>. If you are the clinic’s main admin, contact the platform owner (support).
          </div>
        )}
        {error && (
          <div className="banner err" role="alert">
            {error}
          </div>
        )}
        <button className="btn pri" style={{ height: 48 }} disabled={busy} aria-busy={busy}>
          {busy ? (
            <>
              <span className="spin" aria-hidden="true" />
              Signing in…
            </>
          ) : (
            'Sign in'
          )}
        </button>
        {remember && <p className="note">Only tick “Remember me” on your own device.</p>}
        {trial && (
          <div className="trialcta">
            <span>New clinic or hospital?</span>
            <a href="/start-trial" className="btn sm">
              Start Free {trial.days}-Day Trial
            </a>
          </div>
        )}
        {site && clinicOverride() && (
          <p className="note">
            Not {name}?{' '}
            <button type="button" className="linkish" onClick={leaveClinic}>
              Choose another clinic
            </button>
          </p>
        )}
      </form>
    </div>
  );
}
