import { useState } from 'react';
import { api } from '../lib/api.js';
import { useUi, useAuth } from '../lib/context.jsx';
import { Layout } from '../components/Layout.jsx';
import { Field } from '../components/ui.jsx';
import { PasswordInput } from '../components/PasswordInput.jsx';
import { passwordProblem } from '../lib/password.js';

/** My account: every clinic role can see its own details and change its own password. */
export function Account() {
  const ui = useUi();
  const { user, setUser } = useAuth();
  const [pw, setPw] = useState({ current: '', next: '', repeat: '' });
  const [err, setErr] = useState({});
  const changePw = async (e) => {
    e.preventDefault();
    const errs = {};
    if (!pw.current) errs.current = 'Enter your current password';
    const problem = passwordProblem(pw.next);
    if (problem) errs.next = problem;
    else if (pw.next === pw.current) errs.next = 'Choose a password you haven’t just used';
    if (pw.next !== pw.repeat) errs.repeat = 'The new passwords do not match';
    setErr(errs);
    if (Object.keys(errs).length) return;
    try {
      await api.post('/auth/password', pw);
      setPw({ current: '', next: '', repeat: '' });
      setUser({ ...user, mustChangePassword: false });
      ui.toast('Password changed');
    } catch (e2) {
      setErr({ ...e2.fields, form: e2.message });
    }
  };
  return (
    <Layout title="My account" sub="Your sign-in details.">
      <div className="grid2 even">
        <section className="card pad stack">
          <h2 style={{ fontSize: 18 }}>You</h2>
          <dl className="kv">
            <dt>Name</dt>
            <dd>{user?.name}</dd>
            <dt>Email</dt>
            <dd>{user?.email}</dd>
            <dt>Role</dt>
            <dd>{user?.roleLabel}</dd>
            <dt>Clinic</dt>
            <dd>{user?.clinic?.name}</dd>
          </dl>
          <p className="note">Your clinic admin manages your role and what it can do.</p>
        </section>
        <form className="card pad stack" onSubmit={changePw} noValidate>
          <h2 style={{ fontSize: 18 }}>Change your password</h2>
          <Field label="Current password" error={err.current}>{(p) => <PasswordInput {...p} value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />}</Field>
          <Field label="New password" error={err.next} hint="At least 8 characters, with letters and numbers. A short sentence works well.">{(p) => <PasswordInput {...p} strength autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />}</Field>
          <Field label="Repeat new password" error={err.repeat}>{(p) => <PasswordInput {...p} autoComplete="new-password" value={pw.repeat} onChange={(e) => setPw({ ...pw, repeat: e.target.value })} />}</Field>
          {err.form && <div className="banner err">{err.form}</div>}
          <button className="btn pri" style={{ alignSelf: 'flex-start' }}>
            Change password
          </button>
        </form>
      </div>
    </Layout>
  );
}
