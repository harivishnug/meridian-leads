// Matching logic for enrichment. Pure functions, so they can be tested without any network.
//   pickProfile  – choose the right social profile out of web-search results for a business
//   matchHandles – attach social handles from an open dataset to businesses already found
import { socialFromUrl, socialFromHandle, nameKey, normalizePhone, dedupeKey, cleanEmail } from './normalize.js';

// Words that describe a trade or a company form rather than identify one business.
const GENERIC = new Set(('the and of for by llc inc ltd co company corp group services service solutions pro pros best quality local home homes '
  + 'roofing roofer roofers roof plumbing plumber plumbers painting painter painters electric electrical electrician hvac heating cooling air '
  + 'construction contractor contractors builders builder remodeling renovation landscaping lawn tree cleaning cleaners dental dentist dentistry clinic '
  + 'medical spa salon fitness gym restaurant cafe bar hotel auto automotive repair law firm legal accounting tax real estate realty agency studio shop store').split(' '));

/** The words of a name that actually identify the business. */
export function nameTokens(name, city = '') {
  const cityWords = new Set(nameKey(city).split(' '));
  return nameKey(name).split(' ').filter((w) => w.length >= 3 && !GENERIC.has(w) && !cityWords.has(w));
}
const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Pick the profile on `platform` that belongs to the business, from web-search results.
 * Returns { url, confidence } or null. "strong": the handle matches the website's domain or the full name.
 * "likely": most of the name's words match and the result mentions the city. Anything weaker is rejected,
 * because a wrong profile is worse than none.
 */
export function pickProfile(results, biz, platform = 'instagram') {
  const tokens = nameTokens(biz.name, biz.city);
  if (!tokens.length) return null; // a name made only of generic words cannot be matched safely
  const domainCore = squash(String(biz.website_domain || '').split('.')[0]);
  const full = tokens.join('');
  const city = nameKey(biz.city || '');
  let likely = null;
  for (const r of results || []) {
    const s = socialFromUrl(r.url || '');
    if (!s || s.platform !== platform) continue;
    const handle = squash(s.url.split('/').filter(Boolean).pop());
    if (handle.length < 3) continue;
    const strong = (domainCore.length >= 5 && (handle.includes(domainCore) || (handle.length >= 5 && domainCore.includes(handle))))
      || (full.length >= 5 && (handle.includes(full) || (handle.length >= 6 && full.includes(handle))));
    if (strong) return { url: s.url, confidence: 'strong' };
    const hay = `${handle} ${nameKey(r.title || '')}`;
    const hits = tokens.filter((t) => hay.includes(t)).length;
    const enough = hits >= Math.max(1, Math.ceil(tokens.length * 0.6)) && (tokens.length > 1 || tokens[0].length >= 5);
    const local = city && nameKey(`${r.title || ''} ${r.text || ''}`).includes(city);
    if (!likely && enough && local) likely = { url: s.url, confidence: 'likely' };
  }
  return likely;
}

/** The web-search query used to find a business's profile on a platform. */
export const profileQuery = (biz, site = 'instagram.com') => ({ text: `"${String(biz.name).replace(/"/g, '')}" ${biz.city || String(biz.found_near || '').split(',')[0] || ''}`.trim(), site });

/**
 * Match open-dataset rows (name, lat, lng, tel, instagram, twitter, facebook_id, email) to businesses.
 * A row matches by phone number (with a similar name) or by name within about 100 m.
 * Returns Map(businessId -> { social: {platform: url}, email }).
 */
export function matchHandles(rows, businesses, countryCode) {
  const byPhone = new Map(), byPlace = new Map();
  for (const b of businesses) {
    if (b.phone_e164) byPhone.set(b.phone_e164, [...(byPhone.get(b.phone_e164) || []), b]);
    const k = dedupeKey(b.name, b.lat, b.lng);
    if (k) byPlace.set(k, b);
  }
  const similar = (a, b) => { const x = nameKey(a), y = nameKey(b); return Boolean(x && y && (x === y || x.includes(y) || y.includes(x) || x.split(' ')[0] === y.split(' ')[0])); };
  const out = new Map();
  for (const r of rows) {
    let hit = null;
    const phone = r.tel ? normalizePhone(r.tel, countryCode)?.e164 : null;
    if (phone) hit = (byPhone.get(phone) || []).find((b) => similar(b.name, r.name)) || null;
    if (!hit) { const k = dedupeKey(r.name, Number(r.lat), Number(r.lng)); if (k) hit = byPlace.get(k) || null; }
    if (!hit) continue;
    const social = {};
    const ig = socialFromHandle('instagram', r.instagram); if (ig) social.instagram = ig.url;
    const tw = socialFromHandle('x', r.twitter); if (tw) social.x = tw.url;
    if (r.facebook_id && /^\d{5,20}$/.test(String(r.facebook_id))) social.facebook = `https://www.facebook.com/${r.facebook_id}`;
    const prev = out.get(hit.id) || { social: {}, email: null };
    out.set(hit.id, { social: { ...social, ...prev.social }, email: prev.email || cleanEmail(r.email) });
  }
  return out;
}

/** Is a provider listing the same business as a stored row? Same phone, or a similar name close by. */
export function sameBusiness(item, row) {
  const phone = item.phone ? normalizePhone(item.phone, row.country_code)?.e164 : null;
  if (phone && row.phone_e164 && phone === row.phone_e164) return true;
  const a = nameKey(item.name), b = nameKey(row.name);
  if (!a || !b || !(a === b || a.includes(b) || b.includes(a))) return false;
  if (item.lat == null || row.lat == null) return true;
  const km = Math.hypot((item.lat - row.lat) * 111, (item.lng - row.lng) * 111 * Math.cos((row.lat * Math.PI) / 180));
  return km <= 1.5;
}
