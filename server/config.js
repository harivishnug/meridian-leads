import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';

export const ROOT = path.resolve(import.meta.dirname, '..');

// Minimal .env loader (no dependency): KEY=VALUE lines, existing env wins.
// Tests never read .env: it points at the real database and sign-in settings, and a test run must not touch either.
const envFile = path.join(ROOT, '.env');
const skipDotenv = process.env.NODE_ENV === 'test' || process.env.MERIDIAN_NO_DOTENV === '1';
if (!skipDotenv && fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    const value = m[2].replace(/^["']|["']$/g, '');
    if (process.env[m[1]] === undefined && value !== '') process.env[m[1]] = value;
  }
}

export const IS_PROD = process.env.NODE_ENV === 'production';
export const IS_TEST = process.env.NODE_ENV === 'test';
// On Vercel the app runs as short-lived functions (api/index.js, and "Hosting on Vercel" in the README): the project
// folder is read-only, the address is public, and nothing runs between requests.
export const SERVERLESS = Boolean(process.env.VERCEL);
// A search keeps working after the request that started it has been answered, which a Vercel function cannot do.
// So the hosted copy is for looking at what was shared: the search pages are switched off there, not removed.
export const SEARCH_ENABLED = process.env.SEARCH_ENABLED ? process.env.SEARCH_ENABLED === 'true' : !SERVERLESS;

// ---- Firebase ----
// Cloud Firestore is the database; Firebase Authentication handles accounts when REQUIRE_LOGIN=true.
// The server talks to Firebase with the Admin SDK, using one of (first match wins):
//   FIREBASE_SERVICE_ACCOUNT_JSON  the service-account key as JSON, or base64 of it (handy for containers)
//   GOOGLE_APPLICATION_CREDENTIALS path to the key file (relative paths resolve from the project root)
//   Application Default Credentials (Cloud Run, GCE, `gcloud auth application-default login`)
//   FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST for the local emulators (no credentials needed)
if (process.env.GOOGLE_APPLICATION_CREDENTIALS && !path.isAbsolute(process.env.GOOGLE_APPLICATION_CREDENTIALS)) {
  process.env.GOOGLE_APPLICATION_CREDENTIALS = path.resolve(ROOT, process.env.GOOGLE_APPLICATION_CREDENTIALS);
}
export const FIREBASE = {
  projectId: process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || null,
  serviceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON || null,
  // Public web-app settings, handed to the browser so it can sign users in. Not secrets.
  webApiKey: process.env.FIREBASE_WEB_API_KEY || null,
  authDomain: process.env.FIREBASE_AUTH_DOMAIN || null,
  appId: process.env.FIREBASE_APP_ID || null,
};
// 'firestore' (default), 'hybrid' or 'memory'.
//   hybrid: search data (searches, results, found businesses, usage, caches) lives in DATA_DIR/local-store.db on this
//           machine; accounts, settings, the pipeline and shared searches stay in Firestore. See server/localstore.js.
//   memory: everything in RAM, lost on restart: tests and quick trials only.
// Tests always use memory, whatever the environment says, so they can never write to a real database.
export const STORE = IS_TEST ? 'memory' : process.env.STORE || 'firestore';
// How long a collection read from the database is served from memory before it is read again. The server is the
// only writer of its own data, so this is a safety net, and every refresh re-reads whole collections: keep it long.
export const CACHE_TTL_MINUTES = Math.max(1, Number(process.env.CACHE_TTL_MINUTES) || 360);
// API_PORT wins so that dev tools which inject PORT for the web server do not move the API.
export const PORT = Number(process.env.API_PORT || process.env.PORT || 8787);
export const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || (SERVERLESS ? path.join(os.tmpdir(), 'meridian') : 'data'));
if (!IS_TEST) fs.mkdirSync(DATA_DIR, { recursive: true });

function loadSecret() {
  if (process.env.APP_SECRET && process.env.APP_SECRET.length >= 16) return process.env.APP_SECRET;
  if (IS_TEST) return 'test-secret-test-secret-test-secret';
  const file = path.join(DATA_DIR, '.app-secret');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, secret, { mode: 0o600 });
  if (IS_PROD) console.warn('[config] APP_SECRET is not set; generated one in DATA_DIR/.app-secret. Set APP_SECRET explicitly for production.');
  if (SERVERLESS) console.warn('[config] On Vercel that folder is temporary: provider API keys saved here cannot be read back after a restart. Set APP_SECRET in the project settings.');
  return secret;
}

export const APP_SECRET = loadSecret();
export const CONTACT_EMAIL = process.env.CONTACT_EMAIL || '';
export const USER_AGENT = `MeridianLeads/1.0 (business lead research${CONTACT_EMAIL ? `; ${CONTACT_EMAIL}` : ''})`;
// Used when auditing business websites: a browser-compatible UA that still identifies the tool.
export const AUDIT_USER_AGENT = 'Mozilla/5.0 (compatible; MeridianSiteAudit/1.0; website quality check)';
// Fallback for hosts whose bot protection refuses any non-browser client that claims to be "Mozilla".
export const AUDIT_USER_AGENT_PLAIN = 'MeridianSiteAudit/1.0 (website quality check)';
// Sign-in is off by default: the app is a single local workspace. Set REQUIRE_LOGIN=true to use accounts
// (do this whenever the server is reachable by anyone but you).
// A hosted copy on Vercel is reachable by anyone, so sign-in cannot be switched off there.
export const REQUIRE_LOGIN = SERVERLESS || process.env.REQUIRE_LOGIN === 'true';
// Without sign-in the server only listens on this machine unless HOST says otherwise.
export const HOST = process.env.HOST || (REQUIRE_LOGIN ? '0.0.0.0' : '127.0.0.1');
export const ALLOW_REGISTRATION = process.env.ALLOW_REGISTRATION !== 'false';
export const COOKIE_SECURE = process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : SERVERLESS; // Vercel is always HTTPS
export const OVERPASS_ENDPOINTS = (process.env.OVERPASS_ENDPOINTS || 'https://overpass-api.de/api/interpreter,https://lz4.overpass-api.de/api/interpreter,https://z.overpass-api.de/api/interpreter')
  .split(',').map((s) => s.trim()).filter(Boolean);
