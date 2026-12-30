import { Country, State, City } from 'country-state-city';
import tzLookup from '@photostructure/tz-lookup';
import { C, now, parse, hashId } from './store.js';
import { USER_AGENT } from './config.js';
import { fetchRetry, Throttle, ProviderError } from './http.js';

const countriesCache = Country.getAllCountries().map((c) => ({ code: c.isoCode, name: c.name, flag: c.flag, currency: c.currency })).sort((a, b) => a.name.localeCompare(b.name));
export const countries = () => countriesCache;
export const countryName = (code) => Country.getCountryByCode(code)?.name || code;

/**
 * The IANA time zone a business is in ("Europe/London"). Its coordinates decide; without them the country does,
 * but only when the whole country keeps one clock. Null when it cannot be told (a US firm with no coordinates).
 */
export function timeZoneOf(b) {
  const lat = b?.lat == null ? NaN : Number(b.lat), lng = b?.lng == null ? NaN : Number(b.lng);
  if (Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng)) {
    try { return tzLookup(lat, lng); } catch { /* coordinates off the map: fall back to the country */ }
  }
  const zones = (b?.country_code && Country.getCountryByCode(String(b.country_code).toUpperCase())?.timezones) || [];
  return zones.length && new Set(zones.map((z) => z.gmtOffset)).size === 1 ? zones[0].zoneName : null;
}

export function states(countryCode) {
  return State.getStatesOfCountry(countryCode).map((s) => ({ code: s.isoCode, name: s.name, lat: Number(s.latitude) || null, lng: Number(s.longitude) || null })).sort((a, b) => a.name.localeCompare(b.name));
}

const cityCache = new Map();
function citiesOfCountry(countryCode) {
  if (!cityCache.has(countryCode)) {
    const stateNames = new Map(State.getStatesOfCountry(countryCode).map((s) => [s.isoCode, s.name]));
    cityCache.set(countryCode, (City.getCitiesOfCountry(countryCode) || []).map((c) => ({
      name: c.name, stateCode: c.stateCode, stateName: stateNames.get(c.stateCode) || c.stateCode, lat: Number(c.latitude), lng: Number(c.longitude), key: c.name.toLowerCase(),
    })));
    if (cityCache.size > 12) cityCache.delete(cityCache.keys().next().value);
  }
  return cityCache.get(countryCode);
}

/** Cities for a country, optionally limited to states and a name prefix/substring. */
export function cities(countryCode, { stateCodes = [], q = '', limit = 80 } = {}) {
  const needle = q.trim().toLowerCase();
  let list = citiesOfCountry(countryCode);
  if (stateCodes.length) list = list.filter((c) => stateCodes.includes(c.stateCode));
  if (needle) {
    const starts = [], contains = [];
    for (const c of list) { if (c.key.startsWith(needle)) starts.push(c); else if (c.key.includes(needle)) contains.push(c); }
    list = starts.concat(contains);
  }
  return list.slice(0, limit).map(({ key, ...c }) => c);
}

// ---- Geocoding via Nominatim (OpenStreetMap). Usage policy: max 1 request/second, identify the app, cache results.
const throttle = new Throttle(1100);
async function nominatim(params) {
  const qs = new URLSearchParams({ format: 'jsonv2', limit: '1', addressdetails: '1', ...params });
  const cacheKey = qs.toString();
  const cacheId = hashId(cacheKey);
  const cached = await C.geocodeCache().get(cacheId);
  if (cached) return parse(cached.result);
  await throttle.wait();
  const res = await fetchRetry(`https://nominatim.openstreetmap.org/search?${qs}`, { headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en' } }, { retries: 2, timeoutMs: 15000 });
  if (!res.ok) throw new ProviderError(`Geocoder responded ${res.status}`, { status: res.status });
  const hit = (await res.json())[0] || null;
  const result = hit && {
    label: hit.display_name, name: hit.name || hit.display_name.split(',')[0], lat: Number(hit.lat), lng: Number(hit.lon),
    bbox: hit.boundingbox ? { south: Number(hit.boundingbox[0]), north: Number(hit.boundingbox[1]), west: Number(hit.boundingbox[2]), east: Number(hit.boundingbox[3]) } : null,
    osmType: hit.osm_type, osmId: hit.osm_id, type: hit.addresstype || hit.type,
  };
  await C.geocodeCache().set(cacheId, { q: cacheKey, result: JSON.stringify(result), created_at: now() });
  return result;
}

export const geocodePostal = (postalCode, countryCode) => nominatim({ postalcode: postalCode, countrycodes: countryCode.toLowerCase() });
export const geocodePlace = (q, countryCode) => nominatim({ q, ...(countryCode ? { countrycodes: countryCode.toLowerCase() } : {}) });
export const geocodeRegion = (stateName, countryCode) => nominatim({ state: stateName, countrycodes: countryCode.toLowerCase(), featureType: 'state' })
  .then((r) => r || geocodePlace(`${stateName}, ${countryName(countryCode)}`, countryCode));

/** Overpass "area" id for a Nominatim relation/way result (lets OSM queries use exact boundaries). */
export const overpassAreaId = (g) => (g?.osmType === 'relation' ? 3600000000 + g.osmId : g?.osmType === 'way' ? 2400000000 + g.osmId : null);

/**
 * Turn the builder's area selections into concrete search areas with coordinates.
 * Returns { areas, warnings }. An area is { kind, label, lat, lng, radiusKm, ... }.
 */
export async function resolveAreas(config, { needsBoundary = false } = {}) {
  const geo = config.geo;
  const cc = geo.country;
  const radiusKm = Math.min(200, Math.max(1, Number(geo.radiusKm) || 15));
  const areas = [], warnings = [];
  if (!cc) return { areas, warnings: ['Choose a country.'] };
  const cname = countryName(cc);

  for (const a of geo.areas || []) {
    try {
      if (a.kind === 'city') {
        areas.push({ kind: 'city', label: `${a.name}, ${a.stateName || a.stateCode || cname}`, text: [a.name, a.stateName, cname].filter(Boolean).join(', '), city: a.name, lat: a.lat, lng: a.lng, radiusKm, countryCode: cc });
      } else if (a.kind === 'state') {
        const area = { kind: 'state', label: `${a.name}, ${cname}`, text: `${a.name}, ${cname}`, region: a.name, regionCode: a.code, lat: a.lat, lng: a.lng, radiusKm: null, countryCode: cc };
        if (needsBoundary) {
          const g = await geocodeRegion(a.name, cc);
          area.areaId = overpassAreaId(g); area.bbox = g?.bbox || null;
          if (!area.areaId && !area.bbox) { warnings.push(`Could not find the boundary of ${a.name}; it was skipped.`); continue; }
        }
        areas.push(area);
      } else if (a.kind === 'postal') {
        const g = await geocodePostal(a.code, cc);
        if (!g) { warnings.push(`Postal code ${a.code} was not found in ${cname}; it was skipped.`); continue; }
        areas.push({ kind: 'postal', label: `${a.code} (${g.name})`, text: `${a.code}, ${cname}`, postalCode: a.code, lat: g.lat, lng: g.lng, radiusKm, countryCode: cc });
      } else if (a.kind === 'custom') {
        const coords = String(a.query).match(/^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/);
        if (coords) areas.push({ kind: 'custom', label: `${coords[1]}, ${coords[2]}`, text: null, lat: Number(coords[1]), lng: Number(coords[2]), radiusKm, countryCode: cc });
        else {
          const g = a.lat != null ? a : await geocodePlace(a.query, cc);
          if (!g) { warnings.push(`“${a.query}” could not be located; it was skipped.`); continue; }
          areas.push({ kind: 'custom', label: a.label || g.label.split(',').slice(0, 2).join(','), text: a.query, lat: g.lat, lng: g.lng, radiusKm, countryCode: cc });
        }
      }
    } catch (err) {
      warnings.push(`Could not locate ${a.name || a.code || a.query}: ${err.message}`);
    }
  }

  if (!areas.length && geo.wholeCountry) {
    const area = { kind: 'country', label: cname, text: cname, lat: null, lng: null, radiusKm: null, countryCode: cc };
    if (needsBoundary) {
      const g = await geocodePlace(cname, cc).catch(() => null);
      area.areaId = overpassAreaId(g); area.bbox = g?.bbox || null;
      if (!area.areaId) { warnings.push(`Could not find the boundary of ${cname}.`); return { areas, warnings }; }
    }
    areas.push(area);
  }
  return { areas, warnings };
}
