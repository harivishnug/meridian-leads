import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhone, normalizeUrl, socialFromUrl, socialFromHandle, cleanEmail, nameKey, dedupeKey, haversineKm, boxAround } from '../normalize.js';
import { scoreLead } from '../scoring.js';
import { stage1, stage2, requiresAnalysis, ignoredFilters } from '../filters.js';
import { normalizeConfig, describeConfig, classify, SHORTCUTS, defaultSearchConfig, billableRequests } from '../../shared/constants.js';
import { selectedSubs, TAXONOMY } from '../../shared/taxonomy.js';
import { googlePlaces } from '../providers/google.js';
import { osm } from '../providers/osm.js';

const CAPS = { ratings: true, status: true };
const biz = (over = {}) => ({
  name: 'Acme Painting', category: 'Painter', types: [], provider: 'google_places', industry_id: 'painting', industry_label: 'Painting contractors',
  address: '1 High St, Leeds', city: 'Leeds', phone: '+44 113 496 0000', email: null, rating: 4.7, review_count: 146, reviews: null,
  business_status: 'OPERATIONAL', hours: ['Mon 9-5'], completeness: 100, has_website: 1, site_condition: 'outdated', social: { instagram: 'https://www.instagram.com/acme' }, is_chain: 0,
  analysis: { ok: true, flags: { reachable: true, https: true, mobileFriendly: false, outdated: true, noCta: true, noForm: false, performance: 'average', brokenLinks: false, missingContact: false, missingServicePages: false, oldCopyright: true, poorVisual: false, redirects: false }, extracted: { hasContactForm: true, copyrightYear: 2019 } },
  ...over,
});

test('phone numbers normalise to E.164 using the search country', () => {
  assert.equal(normalizePhone('(512) 555-0142', 'US').e164, '+15125550142');
  assert.equal(normalizePhone('020 7946 0958', 'GB').e164, '+442079460958');
  assert.equal(normalizePhone('+49 30 4926372; +49 30 111', 'DE').e164, '+49304926372');
  assert.equal(normalizePhone('n/a', 'US'), null);
});

test('website URLs are cleaned and social pages are not treated as websites', () => {
  const u = normalizeUrl('HTTP://www.Example.com/?utm_source=gmb&x=1#top');
  assert.equal(u.url, 'http://www.example.com?x=1');
  assert.equal(u.domain, 'example.com');
  assert.equal(u.social, null);
  assert.equal(normalizeUrl('facebook.com/acmepainting').social.platform, 'facebook');
  assert.equal(normalizeUrl('not a url'), null);
  assert.equal(normalizeUrl(''), null);
});

test('social links: profiles are kept, share buttons and posts are ignored', () => {
  assert.deepEqual(socialFromUrl('https://m.facebook.com/AcmePainting/'), { platform: 'facebook', url: 'https://www.facebook.com/AcmePainting' });
  assert.equal(socialFromUrl('https://www.facebook.com/sharer/sharer.php?u=x'), null);
  assert.equal(socialFromUrl('https://twitter.com/intent/tweet?text=x'), null);
  assert.equal(socialFromUrl('https://www.instagram.com/p/Cabc123/'), null);
  assert.equal(socialFromUrl('https://twitter.com/acme').platform, 'x');
  assert.equal(socialFromUrl('https://www.youtube.com/watch?v=1'), null);
  assert.equal(socialFromUrl('https://www.linkedin.com/company/acme').platform, 'linkedin');
  assert.equal(socialFromUrl('https://example.com/facebook'), null);
  assert.equal(socialFromHandle('instagram', '@acme.paint').url, 'https://www.instagram.com/acme.paint');
});

test('emails: junk and asset names are rejected', () => {
  assert.equal(cleanEmail('mailto:Info@Acme.co.uk?subject=Hi'), 'info@acme.co.uk');
  assert.equal(cleanEmail('logo@2x.png'), null);
  assert.equal(cleanEmail('user@example.com'), null);
});

test('duplicate keys ignore company suffixes, punctuation and accents', () => {
  assert.equal(nameKey('Müller & Söhne GmbH'), nameKey('muller and sohne'));
  assert.equal(dedupeKey('Acme Ltd.', 53.80012, -1.54912), dedupeKey('ACME', 53.80031, -1.54934));
  assert.notEqual(dedupeKey('Acme', 53.8, -1.5), dedupeKey('Acme', 53.9, -1.5));
});

test('geometry helpers', () => {
  assert.ok(Math.abs(haversineKm(51.5072, -0.1276, 48.8566, 2.3522) - 344) < 5);
  const box = boxAround(51.5, 0, 10);
  assert.ok(Math.abs(haversineKm(51.5, 0, box.north, 0) - 10) < 0.2);
});

test('score: a reviewed business with an outdated, non-mobile site is a high-potential lead with reasons', () => {
  const s = scoreLead(biz());
  assert.ok(s.score >= 75, `expected >= 75, got ${s.score}`);
  assert.equal(s.class, classify(s.score));
  assert.ok(s.positives.includes('146 Google reviews'));
  assert.ok(s.positives.includes('Poor mobile usability'));
  assert.match(s.headline, /High-potential lead|Exceptional opportunity/);
  assert.equal(s.breakdown.length, 6);
  assert.ok(Math.abs(s.breakdown.reduce((n, d) => n + d.max, 0) - 100) < 0.2);
});

test('score: no website alone does not make a high score', () => {
  const thin = scoreLead(biz({ has_website: 0, site_condition: 'none', analysis: null, review_count: 0, rating: null, phone: null, social: {}, address: null, hours: null, completeness: 30 }));
  assert.ok(thin.score < 40, `expected < 40, got ${thin.score}`);
  assert.ok(thin.breakdown[0].notes.some((n) => /little interest/.test(n)));
  const proven = scoreLead(biz({ has_website: 0, site_condition: 'none', analysis: null, review_count: 180, rating: 4.8 }));
  assert.ok(proven.score >= 75, `expected >= 75, got ${proven.score}`);
  assert.ok(proven.score - thin.score > 35);
});

test('score: a good website scores lower than a weak one; chains and closures are penalised', () => {
  const good = scoreLead(biz({ site_condition: 'good', analysis: { ok: true, flags: { reachable: true, https: true, mobileFriendly: true, outdated: false, noCta: false, noForm: false, performance: 'fast' }, extracted: { hasContactForm: true } } }));
  const weak = scoreLead(biz());
  assert.ok(weak.score - good.score >= 15);
  assert.ok(scoreLead(biz({ is_chain: 1, chain_evidence: 'brand' })).score < weak.score);
  assert.ok(scoreLead(biz({ business_status: 'CLOSED_PERMANENTLY' })).score <= 10);
});

test('score: sources without ratings are scored neutrally, not as zero', () => {
  const s = scoreLead(biz({ provider: 'osm', rating: null, review_count: null }));
  const rep = s.breakdown.find((d) => d.id === 'reputation');
  assert.equal(rep.points, rep.max / 2);
  assert.match(rep.notes[0], /does not provide ratings/);
});

test('score: custom weights change the result and always total 100', () => {
  const s = scoreLead(biz(), { website: 100, reputation: 0, credibility: 0, social: 0, contact: 0, industry: 0 });
  assert.equal(s.breakdown[0].max, 100);
  assert.equal(s.score, Math.round(s.breakdown[0].points));
});

test('stage 1 filters use listing data only', () => {
  const c = normalizeConfig({ reviews: { minCount: 50, minRating: 4.5 }, website: { presence: 'has' }, keywords: { exclude: ['supply'] } });
  assert.equal(stage1(biz(), c, CAPS).pass, true);
  assert.match(stage1(biz({ review_count: 12 }), c, CAPS).reason, /Fewer than 50 reviews/);
  assert.match(stage1(biz({ rating: 4.2 }), c, CAPS).reason, /Rating below 4.5/);
  assert.match(stage1(biz({ has_website: 0 }), c, CAPS).reason, /No website/);
  assert.match(stage1(biz({ name: 'Acme Paint Supply' }), c, CAPS).reason, /excluded keyword/);
});

test('stage 1: review filters are skipped for sources without ratings, and reported', () => {
  const c = normalizeConfig({ reviews: { minCount: 50 }, business: { status: 'operational' } });
  const noCaps = { ratings: false, status: false };
  assert.equal(stage1(biz({ rating: null, review_count: null, business_status: null }), c, noCaps).pass, true);
  assert.equal(ignoredFilters(c, noCaps).length, 2);
  assert.equal(ignoredFilters(c, CAPS).length, 0);
});

test('stage 1: location exclusions and closed businesses', () => {
  const c = normalizeConfig({ geo: { exclude: { cities: ['Leeds'], postalCodes: ['SW1'] } } });
  assert.match(stage1(biz(), c, CAPS).reason, /excluded city/);
  assert.match(stage1(biz({ city: 'London', address: 'x', postal_code: 'SW1A 1AA' }), c, CAPS).reason, /excluded postal code/);
  const closed = normalizeConfig({ business: { status: 'operational' } });
  assert.equal(stage1(biz({ business_status: 'CLOSED_TEMPORARILY' }), closed, CAPS).pass, false);
});

test('stage 2 filters use website analysis, social links and contact details', () => {
  const c = normalizeConfig({ website: { mobile: 'no', conditions: ['outdated', 'no_cta'], conditionMatch: 'all' }, social: { has: ['instagram'] }, contact: { minMethods: 2 } });
  assert.equal(requiresAnalysis(c), true);
  assert.equal(stage2(biz(), c).pass, true);
  assert.match(stage2(biz({ analysis: { ok: true, flags: { reachable: true, mobileFriendly: true } } }), c).reason, /Mobile-friendly/);
  assert.match(stage2(biz({ social: {} }), c).reason, /No instagram profile/);
  assert.match(stage2(biz({ has_website: 0 }), c).reason, /No website to assess/);
  const unknown = normalizeConfig({ website: { mobile: 'no' } });
  assert.equal(stage2(biz({ analysis: { ok: false, condition: 'blocked', flags: { reachable: null } } }), unknown).pass, false, 'unknown must not count as a match');
  const down = normalizeConfig({ website: { reachable: 'no' } });
  assert.equal(stage2(biz({ analysis: { ok: false, condition: 'unreachable', flags: { reachable: false } } }), down).pass, true);
});

test('stage 2: minimum score and ownership', () => {
  const c = normalizeConfig({ score: { min: 80 }, business: { ownership: 'independent' } });
  assert.equal(stage2({ ...biz(), scored: { score: 85, established: [] } }, c).pass, true);
  assert.match(stage2({ ...biz(), scored: { score: 60, established: [] } }, c).reason, /below 80/);
  assert.match(stage2({ ...biz({ is_chain: 1 }), scored: { score: 90, established: [] } }, c).reason, /chain/);
});

test('describeConfig lists every active condition and flags unsupported ones', () => {
  const c = defaultSearchConfig();
  assert.equal(describeConfig(c).length, 0);
  SHORTCUTS.find((s) => s.id === 'rated_outdated').apply(c);
  c.geo.country = 'GB'; c.geo.countryName = 'United Kingdom'; c.geo.areas.push({ kind: 'city', label: 'Leeds, England' });
  const list = describeConfig(c, { caps: { ratings: false } });
  assert.ok(list.some((x) => x.text === 'Has a website'));
  assert.ok(list.some((x) => x.group === 'Reviews' && x.ignored));
  assert.ok(list.some((x) => /Leeds, England, within 15 km/.test(x.text)));
});

test('taxonomy: every subcategory has a phrase, and plans are built per provider', () => {
  for (const c of TAXONOMY) for (const s of c.subs) { assert.ok(s.phrase, s.id); assert.ok(s.osm.length, `${s.id} has no OSM mapping`); }
  const config = normalizeConfig({ industries: [{ id: 'painting', subs: [] }, { id: 'dental', subs: ['dental.dentists'] }], keywords: { custom: ['epoxy flooring'] }, options: { coverage: 'deep' } });
  assert.equal(selectedSubs(config.industries).length, 4);
  const areas = [{ kind: 'city', label: 'Leeds, England', text: 'Leeds, England United Kingdom', lat: 53.8, lng: -1.55, radiusKm: 10, countryCode: 'GB' }];
  const g = googlePlaces.plan(config, areas);
  assert.equal(g.length, 5 * 9, 'phrases x 9 grid cells');
  assert.match(g[0].payload.textQuery, /in Leeds/);
  const o = osm.plan(config, areas);
  assert.equal(o.length, 3, 'one query per industry plus one per custom phrase');
  assert.ok(o[0].payload.filters.includes('craft=painter'));
});

test("free allowance: only requests beyond the free cap are billable", () => {
  assert.equal(billableRequests(0, 45, 1000), 0);
  assert.equal(billableRequests(990, 45, 1000), 35);
  assert.equal(billableRequests(1200, 100, 1000), 100);
  assert.equal(billableRequests(0, 1000, 1000), 0);
});
