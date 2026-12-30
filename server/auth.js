import crypto from 'node:crypto';
import { C, now } from './store.js';
import { firebaseApp } from './firebase.js';
import { APP_SECRET, ALLOW_REGISTRATION, REQUIRE_LOGIN, FIREBASE } from './config.js';

// ---- secret encryption for provider API keys (AES-256-GCM) ----
const key = crypto.createHash('sha256').update(APP_SECRET).digest();
export function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}
export function decrypt(enc) {
  if (!enc) return null;
  try {
    const [iv, tag, data] = enc.split('.').map((s) => Buffer.from(s, 'base64'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch { return null; }
}
export const maskSecret = (s) => (s ? `${'•'.repeat(Math.max(4, Math.min(12, s.length - 4)))}${s.slice(-4)}` : null);

const fail = (message, status) => Object.assign(new Error(message), { status });

// ---- Firebase Authentication ----
// Accounts live in Firebase Authentication. The browser signs in with the Firebase client SDK and sends the
// resulting ID token as `Authorization: Bearer <token>`; this server verifies it with the Admin SDK.
// Each verified account gets a profile document at users/{uid}, which also owns all of that user's data.
async function firebaseVerifier(token) {
  const { getAuth } = await import('firebase-admin/auth');
  return getAuth(await firebaseApp()).verifyIdToken(token);
}
let verifyToken = firebaseVerifier;
/** Swap the token verifier (tests use this; production never calls it). */
export const setTokenVerifier = (fn) => { verifyToken = fn; profiles.clear(); };

/** Browser-facing Firebase settings (public by design), or null if sign-in is not configured. */
export function webConfig() {
  if (!REQUIRE_LOGIN || !FIREBASE.webApiKey || !FIREBASE.projectId) return null;
  return { apiKey: FIREBASE.webApiKey, authDomain: FIREBASE.authDomain || `${FIREBASE.projectId}.firebaseapp.com`, projectId: FIREBASE.projectId, ...(FIREBASE.appId ? { appId: FIREBASE.appId } : {}) };
}

const LOCAL_ID = 'local';
const profiles = new Map(); // uid -> { user, exp }
const PROFILE_TTL = 5 * 60e3;
const shape = (id, d, extra = {}) => ({ id, email: d.email, name: d.name || null, createdAt: d.created_at, ...extra });

/** The single workspace owner used when sign-in is switched off. */
export async function localUser() {
  let doc = await C.users().get(LOCAL_ID);
  if (!doc) {
    // 'local@localhost' has no Firebase account behind it: it can never be signed in to.
    doc = { email: 'local@localhost', name: null, created_at: now() };
    await C.users().create(LOCAL_ID, doc);
  }
  return shape(LOCAL_ID, doc, { local: true });
}

/** True while no real account exists yet (the first one can always register). */
async function noAccountsYet() {
  const some = await C.users().query({ limit: 2 });
  return !some.some((u) => u.id !== LOCAL_ID);
}
export async function registrationOpen() {
  return REQUIRE_LOGIN && (ALLOW_REGISTRATION || (await noAccountsYet()));
}

/** Map a verified Firebase token to our user profile, creating it on first sign-in (if registration is open). */
export async function ensureUser(decoded, { allowRegistration = ALLOW_REGISTRATION } = {}) {
  const uid = decoded.uid;
  const hit = profiles.get(uid);
  if (hit && hit.exp > Date.now()) return hit.user;
  let doc = await C.users().get(uid);
  if (!doc) {
    if (!allowRegistration && !(await noAccountsYet())) throw fail('Registration is closed on this instance. Ask the owner to open it or to add you.', 403);
    doc = { email: String(decoded.email || '').toLowerCase(), name: decoded.name || null, created_at: now() };
    await C.users().create(uid, doc);
  }
  const user = shape(uid, doc);
  profiles.set(uid, { user, exp: Date.now() + PROFILE_TTL });
  return user;
}

export const bearerToken = (req) => /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')?.[1] || null;

/** The signed-in user, `null` when there is no valid session. Throws (403) when registration is closed. */
export async function currentUser(req) {
  if (!REQUIRE_LOGIN) return localUser();
  const token = bearerToken(req);
  if (!token) return null;
  let decoded;
  try { decoded = await verifyToken(token); } catch (err) {
    // Say why on the server's own output. A token can simply be stale, but a set-up fault (wrong project, a missing
    // module) lands here too, and without this line it looks like "signing in does nothing".
    if (process.env.NODE_ENV !== 'test') console.warn(JSON.stringify({ t: now(), level: 'warn', scope: 'auth', message: `Sign-in token rejected (${err?.code || err?.name || 'error'}): ${String(err?.message || err).slice(0, 300)}` }));
    return null;
  }
  if (!decoded?.uid) return null;
  return ensureUser(decoded);
}

export async function requireAuth(req, res, next) {
  try {
    const user = await currentUser(req);
    if (!user) return res.status(401).json({ error: 'Sign in to continue.' });
    req.user = user;
    next();
  } catch (err) { next(err); }
}

export async function updateProfile(userId, { name }) {
  if (name !== undefined) await C.users().update(userId, { name: String(name).trim().slice(0, 120) || null });
  profiles.delete(userId);
  return shape(userId, await C.users().get(userId));
}

/**
 * State-changing requests must carry a custom header, which cross-site forms cannot set.
 * Matters most with sign-in off, where any web page could otherwise post to the local workspace.
 */
export function csrfGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.headers['x-requested-with'] !== 'meridian') return res.status(403).json({ error: 'Request blocked (missing client header).' });
  next();
}
