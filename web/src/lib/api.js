/** Thin fetch wrapper for the HMS API: JSON, cookies, CSRF header, typed errors. */
export class ApiError extends Error {
  constructor(status, message, fields, code) {
    super(message);
    this.status = status;
    this.fields = fields || {};
    this.code = code;
  }
}

const BASE = import.meta.env.VITE_API_URL ?? '';
// The single-file demo answers API calls inside the page (window.__hmsFetch); a normal deploy uses fetch.
const send = (url, init) => (window.__hmsFetch ?? fetch)(url, init);

/**
 * Which clinic the website shows is normally decided by the address (citycare.yourdomain.com).
 * In development and the demo, ?clinic=<slug> picks one; it's remembered for this tab.
 */
export function clinicOverride() {
  try {
    const q = new URLSearchParams(location.search).get('clinic');
    if (q) sessionStorage.setItem('hms-clinic', q);
    return q || sessionStorage.getItem('hms-clinic') || '';
  } catch {
    return new URLSearchParams(location.search).get('clinic') || '';
  }
}
const baseHeaders = () => {
  const c = clinicOverride();
  return { 'X-HMS-Client': 'web', ...(c ? { 'X-Clinic': c } : {}) };
};

async function request(method, path, body) {
  let res;
  try {
    res = await send(`${BASE}/api${path}`, {
      method,
      credentials: 'include',
      headers: { ...baseHeaders(), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Check your connection.');
  }
  const data = res.headers.get('content-type')?.includes('application/json') ? await res.json() : null;
  const quiet = /\/auth\/(login|me)$/.test(path);
  // Signed out, suspended or blocked: let the app send the person to the right page.
  if (!quiet && (res.status === 401 || data?.code === 'suspended')) window.dispatchEvent(new CustomEvent('hms:signed-out', { detail: data?.error }));
  if (!quiet && res.status === 403 && ['other_clinic', 'wrong_portal'].includes(data?.code)) window.dispatchEvent(new CustomEvent('hms:forbidden', { detail: data }));
  // Free trial: ended (read-only), blocked, or a trial limit. The dashboard shows the message at the top.
  if (res.status === 403 && ['trial_readonly', 'trial_limit'].includes(data?.code)) window.dispatchEvent(new CustomEvent('hms:trial', { detail: data }));
  if (!quiet && res.status === 403 && data?.code === 'trial_blocked') window.dispatchEvent(new CustomEvent('hms:signed-out', { detail: data?.error }));
  if (!res.ok) throw new ApiError(res.status, data?.error || `Request failed (${res.status})`, data?.fields, data?.code);
  return data;
}

/** Builds a query string, skipping empty values. */
export const qs = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== '' && v != null) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const api = {
  get: (p) => request('GET', p),
  post: (p, b = {}) => request('POST', p, b),
  patch: (p, b) => request('PATCH', p, b),
  put: (p, b) => request('PUT', p, b),
  del: (p, b) => request('DELETE', p, b),
  /** Uploads an image file as the raw request body. */
  async upload(path, file) {
    let res;
    try {
      res = await send(`${BASE}/api${path}`, { method: 'POST', credentials: 'include', headers: { ...baseHeaders(), 'Content-Type': file.type || 'application/octet-stream' }, body: file });
    } catch {
      throw new ApiError(0, 'Upload failed. Check your connection.');
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, data?.error || `Upload failed (${res.status})`, data?.fields);
    return data;
  },
  /** Reads a private file (patient photo, document) with the session and returns an object URL. */
  async blobUrl(path) {
    const res = await send(`${BASE}/api${path}`, { credentials: 'include', headers: baseHeaders() });
    if (!res.ok) throw new ApiError(res.status, res.status === 404 ? 'Not found' : 'Could not open the file');
    return URL.createObjectURL(await res.blob());
  },
  /** Resolves an /api/... asset path to a full URL (for <img src>). */
  url: (p) => (p ? `${BASE}${p}` : null),
  /** Downloads a CSV endpoint as a file. */
  async download(path, filename) {
    const res = await send(`${BASE}/api${path}`, { credentials: 'include', headers: baseHeaders() });
    if (!res.ok) {
      const data = res.headers.get('content-type')?.includes('application/json') ? await res.json().catch(() => null) : null;
      throw new ApiError(res.status, data?.error || 'Export failed', data?.fields, data?.code);
    }
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: filename });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};
