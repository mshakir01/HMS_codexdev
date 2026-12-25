import { useEffect, useRef, useState } from 'react';
import { Link, useRouter } from '../lib/router.jsx';
import { useAuth, useUi } from '../lib/context.jsx';
import { api, qs } from '../lib/api.js';
import { useDebounced } from '../lib/hooks.js';
import { fmtDay, initials } from '../lib/format.js';
import { Icon, ICONS } from './ui.jsx';
import { TrialBanner, WelcomeGuide } from '../features/Trial.jsx';

/**
 * [path, label, icon, permission needed, group]. The server already removes permissions for
 * modules the Super Admin switched off, so the menu only shows what this person can open.
 */
export const NAV = [
  ['/', 'Overview', 'today', null, 'Daily work'],
  ['/opd', 'OPD queue', 'queue', 'appointments.view', 'Daily work'],
  ['/requests', 'Requests', 'requests', 'appointments.edit', 'Daily work'],
  ['/schedule', 'Schedule', 'schedule', 'appointments.view', 'Daily work'],
  ['/appointments', 'Appointments', 'appointments', 'appointments.view', 'Daily work'],
  ['/patients', 'Patients', 'patients', 'patients.view', 'Daily work'],
  ['/billing', 'Billing', 'billing', 'billing.view', 'Daily work'],
  ['/inbox', 'Inbox', 'inbox', 'inbox.view', 'Daily work'],
  ['/lab', 'Laboratory', 'lab', 'lab.view', 'Departments'],
  ['/radiology', 'Radiology', 'radiology', 'radiology.view', 'Departments'],
  ['/pharmacy', 'Pharmacy', 'pharmacy', 'pharmacy.view', 'Departments'],
  ['/inventory', 'Inventory', 'inventory', 'inventory.view', 'Departments'],
  ['/ipd', 'Wards & admissions', 'ipd', 'ipd.view', 'Departments'],
  ['/emergency', 'Emergency', 'emergency', 'ot.view', 'Departments'],
  ['/ot', 'Operation theatre', 'ot', 'ot.view', 'Departments'],
  ['/doctors', 'Doctors & services', 'doctors', 'doctors.view', 'Clinic'],
  ['/reports', 'Reports', 'reports', 'reports.view', 'Clinic'],
  ['/reports/monthly', 'Monthly report', 'monthly', 'reports.view', 'Clinic'],
  ['/reports/departments', 'Department report', 'reports', 'reports.view', 'Clinic'],
  ['/accounts', 'Accounts & HR', 'accounts', 'accounts.view', 'Administration'],
  ['/notifications', 'Messages sent', 'whatsapp', 'notifications.view', 'Administration'],
  ['/staff', 'Staff management', 'clinics', 'staff.view', 'Administration'],
  ['/activity', 'Audit log', 'activity', 'activity.view', 'Administration'],
  ['/settings', 'Clinic settings', 'settings', 'settings.view', 'Administration'],
  ['/account', 'My account', 'account', null, 'Administration'],
];
export const navFor = (user) => NAV.filter(([, , , perm]) => !perm || user?.permissions?.includes(perm));

function GlobalSearch() {
  const { openAppointment, openPatient } = useUi();
  const [q, setQ] = useState('');
  const [res, setRes] = useState(null);
  const [sel, setSel] = useState(0);
  const dq = useDebounced(q.trim(), 200);
  const box = useRef();

  useEffect(() => {
    if (dq.length < 2) return setRes(null);
    let live = true;
    api.get(`/search${qs({ q: dq })}`).then((r) => live && (setRes(r), setSel(0)), () => live && setRes({ patients: [], appointments: [] }));
    return () => {
      live = false;
    };
  }, [dq]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        box.current?.querySelector('input')?.focus();
      }
    };
    const onClick = (e) => !box.current?.contains(e.target) && setRes(null);
    window.addEventListener('keydown', onKey);
    document.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('click', onClick);
    };
  }, []);

  const items = res ? [...res.appointments.map((a) => ({ k: 'a', id: a.id, t: `${a.ref} · ${a.patientName}`, m: `${fmtDay(a.date)} ${a.time} · ${a.treatment}` })), ...res.patients.map((p) => ({ k: 'p', id: p.id, t: p.name, m: p.phone }))] : [];
  const choose = (x) => {
    setQ('');
    setRes(null);
    x.k === 'a' ? openAppointment(x.id) : openPatient(x.id);
  };

  return (
    <div className="gs" role="search" ref={box}>
      <Icon d={ICONS.search} size={16} stroke={2} />
      <input
        className="in"
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Find patient or BK- ref"
        aria-label="Find a patient or appointment"
        role="combobox"
        aria-expanded={Boolean(res)}
        aria-controls="gres"
        autoComplete="off"
        onKeyDown={(e) => {
          if (!items.length) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setSel((s) => (s + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
          }
          if (e.key === 'Enter') {
            e.preventDefault();
            choose(items[sel]);
          }
          if (e.key === 'Escape') setRes(null);
        }}
      />
      <kbd aria-hidden="true">/</kbd>
      {res && (
        <div className="card gres" id="gres" role="listbox">
          {items.length ? (
            items.map((x, i) => (
              <button key={x.k + x.id} role="option" aria-selected={i === sel} onClick={() => choose(x)}>
                <span className="av" style={{ width: 30, height: 30, fontSize: 11 }}>
                  {x.k === 'a' ? 'BK' : initials(x.t)}
                </span>
                <span>
                  <b style={{ color: 'var(--ink)', fontWeight: 600 }}>{x.t}</b>
                  <span className="meta" style={{ display: 'block' }}>
                    {x.m}
                  </span>
                </span>
              </button>
            ))
          ) : (
            <div className="empty" style={{ padding: 16 }}>
              No patient or reference found.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** One-off message after a redirect, e.g. "That page is for the platform owner only." */
function Notice() {
  const [msg, setMsg] = useState(() => {
    try {
      const m = sessionStorage.getItem('hms-notice');
      sessionStorage.removeItem('hms-notice');
      return m;
    } catch {
      return null;
    }
  });
  useEffect(() => {
    const on = (e) => setMsg(e.detail);
    window.addEventListener('hms:notice', on);
    return () => window.removeEventListener('hms:notice', on);
  }, []);
  if (!msg) return null;
  return (
    <div className="banner err" role="alert" style={{ margin: '16px max(3vw,16px) 0', display: 'flex', justifyContent: 'space-between', gap: 12 }}>
      <span>{msg}</span>
      <button className="btn sm ghost" onClick={() => setMsg(null)}>
        OK
      </button>
    </div>
  );
}

export function Layout({ title, sub, children }) {
  const { user, brand, logout } = useAuth();
  const { counts, openBooking } = useUi();
  const { path, navigate } = useRouter();
  const canBook = Boolean(user?.permissions?.includes('appointments.create')) && user?.trial?.status !== 'expired';
  // Clinic admins get the full, grouped menu; other roles get a short, simple one.
  const simple = user?.role !== 'clinic_admin';
  const items = navFor(user)
    .filter((x) => !user?.mustChangePassword || x[0] === '/account')
    .map((x) => (simple && x[0] === '/' ? ['/', 'My day', ...x.slice(2)] : x));
  const signOut = async () => {
    await logout();
    navigate('~/login', { replace: true });
  };
  const [menu, setMenu] = useState(false);
  // Welcome guide: opens by itself once per session for the owner until "Got it".
  const trialAdmin = user?.role === 'clinic_admin' && user?.trial?.status === 'active';
  const [guide, setGuide] = useState(() => {
    if (!trialAdmin || user.trial.guideDismissed) return false;
    try {
      if (sessionStorage.getItem('hms-guide-shown')) return false;
      sessionStorage.setItem('hms-guide-shown', '1');
    } catch {
      /* ignore */
    }
    return true;
  });

  useEffect(() => {
    document.title = `${title} · ${brand?.name ?? 'HMS'}`;
    setMenu(false);
  }, [title]);
  useEffect(() => {
    const onKey = (e) => {
      if (canBook && (e.key === 'n' || e.key === 'N') && !e.metaKey && !e.ctrlKey && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        openBooking();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openBooking, canBook]);
  const badge = { '/requests': counts.requests, '/inbox': counts.inbox };
  const link = ([to, label, icon]) => (
    <Link key={to} to={to} className="nav" aria-current={path === to ? 'page' : undefined}>
      <Icon d={ICONS[icon]} />
      <span>{label}</span>
      {badge[to] ? <span className="n">{badge[to]}</span> : null}
    </Link>
  );
  const groups = [...new Set(items.map((x) => x[4]))];
  return (
    <div className={`app ${simple ? 'staff' : 'clinicadmin'}`}>
      <nav className={`rail ${menu ? 'open' : ''}`} id="rail" aria-label="Clinic dashboard">
        <div className="brand">
          {brand?.logoUrl ? (
            <img className="mark logo" src={api.url(brand.logoUrl)} alt="" />
          ) : (
            <span className="mark" aria-hidden="true">
              {initials(brand?.name || 'HMS').slice(0, 1)}
            </span>
          )}
          <span>
            <b>{brand?.name ?? 'HMS'}</b>
            <small>{simple ? user?.roleLabel : 'Clinic admin'}</small>
          </span>
        </div>
        {simple
          ? items.map(link)
          : groups.map((g) => (
              <div key={g} className="navgroup">
                <span className="navlabel">{g}</span>
                {items.filter((x) => x[4] === g).map(link)}
              </div>
            ))}
        <div className="railfoot">
          <span className="av">{initials(user?.name)}</span>
          <span className="grow">
            <span style={{ color: 'var(--railStrong)', display: 'block' }}>{user?.name}</span>
            <span style={{ color: 'var(--railMuted)' }}>{user?.roleLabel}</span>
          </span>
          <button className="btn sm ghost" style={{ color: 'var(--railInk)' }} onClick={signOut} aria-label="Sign out" title="Sign out">
            <Icon d={ICONS.logout} />
          </button>
        </div>
      </nav>
      <div>
        <header className="top">
          <button className="btn burger sm" aria-label="Open menu" aria-controls="rail" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
            <Icon d={ICONS.menu} stroke={2} />
          </button>
          <div className="grow">
            <h1>{title}</h1>
            {sub && <p>{sub}</p>}
          </div>
          {user?.permissions?.includes('patients.view') && <GlobalSearch />}
          {canBook && (
            <button className="btn pri" id="newBooking" title="New booking (N)" aria-label="New booking" onClick={() => openBooking()}>
              <Icon d={ICONS.plus} size={16} stroke={2.4} />
              <span>New booking</span>
            </button>
          )}
        </header>
        <TrialBanner onGuide={trialAdmin ? () => setGuide(true) : null} />
        <Notice />
        {trialAdmin && <WelcomeGuide open={guide} onClose={() => setGuide(false)} />}
        {user?.mustChangePassword && (
          <div className="banner" style={{ margin: '16px max(3vw,16px) 0' }}>
            You are using a temporary password. <Link to="/account">Change it now</Link>.
          </div>
        )}
        <main>{children}</main>
      </div>
    </div>
  );
}
