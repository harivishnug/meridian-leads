// Facts a business publishes about itself in its own web pages: structured data (schema.org JSON-LD and
// microdata) and links to its review profiles. Free, unlimited, and already fetched by the website analyzer.

const NOT_A_BUSINESS = /Product|Recipe|Book|Movie|SoftwareApplication|Course|CreativeWork|Article|BlogPosting|Offer|Service$/i;

/**
 * Read schema.org data from a parsed page.
 * @returns {{ sameAs: string[], rating: { value: number, count: number|null } | null }}
 *   sameAs – profile URLs the business lists for itself (often Instagram, Facebook, LinkedIn)
 *   rating – its published aggregate rating, normalised to a 5-point scale
 */
export function readStructuredData($) {
  const sameAs = [];
  let rating = null;
  const typeOf = (node) => [].concat(node['@type'] || []).join(' ');
  const takeRating = (ar, owner) => {
    if (rating || !ar || typeof ar !== 'object' || NOT_A_BUSINESS.test(typeOf(owner))) return;
    const value = Number(String(ar.ratingValue).replace(',', '.'));
    const best = Number(ar.bestRating) || 5;
    const count = Number(ar.reviewCount ?? ar.ratingCount);
    if (!Number.isFinite(value) || value <= 0 || value > best) return;
    rating = { value: Math.round((value / best) * 50) / 10, count: Number.isFinite(count) && count >= 0 ? Math.round(count) : null };
  };
  const visit = (node, depth = 0) => {
    if (!node || depth > 6) return;
    if (Array.isArray(node)) { node.forEach((n) => visit(n, depth + 1)); return; }
    if (typeof node !== 'object') return;
    for (const u of [].concat(node.sameAs || [])) if (typeof u === 'string') sameAs.push(u.trim());
    takeRating(node.aggregateRating, node);
    for (const k of ['@graph', 'mainEntity', 'mainEntityOfPage', 'about', 'publisher', 'provider', 'itemListElement', 'item']) visit(node[k], depth + 1);
  };
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text() || $(el).html() || '';
    try { visit(JSON.parse(raw)); } catch { /* malformed JSON-LD is common; ignore it */ }
  });
  if (!rating) {
    const scope = $('[itemprop="aggregateRating"]').first();
    if (scope.length && !NOT_A_BUSINESS.test(scope.closest('[itemtype]').not(scope).attr('itemtype') || scope.parent().closest('[itemtype]').attr('itemtype') || '')) {
      const read = (sel) => { const el = scope.find(sel).first(); return el.attr('content') ?? el.text(); };
      takeRating({ ratingValue: read('[itemprop="ratingValue"]'), bestRating: read('[itemprop="bestRating"]') || 5, reviewCount: read('[itemprop="reviewCount"], [itemprop="ratingCount"]') }, {});
    }
  }
  return { sameAs: [...new Set(sameAs)], rating };
}

const REVIEW_SITES = [
  ['google', 'Google', /(^|\.)g\.page$|^maps\.app\.goo\.gl$|^goo\.gl$|(^|\.)google\.[a-z.]+$|^g\.co$/, /^\/(maps\/place|maps\?cid=|maps\/search|local\/writereview|search\?.*ludocid|kgs\/|maps\/)|^\/[A-Za-z0-9_-]{6,}/],
  ['yelp', 'Yelp', /(^|\.)yelp\.[a-z.]+$/, /^\/biz\//],
  ['trustpilot', 'Trustpilot', /(^|\.)trustpilot\.com$/, /^\/review\//],
  ['tripadvisor', 'Tripadvisor', /(^|\.)tripadvisor\.[a-z.]+$/, /_Review-|ShowUserReviews|Restaurant_Review|Hotel_Review|Attraction_Review/],
  ['bbb', 'Better Business Bureau', /(^|\.)bbb\.org$/, /\/profile\//],
  ['houzz', 'Houzz', /(^|\.)houzz\.[a-z.]+$/, /^\/(pro|professionals|hznb)\//],
  ['angi', 'Angi', /(^|\.)(angi|angieslist)\.com$/, /^\/(companylist|business)\//],
  ['homeadvisor', 'HomeAdvisor', /(^|\.)homeadvisor\.com$/, /^\/(rated|sp)\b/],
  ['thumbtack', 'Thumbtack', /(^|\.)thumbtack\.com$/, /\/service\//],
  ['nextdoor', 'Nextdoor', /(^|\.)nextdoor\.[a-z.]+$/, /^\/pages\//],
  ['checkatrade', 'Checkatrade', /(^|\.)checkatrade\.com$/, /^\/trades\//],
  ['trustatrader', 'TrustATrader', /(^|\.)trustatrader\.com$/, /^\/traders\//],
];
export const REVIEW_SITE_LABELS = Object.fromEntries(REVIEW_SITES.map(([id, label]) => [id, label]));

/** If `href` points at a review profile, return `{ site, url }`. */
export function reviewLinkFrom(href) {
  let u;
  try { u = new URL(href); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const pathAndQuery = u.pathname + u.search;
  for (const [site, , hostRe, pathRe] of REVIEW_SITES) {
    if (!hostRe.test(host)) continue;
    if (site === 'google') {
      const short = /^(g\.page|maps\.app\.goo\.gl|g\.co)$/.test(host) || (host === 'goo.gl' && u.pathname.startsWith('/maps'));
      if (!short && !(/(^|\.)google\./.test(host) && /^\/(maps\/place|maps\/search|local\/writereview)|[?&](cid|ludocid|placeid)=/.test(pathAndQuery))) continue;
      return { site, url: u.href };
    }
    if (pathRe.test(pathAndQuery)) return { site, url: u.href };
  }
  return null;
}

// ---------- marketing and tracking tags ----------
// Scripts a business pays for or set up on purpose. `ads` means money is being spent on advertising;
// `analytics` means someone is watching the numbers; `tools` are lead-capture add-ons.
const MARKETING_TAGS = [
  ['ads', 'Google Ads', /googleadservices\.com|googlesyndication\.com\/pagead|google\.com\/pagead|['"]AW-\d{6,}/i],
  ['ads', 'Meta Pixel', /connect\.facebook\.net\/[^"'\s]*\/fbevents\.js|\bfbq\s*\(\s*['"]init['"]/i],
  ['ads', 'TikTok Pixel', /analytics\.tiktok\.com|\bttq\.load\s*\(/i],
  ['ads', 'LinkedIn Insight Tag', /snap\.licdn\.com|_linkedin_partner_id/i],
  ['ads', 'Microsoft Ads', /bat\.bing\.com/i],
  ['ads', 'Pinterest Tag', /s\.pinimg\.com\/ct\/|\bpintrk\s*\(/i],
  ['ads', 'Call tracking', /cdn\.callrail\.com|calltrk|calltrackingmetrics\.com|whatconverts\.com/i],
  ['analytics', 'Google Tag Manager', /googletagmanager\.com\/gtm\.js|['"]GTM-[A-Z0-9]{4,}/i],
  ['analytics', 'Google Analytics', /googletagmanager\.com\/gtag\/js|google-analytics\.com\/(analytics|ga)\.js|['"]G-[A-Z0-9]{6,}['"]|['"]UA-\d{4,}-\d+['"]/i],
  ['analytics', 'Microsoft Clarity', /clarity\.ms\/tag/i],
  ['analytics', 'Hotjar', /static\.hotjar\.com|\bhjid\s*:/i],
  ['tools', 'Live chat', /embed\.tawk\.to|widget\.intercom\.io|js\.driftt\.com|code\.tidio\.co|client\.crisp\.chat|cdn\.livechatinc\.com|widget\.podium\.com|js\.hs-scripts\.com/i],
  ['tools', 'Email marketing', /chimpstatic\.com|list-manage\.com|static\.klaviyo\.com|constantcontact\.com|cdn\.mailerlite\.com/i],
  ['tools', 'Online booking', /calendly\.com|squareup\.com\/appointments|acuityscheduling\.com|booksy\.com|fresha\.com|housecallpro\.com|jobber\.com|servicetitan/i],
];

/**
 * Marketing tags present in a page's source: { ads: [...], analytics: [...], tools: [...] }.
 * Tags loaded only through a tag manager are not in the source and cannot be seen here.
 */
export function detectMarketing(html) {
  const src = String(html || '').slice(0, 1500000);
  const out = { ads: [], analytics: [], tools: [] };
  for (const [group, label, re] of MARKETING_TAGS) if (re.test(src) && !out[group].includes(label)) out[group].push(label);
  return out;
}
