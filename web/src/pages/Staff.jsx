import { useEffect, useState } from 'react';
import { api, qs } from '../lib/api.js';
import { useUi, useAuth } from '../lib/context.jsx';
import { useAsync, useDebounced } from '../lib/hooks.js';
import { relTime, fmtDay, fmtDateTime, initials } from '../lib/format.js';
import { Layout } from '../components/Layout.jsx';
import { Field, ErrorBanner, SearchBox, Dialog } from '../components/ui.jsx';
import { PasswordInput } from '../components/PasswordInput.jsx';
import { makeTempPassword, passwordProblem } from '../lib/password.js';

const ROLE_INFO = {
  clinic_admin: 'Full access to this clinic',
  doctor: 'Own OPD queue, patient history, consultations and prescriptions',
  receptionist: 'Patient registration, appointments, billing',
  lab_technician: 'Lab orders, samples, result entry',
  pharmacist: 'Pharmacy counter (POS), stock and sales returns',
  nurse: 'Check-in and vitals now; admitted patients from Phase 6',
  accountant: 'Billing, payments, expenses, financial reports',
};

/** Staff & roles (clinic admins): accounts, and what each role may do in this clinic. */
export function Staff() {
  const [tab, setTab] = useState('people');
  return (
    <Layout title="Staff management" sub="Everyone who can sign in to this clinic, and what each role can do.">
      <div className="stack">
        <div className="tabs" role="tablist">
          <button className="tab" role="tab" aria-selected={tab === 'people'} onClick={() => setTab('people')}>
            Staff
          </button>
          <button className="tab" role="tab" aria-selected={tab === 'roles'} onClick={() => setTab('roles')}>
            Roles & permissions
          </button>
        </div>
        {tab === 'people' ? <People /> : <Roles />}
      </div>
    </Layout>
  );
}

const STATUS_PILL = { active: ['Active', 's-conf'], disabled: ['Disabled', 's-cancel'], deleted: ['Deleted', 's-rej'] };

/** Staff photo: private, read with the session. Initials when there is none. */
function StaffAvatar({ s, lg = false }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    let live = true;
    let made = null;
    setUrl(null);
    if (s.photoUrl)
      api.blobUrl(s.photoUrl).then(
        (u) => (live ? setUrl((made = u)) : URL.revokeObjectURL(u)),
        () => {},
      );
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [s.photoUrl]);
  return url ? <img className={`avatar${lg ? ' lg' : ''}`} src={url} alt="" /> : <span className={`avatar${lg ? ' lg' : ''}`} aria-hidden="true">{initials(s.name)}</span>;
}

/** Shown once after a password is made in this browser. */
function TempPassword({ temp, onDone }) {
  if (!temp) return null;
  return (
    <div className="banner" style={{ margin: 16 }} role="status">
      <div className="tempbox">
        <span>
          {temp.typed ? 'New password set for' : 'Temporary password for'} <b>{temp.name}</b>:
        </span>
        <span className="code">{temp.password}</span>
        <button className="btn sm" onClick={() => navigator.clipboard?.writeText(temp.password)}>
          Copy
        </button>
        <button className="btn sm" onClick={onDone}>
          Done
        </button>
      </div>
      <p className="note" style={{ margin: '6px 0 0' }}>
        Share it in person or by phone. It’s shown only now{temp.mustChange ? ' and must be changed at the first sign-in' : ''}.
      </p>
    </div>
  );
}

/** Password choice used when adding staff and when resetting: make a temporary one, or type one. */
function PasswordChoice({ v, setV, err }) {
  return (
    <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend style={{ marginBottom: 6 }}>Password</legend>
      <div className="chips" role="radiogroup" aria-label="Password">
        <button type="button" className="chip" role="radio" aria-checked={v.mode === 'temp'} aria-pressed={v.mode === 'temp'} onClick={() => setV({ ...v, mode: 'temp', mustChange: true })}>
          Make a temporary password
        </button>
        <button type="button" className="chip" role="radio" aria-checked={v.mode === 'set'} aria-pressed={v.mode === 'set'} onClick={() => setV({ ...v, mode: 'set' })}>
          Type a password
        </button>
      </div>
      {v.mode === 'set' && (
        <Field label="New password" error={err.password}>
          {(p) => <PasswordInput {...p} strength autoComplete="new-password" value={v.password} onChange={(e) => setV({ ...v, password: e.target.value })} />}
        </Field>
      )}
      <label className="check" style={{ marginTop: 8 }}>
        <input type="checkbox" checked={v.mustChange} onChange={(e) => setV({ ...v, mustChange: e.target.checked })} /> Ask them to choose their own password at first sign-in
      </label>
    </fieldset>
  );
}
const passwordFrom = (v) => (v.mode === 'temp' ? makeTempPassword() : v.password);

function People() {
  const ui = useUi();
  const { user } = useAuth();
  const can = (p) => user?.permissions?.includes(p);
  const [f, setF] = useState({ q: '', role: '', status: '' });
  const q = useDebounced(f.q, 250);
  const staff = useAsync(() => api.get(`/staff${qs({ q, role: f.role, status: f.status })}`), [ui.version, q, f.role, f.status]);
  const roles = useAsync(() => api.get('/staff/roles'), []);
  const doctors = useAsync(() => (can('doctors.view') ? api.get('/doctors') : Promise.resolve([])), [ui.version]);
  const linkable = (doctors.data ?? []).filter((d) => d.active);
  const roleOptions = (roles.data?.roles ?? []).filter((r) => r.assignable);
  const [temp, setTemp] = useState(null);
  const [open, setOpen] = useState(null); // { kind: 'view'|'edit'|'reset'|'delete', s }
  const close = () => setOpen(null);
  const change = async (s, body, msg) => {
    try {
      await api.patch(`/staff/${s.id}`, body);
      ui.bump();
      ui.toast(msg);
    } catch (e2) {
      ui.toast(e2.message);
    }
  };
  const restore = async (s) => {
    try {
      await api.post(`/staff/${s.id}/restore`);
      ui.bump();
      ui.toast(`${s.name} restored`);
    } catch (e2) {
      ui.toast(e2.message);
    }
  };
  const locked = (s) => s.isPrimaryAdmin; // only the Super Admin can change this account
  return (
    <div className="stack">
      <section className="card">
        <div className="h">
          <h2>Staff management</h2>
          <span className="meta">{staff.data?.length ?? 0} people</span>
        </div>
        <div className="filters">
          <span className="grow" style={{ minWidth: 200 }}>
            <SearchBox label="Search staff" value={f.q} onChange={(v) => setF({ ...f, q: v })} placeholder="Name, email or phone" />
          </span>
          <select className="in" aria-label="Role" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
            <option value="">All roles</option>
            {(roles.data?.roles ?? []).map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
          </select>
          <select className="in" aria-label="Status" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
            <option value="">Active and disabled</option>
            <option value="active">Active</option>
            <option value="disabled">Disabled</option>
            <option value="deleted">Deleted</option>
            <option value="all">Everyone</option>
          </select>
        </div>
        <ErrorBanner error={staff.error} onRetry={staff.reload} />
        <TempPassword temp={temp} onDone={() => setTemp(null)} />
        <div className="scroll">
          <table className="stackt">
            <thead>
              <tr>
                <th>Name</th>
                <th>Role</th>
                <th>Email / phone</th>
                <th>Status</th>
                <th>Last login</th>
                <th>Created</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {staff.data?.map((s) => (
                <tr key={s.id}>
                  <td data-l="Name">
                    <span className="row" style={{ gap: 10, flexWrap: 'nowrap' }}>
                      <StaffAvatar s={s} />
                      <span>
                        <button className="linkish" onClick={() => setOpen({ kind: 'view', s })}>
                          <b>{s.name}</b>
                        </button>
                        {s.isPrimaryAdmin && (
                          <span className="lockbadge" style={{ marginLeft: 6 }} title="Only the platform owner (Super Admin) can change this account">
                            Primary Admin 🔒
                          </span>
                        )}
                        {s.id === user?.id && <span className="meta"> · You</span>}
                      </span>
                    </span>
                  </td>
                  <td data-l="Role">
                    <span className="pill s-conf">{s.roleLabel}</span>
                    {s.role === 'doctor' && <div className="meta">{linkable.find((d) => d.id === s.doctorId)?.name ?? 'Not linked to a doctor profile'}</div>}
                  </td>
                  <td data-l="Email / phone">
                    {s.email}
                    {s.phone && <div className="meta">{s.phone}</div>}
                  </td>
                  <td data-l="Status" className="nw">
                    <span className={`pill ${STATUS_PILL[s.status][1]}`}>{STATUS_PILL[s.status][0]}</span>
                    {s.mustChangePassword && s.status === 'active' && <div className="meta">Temporary password</div>}
                  </td>
                  <td data-l="Last login" className="nw">
                    {s.lastSignInAt ? relTime(s.lastSignInAt) : 'Never'}
                  </td>
                  <td data-l="Created" className="nw">
                    {s.createdAt ? fmtDay(s.createdAt.slice(0, 10)) : '—'}
                  </td>
                  <td className="nw">
                    <span className="row" style={{ gap: 6 }}>
                      <button className="btn sm" onClick={() => setOpen({ kind: 'view', s })}>
                        View
                      </button>
                      {!locked(s) && s.id !== user?.id && s.status !== 'deleted' && can('staff.edit') && (
                        <>
                          <button className="btn sm" onClick={() => setOpen({ kind: 'edit', s })}>
                            Edit
                          </button>
                          <button className="btn sm" onClick={() => setOpen({ kind: 'reset', s })}>
                            Reset password
                          </button>
                          <button className={`btn sm ${s.active ? 'danger' : ''}`} onClick={() => change(s, { active: !s.active }, s.active ? `${s.name} can no longer sign in` : `${s.name} can sign in again`)}>
                            {s.active ? 'Deactivate' : 'Activate'}
                          </button>
                        </>
                      )}
                      {!locked(s) && s.id !== user?.id && can('staff.delete') &&
                        (s.status === 'deleted' ? (
                          <button className="btn sm" onClick={() => restore(s)}>
                            Restore
                          </button>
                        ) : (
                          <button className="btn sm danger" onClick={() => setOpen({ kind: 'delete', s })}>
                            Delete
                          </button>
                        ))}
                    </span>
                  </td>
                </tr>
              ))}
              {staff.data && !staff.data.length && (
                <tr>
                  <td colSpan={7} className="meta" style={{ padding: 16 }}>
                    No staff match these filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      {can('staff.create') && <AddStaff roleOptions={roleOptions} linkable={linkable} onAdded={setTemp} />}
      <Dialog open={open?.kind === 'view'} onClose={close} label="Staff profile" wide>
        {open?.kind === 'view' && <StaffProfile id={open.s.id} canEdit={can('staff.edit')} onClose={close} />}
      </Dialog>
      <Dialog open={open?.kind === 'edit'} onClose={close} label="Edit staff member">
        {open?.kind === 'edit' && <EditStaff s={open.s} roleOptions={roleOptions} linkable={linkable} onClose={close} />}
      </Dialog>
      <Dialog open={open?.kind === 'reset'} onClose={close} label="Reset password">
        {open?.kind === 'reset' && <ResetPassword s={open.s} onDone={(t) => (close(), setTemp(t))} onClose={close} />}
      </Dialog>
      <Dialog open={open?.kind === 'delete'} onClose={close} label="Delete staff member">
        {open?.kind === 'delete' && (
          <ConfirmDelete
            s={open.s}
            onClose={close}
            onDone={() => {
              close();
              ui.bump();
              ui.toast(`${open.s.name} deleted. Their history is kept.`);
            }}
          />
        )}
      </Dialog>
    </div>
  );
}

function AddStaff({ roleOptions, linkable, onAdded }) {
  const ui = useUi();
  const empty = { name: '', email: '', phone: '', role: 'receptionist', doctorId: '' };
  const [nu, setNu] = useState(empty);
  const [pw, setPw] = useState({ mode: 'temp', password: '', mustChange: true });
  const [err, setErr] = useState({});
  const [busy, setBusy] = useState(false);
  const add = async (e) => {
    e.preventDefault();
    const password = passwordFrom(pw);
    const problem = passwordProblem(password);
    if (problem) return setErr({ password: problem });
    setBusy(true);
    try {
      const r = await api.post('/staff', { ...nu, password, mustChangePassword: pw.mustChange });
      onAdded({ name: r.staff.name, password, typed: pw.mode === 'set', mustChange: pw.mustChange });
      setNu({ ...empty, role: nu.role });
      setPw({ mode: 'temp', password: '', mustChange: true });
      setErr({});
      ui.bump();
    } catch (e2) {
      setErr({ ...e2.fields, form: e2.message });
    }
    setBusy(false);
  };
  return (
    <form className="card pad stack" onSubmit={add} noValidate style={{ maxWidth: 760 }}>
      <h2 style={{ fontSize: 18 }}>Add a staff member</h2>
      <div className="row">
        <Field label="Full name" error={err.name} className="grow">{(p) => <input {...p} className="in" value={nu.name} onChange={(e) => setNu({ ...nu, name: e.target.value })} />}</Field>
        <Field label="Phone (optional)" error={err.phone} className="grow">{(p) => <input {...p} className="in" type="tel" value={nu.phone} onChange={(e) => setNu({ ...nu, phone: e.target.value })} />}</Field>
      </div>
      <Field label="Email (used to sign in)" error={err.email}>{(p) => <input {...p} className="in" type="email" autoComplete="off" value={nu.email} onChange={(e) => setNu({ ...nu, email: e.target.value })} />}</Field>
      <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend style={{ marginBottom: 6 }}>Role</legend>
        <div className="rolepick">
          {roleOptions.map((r) => (
            <label key={r.key} className="li" aria-checked={nu.role === r.key} style={{ minHeight: 0, cursor: 'pointer' }}>
              <input type="radio" name="role" checked={nu.role === r.key} onChange={() => setNu({ ...nu, role: r.key })} />
              <span className="grow">
                <b style={{ color: 'var(--ink)' }}>{r.label}</b>
                <span className="meta" style={{ display: 'block' }}>
                  {ROLE_INFO[r.key]}
                </span>
              </span>
            </label>
          ))}
        </div>
        <span className="note">Clinic Admins are added by the platform owner.</span>
      </fieldset>
      {nu.role === 'doctor' && (
        <Field label="Doctor profile" error={err.doctorId} hint="The doctor sees only this profile’s queue and patients. Add the profile under Doctors & services first.">
          {(p) => (
            <select {...p} className="in" value={nu.doctorId} onChange={(e) => setNu({ ...nu, doctorId: e.target.value })}>
              <option value="">Choose later</option>
              {linkable.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      <PasswordChoice v={pw} setV={setPw} err={err} />
      {err.form && <div className="banner err">{err.form}</div>}
      <button className="btn navy" style={{ alignSelf: 'flex-start' }} disabled={busy}>
        {busy ? 'Adding…' : 'Add staff member'}
      </button>
    </form>
  );
}

function EditStaff({ s, roleOptions, linkable, onClose }) {
  const ui = useUi();
  const [v, setV] = useState({ name: s.name, email: s.email, phone: s.phone, role: s.role, doctorId: s.doctorId ?? '' });
  const [err, setErr] = useState({});
  const save = async (e) => {
    e.preventDefault();
    try {
      await api.patch(`/staff/${s.id}`, { ...v, doctorId: v.role === 'doctor' ? v.doctorId || null : undefined, role: v.role === s.role ? undefined : v.role });
      ui.bump();
      ui.toast('Staff member saved');
      onClose();
    } catch (e2) {
      setErr({ ...e2.fields, form: e2.message });
    }
  };
  const options = s.role === 'clinic_admin' ? [{ key: 'clinic_admin', label: 'Clinic admin' }, ...roleOptions] : roleOptions;
  return (
    <form className="pad stack" onSubmit={save} noValidate>
      <h2 style={{ fontSize: 18, margin: 0 }}>Edit {s.name}</h2>
      <Field label="Full name" error={err.name}>{(p) => <input {...p} className="in" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field>
      <Field label="Email" error={err.email} hint="Changing it signs them out.">{(p) => <input {...p} className="in" type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} />}</Field>
      <Field label="Phone" error={err.phone}>{(p) => <input {...p} className="in" type="tel" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} />}</Field>
      <Field label="Role" error={err.role} hint="What each role may do is under Roles & permissions.">
        {(p) => (
          <select {...p} className="in" value={v.role} onChange={(e) => setV({ ...v, role: e.target.value })}>
            {options.map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
          </select>
        )}
      </Field>
      {v.role === 'doctor' && (
        <Field label="Doctor profile" error={err.doctorId}>
          {(p) => (
            <select {...p} className="in" value={v.doctorId} onChange={(e) => setV({ ...v, doctorId: e.target.value })}>
              <option value="">Not linked to a profile</option>
              {linkable.map((d) => (
                <option key={d.id} value={d.id}>
                  Sees queue of {d.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      {err.form && <div className="banner err">{err.form}</div>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button className="btn pri">Save</button>
      </div>
    </form>
  );
}

function ResetPassword({ s, onDone, onClose }) {
  const [pw, setPw] = useState({ mode: 'temp', password: '', mustChange: true });
  const [err, setErr] = useState({});
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    const password = passwordFrom(pw);
    const problem = passwordProblem(password);
    if (problem) return setErr({ password: problem });
    setBusy(true);
    try {
      await api.post(`/staff/${s.id}/reset-password`, { password, mustChangePassword: pw.mustChange });
      onDone({ name: s.name, password, typed: pw.mode === 'set', mustChange: pw.mustChange });
    } catch (e2) {
      setErr({ ...e2.fields, form: e2.message });
    }
    setBusy(false);
  };
  return (
    <form className="pad stack" onSubmit={submit} noValidate>
      <h2 style={{ fontSize: 18, margin: 0 }}>Reset {s.name}’s password</h2>
      <p style={{ margin: 0 }}>Their open sessions end straight away.</p>
      <PasswordChoice v={pw} setV={setPw} err={err} />
      {err.form && <div className="banner err">{err.form}</div>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button className="btn pri" disabled={busy}>
          {busy ? 'Saving…' : 'Reset password'}
        </button>
      </div>
    </form>
  );
}

function ConfirmDelete({ s, onClose, onDone }) {
  const [err, setErr] = useState('');
  const go = async () => {
    try {
      await api.del(`/staff/${s.id}`);
      onDone();
    } catch (e2) {
      setErr(e2.message);
    }
  };
  return (
    <div className="pad stack">
      <h2 style={{ fontSize: 18, margin: 0 }}>Delete {s.name}?</h2>
      <p style={{ margin: 0 }}>They can no longer sign in and leave the staff list. Their name stays on records they made, and you can restore the account later from “Deleted”.</p>
      {err && <div className="banner err">{err}</div>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button className="btn danger" onClick={go}>
          Delete account
        </button>
      </div>
    </div>
  );
}

/** Profile: details, photo, what the role allows, and the person's activity. */
function StaffProfile({ id, canEdit, onClose }) {
  const ui = useUi();
  const { user } = useAuth();
  const [kind, setKind] = useState('all');
  const p = useAsync(() => api.get(`/staff/${id}`), [id, ui.version]);
  const log = useAsync(() => api.get(`/staff/${id}/activity?kind=${kind}`), [id, kind]);
  const [busy, setBusy] = useState(false);
  const s = p.data;
  const mayPhoto = s && canEdit && (!s.isPrimaryAdmin || s.id === user?.id) && s.status !== 'deleted';
  const upload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      await api.upload(`/staff/${id}/photo`, file);
      ui.bump();
      ui.toast('Photo saved');
    } catch (e2) {
      ui.toast(e2.message);
    }
    setBusy(false);
  };
  return (
    <div className="pad stack">
      <ErrorBanner error={p.error} onRetry={p.reload} />
      {s && (
        <>
          <div className="row" style={{ gap: 14, alignItems: 'center' }}>
            <StaffAvatar s={s} lg />
            <div className="grow">
              <h2 style={{ fontSize: 20, margin: 0 }}>
                {s.name} {s.isPrimaryAdmin && <span className="lockbadge">Primary Admin 🔒</span>}
              </h2>
              <div className="meta">
                {s.roleLabel} · {STATUS_PILL[s.status][0]}
              </div>
            </div>
            {mayPhoto && (
              <label className="btn sm">
                {busy ? 'Uploading…' : s.photoUrl ? 'Change photo' : 'Add photo'}
                <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={upload} />
              </label>
            )}
          </div>
          {s.isPrimaryAdmin && <div className="banner">This is the clinic’s Primary Clinic Admin. Only the platform owner (Super Admin) can change, reset, disable or replace this account.</div>}
          <dl className="kv">
            <dt>Email</dt>
            <dd>{s.email}</dd>
            <dt>Phone</dt>
            <dd>{s.phone || '—'}</dd>
            <dt>Last login</dt>
            <dd>{s.lastSignInAt ? fmtDateTime(s.lastSignInAt) : 'Never'}</dd>
            <dt>Created</dt>
            <dd>{s.createdAt ? fmtDateTime(s.createdAt) : '—'}</dd>
            <dt>Can use</dt>
            <dd>{[...new Set(s.permissions.map((x) => x.split('.')[0]))].length} areas · {s.permissions.length} permissions</dd>
          </dl>
          <div className="h" style={{ padding: 0 }}>
            <h3 style={{ margin: 0, fontSize: 16 }}>Activity</h3>
            <div className="chips" role="tablist" aria-label="Activity">
              {[
                ['all', 'All'],
                ['signin', 'Sign-ins'],
                ['important', 'Important actions'],
              ].map(([k, l]) => (
                <button key={k} className="chip" aria-pressed={kind === k} onClick={() => setKind(k)}>
                  {l}
                </button>
              ))}
            </div>
          </div>
          <ErrorBanner error={log.error} onRetry={log.reload} />
          <div className="scroll" style={{ maxHeight: 320 }}>
            <table className="stackt">
              <tbody>
                {log.data?.map((a, i) => (
                  <tr key={i}>
                    <td data-l="When" className="nw">
                      {fmtDateTime(a.at)}
                    </td>
                    <td data-l="What">
                      <b>{a.label}</b>
                      {a.ref && <span className="meta"> · {a.ref}</span>}
                      {a.detail && <div className="meta">{a.detail}</div>}
                    </td>
                    <td data-l="Area" className="nw meta">
                      {a.category}
                    </td>
                  </tr>
                ))}
                {log.data && !log.data.length && (
                  <tr>
                    <td className="meta">Nothing yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}

/** Permission matrix: module rows × view/create/edit/delete, per role. */
function Roles() {
  const ui = useUi();
  const { user, refresh } = useAuth();
  const { data, error, reload } = useAsync(() => api.get('/staff/roles'), [ui.version]);
  const [role, setRole] = useState('doctor');
  const [perms, setPerms] = useState(null);
  const [busy, setBusy] = useState(false);
  const current = data?.roles.find((r) => r.key === role);
  useEffect(() => setPerms(current ? new Set(current.permissions) : null), [current?.key, data]); // eslint-disable-line react-hooks/exhaustive-deps
  const editable = current?.editable && user?.role === 'clinic_admin';
  const dirty = perms && current && (perms.size !== current.permissions.length || current.permissions.some((p) => !perms.has(p)));
  const toggle = (p) => {
    const n = new Set(perms);
    if (n.has(p)) n.delete(p);
    else {
      n.add(p);
      // create / edit / delete need view
      if (!p.endsWith('.view')) n.add(`${p.split('.')[0]}.view`);
    }
    if (p.endsWith('.view') && !n.has(p)) for (const x of [...n]) if (x.startsWith(`${p.split('.')[0]}.`)) n.delete(x);
    setPerms(n);
  };
  const save = async (permissions) => {
    setBusy(true);
    try {
      await api.put(`/staff/roles/${role}`, { permissions });
      ui.toast(permissions ? 'Permissions saved' : 'Back to the default permissions');
      ui.bump();
      await refresh();
      reload();
    } catch (e) {
      ui.toast(e.message);
    }
    setBusy(false);
  };
  return (
    <section className="card">
      <div className="h" style={{ flexWrap: 'wrap', gap: 10 }}>
        <h2>Roles & permissions</h2>
        <div className="chips" role="tablist" aria-label="Role">
          {data?.roles.map((r) => (
            <button key={r.key} className="chip" aria-pressed={role === r.key} onClick={() => setRole(r.key)}>
              {r.label}
              {r.customised && <b style={{ fontSize: 11 }}>custom</b>}
            </button>
          ))}
        </div>
      </div>
      <ErrorBanner error={error} onRetry={reload} />
      {current && perms && (
        <div className="pad stack">
          <p style={{ margin: 0 }}>
            <b style={{ color: 'var(--ink)' }}>{current.label}</b> · {ROLE_INFO[current.key]}.{' '}
            {!current.editable ? 'Clinic admins always have full access to their clinic.' : 'Changes apply the next time the person loads a page.'}
          </p>
          <div className="scroll">
            <table className="permtable">
              <thead>
                <tr>
                  <th>Module</th>
                  {data.actions.map((a) => (
                    <th key={a} className="num" style={{ textTransform: 'capitalize' }}>
                      {a}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.modules.flatMap((m) => [
                  <tr key={m.key}>
                    <th scope="row">
                      {m.label}
                      {m.phase > 1 && <span className="meta"> · Phase {m.phase}</span>}
                    </th>
                    {data.actions.map((a) => {
                      const p = `${m.key}.${a}`;
                      return (
                        <td key={a} className="num">
                          <input type="checkbox" checked={perms.has(p)} disabled={!editable} onChange={() => toggle(p)} aria-label={`${current.label}: ${a} ${m.label}`} />
                        </td>
                      );
                    })}
                  </tr>,
                  ...(m.extra ?? []).map((x) => (
                    <tr key={x.key}>
                      <th scope="row" style={{ paddingLeft: 28, fontWeight: 400 }}>
                        ↳ {x.label}
                      </th>
                      <td className="num" colSpan={data.actions.length} style={{ textAlign: 'left' }}>
                        <input type="checkbox" checked={perms.has(x.key)} disabled={!editable} onChange={() => toggle(x.key)} aria-label={`${current.label}: ${x.label}`} />
                      </td>
                    </tr>
                  )),
                ])}
              </tbody>
            </table>
          </div>
          {editable && (
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              {current.customised && (
                <button className="btn ghost" disabled={busy} onClick={() => save(null)}>
                  Reset to defaults
                </button>
              )}
              <button className="btn pri" disabled={busy || !dirty} onClick={() => save([...perms])}>
                {dirty ? 'Save permissions' : 'Saved'}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
