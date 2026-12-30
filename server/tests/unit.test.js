import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhone, normalizeUrl, socialFromUrl, socialFromHandle, cleanEmail, nameKey, dedupeKey, haversineKm, boxAround } from '../normalize.js';
import { scoreLead } from '../scoring.js';
import { detectMarketing } from '../sitedata.js';
import { stage1, stage2, requiresAnalysis, ignoredFilters } from '../filters.js';
import { normalizeConfig, describeConfig, classify, SHORTCUTS, defaultSearchConfig } from '../../shared/constants.js';
import { selectedSubs, TAXONOMY } from '../../shared/taxonomy.js';
import { osm } from '../providers/osm.js';

const CAPS = { ratings: true, status: true };
const biz = (over = {}) => ({
  name: 'Acme Painting', category: 'Painter', types: [], provider: 'serpapi', industry_id: 'painting', industry_label: 'Painting contractors',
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
  assert.equal(s.breakdown.length, 7);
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

test('score: a listed address that does not load is a caution, not a redesign opportunity', () => {
  // The shape Overture listings arrive in: no ratings, an email, and a website address whose domain has lapsed.
  const listing = { provider: 'overture', rating: null, review_count: null, email: 'owner@example.org', social: {}, hours: null };
  const dead = scoreLead(biz({ ...listing, site_condition: 'unreachable', analysis: { ok: false, condition: 'unreachable', error: 'The domain does not resolve (DNS lookup failed)', flags: { reachable: false } } }));
  const weak = scoreLead(biz(listing));
  assert.ok(dead.score < 60, `expected below Good potential, got ${dead.score}`);
  assert.ok(weak.score - dead.score >= 10, `a working but weak site must outrank a dead address: ${weak.score} vs ${dead.score}`);
  assert.ok(!dead.positives.some((p) => /down or broken|does not load/i.test(p)));
  assert.ok(dead.cautions.some((c) => /does not load/.test(c)));
  assert.doesNotMatch(dead.headline, /High-potential|Exceptional/);
  // Social profiles next to a dead address say nothing about the website lagging behind.
  const withSocial = scoreLead(biz({ ...listing, social: { facebook: 'https://www.facebook.com/acme' }, site_condition: 'unreachable', analysis: { ok: false, condition: 'unreachable', flags: { reachable: false } } }));
  assert.ok(!withSocial.breakdown.find((d) => d.id === 'social').notes.some((n) => /lags behind/.test(n)));
  assert.ok(withSocial.score < 65, `expected well below High potential, got ${withSocial.score}`);
});

test('score: sources without ratings are scored neutrally, not as zero', () => {
  const s = scoreLead(biz({ provider: 'osm', rating: null, review_count: null }));
  const rep = s.breakdown.find((d) => d.id === 'reputation');
  assert.equal(rep.points, rep.max / 2);
  assert.match(rep.notes[0], /does not provide ratings/);
});

test('score: buying signals: ad tags, recent reviews and owner replies raise the score; unknown is neutral', () => {
  const act = (over) => scoreLead(biz(over)).breakdown.find((d) => d.id === 'activity');
  const unknown = act({ reviews: null });
  assert.equal(unknown.points, Math.round(unknown.max * 0.4 * 10) / 10, 'no data yet scores as neutral');
  assert.match(unknown.notes[0], /Not known yet/);

  const days = (n) => new Date(Date.now() - n * 864e5).toISOString();
  const analysis = { ok: true, flags: {}, extracted: { marketing: { ads: ['Google Ads', 'Meta Pixel'], analytics: ['Google Analytics'], tools: [] } } };
  const reviews = [{ rating: 5, publishedAt: days(5), replied: true }, { rating: 5, publishedAt: days(20), replied: true }, { rating: 4, publishedAt: days(60), replied: false }, { rating: 5, publishedAt: days(300), replied: false }];
  const busy = scoreLead(biz({ analysis, reviews }));
  const dim = busy.breakdown.find((d) => d.id === 'activity');
  assert.equal(dim.points, dim.max, 'ads, three recent reviews and replies fill the dimension');
  assert.ok(busy.positives.includes('Already spends on marketing (Google Ads, Meta Pixel)'));
  assert.ok(busy.positives.includes('Customers are active now (3 reviews in the last 90 days)'));
  assert.ok(busy.positives.includes('Owner replies to reviews'));

  const quiet = scoreLead(biz({ analysis: { ok: true, flags: {}, extracted: { marketing: { ads: [], analytics: [], tools: [] } } }, reviews: [{ rating: 4, publishedAt: days(400), replied: false }] }));
  assert.ok(quiet.cautions.includes('No recent reviews: the business may be quiet'));
  assert.ok(quiet.breakdown.find((d) => d.id === 'activity').points < unknown.points);
  // Reviews fetched before replies were read carry no `replied` flag: that is unknown, not "never replies".
  assert.ok(!act({ reviews: [{ rating: 5, publishedAt: days(3) }] }).notes.some((n) => /Owner/.test(n)));
});

test('marketing tags are read from the page source', () => {
  const found = detectMarketing(`<script async src="https://www.googletagmanager.com/gtag/js?id=G-ABC1234XYZ"></script><script>gtag('config','AW-123456789');fbq('init','1');</script><script src="https://embed.tawk.to/abc/default"></script>`);
  assert.deepEqual(found, { ads: ['Google Ads', 'Meta Pixel'], analytics: ['Google Analytics'], tools: ['Live chat'] });
  assert.deepEqual(detectMarketing('<p>We love Google and Facebook.</p>'), { ads: [], analytics: [], tools: [] });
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
  const config = normalizeConfig({ industries: [{ id: 'painting', subs: [] }, { id: 'dental', subs: ['dental.dentists'] }], keywords: { custom: ['epoxy flooring'] } });
  assert.equal(selectedSubs(config.industries).length, 4);
  const areas = [{ kind: 'city', label: 'Leeds, England', text: 'Leeds, England United Kingdom', lat: 53.8, lng: -1.55, radiusKm: 10, countryCode: 'GB' }];
  const o = osm.plan(config, areas);
  assert.equal(o.length, 3, 'one query per industry plus one per custom phrase');
  assert.ok(o[0].payload.filters.includes('craft=painter'));
});


test('pipeline times are written DD/MM/YY HH:MM AM/PM, in Indian time and in the lead\'s own', async () => {
  const { stamp, zoneName, bothTimes, stayed } = await import('../../shared/leadTime.js');
  const { timeZoneOf } = await import('../geo.js');
  const at = '2026-12-30T10:45:00.000Z';
  assert.equal(stamp(at), '30/12/26 04:15 PM');
  assert.equal(stamp(at, 'Europe/London'), '30/12/26 10:45 AM');
  assert.equal(stamp('2026-12-30T19:00:00.000Z'), '31/12/26 12:30 AM', 'the date follows the zone, and midnight is 12 AM');
  assert.equal(stamp('2026-12-30T06:35:00.000Z'), '30/12/26 12:05 PM', 'noon is 12 PM');
  assert.equal(stamp(at, 'Not/AZone'), null);
  assert.equal(stamp('never'), null);
  assert.equal(zoneName(at, 'Asia/Kolkata'), 'IST');
  assert.equal(zoneName(at, 'Europe/London'), 'GMT');
  assert.equal(zoneName('2026-07-01T10:00:00Z', 'Europe/London'), 'BST', 'summer time has its own name');
  assert.equal(zoneName(at, 'America/New_York'), 'EST');
  assert.deepEqual(bothTimes(at, 'America/Chicago'), { ist: '30/12/26 04:15 PM', local: '30/12/26 04:45 AM', zone: 'CST' });
  assert.deepEqual(bothTimes(at, 'Asia/Kolkata'), { ist: '30/12/26 04:15 PM', local: null, zone: null }, 'a lead in India shows one time');
  assert.deepEqual(bothTimes(at, 'Asia/Colombo'), { ist: '30/12/26 04:15 PM', local: null, zone: null }, 'and so does one whose clock reads the same');
  assert.deepEqual(bothTimes(at, null), { ist: '30/12/26 04:15 PM', local: null, zone: null });
  assert.equal(stayed('2026-12-30T10:00:00Z', '2026-12-30T10:00:20Z'), 'under a minute');
  assert.equal(stayed('2026-12-30T10:00:00Z', '2026-12-30T10:45:00Z'), '45 min');
  assert.equal(stayed('2026-12-28T10:00:00Z', '2026-12-30T11:00:00Z'), '2 days');

  assert.equal(timeZoneOf({ lat: 53.8, lng: -1.55, country_code: 'GB' }), 'Europe/London');
  assert.equal(timeZoneOf({ lat: 31.76, lng: -106.48, country_code: 'US' }), 'America/Denver', 'coordinates decide inside a country with several zones');
  assert.equal(timeZoneOf({ lat: null, lng: null, country_code: 'IN' }), 'Asia/Kolkata', 'a one-clock country is enough without coordinates');
  assert.equal(timeZoneOf({ lat: null, lng: null, country_code: 'US' }), null, 'a country with several clocks is not guessed');
  assert.equal(timeZoneOf({}), null);
});
