import express from 'express';
import helmet from 'helmet';
import compression from 'compression';
import path from 'node:path';
import fs from 'node:fs';
import { PORT, HOST, ROOT, IS_PROD, IS_TEST, SERVERLESS, COOKIE_SECURE, REQUIRE_LOGIN, FIREBASE } from './config.js';
import { api } from './routes.js';
import { log, flushUsage } from './log.js';
import { markInterrupted } from './pipeline.js';
import { startScheduler } from './scheduler.js';
import { ready, backendName, projectId } from './store.js';
import { webConfig } from './auth.js';

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
// HTTPS-only protections (HSTS, upgrading sub-requests) are enabled together with COOKIE_SECURE,
// so a plain-HTTP deployment on a private network keeps working.
app.use(helmet({
  hsts: COOKIE_SECURE,
  contentSecurityPolicy: { directives: {
    'img-src': ["'self'", 'data:'], 'font-src': ["'self'", 'data:'], 'upgrade-insecure-requests': COOKIE_SECURE ? [] : null,
    // Firebase sign-in (email/password and the Google pop-up) talks to Google from the browser: its API endpoints,
    // the helper script the pop-up flow loads, and the hidden iframe served from your Firebase auth domain.
    ...(REQUIRE_LOGIN ? {
      'connect-src': ["'self'", 'https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com'],
      'script-src': ["'self'", 'https://apis.google.com'],
      'frame-src': ["'self'", `https://${FIREBASE.authDomain || `${FIREBASE.projectId}.firebaseapp.com`}`, 'https://accounts.google.com'],
    } : {}),
  } },
}));
app.use(compression());
app.use(express.json({ limit: '1mb' }));

// Request log: one line per API call with latency (stdout only, to keep the in-app log readable).
app.use('/api', (req, res, next) => {
  const start = performance.now();
  res.on('finish', () => {
    if (IS_TEST || (req.method === 'GET' && res.statusCode < 400)) return;
    console.log(JSON.stringify({ t: new Date().toISOString(), level: res.statusCode >= 500 ? 'error' : 'info', scope: 'http', method: req.method, path: req.path, status: res.statusCode, ms: Math.round(performance.now() - start) }));
  });
  next();
});

app.use('/api', api);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

const dist = path.join(ROOT, 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { maxAge: IS_PROD ? '1h' : 0, index: false }));
  // Single-page app: any GET for a page (not a missing file) gets the app shell.
  app.use((req, res, next) => (['GET', 'HEAD'].includes(req.method) && !path.extname(req.path) ? res.sendFile(path.join(dist, 'index.html')) : next()));
  app.use((req, res) => res.status(404).type('text').send('Not found'));
}

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : err.type === 'entity.parse.failed' ? 400 : err.name === 'ProviderError' || err.retryable !== undefined ? 502 : 500;
  if (status >= 500) log('error', 'http', `${req.method} ${req.path}: ${err.stack || err.message}`, null, req.user?.id);
  res.status(status).json({ error: status >= 500 && !err.code ? 'Something went wrong on the server. The error was logged.' : err.message, code: err.code || undefined });
});

// On Vercel the app is called once per request (api/index.js): nothing listens, repeating searches are not started,
// and a fresh start does not mark searches interrupted, because fresh starts happen all the time there.
if (!IS_TEST && !SERVERLESS) {
  try {
    await ready(); // fail fast, with a readable reason, when Firebase is not set up
    await markInterrupted();
  } catch (err) {
    console.error(`\nCannot reach the database (${backendName}): ${err.message}\n`);
    process.exit(1);
  }
  const server = app.listen(PORT, HOST, () => {
    log('info', 'server', `Meridian API listening on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT} (sign-in ${REQUIRE_LOGIN ? 'required' : 'off'}, database: ${backendName}${projectId ? ` ${projectId}` : ''})`);
    if (REQUIRE_LOGIN && !webConfig()) log('error', 'server', 'REQUIRE_LOGIN=true but FIREBASE_WEB_API_KEY and FIREBASE_PROJECT_ID are not both set, so nobody can sign in. See "Firebase setup" in the README.');
    if (!REQUIRE_LOGIN && !['127.0.0.1', 'localhost', '::1'].includes(HOST)) log('warn', 'server', `Sign-in is off but the server listens on ${HOST}: anyone who can reach it can use your leads and API keys. Set REQUIRE_LOGIN=true.`);
  });
  // Usage counters wait in memory for up to half a minute (see log.js): write them before the process goes.
  const stop = () => { flushUsage().finally(() => server.close(() => process.exit(0))); setTimeout(() => process.exit(0), 3000).unref(); };
  startScheduler(); // re-runs searches that are set to repeat
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
  process.on('unhandledRejection', (err) => log('error', 'server', `Unhandled rejection: ${err?.stack || err}`));
}
