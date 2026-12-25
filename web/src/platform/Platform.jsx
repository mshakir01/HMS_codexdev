import { useEffect, useState } from 'react';
import { api, qs } from '../lib/api.js';
import { useAuth } from '../lib/context.jsx';
import { useAsync, useDebounced } from '../lib/hooks.js';
import { Link, useRouter } from '../lib/router.jsx';
import { fmtDay, relTime, initials } from '../lib/format.js';
import { Icon, ICONS, Field, Kpi, SearchBox, Empty, ErrorBanner, Dialog, Pager } from '../components/ui.jsx';
import { PasswordInput } from '../components/PasswordInput.jsx';
import { makeTempPassword } from '../lib/password.js';

/*
 * Super Admin panel (/super-admin). A separate app from the clinic dashboard: its own sign-in,
 * session, layout, menu and the platform's own branding. It never shows clinic patient data.
 */
const SA = '/super-admin';
const StatusTag = ({ status }) => <span className={`pill ${status === 'active' ? 's-done' : 's-cancel'}`}>{status === 'active' ? 'Active' : 'Suspended'}</span>;
const slugify = (s) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

/* ---------------- sign-in ---------------- */
export function SuperAdminLogin() {
  const { login, notice } = useAuth();
  const { navigate } = useRouter();
  const [v, setV] = useState({ email: '', password: '', remember: false });
  const [forgot, setForgot] = useState(false);
  const [error, setError] = useState(notice || '');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    document.title = 'Super Admin sign in · HMS';
  }, []);
  const submit = async (e) => {
    e.preventDefault();
    if (!v.email || !v.password) return setError('Enter your email and password');
    setBusy(true);
    setError('');
    try {
      if (await login(v.email, v.password, v.remember)) navigate(`${SA}/dashboard`, { replace: true });
    } catch (err) {
      setError(err.message);
    }
    setBusy(false);
  };
  return (
    <div className="sa-login">
      <form className="sa-loginbox" onSubmit={submit} noValidate>
        <div className="sa-brandrow">
          <span className="mark" aria-hidden="true">
            H
          </span>
          <span>
            <b>HMS Platform</b>
            <small>Super Admin</small>
          </span>
        </div>
        <h1>Platform sign in</h1>
        <p>For the platform owner only. Clinic staff sign in on their clinic’s own login page.</p>
        <Field label="Email">{(p) => <input {...p} className="in" type="email" autoComplete="username" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} />}</Field>
        <Field label="Password">{(p) => <PasswordInput {...p} value={v.password} onChange={(e) => setV({ ...v, password: e.target.value })} />}</Field>
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <label className="check">
            <input type="checkbox" checked={v.remember} onChange={(e) => setV({ ...v, remember: e.target.checked })} />
            Remember me for 14 days
          </label>
          <button type="button" className="linkish" aria-expanded={forgot} onClick={() => setForgot((f) => !f)}>
            Forgot password?
          </button>
        </div>
        {forgot && (
          <div className="banner" role="status">
            The platform owner’s password is reset on the server: set a new <span className="code">SUPER_ADMIN_PASSWORD</span> in the hosting settings and run the seed with <span className="code">--reset-owner</span>, or ask your developer.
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
        <p className="note">Sign-in attempts are limited and logged.</p>
      </form>
    </div>
  );
}

/* ---------------- layout ---------------- */
export function PlatformLayout({ title, sub, actions, children }) {
  const { user, logout } = useAuth();
  const { fullPath, navigate } = useRouter();
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    document.title = `${title} · HMS Super Admin`;
    setMenu(false);
  }, [title]);
  const nav = [
    [`${SA}/dashboard`, 'Dashboard', 'today'],
    [`${SA}/clinics`, 'Clinics', 'clinics'],
    [`${SA}/clinics/new`, 'Create clinic', 'plus'],
    [`${SA}/trials`, 'Trials', 'clock'],
    [`${SA}/activity`, 'Platform log', 'activity'],
    [`${SA}/account`, 'My account', 'account'],
  ];
  const current = (to) => fullPath === to || (to === `${SA}/clinics` && /^\/super-admin\/clinics\/[a-f\d]{24}$/i.test(fullPath));
  const signOut = async () => {
    await logout();
    navigate(`${SA}/login`, { replace: true });
  };
  return (
    <div className="app sa">
      <nav className={`rail ${menu ? 'open' : ''}`} id="sarail" aria-label="Super Admin">
        <div className="brand">
          <span className="mark" aria-hidden="true">
            H
          </span>
          <span>
            <b>HMS Platform</b>
            <small>Super Admin</small>
          </span>
        </div>
        {nav.map(([to, label, icon]) => (
          <Link key={to} to={to} className="nav" aria-current={current(to) ? 'page' : undefined}>
            <Icon d={ICONS[icon]} />
            <span>{label}</span>
          </Link>
        ))}
        <div className="railfoot">
          <span className="av">{initials(user?.name)}</span>
          <span className="grow">
            <span style={{ color: 'var(--railStrong)', display: 'block' }}>{user?.name}</span>
            <span style={{ color: 'var(--railMuted)' }}>Platform owner</span>
          </span>
          <button className="btn sm ghost" style={{ color: 'var(--railInk)' }} onClick={signOut} aria-label="Sign out" title="Sign out">
            <Icon d={ICONS.logout} />
          </button>
        </div>
      </nav>
      <div>
        <div className="sa-strip">SUPER ADMIN · PLATFORM CONTROL</div>
        <header className="top">
          <button className="btn burger sm" aria-label="Open menu" aria-controls="sarail" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
            <Icon d={ICONS.menu} stroke={2} />
          </button>
          <div className="grow">
            <h1>{title}</h1>
            {sub && <p>{sub}</p>}
          </div>
          {actions}
        </header>
        {user?.mustChangePassword && (
          <div className="banner" style={{ margin: '16px max(3vw,16px) 0' }}>
            You are using a temporary password. <Link to={`${SA}/account`}>Change it now</Link>.
          </div>
        )}
        <main>{children}</main>
      </div>
    </div>
  );
}

/* ---------------- dashboard ---------------- */
export function SaDashboard() {
  const o = useAsync(() => api.get('/super-admin/overview'), []);
  const clinics = useAsync(() => api.get('/super-admin/clinics'), []);
  const log = useAsync(() => api.get('/super-admin/activity?limit=8'), []);
  const suspended = clinics.data?.filter((c) => c.status === 'suspended') ?? [];
  return (
    <PlatformLayout
      title="Platform dashboard"
      sub="All clinics at a glance."
      actions={
        <Link to={`${SA}/clinics/new`} className="btn pri">
          <Icon d={ICONS.plus} size={16} stroke={2.4} /> <span>Create clinic</span>
        </Link>
      }
    >
      <div className="stack">
        <ErrorBanner error={o.error} onRetry={o.reload} />
        {o.data ? (
          <div className="kpis">
            <Kpi as={Link} to={`${SA}/clinics`} label="Clinics" value={o.data.clinics} sub={`${o.data.active} active · ${o.data.suspended} suspended`} />
            <Kpi label="Patients" value={o.data.patients.toLocaleString()} sub="across all clinics" />
            <Kpi label="Appointments" value={o.data.appointments.toLocaleString()} sub="across all clinics" />
            <Kpi label="Clinic addresses" value={<span style={{ fontSize: 18 }}>*.{o.data.platformDomain}</span>} sub="one subdomain per clinic" />
          </div>
        ) : (
          <div className="skeleton" />
        )}
        <div className="grid2">
          <section className="card">
            <div className="h">
              <h2>Newest clinics</h2>
              <Link className="btn sm" to={`${SA}/clinics`}>
                All clinics
              </Link>
            </div>
            <div className="list">
              {(clinics.data ?? []).slice(0, 6).map((c) => (
                <Link key={c.id} to={`${SA}/clinics/${c.id}`} className="li" style={{ textDecoration: 'none', color: 'inherit', minHeight: 0 }}>
                  <div className="grow">
                    <b style={{ color: 'var(--ink)' }}>{c.name}</b>
                    <div className="meta">
                      {c.address} · {c.stats.patients} patients · since {fmtDay(c.createdAt.slice(0, 10))}
                    </div>
                  </div>
                  <StatusTag status={c.status} />
                </Link>
              ))}
              {clinics.data && !clinics.data.length && <Empty title="No clinics yet">Create the first clinic to get started.</Empty>}
            </div>
          </section>
          <div className="stack">
            {suspended.length > 0 && (
              <section className="card">
                <div className="h">
                  <h2>Suspended</h2>
                </div>
                <div className="list">
                  {suspended.map((c) => (
                    <Link key={c.id} to={`${SA}/clinics/${c.id}`} className="li" style={{ textDecoration: 'none', color: 'inherit', minHeight: 0 }}>
                      <div className="grow">
                        <b style={{ color: 'var(--ink)' }}>{c.name}</b>
                        <div className="meta">{c.suspendReason || 'No reason given'}</div>
                      </div>
                    </Link>
                  ))}
                </div>
              </section>
            )}
            <section className="card">
              <div className="h">
                <h2>Platform log</h2>
                <Link className="btn sm" to={`${SA}/activity`}>
                  Open
                </Link>
              </div>
              <div className="list">
                {(log.data?.items ?? []).map((a) => (
                  <div key={a.id} className="li" style={{ minHeight: 0 }}>
                    <div className="grow">
                      <b style={{ color: 'var(--ink)', fontWeight: 600 }}>{a.label}</b>
                      <div className="meta">
                        {a.who} · {relTime(a.at)}
                        {a.detail ? ` · ${a.detail}` : ''}
                      </div>
                    </div>
                  </div>
                ))}
                {log.data && !log.data.items.length && <Empty title="Nothing yet" />}
              </div>
            </section>
          </div>
        </div>
      </div>
    </PlatformLayout>
  );
}

/* ---------------- clinics list ---------------- */
export function Clinics() {
  const { navigate } = useRouter();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const q = useDebounced(search);
  const { data, error, reload } = useAsync(() => api.get(`/super-admin/clinics${qs({ q, status })}`), [q, status]);
  return (
    <PlatformLayout
      title="Clinics"
      sub="Every clinic on the platform, newest first."
      actions={
        <Link to={`${SA}/clinics/new`} className="btn pri">
          <Icon d={ICONS.plus} size={16} stroke={2.4} /> <span>Create clinic</span>
        </Link>
      }
    >
      <div className="stack">
        <div className="row">
          <SearchBox value={search} onChange={setSearch} placeholder="Clinic name, address or domain" />
          <Field label="Status">
            {(p) => (
              <select {...p} className="in" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="all">All</option>
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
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
                  <th>Status</th>
                  <th>Created</th>
                  <th className="num">Patients</th>
                  <th className="num">Appointments</th>
                  <th>Last sign-in</th>
                </tr>
              </thead>
              <tbody>
                {data?.map((c) => (
                  <tr key={c.id} className="click" tabIndex={0} onClick={() => navigate(`${SA}/clinics/${c.id}`)} onKeyDown={(e) => e.key === 'Enter' && navigate(`${SA}/clinics/${c.id}`)}>
                    <td data-l="Clinic">
                      <b>{c.name}</b>
                      <div className="meta">
                        <span className="code">{c.address}</span>
                        {c.customDomain && <> · {c.customDomain}</>}
                      </div>
                    </td>
                    <td data-l="Status">
                      <StatusTag status={c.status} />
                    </td>
                    <td data-l="Created" className="nw">
                      {fmtDay(c.createdAt.slice(0, 10))}
                    </td>
                    <td data-l="Patients" className="num">
                      {c.stats.patients.toLocaleString()}
                    </td>
                    <td data-l="Appointments" className="num">
                      {c.stats.appointments.toLocaleString()}
                    </td>
                    <td data-l="Last sign-in" className="nw">
                      {c.stats.lastSignInAt ? relTime(c.stats.lastSignInAt) : 'Never'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data && !data.length && <Empty title={q || status !== 'all' ? 'No clinics match' : 'No clinics yet'}>{q || status !== 'all' ? 'Try another name or status.' : 'Create the first clinic to get started.'}</Empty>}
            {!data && !error && <div className="skeleton" style={{ margin: 16 }} />}
          </div>
        </section>
      </div>
    </PlatformLayout>
  );
}

/* ---------------- create clinic ---------------- */
const EMPTY = { name: '', slug: '', customDomain: '', ownerName: '', adminName: '', adminEmail: '' };
export function CreateClinic() {
  const overview = useAsync(() => api.get('/super-admin/overview'), []);
  const domain = overview.data?.platformDomain ?? 'yourdomain.com';
  const [v, setV] = useState(EMPTY);
  const [slugTouched, setSlugTouched] = useState(false);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const set = (k) => (e) => {
    const val = e.target.value;
    setV((x) => ({ ...x, [k]: val, ...(k === 'name' && !slugTouched ? { slug: slugify(val) } : {}) }));
  };
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      // The temporary password is made here and shown once; the server only keeps its hash.
      const adminPassword = makeTempPassword();
      const r = await api.post('/super-admin/clinics', { ...v, adminPassword });
      setDone({ ...r, temporaryPassword: adminPassword });
    } catch (err) {
      setErrors({ ...err.fields, form: err.message });
    }
    setBusy(false);
  };
  if (done)
    return (
      <PlatformLayout title="Clinic created" sub={done.clinic.name}>
        <section className="card pad stack" style={{ maxWidth: 640 }}>
          <div className="banner" role="status">
            <b>{done.clinic.name}</b> is live at <span className="code">{done.clinic.address}</span>.
          </div>
          <dl className="kv">
            <dt>Primary Clinic Admin</dt>
            <dd>
              {done.admin.name} · {done.admin.email} <span className="lockbadge">Primary Admin 🔒</span>
            </dd>
            <dt>Temporary password</dt>
            <dd className="row" style={{ gap: 8 }}>
              <span className="code" style={{ fontSize: 15 }}>
                {done.temporaryPassword}
              </span>
              <button className="btn sm" onClick={() => navigator.clipboard?.writeText(done.temporaryPassword)}>
                Copy
              </button>
            </dd>
            <dt>Clinic login</dt>
            <dd className="code">{done.clinic.address}/login</dd>
          </dl>
          <p className="note">Share the password in person or by phone. It’s shown only this once; the admin must change it at first sign-in. This account is locked: only you (Super Admin) can change, reset, disable or replace it.</p>
          <div className="row">
            <Link className="btn pri" to={`${SA}/clinics/${done.clinic.id}`}>
              Open clinic
            </Link>
            <button className="btn" onClick={() => (setDone(null), setV(EMPTY), setSlugTouched(false))}>
              Create another
            </button>
          </div>
        </section>
      </PlatformLayout>
    );
  return (
    <PlatformLayout title="Create clinic" sub="Sets up the clinic, its website address and its first Clinic Admin.">
      <form className="card pad stack" style={{ maxWidth: 720 }} onSubmit={submit} noValidate>
        <h2 style={{ fontSize: 18 }}>Clinic</h2>
        <Field label="Clinic name" error={errors.name}>{(p) => <input {...p} className="in" value={v.name} onChange={set('name')} placeholder="City Care Clinic" />}</Field>
        <Field label="Website address" error={errors.slug} hint={v.slug ? `${v.slug}.${domain}` : 'Lowercase letters, numbers and hyphens'}>
          {(p) => (
            <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
              <input {...p} className="in grow" value={v.slug} onChange={(e) => (setSlugTouched(true), set('slug')(e))} placeholder="citycare" />
              <span className="meta nw">.{domain}</span>
            </span>
          )}
        </Field>
        <Field label="Own domain (optional)" error={errors.customDomain} hint="The clinic points this domain at the platform. You can add it later.">
          {(p) => <input {...p} className="in" value={v.customDomain} onChange={set('customDomain')} placeholder="www.citycare.pk" />}
        </Field>
        <Field label="Doctor / owner name (optional)" error={errors.ownerName}>{(p) => <input {...p} className="in" value={v.ownerName} onChange={set('ownerName')} />}</Field>
        <h2 style={{ fontSize: 18, marginTop: 8 }}>First Clinic Admin</h2>
        <div className="row">
          <Field label="Full name" error={errors.adminName} className="grow">{(p) => <input {...p} className="in" value={v.adminName} onChange={set('adminName')} />}</Field>
          <Field label="Email" error={errors.adminEmail} className="grow">{(p) => <input {...p} className="in" type="email" value={v.adminEmail} onChange={set('adminEmail')} />}</Field>
        </div>
        <p className="note">This person becomes the clinic’s Primary Clinic Admin (locked: only you can change it). A temporary password is made and shown once. The admin then brands the clinic, adds doctors and services, and adds staff.</p>
        {errors.form && <div className="banner err">{errors.form}</div>}
        <div className="row">
          <Link className="btn" to={`${SA}/clinics`}>
            Cancel
          </Link>
          <button className="btn pri" disabled={busy}>
            {busy ? 'Creating…' : 'Create clinic'}
          </button>
        </div>
      </form>
    </PlatformLayout>
  );
}

/* ---------------- clinic detail ---------------- */
export function ClinicDetail({ id }) {
  const { navigate } = useRouter();
  const { data, error, reload } = useAsync(() => api.get(`/super-admin/clinics/${id}`), [id]);
  const [edit, setEdit] = useState(null);
  const [errors, setErrors] = useState({});
  const [msg, setMsg] = useState('');
  const [temp, setTemp] = useState(null);
  const [suspendOpen, setSuspendOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [delOpen, setDelOpen] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [delErr, setDelErr] = useState('');
  const [mods, setMods] = useState(null);
  const [na, setNa] = useState({ name: '', email: '' });
  const [naErr, setNaErr] = useState({});
  const [primOpen, setPrimOpen] = useState(false);
  const c = data?.clinic;
  useEffect(() => {
    if (c) setEdit({ name: c.name, slug: c.slug, customDomain: c.customDomain });
    if (data) setMods(Object.fromEntries(data.modules.map((m) => [m.key, m.on])));
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (fn, ok) => {
    try {
      await fn();
      if (ok) setMsg(ok);
      reload();
    } catch (err) {
      setMsg(err.message);
    }
  };
  const save = async (e) => {
    e.preventDefault();
    setErrors({});
    try {
      await api.patch(`/super-admin/clinics/${id}`, edit);
      setMsg('Clinic details saved');
      reload();
    } catch (err) {
      setErrors({ ...err.fields, form: err.message });
    }
  };
  const setStatus = (status) =>
    run(async () => {
      await api.post(`/super-admin/clinics/${id}/status`, { status, reason });
      setSuspendOpen(false);
      setReason('');
    }, status === 'active' ? 'Clinic activated' : 'Clinic suspended. Its accounts are signed out.');
  const reset = (u) =>
    run(async () => {
      if (u.isPrimaryAdmin && !window.confirm(`Reset the password of ${u.name}, the Primary Clinic Admin? Their open sessions end.`)) return;
      const password = makeTempPassword();
      await api.post(`/super-admin/clinics/${id}/users/${u.id}/reset-password`, { password, mustChangePassword: true });
      setTemp({ name: u.name, password });
    });
  const access = (u) =>
    run(async () => {
      try {
        await api.patch(`/super-admin/clinics/${id}/users/${u.id}`, { active: !u.active });
      } catch (err) {
        if (err.code !== 'last_admin' || !window.confirm(`${err.message}\n\nDisable ${u.name} anyway?`)) throw err;
        await api.patch(`/super-admin/clinics/${id}/users/${u.id}`, { active: false, force: true });
      }
    }, u.active ? `${u.name} can no longer sign in` : `${u.name} can sign in again`);
  const addAdmin = async (e) => {
    e.preventDefault();
    try {
      const password = makeTempPassword();
      const r = await api.post(`/super-admin/clinics/${id}/admins`, { ...na, password });
      setTemp({ name: r.user.name, password });
      setNa({ name: '', email: '' });
      setNaErr({});
      reload();
    } catch (err) {
      setNaErr({ ...err.fields, form: err.message });
    }
  };
  const saveModules = () => run(() => api.put(`/super-admin/clinics/${id}/modules`, mods), 'Modules saved. The clinic sees the change on its next page load.');
  const remove = async (e) => {
    e.preventDefault();
    try {
      await api.del(`/super-admin/clinics/${id}`, { confirm });
      navigate(`${SA}/clinics`);
    } catch (err) {
      setDelErr(err.message);
    }
  };
  const modsDirty = data && mods && data.modules.some((m) => m.on !== mods[m.key]);

  return (
    <PlatformLayout title={c?.name ?? 'Clinic'} sub={c ? `${c.address}${c.customDomain ? ` · ${c.customDomain}` : ''}` : ''}>
      <div className="stack">
        <Link to={`${SA}/clinics`} className="linkish" style={{ alignSelf: 'flex-start' }}>
          ← All clinics
        </Link>
        <ErrorBanner error={error} onRetry={reload} />
        {msg && (
          <div className="banner" role="status">
            {msg}{' '}
            <button className="btn sm ghost" onClick={() => setMsg('')}>
              OK
            </button>
          </div>
        )}
        {!c ? (
          <div className="skeleton" style={{ minHeight: 300 }} />
        ) : (
          <>
            <div className="kpis">
              <Kpi label="Status" value={<StatusTag status={c.status} />} sub={c.status === 'suspended' && c.suspendReason ? c.suspendReason : `Since ${fmtDay(c.createdAt.slice(0, 10))}`} />
              <Kpi label="Patients" value={c.stats.patients.toLocaleString()} />
              <Kpi label="Appointments" value={c.stats.appointments.toLocaleString()} />
              <Kpi label="Accounts" value={c.stats.users} sub={c.stats.lastSignInAt ? `Last sign-in ${relTime(c.stats.lastSignInAt)}` : 'No sign-ins yet'} />
            </div>
            <div className="grid2">
              <div className="stack">
                <section className="card">
                  <div className="h">
                    <h2>Clinic Admins</h2>
                    <span className="meta">They manage the clinic and its staff</span>
                  </div>
                  {temp && (
                    <div className="banner" style={{ margin: 16 }} role="status">
                      Temporary password for <b>{temp.name}</b>: <span className="code">{temp.password}</span>. Shown once; they must change it when they sign in.{' '}
                      <button className="btn sm" onClick={() => setTemp(null)}>
                        Done
                      </button>
                    </div>
                  )}
                  <div className="scroll">
                    <table className="stackt">
                      <tbody>
                        {data.users.map((u) => (
                          <tr key={u.id}>
                            <td data-l="Name">
                              <b>{u.name}</b> {u.isPrimaryAdmin && <span className="lockbadge" title="Only you can change, reset, disable or replace this account">Primary Admin 🔒</span>}
                              <div className="meta">{u.email}</div>
                            </td>
                            <td data-l="Last sign-in" className="nw">
                              {!u.active ? <span className="pill s-cancel">No access</span> : u.lastSignInAt ? relTime(u.lastSignInAt) : 'Never'}
                            </td>
                            <td className="nw">
                              <span className="row" style={{ gap: 6 }}>
                                <button className="btn sm" onClick={() => reset(u)}>
                                  Reset password
                                </button>
                                <button className={`btn sm ${u.active ? 'danger' : ''}`} onClick={() => access(u)}>
                                  {u.active ? 'Disable' : 'Enable'}
                                </button>
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="pad row" style={{ borderTop: '1px solid var(--line)', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <span className="meta">The Primary Clinic Admin is locked inside the clinic. Only you can change who it is.</span>
                    <button className="btn sm" onClick={() => setPrimOpen(true)}>
                      Change primary admin
                    </button>
                  </div>
                  <ChangePrimaryDialog open={primOpen} onClose={() => setPrimOpen(false)} clinicId={id} staff={data.staff ?? []} onDone={(m, t) => (setPrimOpen(false), t && setTemp(t), setMsg(m), reload())} />
                  <form className="pad stack" style={{ borderTop: '1px solid var(--line)' }} onSubmit={addAdmin} noValidate>
                    <b style={{ color: 'var(--ink)' }}>Add a Clinic Admin</b>
                    <div className="row">
                      <Field label="Full name" error={naErr.name} className="grow">{(p) => <input {...p} className="in" value={na.name} onChange={(e) => setNa({ ...na, name: e.target.value })} />}</Field>
                      <Field label="Email" error={naErr.email} className="grow">{(p) => <input {...p} className="in" type="email" value={na.email} onChange={(e) => setNa({ ...na, email: e.target.value })} />}</Field>
                    </div>
                    {naErr.form && <div className="banner err">{naErr.form}</div>}
                    <button className="btn navy" style={{ alignSelf: 'flex-start' }}>
                      Add admin
                    </button>
                  </form>
                </section>
                {edit && (
                  <form className="card pad stack" onSubmit={save} noValidate>
                    <h2 style={{ fontSize: 18 }}>Clinic details</h2>
                    <Field label="Clinic name" error={errors.name}>{(p) => <input {...p} className="in" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />}</Field>
                    <Field label="Subdomain" error={errors.slug} hint="Changing it changes the website and clinic login address.">
                      {(p) => <input {...p} className="in" value={edit.slug} onChange={(e) => setEdit({ ...edit, slug: e.target.value })} />}
                    </Field>
                    <Field label="Own domain" error={errors.customDomain}>{(p) => <input {...p} className="in" value={edit.customDomain} onChange={(e) => setEdit({ ...edit, customDomain: e.target.value })} placeholder="www.clinic.pk" />}</Field>
                    {errors.form && <div className="banner err">{errors.form}</div>}
                    <button className="btn navy" style={{ alignSelf: 'flex-start' }}>
                      Save details
                    </button>
                  </form>
                )}
              </div>
              <div className="stack">
                <section className="card">
                  <div className="h">
                    <h2>Modules</h2>
                    <span className="meta">What this clinic can use</span>
                  </div>
                  {mods && (
                    <div className="list">
                      {data.modules.map((m) => (
                        <label key={m.key} className="li" style={{ minHeight: 0, cursor: 'pointer' }}>
                          <input type="checkbox" role="switch" checked={mods[m.key]} onChange={(e) => setMods({ ...mods, [m.key]: e.target.checked })} />
                          <span className="grow">
                            <b style={{ color: 'var(--ink)', fontWeight: 600 }}>{m.label}</b>
                            {m.phase > 1 && <span className="meta"> · screens from Phase {m.phase}</span>}
                          </span>
                          <span className={`pill ${mods[m.key] ? 's-done' : 's-cancel'}`}>{mods[m.key] ? 'On' : 'Off'}</span>
                        </label>
                      ))}
                    </div>
                  )}
                  <div className="pad row" style={{ justifyContent: 'flex-end' }}>
                    <button className="btn pri" disabled={!modsDirty} onClick={saveModules}>
                      {modsDirty ? 'Save modules' : 'Saved'}
                    </button>
                  </div>
                </section>
                <section className="card pad stack">
                  <h2 style={{ fontSize: 18 }}>Access</h2>
                  {c.status === 'active' ? (
                    <>
                      <p style={{ margin: 0 }}>Suspending signs everyone in this clinic out, blocks sign-in (“This clinic is suspended. Please contact support.”) and takes the website offline. Data is kept.</p>
                      <button className="btn danger" style={{ alignSelf: 'flex-start' }} onClick={() => setSuspendOpen(true)}>
                        Suspend clinic
                      </button>
                    </>
                  ) : (
                    <>
                      <p style={{ margin: 0 }}>Suspended{c.suspendReason ? `: ${c.suspendReason}` : ''}. Activating restores sign-in and the website.</p>
                      <button className="btn pri" style={{ alignSelf: 'flex-start' }} onClick={() => setStatus('active')}>
                        Activate clinic
                      </button>
                    </>
                  )}
                </section>
                <section className="card">
                  <div className="h">
                    <h2>Recent clinic activity</h2>
                  </div>
                  {data.recent.length ? (
                    <div className="list">
                      {data.recent.map((a, i) => (
                        <div key={i} className="li" style={{ minHeight: 0 }}>
                          <div className="grow">
                            <b style={{ color: 'var(--ink)', fontWeight: 600 }}>{a.label}</b>
                            <div className="meta">
                              {a.who} · {relTime(a.at)}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <Empty title="Nothing yet" />
                  )}
                </section>
                <section className="card pad stack" style={{ borderColor: 'color-mix(in srgb,var(--bad) 35%,var(--line))' }}>
                  <h2 style={{ fontSize: 18, color: 'var(--bad)' }}>Delete clinic</h2>
                  <p style={{ margin: 0 }}>Permanently removes the clinic, its accounts, patients, appointments, images and settings. This can’t be undone.</p>
                  <button className="btn danger" style={{ alignSelf: 'flex-start' }} onClick={() => setDelOpen(true)}>
                    Delete clinic…
                  </button>
                </section>
              </div>
            </div>
          </>
        )}
      </div>
      <Dialog open={suspendOpen} onClose={() => setSuspendOpen(false)} label="Suspend clinic">
        <form
          className="pad stack"
          onSubmit={(e) => {
            e.preventDefault();
            setStatus('suspended');
          }}
        >
          <h2 style={{ fontSize: 20 }}>Suspend {c?.name}?</h2>
          <Field label="Reason (only you see it)">{(p) => <input {...p} className="in" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Subscription unpaid" />}</Field>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={() => setSuspendOpen(false)}>
              Cancel
            </button>
            <button className="btn danger">Suspend</button>
          </div>
        </form>
      </Dialog>
      <Dialog open={delOpen} onClose={() => (setDelOpen(false), setConfirm(''), setDelErr(''))} label="Delete clinic">
        <form className="pad stack" onSubmit={remove}>
          <h2 style={{ fontSize: 20 }}>Delete {c?.name} permanently?</h2>
          <p style={{ margin: 0 }}>
            Type <span className="code">{c?.slug}</span> to confirm.
          </p>
          <Field label="Clinic address" error={delErr}>{(p) => <input {...p} className="in" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />}</Field>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn" onClick={() => setDelOpen(false)}>
              Cancel
            </button>
            <button className="btn danger" disabled={confirm !== c?.slug}>
              Delete clinic
            </button>
          </div>
        </form>
      </Dialog>
    </PlatformLayout>
  );
}

/* ---------------- platform log ---------------- */
export function SaActivity() {
  const [page, setPage] = useState(1);
  const { data, error, reload } = useAsync(() => api.get(`/super-admin/activity${qs({ page })}`), [page]);
  return (
    <PlatformLayout title="Platform log" sub="Clinic changes, Super Admin sign-ins and blocked attempts.">
      <ErrorBanner error={error} onRetry={reload} />
      <section className="card">
        <div className="scroll">
          <table className="stackt">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>What</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((a) => (
                <tr key={a.id}>
                  <td data-l="When" className="nw">
                    {relTime(a.at)}
                  </td>
                  <td data-l="Who">{a.who}</td>
                  <td data-l="What">
                    <b>{a.label}</b>
                    <div>
                      <span className="code">{a.action}</span>
                    </div>
                  </td>
                  <td data-l="Details">{a.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && !data.items.length && <Empty title="Nothing yet" />}
        </div>
        {data && <Pager page={data.page} pages={data.pages} total={data.total} noun="entries" onPage={setPage} newer="Newer" older="Older" />}
      </section>
    </PlatformLayout>
  );
}

/* ---------------- my account ---------------- */
export function SaAccount() {
  const { user, setUser } = useAuth();
  const [pw, setPw] = useState({ current: '', next: '', repeat: '' });
  const [err, setErr] = useState({});
  const [ok, setOk] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    const errs = {};
    if (!pw.current) errs.current = 'Enter your current password';
    if (pw.next.length < 12) errs.next = 'Use at least 12 characters';
    if (pw.next !== pw.repeat) errs.repeat = 'The new passwords do not match';
    setErr(errs);
    setOk(false);
    if (Object.keys(errs).length) return;
    try {
      await api.post('/super-admin/auth/password', pw);
      setPw({ current: '', next: '', repeat: '' });
      setUser({ ...user, mustChangePassword: false });
      setOk(true);
    } catch (e2) {
      setErr({ ...e2.fields, form: e2.message });
    }
  };
  return (
    <PlatformLayout title="My account" sub={user?.email}>
      <form className="card pad stack" style={{ maxWidth: 520 }} onSubmit={submit} noValidate>
        <h2 style={{ fontSize: 18 }}>Change your password</h2>
        <Field label="Current password" error={err.current}>{(p) => <PasswordInput {...p} value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />}</Field>
        <Field label="New password" error={err.next} hint="At least 12 characters, with letters and numbers.">{(p) => <PasswordInput {...p} strength autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />}</Field>
        <Field label="Repeat new password" error={err.repeat}>{(p) => <PasswordInput {...p} autoComplete="new-password" value={pw.repeat} onChange={(e) => setPw({ ...pw, repeat: e.target.value })} />}</Field>
        {err.form && <div className="banner err">{err.form}</div>}
        {ok && (
          <div className="banner" role="status">
            Password changed.
          </div>
        )}
        <button className="btn pri" style={{ alignSelf: 'flex-start' }}>
          Change password
        </button>
      </form>
    </PlatformLayout>
  );
}

/** Super Admin: make someone else the clinic's Primary Clinic Admin (an existing account, or a new person). */
function ChangePrimaryDialog({ open, onClose, clinicId, staff, onDone }) {
  const current = staff.find((x) => x.isPrimaryAdmin);
  const [mode, setMode] = useState('existing');
  const [userId, setUserId] = useState('');
  const [nu, setNu] = useState({ name: '', email: '' });
  const [oldRole, setOldRole] = useState('clinic_admin');
  const [disableOld, setDisableOld] = useState(false);
  const [err, setErr] = useState({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) (setUserId(''), setNu({ name: '', email: '' }), setErr({}), setOldRole('clinic_admin'), setDisableOld(false));
  }, [open]);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const password = mode === 'new' ? makeTempPassword() : undefined;
      const r = await api.post(`/super-admin/clinics/${clinicId}/primary-admin`, mode === 'new' ? { ...nu, password, oldRole, disableOld } : { userId, oldRole, disableOld });
      onDone(`${r.primaryAdmin.name} is now the Primary Clinic Admin.`, password ? { name: r.primaryAdmin.name, password } : null);
    } catch (e2) {
      setErr({ ...e2.fields, form: e2.message });
    }
    setBusy(false);
  };
  return (
    <Dialog open={open} onClose={onClose} label="Change primary admin">
      <form className="pad stack" onSubmit={submit} noValidate>
        <h2 style={{ fontSize: 18, margin: 0 }}>Change the Primary Clinic Admin</h2>
        <p style={{ margin: 0 }}>
          Now: <b>{current ? `${current.name} · ${current.email}` : 'none'}</b>. The new person gets the Clinic Admin role and the lock. This is recorded in both audit logs.
        </p>
        <div className="chips" role="radiogroup" aria-label="Who">
          <button type="button" className="chip" aria-pressed={mode === 'existing'} onClick={() => setMode('existing')}>
            Someone in the clinic
          </button>
          <button type="button" className="chip" aria-pressed={mode === 'new'} onClick={() => setMode('new')}>
            A new person
          </button>
        </div>
        {mode === 'existing' ? (
          <Field label="Staff member" error={err.userId}>
            {(p) => (
              <select {...p} className="in" value={userId} onChange={(e) => setUserId(e.target.value)}>
                <option value="">Choose…</option>
                {staff
                  .filter((x) => !x.isPrimaryAdmin)
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name} · {x.roleLabel}
                      {x.active ? '' : ' (disabled)'}
                    </option>
                  ))}
              </select>
            )}
          </Field>
        ) : (
          <div className="row">
            <Field label="Full name" error={err.name} className="grow">{(p) => <input {...p} className="in" value={nu.name} onChange={(e) => setNu({ ...nu, name: e.target.value })} />}</Field>
            <Field label="Email" error={err.email} className="grow">{(p) => <input {...p} className="in" type="email" value={nu.email} onChange={(e) => setNu({ ...nu, email: e.target.value })} />}</Field>
          </div>
        )}
        {current && (
          <>
            <Field label={`${current.name} afterwards`}>
              {(p) => (
                <select {...p} className="in" value={oldRole} onChange={(e) => setOldRole(e.target.value)}>
                  <option value="clinic_admin">Stays a Clinic Admin (not locked)</option>
                  <option value="receptionist">Becomes Receptionist</option>
                  <option value="doctor">Becomes Doctor</option>
                  <option value="accountant">Becomes Accountant</option>
                </select>
              )}
            </Field>
            <label className="check">
              <input type="checkbox" checked={disableOld} onChange={(e) => setDisableOld(e.target.checked)} /> Also turn off {current.name}’s access
            </label>
          </>
        )}
        {err.form && <div className="banner err">{err.form}</div>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn pri" disabled={busy || (mode === 'existing' && !userId)}>
            {busy ? 'Saving…' : 'Make primary admin'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
