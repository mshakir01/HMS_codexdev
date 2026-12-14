import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api } from './api.js';

/* ---------- Auth ---------- */
const AuthCtx = createContext(null);

/**
 * Session for one portal. The clinic dashboard uses base "/auth"; the Super Admin panel uses
 * "/super-admin/auth". Each has its own cookie on the server, so the two never mix.
 */
export function AuthProvider({ base = '/auth', children }) {
  const [user, setUser] = useState(undefined); // undefined = checking, null = signed out
  const [brand, setBrand] = useState(null); // the signed-in clinic's branding and modules
  const [blocked, setBlocked] = useState(null); // { code, error } when /me refused this portal
  const [notice, setNotice] = useState('');
  const refresh = useCallback(
    () =>
      api.get(`${base}/me`).then(
        (r) => (setUser(r.user), setBrand(r.brand ?? null), setBlocked(null), r),
        (e) => (setUser(null), setBrand(null), setBlocked(e.status === 403 ? { code: e.code, error: e.message } : null), null),
      ),
    [base],
  );
  useEffect(() => {
    refresh();
    const onOut = (e) => {
      setUser(null);
      setBrand(null);
      if (e.detail) setNotice(e.detail);
    };
    window.addEventListener('hms:signed-out', onOut);
    return () => window.removeEventListener('hms:signed-out', onOut);
  }, [refresh]);
  const login = async (email, password, remember = false) => {
    await api.post(`${base}/login`, { email, password, remember });
    setNotice('');
    return refresh();
  };
  const logout = async () => {
    await api.post(`${base}/logout`).catch(() => {});
    setUser(null);
    setBrand(null);
  };
  return <AuthCtx.Provider value={{ base, user, setUser, brand, setBrand, blocked, notice, refresh, login, logout }}>{children}</AuthCtx.Provider>;
}
export const useAuth = () => useContext(AuthCtx);

/* ---------- UI: toast with undo, panels, data version ---------- */
const UiCtx = createContext(null);

export function UiProvider({ children }) {
  const [toastState, setToast] = useState(null);
  const [panel, setPanel] = useState(null); // { kind: 'appointment'|'patient', id }
  const [booking, setBooking] = useState(null); // prefill object or null
  const [version, setVersion] = useState(0);
  const [counts, setCounts] = useState({ requests: 0, inbox: 0 });
  const timer = useRef();

  const toast = useCallback((text, undo) => {
    clearTimeout(timer.current);
    setToast({ text, undo });
    timer.current = setTimeout(() => setToast(null), undo ? 6000 : 3000);
  }, []);
  const refreshCounts = useCallback(() => api.get('/dashboard/counts').then(setCounts, () => {}), []);
  /** Tell every screen that data changed (they refetch on `version`). */
  const bump = useCallback(() => {
    setVersion((v) => v + 1);
    refreshCounts();
  }, [refreshCounts]);
  useEffect(() => {
    refreshCounts();
    const t = setInterval(refreshCounts, 60_000);
    return () => clearInterval(t);
  }, [refreshCounts]);

  const value = {
    toast,
    version,
    bump,
    counts,
    openAppointment: (id) => setPanel({ kind: 'appointment', id }),
    openPatient: (id) => setPanel({ kind: 'patient', id }),
    closePanel: () => setPanel(null),
    panel,
    openBooking: (prefill = {}) => setBooking(prefill),
    closeBooking: () => setBooking(null),
    booking,
  };
  return (
    <UiCtx.Provider value={value}>
      {children}
      <div className={`toast ${toastState ? 'on' : ''}`} role="status" aria-live="polite">
        {toastState && (
          <>
            <span>{toastState.text}</span>
            {toastState.undo && (
              <button
                type="button"
                onClick={() => {
                  setToast(null);
                  toastState.undo();
                }}
              >
                Undo
              </button>
            )}
          </>
        )}
      </div>
    </UiCtx.Provider>
  );
}
export const useUi = () => useContext(UiCtx);
