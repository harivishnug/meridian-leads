// Extra data: ratings merged from a second source, ratings and profiles a business publishes on its own site,
// Instagram lookups, open-data handle matching, reviews on demand.
// The sources here are test doubles; nothing in this file reaches the network (the fixture website is local).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import * as cheerio from 'cheerio';
import { app } from '../index.js';
import { setTokenVerifier } from '../auth.js';
import { PROVIDERS } from '../providers/index.js';
import { ProviderError } from '../http.js';
import { readStructuredData, reviewLinkFrom } from '../sitedata.js';
import { fromSerpApi, fromSerper, addressParts, serpapi, serper } from '../providers/serp.js';
import { pickProfile, matchHandles, sameBusiness, nameTokens, profileQuery } from '../lookup.js';
import { stage1, stage2 } from '../filters.js';
import { scoreLead } from '../scoring.js';
import { normalizeConfig } from '../../shared/constants.js';
import { upsertListing } from '../businesses.js';
import { C } from '../store.js';
import { recordListingChanges, recordSiteChange, listEvents, setSchedule, runDueSchedules } from '../watch.js';
import { parseHours, approachFor } from '../approach.js';
import { activitySignals } from '../signals.js';

// ---------------------------------------------------------------- pure pieces

test('structured data: profiles and the published rating are read from JSON-LD, including @graph', () => {
  const $ = cheerio.load(`<script type="application/ld+json">{"@context":"https://schema.org","@graph":[
    {"@type":"WebSite","name":"x"},
    {"@type":"RoofingContractor","name":"Summit","sameAs":["https://www.instagram.com/summitroofline","https://www.facebook.com/summitroofline"],
     "aggregateRating":{"@type":"AggregateRating","ratingValue":"4.8","reviewCount":"132"}}]}</script>
    <script type="application/ld+json">{ this is not json </script>`);
  const d = readStructuredData($);
  assert.deepEqual(d.rating, { value: 4.8, count: 132 });
  assert.deepEqual(d.sameAs, ['https://www.instagram.com/summitroofline', 'https://www.facebook.com/summitroofline']);
});

test('structured data: other scales are converted, product ratings are ignored, microdata works', () => {
  const ten = readStructuredData(cheerio.load('<script type="application/ld+json">{"@type":"LocalBusiness","aggregateRating":{"ratingValue":9.2,"bestRating":10,"ratingCount":40}}</script>'));
  assert.deepEqual(ten.rating, { value: 4.6, count: 40 });
  const product = readStructuredData(cheerio.load('<script type="application/ld+json">{"@type":"Product","name":"Shingle","aggregateRating":{"ratingValue":5,"reviewCount":3}}</script>'));
  assert.equal(product.rating, null, 'a rating of a product is not a rating of the business');
  const micro = readStructuredData(cheerio.load('<div itemscope itemtype="https://schema.org/LocalBusiness"><div itemprop="aggregateRating" itemscope><span itemprop="ratingValue">4.5</span> from <span itemprop="reviewCount">27</span></div></div>'));
  assert.deepEqual(micro.rating, { value: 4.5, count: 27 });
  assert.equal(readStructuredData(cheerio.load('<p>nothing</p>')).rating, null);
});

test('review-profile links are recognised; homepages and share links are not', () => {
  assert.equal(reviewLinkFrom('https://www.google.com/maps/place/Acme+Roofing/@29.7,-95.3,17z').site, 'google');
  assert.equal(reviewLinkFrom('https://g.page/acme-roofing').site, 'google');
  assert.equal(reviewLinkFrom('https://www.yelp.com/biz/acme-roofing-houston').site, 'yelp');
  assert.equal(reviewLinkFrom('https://www.bbb.org/us/tx/houston/profile/roofing/acme-0915-1').site, 'bbb');
  assert.equal(reviewLinkFrom('https://www.yelp.com/'), null);
  assert.equal(reviewLinkFrom('https://www.google.com/search?q=roofing'), null);
  assert.equal(reviewLinkFrom('https://www.facebook.com/acme'), null);
  assert.equal(reviewLinkFrom('mailto:a@b.co'), null);
});

test('Google Maps results from both services map to the same listing shape', () => {
  const a = fromSerpApi({ title: 'Prime Texas Metal Roofs', place_id: 'ChIJabc', data_id: '0x1:0x2', data_cid: '123', gps_coordinates: { latitude: 29.8, longitude: -95.4 },
    rating: 4.7, reviews: 146, type: 'Roofing contractor', types: ['Roofing contractor'], address: '2417 North Fwy, Houston, TX 77009', open_state: 'Open ⋅ Closes 6 PM',
    phone: '(832) 993-7507', website: 'https://www.primetxmetalroofs.com/', operating_hours: { monday: '8 AM–6 PM' } });
  assert.equal(a.providerId, 'ChIJabc');
  assert.equal(a.rating, 4.7); assert.equal(a.reviewCount, 146);
  assert.equal(a.city, 'Houston'); assert.equal(a.region, 'TX'); assert.equal(a.postalCode, '77009');
  assert.equal(a.businessStatus, 'OPERATIONAL');
  assert.deepEqual(a.refs.google, { placeId: 'ChIJabc', dataId: '0x1:0x2', cid: '123' });
  assert.equal(a.mapsUrl, 'https://www.google.com/maps/place/?q=place_id:ChIJabc');
  assert.deepEqual(a.hours, ['Monday: 8 AM–6 PM']);

  const none = fromSerpApi({ title: 'New Roofer', place_id: 'ChIJnew', open_state: 'Permanently closed' });
  assert.equal(none.rating, null); assert.equal(none.reviewCount, 0, 'no rating on Google Maps means no reviews');
  assert.equal(none.businessStatus, 'CLOSED_PERMANENTLY');

  const b = fromSerper({ title: 'Prime Texas Metal Roofs', placeId: 'ChIJabc', cid: '123', latitude: 29.8, longitude: -95.4, rating: 4.7, ratingCount: 146, type: 'Roofing contractor', address: '2417 North Fwy, Houston, TX 77009', phoneNumber: '(832) 993-7507', website: 'https://www.primetxmetalroofs.com/' });
  for (const k of ['providerId', 'name', 'rating', 'reviewCount', 'phone', 'website', 'city', 'lat', 'lng']) assert.deepEqual(b[k], a[k], k);
  assert.deepEqual(addressParts('12 High St, Leeds LS1 4AB'), { city: 'Leeds', postalCode: 'LS1 4AB' });
  assert.deepEqual(addressParts('Houston'), {});
});

test('ratings sources plan one query per area and phrase, and declare what they can do', () => {
  const config = normalizeConfig({ industries: [{ id: 'roofing', subs: [] }], keywords: { custom: ['metal roofs'] } });
  const areas = [{ kind: 'city', label: 'Houston, Texas', text: 'Houston, Texas, United States', lat: 29.76, lng: -95.36, radiusKm: 15, countryCode: 'US' }, { kind: 'state', label: 'Texas', text: 'Texas, United States', lat: null, lng: null, radiusKm: null, countryCode: 'US' }];
  const tasks = serpapi.plan(config, areas, { pages: 2 });
  assert.equal(tasks.length, 6, '3 phrases x 2 areas');
  assert.equal(tasks[0].payload.ll, '@29.76,-95.36,12z');
  assert.equal(tasks[0].payload.pages, 2);
  assert.equal(tasks.at(-1).payload.ll, null, 'a whole region is searched by text only');
  assert.match(tasks.at(-1).payload.q, /in Texas, United States$/);
  for (const p of [serpapi, serper]) { assert.equal(p.requiresKey, true); assert.ok(p.can.ratings && p.can.reviews && p.can.webLookup); }
});

test('profile lookup accepts a clear match and refuses a doubtful one', () => {
  const biz = { name: 'Prime Texas Metal Roofs', city: 'Houston', website_domain: 'primetxmetalroofs.com' };
  const ig = (handle, title = '', text = '') => ({ url: `https://www.instagram.com/${handle}/`, title, text });
  assert.deepEqual(pickProfile([ig('primetxmetalroofs')], biz), { url: 'https://www.instagram.com/primetxmetalroofs', confidence: 'strong' }, 'handle equals the website domain');
  assert.equal(pickProfile([ig('primetexasmetal', 'Prime Texas Metal Roofs (@primetexasmetal)')], { ...biz, website_domain: null }).confidence, 'strong', 'handle contains the distinctive name');
  assert.equal(pickProfile([ig('ptmr_tx', 'Prime Texas Metal Roofs | Houston TX roofing')], { ...biz, website_domain: null }).confidence, 'likely', 'name in the title and the city mentioned');
  assert.equal(pickProfile([ig('ptmr_tx', 'Prime Texas Metal Roofs')], { ...biz, website_domain: null }), null, 'no city: not sure enough');
  assert.equal(pickProfile([ig('dallasroofpros', 'Dallas Roof Pros')], biz), null, 'a different business');
  assert.equal(pickProfile([{ url: 'https://www.facebook.com/primetxmetalroofs', title: '' }], biz), null, 'wrong platform');
  assert.equal(pickProfile([ig('p/Cabc123')], biz), null, 'a post is not a profile');
  assert.equal(pickProfile([ig('localroofing')], { name: 'Local Roofing', city: 'Houston' }), null, 'a name of generic words cannot be matched safely');
  assert.deepEqual(nameTokens('The Houston Roofing Company LLC', 'Houston'), []);
  assert.deepEqual(profileQuery({ name: 'Rey "My" Roofer', city: 'El Paso' }), { text: '"Rey My Roofer" El Paso', site: 'instagram.com' });
});

test('open-data handles attach only to the same business', () => {
  const biz = [
    { id: 'a', name: 'HomeCoin Roofing', phone_e164: '+12818999522', lat: 29.74, lng: -95.48 },
    { id: 'b', name: 'Tip Top Sheet Metal Inc.', phone_e164: null, lat: 29.9301, lng: -95.4302 },
    { id: 'c', name: 'Shared Office Roofing', phone_e164: '+17135550000', lat: 29.7, lng: -95.3 },
  ];
  const rows = [
    { name: 'HomeCoin Roofing', lat: 29.75, lng: -95.47, tel: '(281) 899-9522', instagram: 'homecoinroofing', twitter: '@homecoinroofers', facebook_id: '111585458248602', email: 'hi@homecoinroofing.com' },
    { name: 'Tip Top Sheet Metal', lat: 29.9302, lng: -95.4303, tel: null, instagram: 'https://www.instagram.com/tiptoptx/', twitter: null, facebook_id: null, email: null },
    { name: 'Completely Different LLC', lat: 29.0, lng: -95.0, tel: '(713) 555-0000', instagram: 'different', twitter: null, facebook_id: null, email: null },
  ];
  const m = matchHandles(rows, biz, 'US');
  assert.deepEqual(m.get('a'), { social: { instagram: 'https://www.instagram.com/homecoinroofing', x: 'https://x.com/homecoinroofers', facebook: 'https://www.facebook.com/111585458248602' }, email: 'hi@homecoinroofing.com' });
  assert.deepEqual(m.get('b').social, { instagram: 'https://www.instagram.com/tiptoptx' }, 'matched by name within about 100 m');
  assert.equal(m.has('c'), false, 'a shared phone number with a different name is not a match');
});

test('a Google listing’s website replaces an older one from open map data, and stays', async () => {
  const uid = 'uid_site';
  const meta = (provider) => ({ provider, industryId: 'roofing', industryLabel: 'Roofing contractors', areaLabel: 'Leeds', countryCode: 'GB', caps: { ratings: false } });
  const item = (providerId, website) => ({ providerId, name: 'Kestrel Roofing', lat: 53.8, lng: -1.55, phone: '0113 496 0300', website, social: {} });
  const site = async (id) => { const b = await C.businesses(uid).get(id); return [b.website, b.website_source, b.site_condition]; };

  const { id } = await upsertListing(uid, item('k1', 'http://kestrel-old.example'), meta('plain'));
  assert.deepEqual(await site(id), ['http://kestrel-old.example', 'plain', 'pending']);
  await C.businesses(uid).update(id, { site_condition: 'outdated', analysis_status: 'done' });

  let r = await upsertListing(uid, item('gk', 'https://www.kestrel-old.example/'), meta('rater'));
  assert.equal(r.id, id, 'merged into the same business');
  assert.equal(r.siteChanged, false, 'the same site written another way is left alone');

  r = await upsertListing(uid, item('gk', 'https://kestrelroofing.example/'), meta('rater'));
  assert.deepEqual([r.siteChanged, r.changed], [true, ['website']]);
  assert.deepEqual(await site(id), ['https://kestrelroofing.example', 'rater', 'pending'], 'Google’s website wins and is analysed again');
  const log = await C.changes(uid, id).all();
  assert.deepEqual(log.map((c) => [c.field, c.old_value, c.new_value]), [['website', 'http://kestrel-old.example', 'https://kestrelroofing.example']]);

  r = await upsertListing(uid, item('k1', 'http://kestrel-old.example'), meta('plain'));
  assert.equal(r.siteChanged, false);
  assert.equal((await site(id))[0], 'https://kestrelroofing.example', 'the open-data listing does not put the old website back');

  r = await upsertListing(uid, item('gk', 'https://www.facebook.com/kestrelroofing'), meta('rater'));
  assert.equal((await site(id))[0], 'https://kestrelroofing.example', 'a social page is not a website');
});

test('changes worth acting on are recorded as events: review jumps, a site going down, a closure', async () => {
  const uid = 'uid_events';
  const meta = (provider) => ({ provider, industryId: 'roofing', industryLabel: 'Roofing contractors', areaLabel: 'Leeds', countryCode: 'GB', caps: { ratings: true } });
  const item = (over) => ({ providerId: 'e1', name: 'Osprey Roofing', lat: 53.8, lng: -1.55, phone: '0113 496 0400', website: 'https://osprey.example', rating: 4.5, reviewCount: 40, businessStatus: 'OPERATIONAL', social: {}, ...over });
  const { id } = await upsertListing(uid, item(), meta('rater'));
  const biz = { id, name: 'Osprey Roofing' };

  let r = await upsertListing(uid, item({ reviewCount: 41 }), meta('rater'));
  await recordListingChanges(uid, biz, r.changes, 's1');
  assert.equal((await listEvents(uid)).length, 0, 'one more review is not a jump');

  r = await upsertListing(uid, item({ reviewCount: 52, businessStatus: 'CLOSED_TEMPORARILY' }), meta('rater'));
  await recordListingChanges(uid, biz, r.changes, 's1');
  await recordSiteChange(uid, biz, 'outdated', { condition: 'unreachable', error: 'The homepage returns HTTP 500' }, 's1');
  await recordSiteChange(uid, biz, 'pending', { condition: 'unreachable', error: 'x' }, 's1'); // never seen working: not news
  const events = await listEvents(uid, { searchId: 's1' });
  assert.deepEqual(events.map((e) => [e.type, e.detail]).sort(), [
    ['closed', 'Listed as temporarily closed'], ['reviews_up', '11 new reviews (41 → 52)'], ['site_down', 'The homepage returns HTTP 500'],
  ]);
  assert.equal(events[0].name, 'Osprey Roofing');
  assert.equal((await listEvents(uid, { searchId: 'other' })).length, 0);
});

test('a scheduled search re-runs when due, moves its date on, and stops when switched off', async () => {
  const uid = 'uid_sched';
  await C.searches(uid).set('orig', { name: 'Roofers in Leeds', config: '{}', status: 'completed', created_at: '2026-01-01T00:00:00Z' });
  await C.searches(uid).set('run1', { name: 'Roofers in Leeds (re-run)', config: '{}', status: 'completed', rerun_of: 'orig', created_at: '2026-01-08T00:00:00Z' });
  await assert.rejects(() => setSchedule(uid, 'orig', 'hourly'), /daily, weekly or monthly/);
  const sch = await setSchedule(uid, 'run1', 'weekly');
  assert.equal(sch.searchId, 'orig', 'a schedule set on a re-run belongs to the original search');

  const runs = [];
  const run = async (userId, searchId) => { runs.push([userId, searchId]); return `new${runs.length}`; };
  assert.equal(await runDueSchedules({ run, busy: () => false }), 0, 'not due yet');
  const inEightDays = Date.now() + 8 * 864e5;
  assert.equal(await runDueSchedules({ run, busy: () => false, at: inEightDays }), 1);
  assert.deepEqual(runs, [[uid, 'orig']]);
  assert.equal(await runDueSchedules({ run, busy: () => false, at: inEightDays }), 0, 'the date moved on');
  const stored = JSON.parse((await C.searches(uid).get('orig')).schedule);
  assert.equal(stored.last_run_id, 'new1');
  assert.ok(Date.parse(stored.next_at) > inEightDays + 6 * 864e5);

  // A run that cannot start (budget used up, source removed) is recorded and tried again next period.
  const fail = async () => { throw new Error('This month’s request budget is used up.'); };
  assert.equal(await runDueSchedules({ run: fail, busy: () => false, at: inEightDays + 8 * 864e5 }), 0);
  assert.match(JSON.parse((await C.searches(uid).get('orig')).schedule).last_error, /budget/);

  assert.equal(await setSchedule(uid, 'orig', null), null);
  assert.equal(await runDueSchedules({ run, busy: () => false, at: inEightDays + 60 * 864e5 }), 0);
  assert.equal(runs.length, 1);
});

test('best approach: channel and time follow the trade, the hours and how the business shows up online', () => {
  assert.deepEqual(parseHours(['Monday: 8 AM–6 PM', 'Saturday: 9:30 AM–1 PM', 'Sunday: Closed']), { 1: [480, 1080], 6: [570, 780] });
  assert.deepEqual(parseHours(['Mo-Fr 08:00-17:00; Sa 09:00-12:00; Su off'])[5], [480, 1020]);
  assert.equal(parseHours(['by appointment']), null);
  const none = { marketing: null, reviews: null, replies: null };

  const roofer = approachFor({ industry_id: 'roofing', hours: ['Mo-Fr 08:00-17:00'], phone: '0113 496 0000', email: 'office@roof.example', social: {}, has_website: 1 }, none);
  assert.equal(roofer.channel.id, 'phone');
  assert.match(roofer.bestTime.text, /07:30–09:00/);
  assert.equal(roofer.alternatives[0].id, 'email');

  const cafe = approachFor({ industry_id: 'restaurants', hours: null, phone: '0113 496 0001', social: { instagram: 'https://www.instagram.com/cafe' }, has_website: 0, site_condition: 'social_only' }, none);
  assert.equal(cafe.channel.id, 'instagram', 'a business that lives on Instagram is approached there');
  assert.match(cafe.bestTime.text, /between lunch and dinner/);
  assert.match(cafe.bestTime.basis, /No opening hours on record/);

  const days = (n) => new Date(Date.now() - n * 864e5).toISOString();
  const dentist = { industry_id: 'dental', hours: ['Monday: 9 AM–5 PM'], phone: '0113 496 0002', email: 'hello@smile.example', social: {}, has_website: 1, reviews: [{ rating: 5, publishedAt: days(4), replied: true, repliedAt: days(3) }] };
  const plan = approachFor(dentist, activitySignals(dentist));
  assert.equal(plan.channel.id, 'email');
  assert.ok(plan.channel.why.some((w) => /answers reviews in writing/.test(w)));
  assert.match(plan.bestTime.text, /10:00–11:30/);
  assert.equal(approachFor({ industry_id: 'roofing', social: {} }, none).channel, null, 'nothing on record: no channel is invented');
});

test('same-business check for linking a lead to its Google listing', () => {
  const row = { name: 'Harbor Roofing', phone_e164: '+441134960200', country_code: 'GB', lat: 53.8, lng: -1.55 };
  assert.equal(sameBusiness({ name: 'Harbor Roofing Ltd', phone: '0113 496 0200', lat: 53.9, lng: -1.4 }, row), true, 'same phone');
  assert.equal(sameBusiness({ name: 'Harbor Roofing', phone: null, lat: 53.801, lng: -1.551 }, row), true, 'same name nearby');
  assert.equal(sameBusiness({ name: 'Harbor Roofing', phone: null, lat: 51.5, lng: -0.1 }, row), false, 'same name, another city');
  assert.equal(sameBusiness({ name: 'Northside Gutters', phone: null, lat: 53.8, lng: -1.55 }, row), false);
});

test('review filters with ratings added later: skipped in stage 1, applied in stage 2, unknown never matches', () => {
  const c = normalizeConfig({ reviews: { minCount: 50, minRating: 4.5 } });
  const b = { name: 'X', category: 'Roofer', types: [], rating: null, review_count: null, has_website: 0, social: {} };
  assert.equal(stage1(b, c, { ratings: 'late', status: true }).pass, true, 'not judged before the rating is known');
  assert.match(stage2(b, c, { lateRatings: true }).reason, /No rating data was found/);
  assert.equal(stage2({ ...b, rating: 4.7, review_count: 146 }, c, { lateRatings: true }).pass, true);
  assert.match(stage2({ ...b, rating: 4.7, review_count: 12 }, c, { lateRatings: true }).reason, /Fewer than 50 reviews/);
  assert.equal(stage2(b, c).pass, true, 'without late ratings stage 2 does not look at reviews');
  assert.match(stage1({ ...b, review_count: 0 }, c, { ratings: true, status: true }).reason, /Fewer than 50/, 'sources with their own ratings are still filtered in stage 1');
});

test('score: a self-published rating counts, at a discount, and is labelled as the business’s own claim', () => {
  const base = { name: 'X', provider: 'overture', industry_id: 'roofing', address: 'a', phone: '1', has_website: 1, site_condition: 'outdated', social: {}, analysis: { ok: true, flags: { outdated: true }, extracted: {} }, completeness: 80 };
  const google = scoreLead({ ...base, rating: 4.8, review_count: 132, rating_source: 'serpapi' });
  const own = scoreLead({ ...base, rating: 4.8, review_count: 132, rating_source: 'website' });
  const none = scoreLead(base);
  const rep = (s) => s.breakdown.find((d) => d.id === 'reputation');
  assert.ok(rep(google).points > rep(own).points && rep(own).points > rep(none).points);
  assert.ok(google.positives.includes('132 Google reviews'));
  assert.ok(own.positives.includes('132 reviews shown on its own website'));
  assert.ok(rep(own).notes.some((n) => /own claim/.test(n)));
  assert.match(rep(none).notes[0], /Overture Maps does not provide ratings/);
  const noCount = scoreLead({ ...base, rating: 4.9, review_count: null, rating_source: 'website' });
  assert.ok(!noCount.cautions.includes('No reviews yet'), 'a rating without a count is not "no reviews"');
});

// ---------------------------------------------------------------- end to end, with test-double sources

const CLAIMS = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Summit Roofline | Roofers in Leeds</title>
<meta name="description" content="Roof repairs in Leeds."><link rel="stylesheet" href="/s.css">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"RoofingContractor","name":"Summit Roofline",
 "aggregateRating":{"@type":"AggregateRating","ratingValue":"4.8","reviewCount":"132"},
 "sameAs":["https://www.instagram.com/summitroofline","https://www.yelp.com/biz/summit-roofline-leeds"]}</script></head>
<body><nav><a href="/services">Services</a><a href="/contact">Contact</a></nav><h1>Roofers in Leeds</h1><p>${'Slate, tile and flat roofs. '.repeat(20)}</p>
<a href="/contact">Request a quote</a> <a href="tel:+441134960202">0113 496 0202</a></body></html>`;

let site, api, siteUrl, base;
const flags = { raterDown: false, lookups: 0 };
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

before(async () => {
  setTokenVerifier(async (token) => ({ uid: `uid_${token.slice(5).replace(/\W/g, '_')}`, email: token.slice(5) }));
  site = http.createServer((req, res) => {
    const body = { '/claims/': CLAIMS, '/services': '<html><body>Services</body></html>', '/contact': '<html><body>Contact</body></html>' }[req.url];
    if (!body) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(body);
  });
  siteUrl = await listen(site);
  api = http.createServer(app);
  base = `${await listen(api)}/api`;

  const listing = (id, over) => ({ providerId: id, name: id, category: 'Roofer', types: ['roofing'], address: `${id} Road, Leeds`, city: 'Leeds', region: 'England', postalCode: 'LS1 1AA', countryCode: 'GB',
    lat: 53.8 + Number(id.replace(/\D/g, '')) / 100, lng: -1.55, phone: null, website: null, mapsUrl: null, rating: null, reviewCount: null, reviews: null, businessStatus: 'OPERATIONAL', openNow: null, hours: null, social: {}, email: null, brand: null, startDate: null, ...over });
  const perArea = (id) => (config, areas) => areas.map((area) => ({ label: `${id} in ${area.label}`, payload: { area, industryId: 'roofing', industryLabel: 'Roofing contractors' } }));

  // An open-data style source: no ratings.
  PROVIDERS.push({
    id: 'plain', name: 'Plain fixture', kind: 'search', requiresKey: false, options: [], capabilities: { ratings: false, status: true, estimate: false, perQueryCap: 60 }, plan: perArea('plain'),
    async *search() {
      yield { cursor: null, items: [
        listing('o1', { name: 'Harbor Roofing', phone: '0113 496 0200' }),
        listing('o2', { name: 'Tidewater Gutters', phone: '0113 496 0201' }),
        listing('o3', { name: 'Summit Roofline', phone: '0113 496 0202', website: `${siteUrl}/claims/` }),
      ] };
    },
  });
  // A ratings source (stands in for SerpApi / Serper).
  PROVIDERS.push({
    id: 'rater', name: 'Rater fixture', kind: 'search', requiresKey: false, options: [], capabilities: { ratings: true, status: true, estimate: false, perQueryCap: 60 }, can: { ratings: true, reviews: true }, plan: perArea('rater'),
    async *search(payload, ctx) {
      if (flags.raterDown) throw new ProviderError('The free searches for this month are used up.', { code: 'quota', status: 429 });
      ctx.usage('maps_search', 1);
      yield { cursor: null, items: [
        listing('g1', { name: 'Harbor Roofing Ltd', phone: '+44 113 496 0200', rating: 4.6, reviewCount: 146, refs: { google: { placeId: 'gHarbor' } }, mapsUrl: 'https://www.google.com/maps/place/?q=place_id:gHarbor' }),
        listing('g9', { name: 'Rated Only Roofing', phone: '0113 496 0209', rating: 4.9, reviewCount: 60, refs: { google: { placeId: 'gRated' } } }),
      ] };
    },
    async reviews(ref, ctx) {
      ctx.usage('reviews', 1);
      assert.equal(ref.placeId, 'gHarbor');
      return { reviews: [{ rating: 5, publishedAt: '2026-11-30T10:00:00Z', when: '2 weeks ago', text: 'Fixed our leak the same day.' }, { rating: 4, publishedAt: '2026-10-02T10:00:00Z', when: '2 months ago', text: 'Tidy work.' }], rating: 4.6, reviewCount: 147 };
    },
  });
  // A web-search source (stands in for Tavily).
  PROVIDERS.push({
    id: 'finder', name: 'Finder fixture', kind: 'enrichment', requiresKey: false, options: [], capabilities: {}, can: { webLookup: true },
    async webSearch({ text, site: only }, ctx) {
      ctx.usage('web_search', 1); flags.lookups++;
      assert.equal(only, 'instagram.com');
      return /Harbor/.test(text) ? [{ url: 'https://www.instagram.com/harborroofing/', title: 'Harbor Roofing (@harborroofing) • Instagram', text: 'Leeds roofers' }] : [{ url: 'https://www.instagram.com/someoneelse/', title: 'Someone Else', text: '' }];
    },
  });
});
after(() => { site.close(); api.close(); });

const call = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: { 'X-Requested-With': 'meridian', 'Content-Type': 'application/json', Authorization: 'Bearer test:extra@example.test' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
};
const CONFIG = {
  provider: 'plain', geo: { country: 'GB', countryName: 'United Kingdom', areas: [{ kind: 'city', name: 'Leeds', stateCode: 'ENG', stateName: 'England', lat: 53.8, lng: -1.55 }], radiusKm: 10 },
  industries: [{ id: 'roofing', subs: [] }], reviews: { minCount: 50 }, enrich: { ratings: 'on', social: 'on', socialMax: 10, handles: false },
};
async function run(config) {
  const started = await call('POST', '/searches', { config });
  assert.equal(started.status, 200, JSON.stringify(started.data));
  for (let i = 0; i < 150; i++) {
    const s = (await call('GET', `/searches/${started.data.id}`)).data.search;
    if (!['running', 'queued'].includes(s.status)) return s;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('search did not finish');
}

test('a search on a source without ratings gains Google ratings, published ratings and Instagram profiles', async () => {
  assert.equal((await call('PUT', '/providers/finder', { enabled: true })).status, 200);

  const preview = (await call('POST', '/searches/preview', { config: CONFIG })).data;
  assert.equal(preview.ratingsMode, 'enriched');
  assert.equal(preview.queryCount, 1, 'only the main source’s queries are counted as queries');
  assert.deepEqual(preview.extras.map((x) => [x.kind, x.id, x.requests]), [['ratings', 'rater', 1], ['social', 'finder', 10]]);
  assert.deepEqual(preview.warnings, [], 'review filters are not reported as skipped when ratings are added');

  const s = await run(CONFIG);
  assert.equal(s.status, 'completed');
  assert.deepEqual(s.tasks.map((t) => t.provider), ['rater', 'plain'], 'ratings queries run first');
  assert.equal(s.stats.discovered, 4, 'Harbor Roofing from both sources is one business');
  assert.equal(s.stats.qualified, 3);
  assert.equal(s.plan.ratingsVia, 'rater');
  assert.ok(!s.conditions.some((c) => c.ignored), 'the review filter is in force');

  const rows = (await call('GET', `/businesses?searchId=${s.id}&pageSize=50`)).data.rows;
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  const harbor = by['Harbor Roofing Ltd'], tide = by['Tidewater Gutters'], summit = by['Summit Roofline'], rated = by['Rated Only Roofing'];

  assert.equal(harbor.rating, 4.6); assert.equal(harbor.reviewCount, 146); assert.equal(harbor.ratingSource, 'rater');
  assert.equal(harbor.qualified, true);
  assert.equal(harbor.social.instagram, 'https://www.instagram.com/harborroofing', 'found by web search');

  assert.equal(tide.rating, null);
  assert.equal(tide.qualified, false);
  assert.match(tide.rejectReason, /No rating data was found/);
  assert.equal(tide.social.instagram, undefined, 'an unrelated profile from the search results is not attached');

  assert.equal(summit.rating, 4.8); assert.equal(summit.reviewCount, 132); assert.equal(summit.ratingSource, 'website');
  assert.equal(summit.qualified, true, 'a published rating satisfies the review filter');
  assert.equal(summit.social.instagram, 'https://www.instagram.com/summitroofline', 'from the site’s structured data');
  assert.equal(rated.qualified, true);
  assert.equal(flags.lookups, 3, 'only leads without an Instagram link are looked up (Summit already had one)');

  const detail = (await call('GET', `/businesses/${harbor.id}`)).data.business;
  assert.equal(detail.socialVia.instagram, 'web_search');
  assert.equal(detail.hasGoogleRef, true);
  const sd = (await call('GET', `/businesses/${summit.id}`)).data.business;
  assert.equal(sd.socialVia.instagram, 'website');
  assert.deepEqual(sd.reviewLinks, { yelp: 'https://www.yelp.com/biz/summit-roofline-leeds' });
  assert.ok(sd.analysis.findings.some((f) => f.key === 'reputation' && /4\.8-star rating from 132 reviews/.test(f.detail)));
  assert.ok(sd.scoreDetail.breakdown.find((d) => d.id === 'reputation').notes.some((n) => /own claim/.test(n)));

  const usage = (await call('GET', '/usage')).data.sources;
  assert.equal(usage.find((u) => u.id === 'rater').usedThisMonth, 1);
  assert.equal(usage.find((u) => u.id === 'finder').usedThisMonth, 3);

  // A second run does not pay for the same lookups again.
  await run(CONFIG);
  assert.equal(flags.lookups, 3, 'businesses looked up in the last 30 days are skipped');
});

test('reviews on demand: fetched through the ratings source, and refused cleanly when there is no listing', async () => {
  const rows = (await call('GET', '/businesses?pageSize=50')).data.rows;
  const harbor = rows.find((r) => r.name === 'Harbor Roofing Ltd'), tide = rows.find((r) => r.name === 'Tidewater Gutters');
  const got = await call('POST', `/businesses/${harbor.id}/reviews`);
  assert.equal(got.status, 200, JSON.stringify(got.data));
  assert.equal(got.data.reviews, 2);
  const b = (await call('GET', `/businesses/${harbor.id}`)).data.business;
  assert.equal(b.reviews.length, 2);
  assert.equal(b.latestReviewAt, '2026-11-30T10:00:00Z');
  assert.equal(b.reviewCount, 147, 'the newer Google figure replaces the older one');
  const none = await call('POST', `/businesses/${tide.id}/reviews`);
  assert.equal(none.status, 404);
  assert.match(none.data.error, /No matching Google Maps listing/);
});

test('when the ratings source runs out, the search still finishes with the main source’s results', async () => {
  flags.raterDown = true;
  const s = await run({ ...CONFIG, reviews: {}, enrich: { ratings: 'on', social: 'off', handles: false } });
  flags.raterDown = false;
  assert.equal(s.status, 'partial');
  assert.deepEqual(s.tasks.map((t) => [t.provider, t.status]), [['rater', 'failed'], ['plain', 'done']]);
  assert.match(s.tasks[0].error, /used up/);
  assert.equal(s.stats.discovered, 3);
  assert.equal(s.stats.qualified, 3);
  assert.equal(s.resumable, true);
});

test('with no ratings source set up, asking for ratings gives a clear warning and review filters are reported as skipped', async () => {
  const idx = PROVIDERS.findIndex((p) => p.id === 'rater');
  const [removed] = PROVIDERS.splice(idx, 1);
  try {
    const preview = (await call('POST', '/searches/preview', { config: CONFIG })).data;
    assert.equal(preview.ratingsMode, 'none');
    assert.ok(preview.warnings.some((w) => /no ratings source is set up/.test(w)));
    assert.ok(preview.warnings.some((w) => /Review and rating filters are skipped/.test(w)));
  } finally { PROVIDERS.splice(idx, 0, removed); }
});
