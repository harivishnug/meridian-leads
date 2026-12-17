// Enrichment sources: they add facts to businesses a search has already found.
//   tavily   – web search (free monthly credits, no card) used to look up missing Instagram profiles
//   fsqOpen  – Foursquare's open places dataset (no key), matched for Instagram, X and Facebook handles
import { fetchRetry, ProviderError, Throttle } from '../http.js';
import { query } from '../duck.js';
import { boxAround } from '../normalize.js';

const tavilyThrottle = new Throttle(300);
async function tavilyCall(path, body, secret, signal) {
  if (!secret) throw new ProviderError('Add a Tavily key first.', { code: 'missing_key' });
  await tavilyThrottle.wait(signal);
  const res = await fetchRetry(`https://api.tavily.com/${path}`, {
    method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${secret}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  }, { retries: 2, timeoutMs: 40000, signal });
  const json = await res.json().catch(() => null);
  const msg = json?.detail?.error || (typeof json?.detail === 'string' ? json.detail : '') || json?.error || '';
  if (res.status === 401 || res.status === 403) throw new ProviderError('Tavily rejected the API key. Check that it was copied in full.', { status: res.status, code: 'invalid_key' });
  if (res.status === 432 || res.status === 433 || /limit|credits|quota/i.test(msg)) throw new ProviderError('Tavily’s free credits for this month are used up. They reset on the first of the month.', { status: 429, code: 'quota' });
  if (!res.ok) throw new ProviderError(`Tavily responded ${res.status}${msg ? `: ${msg}` : ''}`, { status: res.status, code: 'tavily_error', retryable: res.status >= 500 });
  return json || {};
}

export const tavily = {
  id: 'tavily',
  name: 'Tavily web search',
  kind: 'enrichment',
  summary: 'Looks up the Instagram profile of leads that do not link to one, by searching the web for the business name and city. Free plan: 1,000 lookups a month, no card.',
  requiresKey: true,
  envKey: 'TAVILY_API_KEY',
  capabilities: {}, can: { webLookup: true },
  options: [],
  setup: [
    'Create a free account at tavily.com (email only, no card).',
    'Copy your API key (it starts with “tvly-”).',
    'Paste it below and choose “Save and test”. The test reads your usage and does not spend a credit.',
  ],
  docsUrl: 'https://docs.tavily.com',
  limits: 'Free plan: 1,000 credits a month. One lookup uses one credit. Meridian only accepts a profile whose name clearly matches the business, and marks it as found by web search.',

  async validate({ secret }) {
    const u = await tavilyCall('usage', null, secret, null);
    const used = u.account?.plan_usage ?? u.key?.usage, limit = u.account?.plan_limit ?? u.key?.limit;
    return `Key accepted${used != null && limit != null ? `: ${used} of ${limit} credits used this month` : ''}.`;
  },
  async webSearch({ text, site }, ctx) {
    const json = await tavilyCall('search', { query: site ? `${text} ${site.split('.')[0]}` : text, search_depth: 'basic', max_results: 6, ...(site ? { include_domains: [site] } : {}) }, ctx.secret, ctx.signal);
    ctx.usage('web_search', 1);
    return (json.results || []).map((r) => ({ url: r.url, title: r.title || '', text: r.content || '' }));
  },
};

// A public, geographically partitioned copy of Foursquare OS Places (Apache 2.0). Foursquare's own current
// releases need an account; this mirror does not, but it is a snapshot from December 2024.
const FSQ_FILES = 's3://fused/fsq-os-places/2024-12-03/places/*.parquet';
export const FSQ_SNAPSHOT = 'December 2024';

export const fsqOpen = {
  id: 'fsq_open',
  name: 'Foursquare open places',
  kind: 'enrichment',
  defaultOn: true,
  summary: `Matches the businesses a search finds against Foursquare’s open places dataset and adds Instagram, X and Facebook handles and emails where Foursquare has them. No account or key. The public copy is a ${FSQ_SNAPSHOT} snapshot, and only a small share of places carry an Instagram handle.`,
  requiresKey: false,
  capabilities: {}, can: { socialMatch: true },
  options: [],
  setup: [
    'Nothing to configure. It runs once per search area after the listings are in, and takes about 10 to 20 seconds per city.',
    'It only applies to city, postal-code and custom areas, not whole regions or countries.',
  ],
  docsUrl: 'https://docs.foursquare.com/data-products/docs/places-os-data-schema',
  limits: `Data © Foursquare Labs, Apache 2.0, ${FSQ_SNAPSHOT} snapshot from the source.coop mirror. Handles can be out of date.`,

  async validate() {
    const rows = await query(`SELECT count(*) AS n FROM read_parquet('${FSQ_FILES}') WHERE bbox.xmin BETWEEN -95.40 AND -95.39 AND bbox.ymin BETWEEN 29.75 AND 29.76`, AbortSignal.timeout(120000), 'the Foursquare open dataset');
    return `Foursquare open places reachable (${rows[0].n} places in the test area, ${FSQ_SNAPSHOT} snapshot).`;
  },
  /** Places in an area that carry at least one social handle. */
  async handles(area, signal) {
    if (!(area.radiusKm && area.lat != null)) return [];
    const b = boxAround(area.lat, area.lng, area.radiusKm);
    return query(`SELECT name, latitude AS lat, longitude AS lng, tel, instagram, twitter, facebook_id, email
FROM read_parquet('${FSQ_FILES}')
WHERE bbox.xmin BETWEEN ${b.west} AND ${b.east} AND bbox.ymin BETWEEN ${b.south} AND ${b.north}
  AND date_closed IS NULL AND name IS NOT NULL AND (instagram IS NOT NULL OR twitter IS NOT NULL OR facebook_id IS NOT NULL)
LIMIT 150000`, signal, 'the Foursquare open dataset');
  },
};
