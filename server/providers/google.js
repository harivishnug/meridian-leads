import { fetchRetry, ProviderError, Throttle } from '../http.js';
import { selectedSubs } from '../../shared/taxonomy.js';
import { boxAround, haversineKm } from '../normalize.js';

const ENDPOINT = 'https://places.googleapis.com/v1/places:searchText';
const throttle = new Throttle(150);

// Field mask = what we pay for. Reviews are only requested when a search needs them (higher SKU).
const BASE_FIELDS = ['id', 'displayName', 'formattedAddress', 'addressComponents', 'location', 'types', 'primaryType', 'primaryTypeDisplayName',
  'nationalPhoneNumber', 'internationalPhoneNumber', 'websiteUri', 'googleMapsUri', 'rating', 'userRatingCount', 'businessStatus',
  'regularOpeningHours'];
const fieldMask = (withReviews) => [...BASE_FIELDS, ...(withReviews ? ['reviews'] : [])].map((f) => `places.${f}`).concat('nextPageToken').join(',');

function explain(status, body) {
  const msg = body?.error?.message || '';
  const reason = body?.error?.details?.find?.((d) => d.reason)?.reason || body?.error?.status || '';
  if (/API key not valid|API_KEY_INVALID/i.test(msg + reason)) return ['invalid_key', 'Google rejected the API key. Check that it was copied in full.'];
  if (/SERVICE_DISABLED|has not been used|is disabled/i.test(msg + reason)) return ['api_disabled', 'Places API (New) is not enabled for this key’s Google Cloud project. Enable “Places API (New)” and try again.'];
  if (/API_KEY_SERVICE_BLOCKED|API_KEY_HTTP_REFERRER_BLOCKED|API_KEY_IP_ADDRESS_BLOCKED|referer|IP address/i.test(msg + reason)) return ['key_restricted', 'The API key’s restrictions block this server. Allow “Places API (New)” and remove referrer restrictions (use IP restrictions for server keys).'];
  if (/billing/i.test(msg)) return ['billing', 'Billing is not enabled on the Google Cloud project that owns this key.'];
  if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(msg + reason)) return ['quota', 'Google quota reached for this key. Wait for the quota to reset or raise it in Google Cloud.'];
  return ['google_error', `Google Places responded ${status}${msg ? `: ${msg}` : ''}`];
}

async function call(apiKey, body, mask, signal) {
  await throttle.wait(signal);
  const res = await fetchRetry(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': mask },
    body: JSON.stringify(body),
  }, { retries: 3, timeoutMs: 20000, signal });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const [code, message] = explain(res.status, json);
    throw new ProviderError(message, { status: res.status, code, detail: json?.error?.message || null });
  }
  return json || {};
}

const component = (p, type, short = false) => {
  const c = p.addressComponents?.find((x) => x.types?.includes(type));
  return c ? (short ? c.shortText : c.longText) : null;
};
const pretty = (t) => (t ? t.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : null);

function toListing(p) {
  return {
    providerId: p.id,
    name: p.displayName?.text || null,
    category: p.primaryTypeDisplayName?.text || pretty(p.primaryType) || pretty(p.types?.[0]),
    types: p.types || [],
    address: p.formattedAddress || null,
    city: component(p, 'locality') || component(p, 'postal_town') || component(p, 'administrative_area_level_3'),
    region: component(p, 'administrative_area_level_1'),
    postalCode: component(p, 'postal_code'),
    countryCode: component(p, 'country', true),
    lat: p.location?.latitude ?? null, lng: p.location?.longitude ?? null,
    phone: p.internationalPhoneNumber || p.nationalPhoneNumber || null,
    website: p.websiteUri || null,
    mapsUrl: p.googleMapsUri || null,
    rating: typeof p.rating === 'number' ? p.rating : null,
    // The field was requested; when Google omits it the listing has no reviews.
    reviewCount: typeof p.userRatingCount === 'number' ? p.userRatingCount : 0,
    reviews: Array.isArray(p.reviews) ? p.reviews.map((r) => ({ rating: r.rating ?? null, publishedAt: r.publishTime || null, when: r.relativePublishTimeDescription || null, text: (r.text?.text || r.originalText?.text || '').slice(0, 400) })) : null,
    businessStatus: p.businessStatus || null,
    openNow: typeof p.regularOpeningHours?.openNow === 'boolean' ? p.regularOpeningHours.openNow : null,
    hours: p.regularOpeningHours?.weekdayDescriptions || null,
    social: {}, email: null, brand: null, startDate: null,
  };
}

export const googlePlaces = {
  id: 'google_places',
  name: 'Google Places API',
  kind: 'search',
  summary: 'Google Maps business listings through Google’s official Places API (New): ratings, review counts, phone numbers, websites and opening status.',
  requiresKey: true,
  envKey: 'GOOGLE_PLACES_API_KEY',
  capabilities: { ratings: true, reviewDates: true, status: true, openNow: true, estimate: false, perQueryCap: 60 },
  options: [
    { key: 'includeReviews', type: 'boolean', label: 'Always fetch review excerpts and dates', help: 'Uses a higher-priced Google SKU. Searches that filter on recent reviews fetch them regardless.', default: false },
    { key: 'language', type: 'text', label: 'Result language code', help: 'BCP-47 code such as en, es, de, fr.', default: 'en' },
  ],
  setup: [
    'Open Google Cloud Console and create or pick a project with billing enabled.',
    'In “APIs & Services → Library”, enable “Places API (New)”.',
    'In “APIs & Services → Credentials”, create an API key.',
    'Restrict the key to “Places API (New)”. For a server, use IP address restrictions rather than HTTP referrers.',
    'Paste the key below and select “Save and test”.',
  ],
  docsUrl: 'https://developers.google.com/maps/documentation/places/web-service/text-search',
  limits: 'Google gives 1,000 free requests a month for the phone, website and rating data this app needs, then charges about $35 per 1,000. Meridian stops at 1,000 by default so you are never charged. Each query returns at most 60 businesses (3 requests of 20), so 1,000 requests is about 330 queries. Meridian runs one query per area and search phrase.',

  async validate({ secret }) {
    if (!secret) throw new ProviderError('Add an API key first.', { code: 'missing_key' });
    await call(secret, { textQuery: 'cafe', pageSize: 1 }, 'places.id', null);
    return 'Key accepted by Places API (New).';
  },

  plan(config, areas) {
    const phrases = new Map();
    for (const s of selectedSubs(config.industries)) if (!phrases.has(s.phrase)) phrases.set(s.phrase, { phrase: s.phrase, gtype: s.gtype, industryId: s.category.id, industryLabel: s.category.label });
    for (const k of config.keywords.custom) if (!phrases.has(k)) phrases.set(k, { phrase: k, gtype: null, industryId: null, industryLabel: k });
    const tasks = [];
    for (const area of areas) {
      const cells = [];
      if (area.radiusKm && area.lat != null) {
        const box = boxAround(area.lat, area.lng, area.radiusKm);
        const n = config.options.coverage === 'deep' ? 3 : 1;
        const dLat = (box.north - box.south) / n, dLng = (box.east - box.west) / n;
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) cells.push({ south: box.south + i * dLat, north: box.south + (i + 1) * dLat, west: box.west + j * dLng, east: box.west + (j + 1) * dLng });
      } else cells.push(null);
      for (const p of phrases.values()) cells.forEach((rect, i) => tasks.push({
        label: `${p.phrase} in ${area.label}${cells.length > 1 ? ` (cell ${i + 1}/${cells.length})` : ''}`,
        payload: { ...p, area, rect, textQuery: area.text ? `${p.phrase} in ${area.text}` : p.phrase },
      }));
    }
    return tasks;
  },

  async *search(payload, ctx) {
    const { secret, options, config, signal } = ctx;
    const withReviews = Boolean(options.includeReviews || config.reviews.recentMonths);
    const mask = fieldMask(withReviews);
    const body = { textQuery: payload.textQuery, pageSize: 20, languageCode: options.language || 'en', regionCode: payload.area.countryCode };
    if (payload.rect) body.locationRestriction = { rectangle: { low: { latitude: payload.rect.south, longitude: payload.rect.west }, high: { latitude: payload.rect.north, longitude: payload.rect.east } } };
    if (config.reviews.minRating) body.minRating = Math.floor(config.reviews.minRating * 2) / 2;
    if (config.business.status === 'open_now') body.openNow = true;
    if (payload.gtype) body.includedType = payload.gtype;

    let token = ctx.cursor || null;
    for (let page = 0; page < 3; page++) {
      let json;
      try {
        json = await call(secret, token ? { ...body, pageToken: token } : body, mask, signal);
      } catch (err) {
        // An unsupported type must not sink the query; fall back to the text query alone.
        if (body.includedType && err.status === 400 && /type/i.test(err.detail || '')) { delete body.includedType; ctx.log('warn', `Type "${payload.gtype}" not accepted; retrying by text only`); page--; continue; }
        if (token && err.status === 400) { token = null; page = -1; ctx.log('warn', 'Page token expired; restarting query'); continue; }
        throw err;
      }
      ctx.usage('text_search', 1);
      let items = (json.places || []).map(toListing);
      const a = payload.area;
      if (a.radiusKm && a.lat != null) items = items.filter((it) => it.lat == null || haversineKm(a.lat, a.lng, it.lat, it.lng) <= a.radiusKm * 1.05);
      token = json.nextPageToken || null;
      yield { items, cursor: token };
      if (!token) break;
    }
  },
};
