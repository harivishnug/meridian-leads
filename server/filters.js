// Search filters, applied in two stages so expensive work only happens for records that can still qualify.
//   stage1: uses listing data only (location, name, reviews, rating, website presence, phone, status)
//   stage2: needs enrichment (website analysis, social links, email) and the final score
// A filter that depends on data the record does not have fails the record ("unknown" never counts as a match),
// except where the data source cannot supply that kind of data at all: those filters are skipped and reported.
import { WEBSITE_CONDITIONS } from '../shared/constants.js';

const has = (s, needle) => String(s || '').toLowerCase().includes(String(needle).toLowerCase());
const fail = (reason) => ({ pass: false, reason });
const PASS = { pass: true, reason: null };

/** True when the config contains filters that can only be answered by analysing the website. */
export function requiresAnalysis(c) {
  const w = c.website;
  return w.reachable !== 'any' || w.redirects !== 'any' || w.https !== 'any' || w.mobile !== 'any' || w.performance.length > 0 || w.conditions.length > 0 || c.contact.form !== 'any';
}

/** Filters the chosen source cannot evaluate; shown to the user before the search runs. */
export function ignoredFilters(c, caps) {
  const out = [];
  const r = c.reviews;
  if (!caps.ratings && (r.minCount != null || r.maxCount != null || r.minRating != null || r.maxRating != null || r.noReviews || r.recentMonths || r.growing)) out.push('Review and rating filters are skipped: this source has no review data.');
  if (!caps.status && c.business.status !== 'any') out.push('The operating-status filter is skipped: this source does not report it.');
  return out;
}

/**
 * Review and rating filters. Returns a reason when the business fails, otherwise null.
 * `unknownFails`: a business with no rating data at all does not match (used when ratings come from enrichment).
 */
function reviewVerdict(b, c, ctx, unknownFails) {
  const r = c.reviews;
  const active = r.noReviews || r.minCount != null || r.maxCount != null || r.minRating != null || r.maxRating != null || r.recentMonths || r.growing;
  if (!active) return null;
  if (unknownFails && b.review_count == null && b.rating == null) return 'No rating data was found for this business';
  const n = b.review_count ?? 0;
  if (r.noReviews && n > 0) return 'Has reviews';
  if (r.minCount != null && n < r.minCount) return `Fewer than ${r.minCount} reviews (${n})`;
  if (r.maxCount != null && n > r.maxCount) return `More than ${r.maxCount} reviews (${n})`;
  if (r.minRating != null && (b.rating == null || b.rating < r.minRating)) return `Rating below ${r.minRating} (${b.rating ?? 'none'})`;
  if (r.maxRating != null && (b.rating == null || b.rating > r.maxRating)) return `Rating above ${r.maxRating} (${b.rating ?? 'none'})`;
  if (r.recentMonths) {
    const latest = Date.parse(b.latest_review_at || '');
    if (!latest) return 'No dated reviews available to confirm recent activity';
    if (Date.now() - latest > r.recentMonths * 30.4 * 864e5) return `No review in the last ${r.recentMonths} months`;
  }
  if (r.growing && !ctx.reviewGrowth) return 'No earlier snapshot shows review growth';
  return null;
}

export function stage1(b, c, caps, ctx = {}) {
  if (!b.name) return fail('Listing has no name');
  const hay = `${b.name} ${b.category || ''}`;
  for (const k of c.keywords.exclude) if (has(hay, k)) return fail(`Matches excluded keyword “${k}”`);
  if (c.keywords.include.length && !c.keywords.include.some((k) => has(hay, k))) return fail('Does not contain any required keyword');
  if (c.business.nameContains && !has(b.name, c.business.nameContains)) return fail(`Name does not contain “${c.business.nameContains}”`);
  if (c.business.category && !has(`${b.category || ''} ${(b.types || []).join(' ')}`, c.business.category)) return fail(`Category does not contain “${c.business.category}”`);

  const ex = c.geo.exclude;
  for (const x of ex.cities) if ((b.city && b.city.toLowerCase() === x.toLowerCase()) || has(b.address, `${x},`) || has(b.address, `, ${x}`)) return fail(`In excluded city ${x}`);
  for (const x of ex.regions) if ((b.region && b.region.toLowerCase() === x.toLowerCase()) || has(b.address, `, ${x}`)) return fail(`In excluded region ${x}`);
  for (const x of ex.postalCodes) if (b.postal_code && b.postal_code.replace(/\s/g, '').toLowerCase().startsWith(x.replace(/\s/g, '').toLowerCase())) return fail(`In excluded postal code ${x}`);

  if (c.options.onlyNew && ctx.isNew === false) return fail('Already found in an earlier search');

  // Sources with their own ratings are filtered here. When ratings are added later by enrichment
  // (caps.ratings === 'late'), the same check runs in stage 2, once the rating is known.
  if (caps.ratings === true) { const why = reviewVerdict(b, c, ctx, false); if (why) return fail(why); }

  const w = c.website.presence;
  if (w === 'has' && !b.has_website) return fail('No website');
  if (w === 'none' && b.has_website) return fail('Has a website');

  const biz = c.business;
  if (biz.phone === 'yes' && !b.phone) return fail('No phone number');
  if (biz.phone === 'no' && b.phone) return fail('Has a phone number');
  if (biz.address === 'yes' && !b.address) return fail('No address');
  if (biz.address === 'no' && b.address) return fail('Has an address');
  if (caps.status) {
    if (biz.status === 'operational' && b.business_status !== 'OPERATIONAL') return fail('Not listed as operating');
    if (biz.status === 'open_now' && b.open_now !== 1 && b.open_now !== true) return fail('Not open right now');
    if (biz.status === 'closed' && !String(b.business_status || '').startsWith('CLOSED')) return fail('Not closed');
  }
  return PASS;
}

const triFlag = (setting, value, yesReason, noReason) => {
  if (setting === 'any') return null;
  if (value == null) return 'Could not be determined';
  if (setting === 'yes' && !value) return yesReason;
  if (setting === 'no' && value) return noReason;
  return null;
};

/** Evaluate after enrichment. `b` has parsed JSON columns and a `scored` result. */
export function stage2(b, c, opts = {}) {
  if (opts.lateRatings) { const why = reviewVerdict(b, c, opts, true); if (why) return fail(why); }
  const a = b.analysis, f = a?.flags || {}, w = c.website;
  const wantsSiteFacts = w.reachable !== 'any' || w.redirects !== 'any' || w.https !== 'any' || w.mobile !== 'any' || w.performance.length || w.conditions.length;
  if (wantsSiteFacts) {
    if (!b.has_website) return fail('No website to assess');
    if (!a) return fail('Website was not analyzed');
    let r = triFlag(w.reachable, f.reachable, 'Website is unreachable', 'Website is reachable');
    if (r) return fail(r);
    const needsPage = w.redirects !== 'any' || w.https !== 'any' || w.mobile !== 'any' || w.performance.length || w.conditions.length;
    if (needsPage && !a.ok) return fail(a.condition === 'blocked' ? 'Website could not be analyzed' : 'Website is unreachable, so its pages could not be assessed');
    r = triFlag(w.redirects, f.redirects, 'Website does not redirect', 'Website redirects')
      || triFlag(w.https, f.https, 'No HTTPS', 'HTTPS is enabled')
      || triFlag(w.mobile, f.mobileFriendly, 'Not mobile-friendly', 'Mobile-friendly');
    if (r) return fail(r);
    if (w.performance.length && !w.performance.includes(f.performance)) return fail(`Loading speed is ${f.performance || 'unknown'}`);
    if (w.conditions.length) {
      const map = { outdated: f.outdated, broken_links: f.brokenLinks, missing_contact: f.missingContact, no_cta: f.noCta, no_form: f.noForm, poor_visual: f.poorVisual, missing_service_pages: f.missingServicePages, old_copyright: f.oldCopyright };
      const hits = w.conditions.filter((id) => map[id] === true);
      if (w.conditionMatch === 'all' ? hits.length < w.conditions.length : hits.length === 0) {
        const missing = w.conditions.filter((id) => map[id] !== true).map((id) => WEBSITE_CONDITIONS.find((x) => x.id === id)?.label.toLowerCase());
        return fail(`Website does not show: ${missing.join(', ')}`);
      }
    }
  }

  const social = b.social || {}, n = Object.keys(social).length, s = c.social;
  if (s.presence === 'has' && n === 0) return fail('No social profiles found');
  if (s.presence === 'none' && n > 0) return fail('Has social profiles');
  for (const p of s.has) if (!social[p]) return fail(`No ${p} profile found`);
  for (const p of s.missing) if (social[p]) return fail(`Has a ${p} profile`);
  if (s.minCount > 0 && n < s.minCount) return fail(`Fewer than ${s.minCount} social platforms`);
  if (s.maxCount != null && n > s.maxCount) return fail(`More than ${s.maxCount} social platforms`);

  const biz = c.business;
  if (biz.email === 'yes' && !b.email) return fail('No email address found');
  if (biz.email === 'no' && b.email) return fail('Has an email address');
  if (biz.ownership === 'independent' && b.is_chain) return fail('Appears to be a chain');
  if (biz.ownership === 'chain' && !b.is_chain) return fail('Not identified as a chain');
  if (biz.maxLocations != null && (b.location_count || 1) > biz.maxLocations) return fail(`${b.location_count} locations found`);
  if (biz.established && !(b.scored?.established?.length)) return fail('No sign of being established');
  if (biz.minCompleteness > 0 && (b.completeness || 0) < biz.minCompleteness) return fail(`Profile only ${b.completeness || 0}% complete`);

  const form = a?.extracted?.hasContactForm;
  if (c.contact.form === 'yes' && !form) return fail('No website contact form found');
  if (c.contact.form === 'no' && form) return fail('Has a website contact form');
  if (c.contact.minMethods > 0) {
    const methods = [b.phone, b.email, form, social.facebook, social.instagram].filter(Boolean).length;
    if (methods < c.contact.minMethods) return fail(`Only ${methods} contact method${methods === 1 ? '' : 's'}`);
  }
  if (c.score.min > 0 && (b.scored?.score ?? 0) < c.score.min) return fail(`Lead score ${b.scored?.score ?? 0} is below ${c.score.min}`);
  return PASS;
}
