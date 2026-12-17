import { C, now, parse } from '../store.js';
import { encrypt, decrypt, maskSecret } from '../auth.js';
import { fetchRetry, ProviderError, Throttle } from '../http.js';
import { log } from '../log.js';
import { IS_TEST } from '../config.js'; // tests never reach an external dataset unless they switch one on
import { googlePlaces } from './google.js';
import { osm } from './osm.js';
import { overture } from './overture.js';
import { serpapi, serper } from './serp.js';
import { tavily, fsqOpen } from './enrich.js';

const psiThrottle = new Throttle(400);

/** Optional enrichment: measured Lighthouse performance from Google PageSpeed Insights. */
export const pagespeed = {
  id: 'pagespeed',
  name: 'PageSpeed Insights',
  kind: 'enrichment',
  summary: 'Adds measured mobile performance (Lighthouse score, LCP, CLS) to website analysis. Without it, speed is judged from the server-side response time.',
  requiresKey: false,
  keyOptional: true,
  envKey: 'PAGESPEED_API_KEY',
  capabilities: {},
  options: [],
  setup: [
    'Works without a key at a low shared quota. For regular use, create a key:',
    'In Google Cloud Console, enable “PageSpeed Insights API” and create an API key.',
    'Paste the key below, switch the source on, and select “Save and test”.',
    'Each analysis takes 10–30 seconds per website, so searches finish later when this is on.',
  ],
  docsUrl: 'https://developers.google.com/speed/docs/insights/v5/get-started',
  limits: 'Free. Roughly 25,000 requests per day with a key.',
  async run(url, secret, signal) {
    await psiThrottle.wait(signal);
    const qs = new URLSearchParams({ url, strategy: 'mobile', category: 'performance' });
    if (secret) qs.set('key', secret);
    let res;
    try { res = await fetchRetry(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${qs}`, {}, { retries: 1, timeoutMs: 70000, signal }); } catch (err) {
      if (err.status === 429) throw new ProviderError(secret ? 'PageSpeed Insights quota reached for this key. Try again later.' : 'The shared no-key quota for PageSpeed Insights is used up. Add a free API key to use it reliably.', { status: 429, code: 'quota' });
      throw err;
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new ProviderError(json?.error?.message || `PageSpeed responded ${res.status}`, { status: res.status, code: res.status === 429 ? 'quota' : 'psi_error' });
    const lh = json.lighthouseResult;
    const audit = (id) => lh?.audits?.[id]?.numericValue ?? null;
    return {
      score: lh?.categories?.performance?.score != null ? Math.round(lh.categories.performance.score * 100) : null,
      lcpMs: audit('largest-contentful-paint'), fcpMs: audit('first-contentful-paint'), cls: audit('cumulative-layout-shift'), tbtMs: audit('total-blocking-time'),
    };
  },
  async validate({ secret }) {
    const r = await this.run('https://example.com', secret, null);
    return `PageSpeed Insights responded (example.com scored ${r.score ?? 'n/a'}).`;
  },
};

// Order matters: "Automatic" picks the first ready search source. Overture needs no key and no shared server.
// Each source may also declare abilities in `can`: ratings (Google ratings for a search), reviews (review text on demand),
// webLookup (web search for missing profiles), socialMatch (handles from an open dataset).
export const PROVIDERS = [googlePlaces, overture, serpapi, serper, osm, pagespeed, tavily, fsqOpen];
export const getProvider = (id) => PROVIDERS.find((p) => p.id === id) || null;

/** A user's stored configuration for a provider, with env fallback for the key. */
export async function providerConfig(userId, id) {
  const p = getProvider(id);
  const row = await C.providers(userId).get(id);
  const stored = decrypt(row?.secret_enc);
  const envSecret = p?.envKey ? process.env[p.envKey] || null : null;
  const secret = stored || envSecret;
  const defaults = Object.fromEntries((p?.options || []).map((o) => [o.key, o.default]));
  // Search providers that need no key are on by default; enrichment is opt-in unless it is free and keyless (defaultOn)
  // or its key was supplied through the environment.
  const enabled = row ? Boolean(row.enabled) : p?.defaultOn && !IS_TEST ? true : p?.kind === 'search' ? !p.requiresKey || Boolean(envSecret) : Boolean(p?.requiresKey && envSecret);
  return {
    secret, secretSource: stored ? 'app' : envSecret ? 'env' : null,
    options: { ...defaults, ...parse(row?.options, {}) },
    enabled,
    status: row?.status || (p?.requiresKey && !secret ? 'not_configured' : 'unverified'),
    statusMessage: row?.status_message || null, validatedAt: row?.validated_at || null,
    ready: enabled && (!p?.requiresKey || Boolean(secret)),
  };
}

export async function listProviders(userId) {
  return Promise.all(PROVIDERS.map(async (p) => {
    const cfg = await providerConfig(userId, p.id);
    return {
      id: p.id, name: p.name, kind: p.kind, summary: p.summary, requiresKey: p.requiresKey, keyOptional: Boolean(p.keyOptional),
      capabilities: p.capabilities, can: p.can || {}, optionFields: p.options, setup: p.setup, docsUrl: p.docsUrl, limits: p.limits, envKey: p.envKey || null,
      hasSecret: Boolean(cfg.secret), secretMasked: maskSecret(cfg.secret), secretSource: cfg.secretSource,
      options: cfg.options, enabled: cfg.enabled, ready: cfg.ready, status: cfg.status, statusMessage: cfg.statusMessage, validatedAt: cfg.validatedAt,
    };
  }));
}

export async function saveProviderConfig(userId, id, { secret, clearSecret, options, enabled }) {
  const p = getProvider(id);
  if (!p) throw Object.assign(new Error('Unknown data source.'), { status: 404 });
  const row = await C.providers(userId).get(id);
  const current = await providerConfig(userId, id);
  const secretEnc = clearSecret ? null : secret ? encrypt(String(secret).trim()) : row?.secret_enc || null;
  const secretChanged = Boolean(clearSecret || secret);
  await C.providers(userId).set(id, {
    secret_enc: secretEnc,
    options: JSON.stringify({ ...current.options, ...(options || {}) }),
    enabled: (enabled ?? current.enabled) ? 1 : 0,
    status: secretChanged ? 'unverified' : row?.status || 'unverified',
    status_message: secretChanged ? null : row?.status_message || null,
    validated_at: secretChanged ? null : row?.validated_at || null,
    updated_at: now(),
  });
  log('info', 'providers', `Data source ${id} updated`, { enabled: enabled ?? current.enabled, secretChanged }, userId);
}

export async function validateProvider(userId, id) {
  const p = getProvider(id);
  if (!p) throw Object.assign(new Error('Unknown data source.'), { status: 404 });
  const cfg = await providerConfig(userId, id);
  let status = 'ok', message;
  try { message = await p.validate(cfg); } catch (err) { status = 'error'; message = err.message; }
  const existing = await C.providers(userId).get(id);
  if (existing) await C.providers(userId).update(id, { status, status_message: message, validated_at: now() });
  else await C.providers(userId).set(id, { secret_enc: null, options: JSON.stringify(cfg.options), enabled: cfg.enabled ? 1 : 0, status, status_message: message, validated_at: now(), updated_at: now() });
  log(status === 'ok' ? 'info' : 'warn', 'providers', `Validation of ${id}: ${message}`, null, userId);
  return { status, message };
}

/** Pick the search provider for a config: an explicit choice, or the best ready one. */
export async function resolveSearchProvider(userId, requested) {
  const search = PROVIDERS.filter((p) => p.kind === 'search');
  if (requested && requested !== 'auto') {
    const p = search.find((x) => x.id === requested);
    if (!p) throw Object.assign(new Error('Unknown data source.'), { status: 400 });
    const cfg = await providerConfig(userId, p.id);
    if (!cfg.ready) throw Object.assign(new Error(`${p.name} is not set up. Add its key under Data sources, or choose another source.`), { status: 400, code: 'provider_not_ready' });
    return { provider: p, cfg };
  }
  for (const p of search) { const cfg = await providerConfig(userId, p.id); if (cfg.ready) return { provider: p, cfg }; }
  throw Object.assign(new Error('No data source is switched on. Enable one under Data sources.'), { status: 400, code: 'provider_not_ready' });
}

/**
 * The first ready source that has an ability (see `can`), honouring a preferred order.
 * Returns { provider, cfg } or null.
 */
export async function firstReady(userId, ability, { prefer = [], exclude = [] } = {}) {
  const order = [...prefer.map(getProvider).filter(Boolean), ...PROVIDERS.filter((p) => !prefer.includes(p.id))];
  for (const p of order) {
    if (!p.can?.[ability] || exclude.includes(p.id)) continue;
    const cfg = await providerConfig(userId, p.id);
    if (cfg.ready) return { provider: p, cfg };
  }
  return null;
}
