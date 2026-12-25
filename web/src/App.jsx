import { useEffect } from 'react';
import { RouterProvider, Base, useRouter } from './lib/router.jsx';
import { AuthProvider, UiProvider, useAuth, useUi } from './lib/context.jsx';
import { applyBrand, DEFAULT_BRAND } from './theme/theme.js';
import { Panels } from './features/Panels.jsx';
import { BookingDialog } from './features/Dialogs.jsx';
import { Login } from './pages/Login.jsx';
import { Today } from './pages/Today.jsx';
import { Requests } from './pages/Requests.jsx';
import { Schedule } from './pages/Schedule.jsx';
import { Appointments, Patients, Activity } from './pages/Lists.jsx';
import { Doctors } from './pages/Doctors.jsx';
import { Inbox } from './pages/Inbox.jsx';
import { Reports, Monthly, Departments } from './pages/Reports.jsx';
import { Account } from './pages/Account.jsx';
import { Staff } from './pages/Staff.jsx';
import { Settings } from './pages/Settings.jsx';
import { PatientProfile } from './pages/PatientProfile.jsx';
import { Opd, WaitingScreen } from './pages/Opd.jsx';
import { Consultation } from './pages/Consult.jsx';
import { Lab, LabOrderPage } from './pages/Lab.jsx';
import { Billing, InvoicePage } from './pages/Billing.jsx';
import { Pharmacy, Inventory } from './pages/Stock.jsx';
import { Ipd, AdmissionPage } from './pages/Ipd.jsx';
import { Notifications } from './pages/Notifications.jsx';
import { Radiology, RadiologyOrderPage } from './pages/Radiology.jsx';
import { Theatre, Emergency } from './pages/Theatre.jsx';
import { Accounts } from './pages/Accounts.jsx';
import { SuperAdminLogin, SaDashboard, Clinics, CreateClinic, ClinicDetail, SaActivity, SaAccount } from './platform/Platform.jsx';
import { SiteApp } from './site/Site.jsx';
import { SaTrials } from './platform/Trials.jsx';
import { navFor, Layout } from './components/Layout.jsx';
import { UpgradePage } from './features/Trial.jsx';

/*
 * Three separate apps in one bundle:
 *   /super-admin/*   Super Admin panel (platform branding, own sign-in and session)
 *   /login, /dashboard/*  Clinic dashboard (clinic branding; menu depends on the role)
 *   everything else  the clinic's public website
 */
const CLINIC_PAGES = {
  '/': Today,
  '/requests': Requests,
  '/schedule': Schedule,
  '/appointments': Appointments,
  '/patients': Patients,
  '/doctors': Doctors,
  '/inbox': Inbox,
  '/reports': Reports,
  '/reports/monthly': Monthly,
  '/reports/departments': Departments,
  '/notifications': Notifications,
  '/activity': Activity,
  '/staff': Staff,
  '/account': Account,
  '/settings': Settings,
  '/opd': Opd,
  '/lab': Lab,
  '/billing': Billing,
  '/pharmacy': Pharmacy,
  '/inventory': Inventory,
  '/ipd': Ipd,
  '/radiology': Radiology,
  '/ot': Theatre,
  '/emergency': Emergency,
  '/accounts': Accounts,
  '/upgrade': Upgrade,
};

function Upgrade() {
  return (
    <Layout title="Upgrade" sub="Plans and payment">
      <UpgradePage />
    </Layout>
  );
}

/** Sends a clinic user who hit a forbidden URL or another clinic's record back to their own dashboard. */
function useForbiddenRedirect(home) {
  const { navigate } = useRouter();
  useEffect(() => {
    const on = (e) => {
      try {
        sessionStorage.setItem('hms-notice', e.detail?.error || 'You don’t have access to that.');
      } catch {
        /* ignore */
      }
      window.dispatchEvent(new CustomEvent('hms:notice', { detail: e.detail?.error }));
      navigate(home, { replace: true });
    };
    window.addEventListener('hms:forbidden', on);
    return () => window.removeEventListener('hms:forbidden', on);
  }, [home]); // eslint-disable-line react-hooks/exhaustive-deps
}

function ClinicApp() {
  const { user, brand } = useAuth();
  const { fullPath, navigate } = useRouter();
  useForbiddenRedirect('/dashboard');
  useEffect(() => {
    if (user) applyBrand(brand);
  }, [user, brand]);
  // Signed out → /login; signed in on /login → /dashboard.
  useEffect(() => {
    if (user === null && fullPath !== '/login') navigate('/login', { replace: true });
    if (user && fullPath === '/login') navigate('/dashboard', { replace: true });
  }, [user, fullPath]); // eslint-disable-line react-hooks/exhaustive-deps
  if (user === undefined) return <div className="app-loading">Loading…</div>;
  if (!user) return fullPath === '/login' ? <Login /> : null;
  if (fullPath === '/login') return null;
  return (
    <Base prefix="/dashboard">
      <ClinicPages />
    </Base>
  );
}

/** Pages with an id in the path: [pattern, page, permission needed]. */
const RECORD_PAGES = [
  [/^\/patients\/([a-f\d]{24})$/, PatientProfile, 'patients.view'],
  [/^\/consult\/([a-f\d]{24})$/, Consultation, 'emr.view'],
  [/^\/opd\/display$/, WaitingScreen, 'appointments.view'],
  [/^\/lab\/([a-f\d]{24})$/, LabOrderPage, 'lab.view'],
  [/^\/billing\/([a-f\d]{24})$/, InvoicePage, 'billing.view'],
  [/^\/ipd\/([a-f\d]{24})$/, AdmissionPage, 'ipd.view'],
  [/^\/radiology\/([a-f\d]{24})$/, RadiologyOrderPage, 'radiology.view'],
];

/** A side panel belongs to the page it was opened on: moving to another page closes it. */
function ClosePanelOnNav({ path }) {
  const { closePanel } = useUi();
  useEffect(() => closePanel(), [path]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

function ClinicPages() {
  const { user } = useAuth();
  const { path, navigate } = useRouter();
  // With a temporary password, only "My account" opens until it's changed (the server enforces this too).
  const allowed = user.mustChangePassword ? new Set(['/account']) : new Set([...navFor(user).map(([p]) => p), ...(user.trial ? ['/upgrade'] : [])]);
  // A trial that has ended: the owner sees the upgrade page first (once per session), then can browse read-only.
  useEffect(() => {
    if (user.trial?.status !== 'expired' || user.role !== 'clinic_admin' || user.mustChangePassword) return;
    try {
      if (sessionStorage.getItem('hms-upgrade-shown')) return;
      sessionStorage.setItem('hms-upgrade-shown', '1');
    } catch {
      /* ignore */
    }
    if (path !== '/upgrade') navigate('/upgrade', { replace: true });
  }, [user.trial?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const record = user.mustChangePassword ? null : RECORD_PAGES.map(([re, P, perm]) => [path.match(re), P, perm]).find(([m]) => m);
  const recordOk = record && user.permissions.includes(record[2]);
  const Page = allowed.has(path) ? CLINIC_PAGES[path] : recordOk ? record[1] : null;
  const params = recordOk ? record[0].slice(1) : [];
  useEffect(() => {
    if (!Page) {
      if (CLINIC_PAGES[path] || record)
        try {
          sessionStorage.setItem('hms-notice', 'Your role doesn’t include that page.');
        } catch {
          /* ignore */
        }
      navigate(user.mustChangePassword ? '/account' : '/', { replace: true });
    }
  }, [Page]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!Page) return null;
  return (
    <UiProvider>
      <ClosePanelOnNav path={path} />
      <Page params={params} />
      <Panels />
      <BookingDialog />
    </UiProvider>
  );
}

function SuperAdminApp() {
  const { user, blocked } = useAuth();
  const { fullPath, navigate } = useRouter();
  useEffect(() => applyBrand(DEFAULT_BRAND, { title: 'HMS Super Admin' }), []);
  useEffect(() => {
    // A signed-in clinic account typed a Super Admin URL: back to its own dashboard.
    if (blocked?.code === 'wrong_portal') {
      try {
        sessionStorage.setItem('hms-notice', blocked.error);
      } catch {
        /* ignore */
      }
      navigate('/dashboard', { replace: true });
      return;
    }
    if (user === null && fullPath !== '/super-admin/login') navigate('/super-admin/login', { replace: true });
    if (user && (fullPath === '/super-admin/login' || fullPath === '/super-admin' || fullPath === '/super-admin/')) navigate('/super-admin/dashboard', { replace: true });
  }, [user, blocked, fullPath]); // eslint-disable-line react-hooks/exhaustive-deps
  if (user === undefined) return <div className="app-loading">Loading…</div>;
  if (!user) return fullPath === '/super-admin/login' && !blocked ? <SuperAdminLogin /> : null;
  const m = fullPath.match(/^\/super-admin\/clinics\/([a-f\d]{24})$/i);
  if (m) return <ClinicDetail id={m[1]} />;
  if (user.mustChangePassword) return <SaAccount />;
  if (fullPath === '/super-admin/clinics/new') return <CreateClinic />;
  if (fullPath === '/super-admin/clinics') return <Clinics />;
  if (fullPath === '/super-admin/activity') return <SaActivity />;
  if (fullPath === '/super-admin/trials') return <SaTrials />;
  if (fullPath === '/super-admin/account') return <SaAccount />;
  return <SaDashboard />;
}

function Shell() {
  const { fullPath, navigate } = useRouter();
  // Old addresses from earlier versions.
  useEffect(() => {
    if (fullPath === '/platform' || fullPath.startsWith('/platform/')) navigate('/super-admin/dashboard', { replace: true });
    if (fullPath === '/admin' || fullPath.startsWith('/admin/')) navigate('/dashboard', { replace: true });
  }, [fullPath]); // eslint-disable-line react-hooks/exhaustive-deps
  if (fullPath.startsWith('/super-admin'))
    return (
      <AuthProvider base="/super-admin/auth">
        <SuperAdminApp />
      </AuthProvider>
    );
  if (fullPath === '/login' || fullPath === '/dashboard' || fullPath.startsWith('/dashboard/'))
    return (
      <AuthProvider base="/auth">
        <ClinicApp />
      </AuthProvider>
    );
  if (fullPath.startsWith('/platform') || fullPath.startsWith('/admin')) return null;
  return <SiteApp />;
}

export default function App() {
  return (
    <RouterProvider>
      <Shell />
    </RouterProvider>
  );
}
