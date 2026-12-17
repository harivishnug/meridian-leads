// Shared between the API and the web app. Pure data and pure functions only.

export const CLASSES = [
  { id: 'exceptional', label: 'Exceptional opportunity', short: 'Exceptional', min: 90 },
  { id: 'high', label: 'High potential', short: 'High', min: 75 },
  { id: 'good', label: 'Good potential', short: 'Good', min: 60 },
  { id: 'moderate', label: 'Moderate potential', short: 'Moderate', min: 40 },
  { id: 'low', label: 'Low potential', short: 'Low', min: 0 },
];
export const classify = (score) => (CLASSES.find((c) => score >= c.min) || CLASSES[CLASSES.length - 1]).id;
export const classLabel = (id) => CLASSES.find((c) => c.id === id)?.label || '—';

export const LEAD_STATUSES = [
  { id: 'new', label: 'New' },
  { id: 'qualified', label: 'Qualified' },
  { id: 'contacted', label: 'Contacted' },
  { id: 'replied', label: 'Replied' },
  { id: 'interested', label: 'Interested' },
  { id: 'meeting', label: 'Meeting scheduled' },
  { id: 'proposal', label: 'Proposal sent' },
  { id: 'won', label: 'Won' },
  { id: 'lost', label: 'Lost' },
  { id: 'not_interested', label: 'Not interested' },
];
export const statusLabel = (id) => LEAD_STATUSES.find((s) => s.id === id)?.label || id;

export const PLATFORMS = [
  { id: 'facebook', label: 'Facebook' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'linkedin', label: 'LinkedIn' },
  { id: 'youtube', label: 'YouTube' },
  { id: 'tiktok', label: 'TikTok' },
  { id: 'x', label: 'X' },
  { id: 'pinterest', label: 'Pinterest' },
];
export const platformLabel = (id) => PLATFORMS.find((p) => p.id === id)?.label || id;

export const DEFAULT_WEIGHTS = { website: 30, reputation: 20, credibility: 15, social: 10, contact: 15, industry: 10 };
export const DIMENSIONS = [
  { id: 'website', label: 'Website quality and redesign opportunity' },
  { id: 'reputation', label: 'Reputation and review presence' },
  { id: 'credibility', label: 'Credibility and establishment' },
  { id: 'social', label: 'Social media presence and gaps' },
  { id: 'contact', label: 'Contactability' },
  { id: 'industry', label: 'Industry and market suitability' },
];

export const SITE_CONDITIONS = {
  none: 'No website',
  social_only: 'Social page only',
  pending: 'Analysis pending',
  not_analyzed: 'Not analyzed',
  unreachable: 'Unreachable',
  blocked: 'Could not be analyzed',
  outdated: 'Outdated',
  needs_work: 'Needs work',
  good: 'In good shape',
};

// Website weaknesses a search can require. `method` tells the user how the finding is produced.
export const WEBSITE_CONDITIONS = [
  { id: 'outdated', label: 'Appears outdated', method: 'heuristic' },
  { id: 'broken_links', label: 'Has broken links', method: 'measured' },
  { id: 'missing_contact', label: 'Missing contact information', method: 'heuristic' },
  { id: 'no_cta', label: 'No visible call to action', method: 'heuristic' },
  { id: 'no_form', label: 'No quote or request form', method: 'heuristic' },
  { id: 'poor_visual', label: 'Poor visual presentation', method: 'heuristic' },
  { id: 'missing_service_pages', label: 'Missing or thin service pages', method: 'heuristic' },
  { id: 'old_copyright', label: 'Outdated copyright year', method: 'measured' },
];

/** Requests per month a provider gives away before billing starts (Google Places Text Search, Enterprise tier). */
export const FREE_ALLOWANCE = { google_places: 1000, serpapi: 250, tavily: 1000 };
/** Requests from `add` that would be billed, given `used` so far this month. */
export const billableRequests = (used, add, free) => Math.max(0, used + add - Math.max(free, used));

export const DEFAULT_SETTINGS = {
  weights: DEFAULT_WEIGHTS,
  sender: { name: '', studio: '', website: '', email: '', phone: '', pitch: 'I design and build websites for local businesses' },
  analysis: { cacheDays: 14, concurrency: 4, checkBrokenLinks: true, respectRobots: true },
  defaults: { radiusKm: 15, unit: 'km', maxResults: 300, currency: 'USD' },
  // Google's monthly free allowance for the Places requests Meridian makes is 1,000, so that is the default hard stop.
  // serper's 2,500 free credits are a one-off allowance, so its default budget is that total rather than a monthly figure.
  budgets: { google_places: FREE_ALLOWANCE.google_places, pagespeed: 2000, osm: 0, serpapi: FREE_ALLOWANCE.serpapi, serper: 2500, tavily: FREE_ALLOWANCE.tavily },
  costs: { google_places: 35 },
};

export function defaultSearchConfig() {
  return {
    name: '',
    provider: 'auto',
    geo: { country: null, countryName: '', wholeCountry: false, areas: [], radiusKm: 15, unit: 'km', exclude: { cities: [], regions: [], postalCodes: [] } },
    industries: [], // [{ id, subs: [] }]  — empty subs means the whole industry
    keywords: { custom: [], include: [], exclude: [] },
    website: { presence: 'any', reachable: 'any', redirects: 'any', https: 'any', mobile: 'any', performance: [], conditions: [], conditionMatch: 'any' },
    social: { presence: 'any', has: [], missing: [], minCount: 0, maxCount: null },
    reviews: { minCount: null, maxCount: null, minRating: null, maxRating: null, noReviews: false, recentMonths: null, growing: false },
    business: { nameContains: '', category: '', phone: 'any', email: 'any', address: 'any', status: 'any', ownership: 'any', maxLocations: null, established: false, minCompleteness: 0 },
    contact: { form: 'any', minMethods: 0 },
    score: { min: 0 },
    options: { analyzeWebsites: true, coverage: 'standard', maxResults: 300, onlyNew: false },
    // Extra data added to what the main source returns. ratings: 'auto' uses a ratings source when one is set up.
    enrich: { ratings: 'auto', ratingsPages: 1, social: 'off', socialMax: 40, handles: true },
  };
}

/** Fill a stored/partial config with defaults so older presets keep working. */
export function normalizeConfig(input = {}) {
  const base = defaultSearchConfig();
  const out = { ...base, ...input };
  for (const k of ['geo', 'keywords', 'website', 'social', 'reviews', 'business', 'contact', 'score', 'options', 'enrich']) out[k] = { ...base[k], ...(input[k] || {}) };
  out.geo.exclude = { ...base.geo.exclude, ...(input.geo?.exclude || {}) };
  out.industries = Array.isArray(input.industries) ? input.industries : [];
  return out;
}

// One-click combinations of filters that describe common prospecting plays.
export const SHORTCUTS = [
  { id: 'rated_outdated', label: 'High ratings, outdated website', needs: 'ratings', apply: (c) => { c.reviews.minRating = 4.3; c.reviews.minCount = Math.max(c.reviews.minCount || 0, 20); c.website.presence = 'has'; c.website.conditions = [...new Set([...c.website.conditions, 'outdated'])]; } },
  { id: 'reviews_no_site', label: 'Many reviews, no website', needs: 'ratings', apply: (c) => { c.reviews.minCount = 50; c.website.presence = 'none'; } },
  { id: 'fb_no_site', label: 'Facebook but no website', apply: (c) => { c.social.has = [...new Set([...c.social.has, 'facebook'])]; c.website.presence = 'none'; } },
  { id: 'ig_no_site', label: 'Instagram but no website', apply: (c) => { c.social.has = [...new Set([...c.social.has, 'instagram'])]; c.website.presence = 'none'; } },
  { id: 'site_no_social', label: 'Website but no social profiles found', apply: (c) => { c.website.presence = 'has'; c.social.presence = 'none'; } },
  { id: 'not_mobile', label: 'Website not mobile-friendly', apply: (c) => { c.website.presence = 'has'; c.website.mobile = 'no'; } },
  { id: 'low_rated', label: 'Low ratings', needs: 'ratings', apply: (c) => { c.reviews.maxRating = 3.5; c.reviews.minCount = Math.max(c.reviews.minCount || 0, 5); } },
];

const tri = (v, yes, no) => (v === 'yes' ? yes : v === 'no' ? no : null);

/**
 * Human-readable list of every active condition in a search config.
 * Used by the builder's brief, the results header and export metadata.
 */
export function describeConfig(config, { industryLabel = (id) => id, caps = null } = {}) {
  const c = normalizeConfig(config);
  const out = [];
  const add = (group, text, extra = {}) => text && out.push({ group, text, ...extra });
  const unit = c.geo.unit === 'mi' ? 'mi' : 'km';
  const radius = unit === 'mi' ? Math.round(c.geo.radiusKm / 1.609) : c.geo.radiusKm;

  if (c.geo.countryName || c.geo.country) add('Where', c.geo.wholeCountry && !c.geo.areas.length ? `All of ${c.geo.countryName || c.geo.country}` : c.geo.countryName || c.geo.country);
  for (const a of c.geo.areas) {
    const label = a.label || a.name || a.code || a.query || 'Area';
    add('Where', a.kind === 'state' ? `${label} (whole region)` : `${label}, within ${radius} ${unit}`);
  }
  for (const x of c.geo.exclude.cities) add('Where', `Not in ${x}`);
  for (const x of c.geo.exclude.regions) add('Where', `Not in region ${x}`);
  for (const x of c.geo.exclude.postalCodes) add('Where', `Not postal code ${x}`);

  for (const i of c.industries) add('Industry', i.subs?.length ? `${industryLabel(i.id)}: ${i.subs.map(industryLabel).join(', ')}` : industryLabel(i.id));
  for (const k of c.keywords.custom) add('Industry', `Search phrase “${k}”`);
  for (const k of c.keywords.include) add('Industry', `Name or category contains “${k}”`);
  for (const k of c.keywords.exclude) add('Industry', `Name or category does not contain “${k}”`);

  const w = c.website;
  add('Website', w.presence === 'has' ? 'Has a website' : w.presence === 'none' ? 'No website on the listing' : null);
  add('Website', tri(w.reachable, 'Website is reachable', 'Website is unreachable'));
  add('Website', tri(w.redirects, 'Website redirects', 'Website does not redirect'));
  add('Website', tri(w.https, 'HTTPS enabled', 'No HTTPS'));
  add('Website', tri(w.mobile, 'Mobile-friendly', 'Not mobile-friendly'));
  if (w.performance.length) add('Website', `Loading speed: ${w.performance.join(' or ')}`);
  if (w.conditions.length) {
    const labels = w.conditions.map((id) => WEBSITE_CONDITIONS.find((x) => x.id === id)?.label || id);
    add('Website', `${w.conditionMatch === 'all' && labels.length > 1 ? 'All of' : labels.length > 1 ? 'Any of' : ''} ${labels.join('; ')}`.trim());
  }

  const s = c.social;
  add('Social', s.presence === 'has' ? 'Has at least one social profile' : s.presence === 'none' ? 'No social profiles found' : null);
  if (s.has.length) add('Social', `Has ${s.has.map(platformLabel).join(' and ')}`);
  if (s.missing.length) add('Social', `No ${s.missing.map(platformLabel).join(' or ')} found`);
  if (s.minCount > 0) add('Social', `At least ${s.minCount} platforms`);
  if (s.maxCount != null) add('Social', `At most ${s.maxCount} platforms`);

  const r = c.reviews;
  const noRatings = caps && caps.ratings === false;
  const rv = (text) => add('Reviews', text, noRatings ? { ignored: true } : {});
  if (r.noReviews) rv('No reviews yet');
  if (r.minCount != null && r.maxCount != null) rv(`${r.minCount}–${r.maxCount} reviews`);
  else if (r.minCount != null) rv(`At least ${r.minCount} reviews`);
  else if (r.maxCount != null) rv(`At most ${r.maxCount} reviews`);
  if (r.minRating != null && r.maxRating != null) rv(`Rating ${r.minRating}–${r.maxRating}★`);
  else if (r.minRating != null) rv(`Rating ${r.minRating}★ or higher`);
  else if (r.maxRating != null) rv(`Rating ${r.maxRating}★ or lower`);
  if (r.recentMonths) rv(`Reviewed in the last ${r.recentMonths} months`);
  if (r.growing) rv('Review count has grown since first seen');

  const b = c.business;
  if (b.nameContains) add('Business', `Name contains “${b.nameContains}”`);
  if (b.category) add('Business', `Category contains “${b.category}”`);
  add('Contact', tri(b.phone, 'Phone number listed', 'No phone number listed'));
  add('Contact', tri(b.email, 'Email address found', 'No email address found'));
  add('Business', tri(b.address, 'Street address listed', 'No street address listed'));
  add('Business', { operational: 'Operating', open_now: 'Open right now', closed: 'Closed (temporarily or permanently)' }[b.status]);
  add('Business', { independent: 'Independent businesses only', chain: 'Chains only' }[b.ownership]);
  if (b.maxLocations != null) add('Business', `At most ${b.maxLocations} known locations`);
  if (b.established) add('Business', 'Shows signs of being established');
  if (b.minCompleteness > 0) add('Business', `Profile at least ${b.minCompleteness}% complete`);

  add('Contact', tri(c.contact.form, 'Website has a contact form', 'Website has no contact form'));
  if (c.contact.minMethods > 0) add('Contact', `At least ${c.contact.minMethods} ways to get in touch`);

  if (c.score.min > 0) add('Score', `Lead score ${c.score.min} or higher`);
  if (c.options.onlyNew) add('Scope', 'Only businesses not seen in earlier searches');
  if (c.enrich.ratings === 'on') add('Extra data', 'Google ratings and review counts added where found');
  if (c.enrich.social === 'on') add('Extra data', `Instagram looked up by web search for up to ${c.enrich.socialMax} leads`);
  return out;
}

export const kmFrom = (value, unit) => (unit === 'mi' ? value * 1.609 : value);
