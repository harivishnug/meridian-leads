// Google Maps results (ratings, review counts, phone, website) through two third-party search-result services
// that have free tiers and need no payment card: SerpApi (250 searches a month) and Serper (2,500 one-off credits).
//
// These are not official Google APIs. The services collect Google's public results on their own infrastructure
// and return them as JSON; Meridian only calls their APIs. They are optional and off until a key is added.
import { fetchRetry, ProviderError, Throttle } from '../http.js';
import { selectedSubs } from '../../shared/taxonomy.js';
import { haversineKm } from '../normalize.js';

const zoomFor = (km) => (km <= 3 ? 14 : km <= 8 ? 13 : km <= 18 ? 12 : km <= 40 ? 11 : 10);
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** City, region and postal code from a one-line address such as "2417 North Fwy, Houston, TX 77009". Best effort. */
export function addressParts(address) {
  const parts = String(address || '').split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return {};
  const us = /^([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/.exec(parts.at(-1));
  if (us && parts.length >= 3) return { city: parts.at(-2), region: us[1], postalCode: us[2] };
  // "Leeds LS1 4AB", "10115 Berlin": keep the words, drop tokens that contain digits.
  const tail = parts.at(-1).split(/\s+/).filter((w) => !/\d/.test(w)).join(' ');
  const postal = parts.at(-1).split(/\s+/).filter((w) => /\d/.test(w)).join(' ') || null;
  return { city: tail || (parts.length >= 3 ? parts.at(-2) : null), postalCode: postal };
}

function statusFrom(text, hasHours) {
  const t = String(text || '');
  if (/permanently closed/i.test(t)) return 'CLOSED_PERMANENTLY';
  if (/temporarily closed/i.test(t)) return 'CLOSED_TEMPORARILY';
  return t || hasHours ? 'OPERATIONAL' : null;
}
const hoursList = (h) => (h && typeof h === 'object' && !Array.isArray(h) ? Object.entries(h).map(([d, v]) => `${d[0].toUpperCase()}${d.slice(1)}: ${v}`) : Array.isArray(h) ? h.map(String) : null);
const mapsUrl = (placeId, cid) => (placeId ? `https://www.google.com/maps/place/?q=place_id:${placeId}` : cid ? `https://www.google.com/maps?cid=${cid}` : null);

/** One SerpApi `local_results` entry → the common listing shape. Exported for tests. */
export function fromSerpApi(r) {
  const cid = clean(r.data_cid);
  return {
    providerId: clean(r.place_id) || clean(r.data_id) || cid, name: clean(r.title),
    category: clean(r.type) || clean(r.types?.[0]), types: Array.isArray(r.types) ? r.types : [],
    address: clean(r.address), ...addressParts(r.address), countryCode: null,
    lat: num(r.gps_coordinates?.latitude), lng: num(r.gps_coordinates?.longitude),
    phone: clean(r.phone), website: clean(r.website), email: null, mapsUrl: mapsUrl(clean(r.place_id), cid),
    rating: num(r.rating), reviewCount: num(r.reviews) ?? 0, reviews: null, // Google omits both when a place has no reviews
    businessStatus: statusFrom(r.open_state, Boolean(r.operating_hours || r.hours)), openNow: null, hours: hoursList(r.operating_hours),
    social: {}, brand: null, startDate: null,
    refs: { google: { placeId: clean(r.place_id), dataId: clean(r.data_id), cid } },
  };
}
/** One Serper `places` entry → the common listing shape. Field names are read tolerantly. Exported for tests. */
export function fromSerper(p) {
  const cid = clean(String(p.cid ?? '')) || null;
  const placeId = clean(p.placeId) || clean(p.place_id);
  return {
    providerId: placeId || cid || clean(p.fid), name: clean(p.title),
    category: clean(p.type) || clean(p.category) || clean(p.types?.[0]), types: Array.isArray(p.types) ? p.types : [],
    address: clean(p.address), ...addressParts(p.address), countryCode: null,
    lat: num(p.latitude), lng: num(p.longitude),
    phone: clean(p.phoneNumber) || clean(p.phone), website: clean(p.website), email: null, mapsUrl: mapsUrl(placeId, cid),
    rating: num(p.rating), reviewCount: num(p.ratingCount ?? p.reviewsCount ?? p.reviews) ?? 0, reviews: null,
    businessStatus: statusFrom(p.openState, Boolean(p.openingHours)), openNow: null, hours: hoursList(p.openingHours),
    social: {}, brand: null, startDate: null,
    refs: { google: { placeId, cid, fid: clean(p.fid) } },
  };
}
// `replied` is true when the owner answered the review. Both services put the answer under `response`.
const ownerReply = (r) => (r.response && typeof r.response === 'object' ? r.response : null);
const toReview = (r) => ({
  rating: num(r.rating), publishedAt: clean(r.iso_date) || clean(r.isoDate) || null, when: clean(r.date), text: (clean(r.snippet) || clean(r.text) || '').slice(0, 400),
  replied: Boolean(ownerReply(r) && (clean(ownerReply(r).snippet) || clean(ownerReply(r).text) || clean(ownerReply(r).date))),
  repliedAt: clean(ownerReply(r)?.iso_date) || clean(ownerReply(r)?.isoDate) || null,
});

/** Search phrases for a config: one per selected subcategory plus custom phrases . */
function phrasesOf(config) {
  const out = new Map();
  for (const s of selectedSubs(config.industries)) if (!out.has(s.phrase)) out.set(s.phrase, { phrase: s.phrase, industryId: s.category.id, industryLabel: s.category.label });
  for (const k of config.keywords.custom) if (!out.has(k)) out.set(k, { phrase: k, industryId: null, industryLabel: k });
  return [...out.values()];
}
function planMaps(config, areas, pages) {
  const tasks = [];
  for (const area of areas) for (const p of phrasesOf(config)) {
    const ll = area.lat != null && area.radiusKm ? `@${area.lat},${area.lng},${zoomFor(area.radiusKm)}z` : null;
    tasks.push({ label: `${p.phrase} in ${area.label}`, payload: { ...p, area, ll, q: area.text ? `${p.phrase} in ${area.text}` : p.phrase, pages } });
  }
  return tasks;
}
const withinArea = (items, a) => (a.radiusKm && a.lat != null ? items.filter((it) => it.lat == null || haversineKm(a.lat, a.lng, it.lat, it.lng) <= a.radiusKm * 1.25) : items);
const pagesOf = (payload, config) => Math.min(3, Math.max(1, Number(payload.pages) || Number(config?.enrich?.ratingsPages) || 1));

const NOTE = 'Not an official Google API: this service collects Google’s public Maps results and returns them as data. Google’s terms do not allow automated collection, so using it is your decision.';
const CAPS = { ratings: true, reviewDates: true, status: true, openNow: false, estimate: false, perQueryCap: 60 };
const CAN = { ratings: true, webLookup: true, reviews: true };

// ---------------------------------------------------------------- SerpApi
const serpThrottle = new Throttle(1300); // the free plan allows 50 searches an hour; stay well-mannered
async function serpapiGet(path, params, secret, signal) {
  if (!secret) throw new ProviderError('Add a SerpApi key first.', { code: 'missing_key' });
  await serpThrottle.wait(signal);
  const qs = new URLSearchParams({ ...params, api_key: secret });
  let res;
  try { res = await fetchRetry(`https://serpapi.com/${path}?${qs}`, {}, { retries: 2, timeoutMs: 45000, signal }); } catch (err) {
    if (err.status === 429) throw new ProviderError('SerpApi’s hourly limit was reached (the free plan allows 50 searches an hour). Resume the search later.', { status: 429, code: 'rate_limited', retryable: true });
    throw err;
  }
  const json = await res.json().catch(() => null);
  const msg = json?.error || '';
  if (/hasn't returned any results|no results/i.test(msg)) return { empty: true };
  if (res.status === 401 || /invalid api key/i.test(msg)) throw new ProviderError('SerpApi rejected the API key. Check that it was copied in full.', { status: 401, code: 'invalid_key' });
  if (/run out of searches|plan.*(limit|exceed)|searches.*(left|exhaust)/i.test(msg)) throw new ProviderError('SerpApi’s free searches for this month are used up. They reset next month.', { status: 429, code: 'quota' });
  if (!res.ok || msg) throw new ProviderError(`SerpApi responded ${res.status}${msg ? `: ${msg}` : ''}`, { status: res.status, code: 'serp_error', retryable: res.status >= 500 });
  return json || {};
}

export const serpapi = {
  id: 'serpapi',
  name: 'Google Maps via SerpApi',
  kind: 'search',
  summary: 'Google Maps ratings, review counts, phone numbers and websites through SerpApi. Free plan: 250 searches a month, no card. One search returns up to 20 businesses, so the free plan covers about 5,000 rated businesses a month.',
  requiresKey: true,
  envKey: 'SERPAPI_KEY',
  capabilities: CAPS, can: CAN,
  options: [],
  setup: [
    'Create a free account at serpapi.com (email only, no card).',
    'Copy “Your Private API Key” from the dashboard.',
    'Paste it below and choose “Save and test”. The test reads your remaining searches and does not use one.',
  ],
  docsUrl: 'https://serpapi.com/google-maps-api',
  limits: `Free plan: 250 searches a month, 50 an hour. Meridian stops at your monthly budget (Usage and budgets). ${NOTE}`,

  async validate({ secret }) {
    const a = await serpapiGet('account.json', {}, secret, null);
    const left = a.total_searches_left ?? a.plan_searches_left;
    return `Key accepted${a.plan_name ? ` (${a.plan_name})` : ''}${left != null ? `: ${left} searches left this month` : ''}.`;
  },
  plan: (config, areas, { pages = 1 } = {}) => planMaps(config, areas, pages),

  async *search(payload, ctx) {
    const pages = pagesOf(payload, ctx.config);
    for (let page = 0; page < pages; page++) {
      const json = await serpapiGet('search.json', { engine: 'google_maps', type: 'search', q: payload.q, hl: 'en', start: page * 20, ...(payload.ll ? { ll: payload.ll } : {}) }, ctx.secret, ctx.signal);
      ctx.usage('maps_search', 1);
      const raw = Array.isArray(json.local_results) ? json.local_results : json.place_results ? [json.place_results] : [];
      const items = withinArea(raw.map(fromSerpApi).filter((x) => x.name && x.providerId), payload.area);
      yield { items, cursor: null };
      if (json.empty || raw.length < 20 || !json.serpapi_pagination?.next) break;
    }
  },
  /** Newest reviews for a Google place. One search. */
  async reviews(ref, ctx) {
    if (!ref?.dataId && !ref?.placeId) throw new ProviderError('No Google place reference for this business.', { code: 'no_ref' });
    const json = await serpapiGet('search.json', { engine: 'google_maps_reviews', sort_by: 'newestFirst', hl: 'en', ...(ref.dataId ? { data_id: ref.dataId } : { place_id: ref.placeId }) }, ctx.secret, ctx.signal);
    ctx.usage('reviews', 1);
    return { reviews: (json.reviews || []).slice(0, 10).map(toReview), rating: num(json.place_info?.rating), reviewCount: num(json.place_info?.reviews) };
  },
  /** A plain web search, optionally limited to one site. One search. */
  async webSearch({ text, site }, ctx) {
    const json = await serpapiGet('search.json', { engine: 'google', q: site ? `${text} site:${site}` : text, num: 8, hl: 'en' }, ctx.secret, ctx.signal);
    ctx.usage('web_search', 1);
    return (json.organic_results || []).map((r) => ({ url: r.link, title: r.title || '', text: r.snippet || '' }));
  },
};

// ---------------------------------------------------------------- Serper
const serperThrottle = new Throttle(350);
async function serperCall(path, body, secret, signal) {
  if (!secret) throw new ProviderError('Add a Serper key first.', { code: 'missing_key' });
  await serperThrottle.wait(signal);
  const res = await fetchRetry(`https://google.serper.dev/${path}`, {
    method: body ? 'POST' : 'GET', headers: { 'X-API-KEY': secret, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  }, { retries: 2, timeoutMs: 40000, signal });
  const json = await res.json().catch(() => null);
  const msg = json?.message || '';
  if (res.status === 401 || res.status === 403) throw new ProviderError('Serper rejected the API key. Check that it was copied in full.', { status: res.status, code: 'invalid_key' });
  if (/not enough credits|out of credits|insufficient/i.test(msg)) throw new ProviderError('Your Serper credits are used up. The free credits are a one-off allowance.', { status: 402, code: 'quota' });
  if (!res.ok) throw new ProviderError(`Serper responded ${res.status}${msg ? `: ${msg}` : ''}`, { status: res.status, code: 'serp_error', retryable: res.status >= 500 });
  return json || {};
}

export const serper = {
  id: 'serper',
  name: 'Google Maps via Serper',
  kind: 'search',
  summary: 'The same Google Maps data through Serper. Free: 2,500 credits when you sign up, no card. A Maps search costs about 3 credits and returns up to 20 businesses. The credits are a one-off allowance, not monthly.',
  requiresKey: true,
  envKey: 'SERPER_API_KEY',
  capabilities: CAPS, can: CAN,
  options: [],
  setup: [
    'Create a free account at serper.dev (email only, no card).',
    'Copy your API key from the dashboard.',
    'Paste it below and choose “Save and test”. The test reads your credit balance and does not spend any.',
  ],
  docsUrl: 'https://serper.dev',
  limits: `2,500 free credits once. With no card on the account, it simply stops when they run out. Meridian counts the credits each request reports. ${NOTE}`,

  async validate({ secret }) {
    const a = await serperCall('account', null, secret, null);
    return `Key accepted${a.balance != null ? `: ${a.balance} credits left` : ''}.`;
  },
  plan: (config, areas, { pages = 1 } = {}) => planMaps(config, areas, pages),

  async *search(payload, ctx) {
    const pages = pagesOf(payload, ctx.config);
    for (let page = 1; page <= pages; page++) {
      const json = await serperCall('maps', { q: payload.q, hl: 'en', page, ...(payload.ll ? { ll: payload.ll } : {}) }, ctx.secret, ctx.signal);
      ctx.usage('maps_search', num(json.credits) || 3);
      const raw = Array.isArray(json.places) ? json.places : [];
      yield { items: withinArea(raw.map(fromSerper).filter((x) => x.name && x.providerId), payload.area), cursor: null };
      if (raw.length < 20) break;
    }
  },
  async reviews(ref, ctx) {
    if (!ref?.placeId && !ref?.cid && !ref?.fid) throw new ProviderError('No Google place reference for this business.', { code: 'no_ref' });
    const json = await serperCall('reviews', { sortBy: 'newest', hl: 'en', ...(ref.placeId ? { placeId: ref.placeId } : ref.cid ? { cid: ref.cid } : { fid: ref.fid }) }, ctx.secret, ctx.signal);
    ctx.usage('reviews', num(json.credits) || 1);
    return { reviews: (json.reviews || []).slice(0, 10).map(toReview), rating: num(json.rating), reviewCount: num(json.ratingCount) };
  },
  async webSearch({ text, site }, ctx) {
    const json = await serperCall('search', { q: site ? `${text} site:${site}` : text, num: 8, hl: 'en' }, ctx.secret, ctx.signal);
    ctx.usage('web_search', num(json.credits) || 1);
    return (json.organic || []).map((r) => ({ url: r.link, title: r.title || '', text: r.snippet || '' }));
  },
};
