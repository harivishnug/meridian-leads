import { fetchRetry, ProviderError, Throttle, sleep } from '../http.js';
import { OVERPASS_ENDPOINTS, USER_AGENT } from '../config.js';
import { selectedSubs } from '../../shared/taxonomy.js';
import { socialFromHandle } from '../normalize.js';

const throttle = new Throttle(1500); // public Overpass servers ask for gentle, serial use
const BUSINESS_KEYS = ['craft', 'shop', 'office', 'amenity', 'healthcare', 'tourism', 'leisure'];
const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const pretty = (t) => t.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

function scopeOf(area) {
  if (area.radiusKm && area.lat != null) return { pre: '', scope: `(around:${Math.round(area.radiusKm * 1000)},${area.lat},${area.lng})` };
  if (area.areaId) return { pre: `area(${area.areaId})->.a;`, scope: '(area.a)' };
  if (area.bbox) return { pre: '', scope: `(${area.bbox.south},${area.bbox.west},${area.bbox.north},${area.bbox.east})` };
  throw new ProviderError(`No searchable boundary for ${area.label}`, { code: 'no_boundary' });
}

function buildQuery(payload, mode) {
  const { pre, scope } = scopeOf(payload.area);
  const parts = [];
  for (const f of payload.filters) {
    if (f.startsWith('name~')) parts.push(`nwr["name"~"${esc(f.slice(5))}",i][~"^(${BUSINESS_KEYS.join('|')})$"~"."]${scope};`);
    else { const [k, v] = f.split('='); parts.push(`nwr["${esc(k)}"="${esc(v)}"]["name"]${scope};`); }
  }
  const out = mode === 'count' ? 'out count;' : 'out center tags 4000;';
  return `[out:json][timeout:${mode === 'count' ? 40 : 90}];${pre}(${parts.join('')});${out}`;
}

const cooling = new Map(); // endpoint -> timestamp until which it is skipped (it returned an error page)

async function overpass(query, signal, log, { patience = 6 } = {}) {
  let lastErr;
  // Public instances are shared and often at capacity: back off, rotate mirrors, skip broken ones.
  for (let attempt = 0; attempt < patience; attempt++) {
    const healthy = OVERPASS_ENDPOINTS.filter((e) => (cooling.get(e) || 0) < Date.now());
    const pool = healthy.length ? healthy : OVERPASS_ENDPOINTS;
    const endpoint = pool[attempt % pool.length];
    await throttle.wait(signal);
    try {
      const res = await fetchRetry(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT, Accept: 'application/json' },
        body: `data=${encodeURIComponent(query)}`,
      }, { retries: 0, timeoutMs: 100000, signal });
      const text = await res.text();
      if (!res.ok) {
        if (res.status === 403 || res.status === 404) cooling.set(endpoint, Date.now() + 30 * 60e3);
        throw new ProviderError(res.status === 429 || res.status === 502 || res.status === 504 ? 'server at capacity' : `HTTP ${res.status}`, { status: res.status, retryable: true });
      }
      let json;
      try { json = JSON.parse(text); } catch {
        cooling.set(endpoint, Date.now() + 10 * 60e3); // an HTML error page: this mirror is unhealthy
        throw new ProviderError('mirror returned an error page', { retryable: true, code: 'busy' });
      }
      if (json.remark && /timed out|out of memory/i.test(json.remark)) throw new ProviderError('The area is too large for one OpenStreetMap query. Narrow the area or pick cities instead of a whole region.', { code: 'too_large' });
      return json;
    } catch (err) {
      if (err.code === 'cancelled' || err.code === 'too_large') throw err;
      lastErr = err;
      const why = [429, 502, 503, 504].includes(err.status) ? 'server at capacity' : err.message;
      lastErr = Object.assign(err, { message: why });
      log?.('warn', `OpenStreetMap attempt ${attempt + 1} of ${patience} failed (${new URL(endpoint).host}: ${why})`);
      if (attempt < patience - 1) await sleep(Math.min(30000, 4000 * 2 ** attempt), signal);
    }
  }
  throw new ProviderError(`OpenStreetMap’s public servers are at capacity right now (${lastErr?.message || 'no response'}). Try again in a few minutes; an interrupted search can be resumed.`, { code: 'busy', retryable: true, status: 503 });
}

function toListing(el) {
  const t = el.tags || {};
  const key = BUSINESS_KEYS.find((k) => t[k] && t[k] !== 'yes');
  const street = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
  const city = t['addr:city'] || t['addr:town'] || t['addr:suburb'] || null;
  const address = [street || t['addr:place'], city, t['addr:state'] || t['addr:province'], t['addr:postcode']].filter(Boolean).join(', ') || t['addr:full'] || null;
  const social = {};
  for (const [platform, keys] of Object.entries({ facebook: ['contact:facebook', 'facebook'], instagram: ['contact:instagram', 'instagram'], linkedin: ['contact:linkedin'], youtube: ['contact:youtube'], tiktok: ['contact:tiktok'], x: ['contact:twitter', 'twitter'], pinterest: ['contact:pinterest'] })) {
    for (const k of keys) { const s = socialFromHandle(platform, t[k]); if (s) { social[s.platform] = s.url; break; } }
  }
  const lat = el.lat ?? el.center?.lat ?? null, lng = el.lon ?? el.center?.lon ?? null;
  return {
    providerId: `${el.type}/${el.id}`,
    name: t.name || null,
    category: key ? pretty(t[key]) : null,
    types: BUSINESS_KEYS.filter((k) => t[k]).map((k) => `${k}=${t[k]}`),
    address, hasStreet: Boolean(street),
    city, region: t['addr:state'] || t['addr:province'] || null, postalCode: t['addr:postcode'] || null, countryCode: t['addr:country'] || null,
    lat, lng,
    phone: t.phone || t['contact:phone'] || t['contact:mobile'] || t.mobile || null,
    website: t.website || t['contact:website'] || t.url || null,
    email: t.email || t['contact:email'] || null,
    mapsUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
    rating: null, reviewCount: null, reviews: null, // OpenStreetMap carries no ratings
    businessStatus: null, openNow: null,
    hours: t.opening_hours ? [t.opening_hours] : null,
    social,
    brand: t.brand || t['brand:wikidata'] || null,
    startDate: t.start_date || null,
  };
}

export const osm = {
  id: 'osm',
  name: 'OpenStreetMap',
  kind: 'search',
  summary: 'Open business data from OpenStreetMap through the Overpass API. No account or key needed. Coverage varies by country and trade, and there are no ratings or reviews.',
  requiresKey: false,
  needsBoundary: true,
  capabilities: { ratings: false, reviewDates: false, status: false, openNow: false, estimate: true, perQueryCap: 4000 },
  options: [],
  setup: [
    'Nothing to configure: OpenStreetMap works as soon as you sign in.',
    'Public Overpass servers are shared and sometimes at capacity; searches retry automatically and can be resumed.',
    'For heavy use, run your own Overpass instance and set OVERPASS_ENDPOINTS in the server environment.',
  ],
  docsUrl: 'https://wiki.openstreetmap.org/wiki/Overpass_API',
  limits: 'Data © OpenStreetMap contributors (ODbL). Review and rating filters cannot be applied to this source.',

  async validate() {
    const json = await overpass('[out:json][timeout:10];node(1);out ids;', null, null, { patience: 2 });
    return `Overpass reachable (data as of ${json.osm3s?.timestamp_osm_base?.slice(0, 10) || 'unknown'}).`;
  },

  plan(config, areas) {
    const groups = new Map();
    for (const s of selectedSubs(config.industries)) {
      const g = groups.get(s.category.id) || { industryId: s.category.id, industryLabel: s.category.label, filters: new Set() };
      s.osm.forEach((f) => g.filters.add(f));
      groups.set(s.category.id, g);
    }
    for (const k of config.keywords.custom) groups.set(`kw:${k}`, { industryId: null, industryLabel: k, filters: new Set([`name~${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`]) });
    const tasks = [];
    for (const area of areas) for (const g of groups.values()) {
      if (!g.filters.size) continue;
      tasks.push({ label: `${g.industryLabel} in ${area.label}`, payload: { area, industryId: g.industryId, industryLabel: g.industryLabel, filters: [...g.filters] } });
    }
    return tasks;
  },

  async estimate(payload, ctx) {
    const json = await overpass(buildQuery(payload, 'count'), ctx.signal, ctx.log, { patience: 3 });
    ctx.usage('count_query', 1);
    return Number(json.elements?.[0]?.tags?.total) || 0;
  },

  async *search(payload, ctx) {
    const json = await overpass(buildQuery(payload, 'full'), ctx.signal, ctx.log);
    ctx.usage('overpass_query', 1);
    const items = (json.elements || []).filter((e) => e.tags?.name).map(toListing);
    yield { items, cursor: null };
  },
};
