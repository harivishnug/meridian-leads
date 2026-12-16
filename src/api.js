import { getIdToken } from './firebase.js';

const BASE = '/api';

async function request(method, path, body) {
  let res;
  try {
    const token = await getIdToken(); // null when sign-in is off or nobody is signed in
    res = await fetch(BASE + path, {
      method,
      headers: { 'X-Requested-With': 'meridian', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Could not reach the server. Check that it is running and try again.');
  }
  if (res.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event('meridian:signed-out'));
  return res;
}

async function json(method, path, body) {
  const res = await request(method, path, body);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, code: data.code });
  return data;
}

const qs = (params) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) continue;
    sp.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
};

export const api = {
  get: (path, params) => json('GET', path + qs(params)),
  post: (path, body = {}) => json('POST', path, body),
  put: (path, body = {}) => json('PUT', path, body),
  patch: (path, body = {}) => json('PATCH', path, body),
  del: (path) => json('DELETE', path),
  /** POST that returns a file; saves it through the browser and resolves with the row count. */
  async download(path, body) {
    const res = await request('POST', path, body);
    if (!res.ok) { const data = await res.json().catch(() => ({})); throw new Error(data.error || `Export failed (${res.status})`); }
    const blob = await res.blob();
    const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || 'leads-export';
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return { rows: Number(res.headers.get('X-Row-Count') || 0), name };
  },
};
