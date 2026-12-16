import { domainToUnicode } from 'node:url';
import { parsePhoneNumberFromString } from 'libphonenumber-js';

const TRACKING = /^(utm_|gclid|fbclid|msclkid|mc_|ref$|y_source|igshid|_hs)/i;

const SOCIAL_HOSTS = [
  [/(^|\.)facebook\.com$|(^|\.)fb\.com$|(^|\.)fb\.me$/, 'facebook'],
  [/(^|\.)instagram\.com$|(^|\.)instagr\.am$/, 'instagram'],
  [/(^|\.)linkedin\.com$/, 'linkedin'],
  [/(^|\.)youtube\.com$|^youtu\.be$/, 'youtube'],
  [/(^|\.)tiktok\.com$/, 'tiktok'],
  [/(^|\.)twitter\.com$|^x\.com$|^www\.x\.com$/, 'x'],
  [/(^|\.)pinterest\.[a-z.]+$/, 'pinterest'],
];
// Paths that are share buttons, embeds or platform chrome rather than a business profile.
const NOT_PROFILE = {
  facebook: /^\/(sharer|share|dialog|tr|plugins|policy|privacy|login|help|legal|terms|ads|business|groups\/?$|events\/?$|watch|hashtag|l\.php|profile\.php$)?($|[/?.])/i,
  instagram: /^\/(p|explore|reel|reels|accounts|about|legal|developer|tv|stories)?($|\/)/i,
  linkedin: /^\/(sharearticle|sharing|cws|shareArticle|feed|login|signup|legal|help|pulse)?($|[/?])/i,
  youtube: /^\/(watch|embed|playlist|results|shorts|feed|t\/|about|v\/)?($|[/?])/i,
  tiktok: /^\/(?!@)/,
  x: /^\/(intent|share|home|search|hashtag|i\/|login|signup|privacy|tos)?($|[/?])/i,
  pinterest: /^\/(pin\/|search|login|ideas)?($|[/?])/i,
};

export function socialFromUrl(raw) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${String(raw).replace(/^\/\//, '')}`); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^(www|m|mobile|web|business|l|en-gb|[a-z]{2}-[a-z]{2})\./, '');
  const hit = SOCIAL_HOSTS.find(([re]) => re.test(host));
  if (!hit) return null;
  const platform = hit[1];
  const path = u.pathname.replace(/\/+$/, '');
  if (!path || NOT_PROFILE[platform].test(`${path}/`.replace(/\/\/$/, '/')) && !(platform === 'facebook' && /^\/profile\.php$/i.test(path) && u.searchParams.get('id'))) return null;
  const canonicalHost = { facebook: 'www.facebook.com', instagram: 'www.instagram.com', linkedin: 'www.linkedin.com', youtube: 'www.youtube.com', tiktok: 'www.tiktok.com', x: 'x.com', pinterest: u.hostname.toLowerCase() }[platform];
  const query = platform === 'facebook' && /profile\.php$/i.test(path) ? `?id=${u.searchParams.get('id')}` : '';
  return { platform, url: `https://${canonicalHost}${path}${query}` };
}

/** OSM `contact:facebook` etc. may hold a bare handle or a full URL. */
export function socialFromHandle(platform, value) {
  if (!value) return null;
  const v = String(value).trim();
  if (/^https?:\/\//i.test(v) || /\.(com|me)\//i.test(v)) return socialFromUrl(v);
  const handle = v.replace(/^@/, '').replace(/\s+/g, '');
  if (!handle || /[^\w.\-]/.test(handle)) return null;
  const base = { facebook: 'https://www.facebook.com/', instagram: 'https://www.instagram.com/', linkedin: 'https://www.linkedin.com/company/', youtube: 'https://www.youtube.com/@', tiktok: 'https://www.tiktok.com/@', x: 'https://x.com/', pinterest: 'https://www.pinterest.com/' }[platform];
  return base ? { platform, url: base + handle } : null;
}

/**
 * Normalise a listing's website. Returns { url, domain, key, social } where `social` is set
 * when the "website" is really a social profile (so it must not count as a website).
 */
export function normalizeUrl(raw) {
  if (!raw) return null;
  let s = String(raw).trim().split(/[\s;,]/)[0];
  if (!s || /^(n\/?a|none|null|-)$/i.test(s)) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `http://${s}`;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || !u.hostname.includes('.')) return null;
  u.hostname = u.hostname.toLowerCase();
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  const social = socialFromUrl(u.href);
  const domain = (domainToUnicode(u.hostname) || u.hostname).replace(/^www\./, ''); // readable form of internationalised domains
  const path = u.pathname.replace(/\/+$/, '');
  const search = u.searchParams.toString();
  // The fetchable URL keeps the path exactly as listed (a trailing slash can matter to the server);
  // the cache key ignores it so the same page is not analysed twice.
  const url = `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ''}${u.pathname === '/' ? '' : u.pathname}${search ? `?${search}` : ''}`;
  return { url, domain, key: `${domain}${u.port ? `:${u.port}` : ''}${path}${search ? `?${search}` : ''}`.toLowerCase(), social };
}

export function normalizePhone(raw, countryCode) {
  if (!raw) return null;
  const first = String(raw).split(/[;/]|\s{2,}|,(?=\s*\+)/)[0].trim();
  if (!first) return null;
  try {
    const p = parsePhoneNumberFromString(first, countryCode || undefined);
    if (p && p.isPossible()) return { e164: p.number, display: p.formatInternational() };
  } catch { /* fall through */ }
  const digits = first.replace(/[^\d+]/g, '');
  return digits.replace(/\D/g, '').length >= 6 ? { e164: null, display: first } : null;
}

const BAD_EMAIL = /(example\.|sentry|wixpress|godaddy|domain\.com|email\.com|yourdomain|\.png|\.jpg|\.jpeg|\.gif|\.webp|\.svg|\.css|\.js$|@2x|noreply|no-reply|donotreply|u003e|@sentry)/i;
export function cleanEmail(raw) {
  if (!raw) return null;
  const m = String(raw).trim().toLowerCase().replace(/^mailto:/, '').split('?')[0].match(/[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,24}/);
  if (!m || BAD_EMAIL.test(m[0])) return null;
  return m[0];
}

const SUFFIX = /\b(inc|llc|ltd|limited|co|corp|corporation|company|gmbh|pty|plc|sarl|srl|sa|bv|llp|the)\b/g;
export const nameKey = (name) => String(name || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9 ]/g, ' ').replace(SUFFIX, ' ').replace(/\s+/g, ' ').trim();

/** Cross-provider duplicate key: same normalised name within roughly 150 m. */
export const dedupeKey = (name, lat, lng) => {
  const key = nameKey(name);
  if (!key) return null;
  return lat != null && lng != null ? `${key}@${Number(lat).toFixed(3)},${Number(lng).toFixed(3)}` : null;
};

export function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}
export function boxAround(lat, lng, radiusKm) {
  const dLat = radiusKm / 110.574;
  const dLng = radiusKm / (111.32 * Math.max(0.05, Math.cos((lat * Math.PI) / 180)));
  return { south: lat - dLat, north: lat + dLat, west: lng - dLng, east: lng + dLng };
}
