import { C, now, parse, newId, batch, businessId as bizId } from './store.js';
import { DEFAULT_SETTINGS, leadStatus, isContacted, sortLevels } from '../shared/constants.js';
import { normalizePhone, normalizeUrl, cleanEmail, nameKey, dedupeKey } from './normalize.js';
import { scoreLead } from './scoring.js';
import { getProvider } from './providers/index.js';
import { activitySignals } from './signals.js';
import { approachFor } from './approach.js';

// ---------- settings ----------
export async function getSettings(userId) {
  const rows = await C.settings(userId).all();
  const stored = Object.fromEntries(rows.map((r) => [r.id, parse(r.value, {})]));
  const out = {};
  for (const [k, def] of Object.entries(DEFAULT_SETTINGS)) out[k] = { ...def, ...(stored[k] || {}) };
  return out;
}
export async function saveSettings(userId, patch) {
  for (const k of Object.keys(DEFAULT_SETTINGS)) if (patch[k] && typeof patch[k] === 'object') await C.settings(userId).set(k, { value: JSON.stringify(patch[k]) });
  return getSettings(userId);
}

// ---------- row shaping ----------
const JSON_COLS = { types: [], reviews: null, hours: null, source_social: {}, social: {}, social_extra: {}, social_via: {}, review_links: {}, refs: {}, analysis: null, score_detail: null, tags: [], established: [] };
export function hydrate(row) {
  if (!row) return null;
  const out = { ...row };
  for (const [k, fallback] of Object.entries(JSON_COLS)) out[k] = parse(row[k], fallback);
  return out;
}
const lite = (row) => {
  const b = hydrate(row);
  return {
    id: b.id, name: b.name, category: b.category, industry: b.industry_label, industryId: b.industry_id,
    address: b.address, city: b.city, region: b.region, countryCode: b.country_code, foundNear: b.found_near,
    rating: b.rating, reviewCount: b.review_count, ratingSource: b.rating_source ?? null, provider: b.provider,
    website: b.website, websiteDomain: b.website_domain, hasWebsite: Boolean(b.has_website), siteCondition: b.site_condition, analysisStatus: b.analysis_status, analyzedAt: b.analyzed_at,
    social: b.social, socialCount: b.social_count, phone: b.phone, email: b.email, mapsUrl: b.maps_url,
    score: b.score, scoreClass: b.score_class, headline: b.score_detail?.headline || null, tags: b.tags,
    isChain: Boolean(b.is_chain), businessStatus: b.business_status, firstSeenAt: b.first_seen_at, lastSeenAt: b.last_seen_at, seenCount: b.seen_count,
    lead: b.lead_id ? { id: b.lead_id, status: b.lead_status, followUpDate: b.follow_up_date, dealValue: b.deal_value, currency: b.lead_currency, updatedAt: b.lead_updated_at } : null,
    ...(b.qualified !== undefined ? { qualified: b.qualified == null ? null : Boolean(b.qualified), isNew: Boolean(b.is_new), rejectReason: b.reject_reason } : {}),
  };
};


// Every business column, so documents always carry the same fields (a missing field would otherwise be `undefined`, not null).
const BLANK = {
  provider: null, provider_id: null, dedupe_key: null, name: null, name_key: null, category: null, industry_id: null, industry_label: null, types: null,
  address: null, city: null, region: null, postal_code: null, country_code: null, found_near: null, lat: null, lng: null,
  phone: null, phone_e164: null, email: null, email_source: null, website: null, website_domain: null, website_source: null, maps_url: null,
  rating: null, review_count: null, rating_source: null, reviews: null, latest_review_at: null, reviews_checked_at: null, business_status: null, open_now: null, hours: null,
  // social_extra: profiles found by enrichment (open data, web search). social_via: where each profile came from.
  social_extra: '{}', social_via: '{}', social_lookup_at: null, review_links: null, refs: null,
  is_chain: null, brand: null, chain_evidence: null, location_count: null, established: null, start_date: null,
  source_social: null, social: '{}', social_count: 0, has_website: 0, site_condition: 'none',
  analysis: null, analysis_status: 'none', analyzed_at: null, completeness: null, score: null, score_class: null, score_detail: null,
  tags: '[]', first_seen_at: null, last_seen_at: null, source_fetched_at: null, seen_count: 1,
};

// ---------- upsert from a provider listing ----------
const TRACKED = ['name', 'phone', 'website', 'address', 'category', 'rating', 'review_count', 'business_status'];

function completeness(v, caps) {
  const fields = [v.name, v.address, v.phone, v.website, v.category, v.hours, ...(caps.ratings ? [v.rating] : [])];
  return Math.round((fields.filter(Boolean).length / fields.length) * 100);
}

// A Google Maps listing is kept up to date by the business itself; open map data (OpenStreetMap, Overture) can lag by years.
const fromGoogle = (providerId) => Boolean(getProvider(providerId)?.can?.ratings);
const RESET_ANALYSIS = { has_website: 1, site_condition: 'pending', analysis_status: 'none', analysis: null, analyzed_at: null };

/**
 * The fields to set when a Google listing names a different website than the one on record and that one came
 * from open map data: Google's replaces it. Returns null when there is nothing to replace.
 */
export function newerWebsite(existing, rawWebsite, providerId) {
  if (!existing.website || !fromGoogle(providerId) || fromGoogle(existing.website_source || existing.provider)) return null;
  const site = normalizeUrl(rawWebsite);
  if (!site || site.social || site.key === normalizeUrl(existing.website)?.key) return null;
  return { website: site.url, website_domain: site.domain, website_source: providerId, ...RESET_ANALYSIS };
}

/**
 * Insert or refresh a business from a provider listing. De-duplicates by provider id, then by
 * phone number (with a matching name), then by name + coordinates. Records changes to tracked fields.
 */
export async function upsertListing(userId, listing, meta) {
  const t = now();
  const cc = listing.countryCode || meta.countryCode || null;
  const phone = normalizePhone(listing.phone, cc);
  const site = normalizeUrl(listing.website);
  const social = { ...(listing.social || {}) };
  if (site?.social) social[site.social.platform] = site.social.url;
  const hasWebsite = Boolean(site && !site.social);
  const key = nameKey(listing.name);
  const latestReview = (listing.reviews || []).map((r) => r.publishedAt).filter(Boolean).sort().pop() || null;
  const v = {
    name: String(listing.name).trim().slice(0, 300), name_key: key, category: listing.category || meta.industryLabel || null, types: JSON.stringify(listing.types || []),
    address: listing.address || null, city: listing.city || null, region: listing.region || null, postal_code: listing.postalCode || null, country_code: cc,
    lat: listing.lat, lng: listing.lng, phone: phone?.display || null, phone_e164: phone?.e164 || null,
    website: hasWebsite ? site.url : null, website_domain: hasWebsite ? site.domain : null, maps_url: listing.mapsUrl || null,
    rating: listing.rating, review_count: listing.reviewCount, reviews: listing.reviews ? JSON.stringify(listing.reviews) : null, latest_review_at: latestReview,
    business_status: listing.businessStatus || null, open_now: listing.openNow == null ? null : listing.openNow ? 1 : 0, hours: listing.hours ? JSON.stringify(listing.hours) : null,
    brand: listing.brand || null, start_date: listing.startDate || null, source_social: JSON.stringify(social),
    rating_source: listing.rating != null || listing.reviewCount != null ? meta.provider : null,
  };
  const via = Object.fromEntries(Object.keys(social).map((k) => [k, 'listing']));
  v.completeness = completeness(v, meta.caps);
  const listingEmail = cleanEmail(listing.email);

  const biz = C.businesses(userId);
  const id = bizId(meta.provider, listing.providerId);
  let existing = await biz.get(id);
  if (!existing && (v.phone_e164 || dedupeKey(listing.name, listing.lat, listing.lng))) {
    const all = await biz.all();
    if (v.phone_e164) {
      existing = all.filter((r) => r.phone_e164 === v.phone_e164)
        .find((r) => r.name_key === key || (r.name_key && key && (r.name_key.includes(key) || key.includes(r.name_key)))) || null;
    }
    const dk = dedupeKey(listing.name, listing.lat, listing.lng);
    if (!existing && dk) existing = all.find((r) => r.dedupe_key === dk) || null;
  }
  const dk = dedupeKey(listing.name, listing.lat, listing.lng);

  if (!existing) {
    const doc = {
      ...BLANK, ...v, provider: meta.provider, provider_id: listing.providerId, dedupe_key: dk,
      industry_id: meta.industryId || null, industry_label: meta.industryLabel || null, found_near: meta.areaLabel || null,
      email: listingEmail, email_source: listingEmail ? 'listing' : null,
      social: v.source_social, social_count: Object.keys(social).length, social_via: JSON.stringify(via),
      refs: listing.refs ? JSON.stringify(listing.refs) : null, website_source: hasWebsite ? meta.provider : null,
      has_website: hasWebsite ? 1 : 0, site_condition: hasWebsite ? 'pending' : site?.social ? 'social_only' : 'none',
      first_seen_at: t, last_seen_at: t, source_fetched_at: t,
    };
    // `create` fails if a concurrent query inserted the same listing first; then fall through to the refresh path.
    if (await biz.create(id, doc)) return { id, isNew: true };
    existing = await biz.get(id);
    if (!existing) return { id, isNew: true };
  }

  // Refresh an existing record: keep known values when the new listing omits them, log what changed.
  // Only a re-fetch of the very same listing may overwrite values and count as a change.
  // A different listing of the same business (another source, or a duplicate entry) only fills gaps,
  // except that a Google listing's website replaces one taken from open map data.
  const sameSource = existing.provider === meta.provider && existing.provider_id === listing.providerId;
  const changes = [];
  const next = {};
  // Once Google has supplied the website, a re-read of the open-data listing must not put the old one back.
  const keepSite = existing.website && fromGoogle(existing.website_source) && !fromGoogle(meta.provider);
  for (const [col, val] of Object.entries(v)) {
    if (['name_key', 'completeness', 'source_social'].includes(col)) continue;
    if (val == null) continue;
    // A rating the business published on its own website gives way to one from a ratings source.
    const isRating = ['rating', 'review_count', 'rating_source'].includes(col);
    const selfPublished = existing.rating_source === 'website' && isRating;
    // A newer Google figure also replaces an older Google figure, whichever listing the record started from.
    const newerFigure = isRating && fromGoogle(meta.provider) && fromGoogle(existing.rating_source);
    if (!sameSource && existing[col] != null && !selfPublished && !newerFigure) continue;
    if (keepSite && (col === 'website' || col === 'website_domain')) continue;
    if (String(existing[col] ?? '') !== String(val)) {
      next[col] = val;
      if (TRACKED.includes(col) && existing[col] != null) changes.push([col, String(existing[col]), String(val)]);
    }
  }
  const mergedSocial = { ...parse(existing.social, {}), ...social };
  next.source_social = JSON.stringify({ ...parse(existing.source_social, {}), ...social });
  next.social = JSON.stringify(mergedSocial); next.social_count = Object.keys(mergedSocial).length;
  next.social_via = JSON.stringify({ ...parse(existing.social_via, {}), ...via });
  if (listing.refs) next.refs = JSON.stringify({ ...parse(existing.refs, {}), ...listing.refs });
  const newer = sameSource ? null : newerWebsite(existing, listing.website, meta.provider);
  if (newer) { changes.push(['website', existing.website, newer.website]); Object.assign(next, newer); }
  else if ('website' in next) Object.assign(next, RESET_ANALYSIS, { website_source: meta.provider });
  if (!existing.email && listingEmail) { next.email = listingEmail; next.email_source = 'listing'; }
  if (!existing.industry_id && meta.industryId) { next.industry_id = meta.industryId; next.industry_label = meta.industryLabel; }
  if (sameSource) { next.name_key = key; next.completeness = v.completeness; }
  next.last_seen_at = t; next.source_fetched_at = t; next.seen_count = existing.seen_count + 1;
  await biz.update(existing.id, next);
  const log = C.changes(userId, existing.id);
  for (const [field, oldV, newV] of changes) await log.set(newId(), { field, old_value: oldV, new_value: newV, detected_at: t });
  return { id: existing.id, isNew: false, changed: changes.map((c) => c[0]), changes, siteChanged: 'website' in next };
}

export async function hasReviewGrowth(userId, businessId) {
  const rows = await C.changes(userId, businessId).query({ where: [['field', '==', 'review_count']] });
  return rows.some((r) => Number(r.new_value) > Number(r.old_value));
}

/** Store a website analysis and fold what it found (social links, email, published rating, review profiles) into the business. */
export async function applyAnalysis(userId, businessId, analysis) {
  const row = await C.businesses(userId).get(businessId);
  if (!row) return;
  const site = analysis.extracted?.social || {};
  const listing = parse(row.source_social, {});
  // Precedence: the listing, then the business's own website, then enrichment (open data, web search).
  const social = { ...parse(row.social_extra, {}), ...site, ...listing };
  const via = { ...parse(row.social_via, {}) };
  for (const k of Object.keys(site)) if (!listing[k]) via[k] = 'website';
  const email = row.email || analysis.extracted?.emails?.[0] || null;
  const fields = {
    analysis: JSON.stringify(analysis), analysis_status: 'done', analyzed_at: analysis.fetchedAt, site_condition: analysis.condition,
    has_website: analysis.socialOnly ? 0 : 1, social: JSON.stringify(social), social_count: Object.keys(social).length, social_via: JSON.stringify(via),
    email, email_source: row.email ? row.email_source : email ? 'website' : null,
    review_links: JSON.stringify(analysis.extracted?.reviewLinks || {}),
  };
  const published = analysis.extracted?.rating;
  if (published && (row.rating == null || row.rating_source === 'website')) {
    fields.rating = published.value; fields.review_count = published.count; fields.rating_source = 'website';
  }
  await C.businesses(userId).update(businessId, fields);
}

/** Add social profiles found by enrichment. Never replaces a profile that is already known. Returns how many were added. */
export async function addSocial(userId, businessId, found, source) {
  const row = await C.businesses(userId).get(businessId);
  if (!row) return 0;
  const social = parse(row.social, {}), extra = parse(row.social_extra, {}), via = parse(row.social_via, {});
  let added = 0;
  for (const [platform, url] of Object.entries(found)) {
    if (!url || social[platform]) continue;
    social[platform] = url; extra[platform] = url; via[platform] = source; added++;
  }
  if (added) await C.businesses(userId).update(businessId, { social: JSON.stringify(social), social_extra: JSON.stringify(extra), social_via: JSON.stringify(via), social_count: Object.keys(social).length });
  return added;
}

// ---------- scoring ----------
/** How many of the user's businesses share each name key (chain detection). */
export async function nameKeyCounts(userId) {
  const counts = new Map();
  for (const r of await C.businesses(userId).all()) if (r.name_key) counts.set(r.name_key, (counts.get(r.name_key) || 0) + 1);
  return counts;
}
export function computeRescore(row, counts, weights) {
  const count = row.name_key && row.name_key.length >= 4 ? counts.get(row.name_key) || 1 : 1;
  const isChain = row.brand ? 1 : count >= 3 ? 1 : 0;
  const evidence = row.brand ? `listed under the brand “${row.brand}”` : count >= 3 ? `${count} listings share this name` : null;
  const b = hydrate({ ...row, is_chain: isChain, chain_evidence: evidence, location_count: count });
  const scored = scoreLead(b, weights);
  return {
    fields: { is_chain: isChain, chain_evidence: evidence, location_count: count, score: scored.score, score_class: scored.class, score_detail: JSON.stringify(scored), established: JSON.stringify(scored.established) },
    result: { ...b, score: scored.score, score_class: scored.class, scored },
  };
}

/** Recompute chain indicators and the lead score for one business. Returns the hydrated row with `scored`. */
export async function rescore(userId, businessId, weights, counts = null) {
  const row = await C.businesses(userId).get(businessId);
  if (!row) return null;
  const { fields, result } = computeRescore(row, counts || await nameKeyCounts(userId), weights);
  await C.businesses(userId).update(businessId, fields);
  return result;
}

/** Rescore many businesses in one pass (changed scoring weights, end of a search). */
export async function rescoreMany(userId, ids, weights) {
  const biz = C.businesses(userId);
  const counts = await nameKeyCounts(userId);
  const byId = await biz.byId();
  const out = batch();
  let n = 0;
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) continue;
    out.update(biz, id, computeRescore(row, counts, weights).fields); n++;
  }
  await out.commit();
  return n;
}

// ---------- table query ----------
const lc = (v) => (v == null ? null : String(v).toLowerCase());
const SORTS = {
  name: ({ b }) => lc(b.name), industry: ({ b }) => lc(b.industry_label), location: ({ b }) => lc(b.city ?? b.found_near),
  rating: ({ b }) => b.rating, reviews: ({ b }) => b.review_count, website: ({ b }) => b.website_domain, condition: ({ b }) => b.site_condition,
  social: ({ b }) => b.social_count, phone: ({ b }) => b.phone, email: ({ b }) => b.email, score: ({ b }) => b.score,
  analyzed: ({ b }) => b.analyzed_at, status: ({ l }) => l?.status, followUp: ({ l }) => l?.follow_up_date, dealValue: ({ l }) => l?.deal_value,
  seen: ({ b }) => b.last_seen_at, saved: ({ l }) => l?.created_at, updated: ({ l }) => l?.updated_at,
};
const list = (v) => (Array.isArray(v) ? v : typeof v === 'string' && v ? v.split(',') : []).filter(Boolean);
const num = (v) => (v != null && v !== '' ? Number(v) : null);

/** Build the row predicate for a set of table parameters (mirrors the filters of the results table). */
function predicate(p) {
  const q = p.q ? String(p.q).toLowerCase() : null;
  const classes = list(p.classes), conditions = list(p.conditions), industries = list(p.industries), statuses = list(p.statuses), ids = list(p.ids), tags = list(p.tags);
  const minScore = num(p.minScore), maxScore = num(p.maxScore), minRating = num(p.minRating), minReviews = num(p.minReviews);
  const today = new Date().toISOString().slice(0, 10);
  return ({ b, l, r }) => {
    if (q && ![b.name, b.city, b.category, b.website_domain, b.address, b.phone, b.email].some((x) => x != null && String(x).toLowerCase().includes(q))) return false;
    if (classes.length && !classes.includes(b.score_class)) return false;
    // `no_website` is not a stored condition: it stands for any business without a site of its own, so it can be
    // combined with real conditions ("no website, or an outdated one").
    if (conditions.length && !(conditions.includes(b.site_condition) || (conditions.includes('no_website') && !b.has_website))) return false;
    if (industries.length && !industries.includes(b.industry_id)) return false;
    if (statuses.length && !statuses.includes(l?.status)) return false;
    if (ids.length && !ids.includes(b.id)) return false;
    if (tags.length) { const have = parse(b.tags, []); if (!tags.every((t) => have.includes(t))) return false; }
    if (p.website === 'has' && !b.has_website) return false;
    if (p.website === 'none' && b.has_website) return false;
    if (p.email === 'yes' && b.email == null) return false;
    if (p.email === 'no' && b.email != null) return false;
    if (p.phone === 'yes' && b.phone == null) return false;
    if (p.phone === 'no' && b.phone != null) return false;
    if (p.social === 'has' && !(b.social_count > 0)) return false;
    if (p.social === 'none' && b.social_count !== 0) return false;
    if (p.saved === 'yes' && !l) return false;
    if (p.saved === 'no' && l) return false;
    if (p.contacted === 'no' && isContacted(l)) return false;
    if (p.contacted === 'yes' && !isContacted(l)) return false;
    if (minScore != null && !(b.score != null && b.score >= minScore)) return false;
    if (maxScore != null && !(b.score != null && b.score <= maxScore)) return false;
    if (minRating != null && !(b.rating != null && b.rating >= minRating)) return false;
    if (minReviews != null && !(b.review_count != null && b.review_count >= minReviews)) return false;
    if (p.followUp === 'due' && !(l?.follow_up_date && l.follow_up_date <= today)) return false;
    if (p.searchId) {
      if (p.qualified === 'yes' && r.qualified !== 1) return false;
      if (p.qualified === 'no' && r.qualified !== 0) return false;
      if (p.qualified === 'pending' && r.qualified != null) return false;
      if (p.isNew === 'yes' && r.is_new !== 1) return false;
    }
    return true;
  };
}

/** Compare two sort keys: nulls always last, strings and numbers in their natural order. */
function compareKeys(a, b, dir) {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  const c = a < b ? -1 : a > b ? 1 : 0;
  return dir === 'asc' ? c : -c;
}

/**
 * Where each row stands when several measures are blended: its place in each column, from 0 (first) to 1 (last),
 * averaged. Places rather than values, so 4,000 reviews against 600 counts no more than first against second;
 * rows with the same value share a place, and a row with no value in a column takes the last place in it.
 */
function blendPlaces(rows, cols) {
  const place = new Map(rows.map((r) => [r, 0]));
  const span = Math.max(1, rows.length - 1);
  for (const c of cols) {
    const order = [...rows].sort((x, y) => compareKeys(c.key(x), c.key(y), c.dir));
    for (let i = 0; i < order.length;) {
      let j = i;
      while (j + 1 < order.length && compareKeys(c.key(order[i]), c.key(order[j + 1]), c.dir) === 0) j++;
      const at = c.key(order[i]) == null ? 1 : (i + j) / 2 / span;
      for (let k = i; k <= j; k++) place.set(order[k], place.get(order[k]) + at / cols.length);
      i = j + 1;
    }
  }
  return place;
}

/** Paged, sorted, filtered business rows for the results table, saved leads and exports. */
export async function queryBusinesses(userId, p = {}, { full = false } = {}) {
  const [all, leads] = await Promise.all([C.businesses(userId).all(), C.leads(userId).all()]);
  const leadBy = new Map(leads.map((l) => [l.id, { ...l, status: leadStatus(l.status) }]));
  const resultBy = p.searchId ? new Map((await C.results(userId, String(p.searchId)).all()).map((r) => [r.id, r])) : null;
  // `searchIds` narrows to businesses found by ANY of several searches. Unlike `searchId` it carries no per-search
  // result row, so the qualified / new filters do not apply to it.
  const anyOf = list(p.searchIds).slice(0, 50);
  const foundIn = anyOf.length ? new Set((await Promise.all(anyOf.map((id) => C.results(userId, String(id)).all()))).flat().map((r) => r.id)) : null;
  const keep = predicate(p);

  let rows = [];
  for (const b of all) {
    const l = leadBy.get(b.id) || null;
    const r = resultBy ? resultBy.get(b.id) : null;
    if (resultBy && !r) continue;                         // a search view only shows what that search found
    if (foundIn && !foundIn.has(b.id)) continue;
    if (p.scope === 'saved' && !l) continue;              // saved leads only
    if (keep({ b, l, r })) rows.push({ b, l, r });
  }

  // `sort` and `dir` may name up to three columns ("location,score" with "asc,desc"): the first decides the order and
  // each next one orders the rows the columns before it leave tied. Measures picked together ("reviews,score") are
  // blended into one ranking instead (see MEASURE_SORTS).
  const dirs = list(p.dir);
  const by = new Map(list(p.sort).slice(0, 3).map((name, i) => [name, { key: SORTS[name], dir: dirs[i] === 'asc' ? 'asc' : 'desc' }]).filter(([, s]) => s.key));
  if (!by.size) by.set('', { key: p.scope === 'saved' ? SORTS.updated : SORTS.score, dir: dirs[0] === 'asc' ? 'asc' : 'desc' });
  const levels = sortLevels([...by.keys()]).map((lv) => ({ cols: lv.names.map((n) => by.get(n)), place: lv.names.length > 1 ? blendPlaces(rows, lv.names.map((n) => by.get(n))) : null }));
  rows.sort((x, y) => {
    for (const lv of levels) {
      if (lv.place) { const c = lv.place.get(x) - lv.place.get(y); if (Math.abs(c) > 1e-9) return c; }
      for (const s of lv.cols) { const c = compareKeys(s.key(x), s.key(y), s.dir); if (c) return c; }
    }
    return compareKeys(x.b.first_seen_at, y.b.first_seen_at, 'asc') || compareKeys(x.b.id, y.b.id, 'asc');
  });

  const total = rows.length;
  const pageSize = full ? Math.min(Number(p.limit) || 50000, 50000) : Math.min(200, Math.max(1, Number(p.pageSize) || 50));
  const page = Math.max(1, Number(p.page) || 1);
  if (!full) rows = rows.slice((page - 1) * pageSize, page * pageSize); else rows = rows.slice(0, pageSize);
  const shaped = rows.map(({ b, l, r }) => ({
    ...b,
    lead_id: l?.id ?? null, lead_status: l?.status ?? null, follow_up_date: l?.follow_up_date ?? null, deal_value: l?.deal_value ?? null, lead_currency: l?.currency ?? null,
    lead_updated_at: l?.updated_at ?? null, lead_created_at: l?.created_at ?? null, lead_source: l?.source ?? null, last_contacted_at: l?.last_contacted_at ?? null,
    ...(r ? { qualified: r.qualified ?? null, is_new: r.is_new, reject_reason: r.reject_reason ?? null } : {}),
  }));
  return { total, page, pageSize, rows: full ? shaped.map(hydrate) : shaped.map(lite) };
}

/** Headline numbers for a search's summary strip. Contact/website figures are counted over qualified leads. */
export async function searchStats(userId, searchId) {
  const [results, byId] = await Promise.all([C.results(userId, searchId).all(), C.businesses(userId).byId()]);
  const s = { discovered: 0, newlyFound: 0, passedInitial: 0, qualified: 0, pending: 0, highPotential: 0, noWebsite: 0, outdated: 0, needsWork: 0, noSocial: 0, contactable: 0, withEmail: 0 };
  for (const r of results) {
    const b = byId.get(r.id);
    if (!b) continue;
    s.discovered++;
    s.newlyFound += r.is_new ? 1 : 0;
    s.passedInitial += r.stage1_pass ? 1 : 0;
    if (r.qualified == null) s.pending++;
    if (r.qualified !== 1) continue;
    s.qualified++;
    if (b.score >= 75) s.highPotential++;
    if (b.has_website === 0) s.noWebsite++;
    if (b.site_condition === 'outdated') s.outdated++; // an address that does not load is not counted: it is usually a stale listing
    if (b.site_condition === 'needs_work') s.needsWork++;
    if (b.social_count === 0) s.noSocial++;
    if (b.phone != null || b.email != null) s.contactable++;
    if (b.email != null) s.withEmail++;
  }
  return s;
}

/** Full detail for the lead panel: business, analysis, score reasoning, history. */
export async function businessDetail(userId, id) {
  // A business this process has not heard of may have been delivered by another one (see sync.js): read that one.
  const row = (await C.businesses(userId).get(id)) || (await C.businesses(userId).fetch(id));
  if (!row) return null;
  const lead = await C.leads(userId).get(id);
  const b = hydrate({ ...row, lead_id: lead?.id ?? null });
  const changes = (await C.changes(userId, id).query({ orderBy: [['detected_at', 'desc']], limit: 50 }))
    .map((c) => ({ field: c.field, oldValue: c.old_value, newValue: c.new_value, detectedAt: c.detected_at }));
  // Which recent searches found this business? One direct read per search, newest first.
  const searches = [];
  const recent = (await C.searches(userId).all()).sort((x, y) => (x.created_at < y.created_at ? 1 : -1)).slice(0, 30);
  for (const s of recent) {
    if (searches.length >= 20) break;
    const r = await C.results(userId, s.id).peek(id);
    if (r) searches.push({ id: s.id, name: s.name, createdAt: s.created_at, qualified: r.qualified == null ? null : Boolean(r.qualified), rejectReason: r.reject_reason ?? null });
  }
  const activity = activitySignals(b);
  return {
    activity, approach: approachFor(b, activity), reviewsCheckedAt: b.reviews_checked_at ?? null,
    id: b.id, provider: b.provider, providerId: b.provider_id, name: b.name, category: b.category, industry: b.industry_label, types: b.types,
    address: b.address, city: b.city, region: b.region, postalCode: b.postal_code, countryCode: b.country_code, foundNear: b.found_near, lat: b.lat, lng: b.lng,
    phone: b.phone, phoneE164: b.phone_e164, email: b.email, emailSource: b.email_source, website: b.website, websiteDomain: b.website_domain, mapsUrl: b.maps_url,
    rating: b.rating, reviewCount: b.review_count, ratingSource: b.rating_source ?? null, reviews: b.reviews, latestReviewAt: b.latest_review_at,
    reviewLinks: b.review_links || {}, socialVia: b.social_via || {}, hasGoogleRef: Boolean(b.refs?.google),
    businessStatus: b.business_status, openNow: b.open_now == null ? null : Boolean(b.open_now), hours: b.hours,
    isChain: Boolean(b.is_chain), chainEvidence: b.chain_evidence, locationCount: b.location_count, established: b.established, completeness: b.completeness,
    social: b.social, sourceSocial: b.source_social, hasWebsite: Boolean(b.has_website), siteCondition: b.site_condition, analysisStatus: b.analysis_status, analyzedAt: b.analyzed_at, analysis: b.analysis,
    score: b.score, scoreClass: b.score_class, scoreDetail: b.score_detail, tags: b.tags,
    firstSeenAt: b.first_seen_at, lastSeenAt: b.last_seen_at, sourceFetchedAt: b.source_fetched_at, seenCount: b.seen_count,
    leadId: b.lead_id, changes, searches,
  };
}

export async function setTags(userId, ids, { add = [], remove = [] }) {
  const clean = (t) => String(t).trim().slice(0, 40);
  const biz = C.businesses(userId);
  const out = batch();
  let n = 0;
  for (const id of ids) {
    const row = await biz.get(id);
    if (!row) continue;
    const tags = new Set(parse(row.tags, []));
    add.map(clean).filter(Boolean).forEach((t) => tags.add(t));
    remove.map(clean).forEach((t) => tags.delete(t));
    out.update(biz, id, { tags: JSON.stringify([...tags].sort()) }); n++;
  }
  await out.commit();
  return n;
}
export async function allTags(userId) {
  const set = new Set();
  for (const b of await C.businesses(userId).all()) for (const t of parse(b.tags, [])) set.add(t);
  return [...set].sort();
}
