// End-to-end test of the critical workflow against the real HTTP API (Firestore data layer, in-memory backend):
// sign in → search → staged filtering → website analysis → scoring → CRM → outreach → export → isolation.
// Firebase Authentication is replaced by a token verifier that accepts "test:<email>"; everything after it is the real code.
// The data provider here is a test double that serves listings pointing at a local fixture web server;
// it exists only in this file and is never registered in the running application.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { app } from '../index.js';
import { setTokenVerifier, ensureUser } from '../auth.js';
import { C } from '../store.js';
import { PROVIDERS } from '../providers/index.js';
import { analyzeWebsite } from '../analyzer.js';
import { ProviderError } from '../http.js';

const OUTDATED = `<html><head><title>Bright Smile</title></head><body bgcolor="#fff">
<table><tr><td><table><tr><td><font size="2">Welcome to Bright Smile Dental</font></td></tr></table></td></tr></table><table><tr><td>Family dentistry since 2004</td></tr></table>
<center><a href="/about.html">About</a> <a href="/missing.html">Prices</a></center><p>&copy; 2016 Bright Smile Dental</p>
<script src="/js/jquery-1.7.2.min.js"></script></body></html>`;
const MODERN = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Modern Dental Co | Dentist in Leeds</title><meta name="description" content="Friendly dental care in Leeds."><link rel="stylesheet" href="/s.css"><link rel="icon" href="/f.ico">
<script type="application/ld+json">{"@type":"Dentist"}</script></head><body><nav><a href="/services">Services</a><a href="/about.html">About</a><a href="/contact">Contact</a></nav>
<h1>Dental care in Leeds</h1><img src="/a.jpg" alt="Clinic"><p>${'We offer check-ups, hygiene and whitening. '.repeat(15)}</p>
<a class="btn" href="/contact">Book an appointment</a> <a href="tel:+441134960001">0113 496 0001</a> <a href="mailto:hello@moderndental.test">Email us</a>
<a href="https://www.instagram.com/moderndentalco/">Instagram</a> <a href="https://www.facebook.com/sharer/sharer.php?u=x">Share</a>
<form action="/send"><input type="text" name="name"><input type="email" name="email"><textarea name="msg"></textarea><button>Send</button></form>
<footer>&copy; ${new Date().getFullYear()} Modern Dental Co</footer></body></html>`;

let site, api, siteUrl, base;
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

before(async () => {
  setTokenVerifier(async (token) => {
    if (!token.startsWith('test:')) throw new Error('invalid token');
    const email = token.slice(5);
    return { uid: `uid_${email.replace(/\W/g, '_')}`, email };
  });
  site = http.createServer((req, res) => {
    const pages = { '/outdated/': OUTDATED, '/modern/': MODERN, '/about.html': '<html><body>About</body></html>', '/services': '<html><body>Services</body></html>', '/contact': '<html><body>Contact</body></html>' };
    const body = pages[req.url] || (req.url === '/outdated/about.html' ? pages['/about.html'] : null);
    if (!body) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(body);
  });
  siteUrl = await listen(site);
  api = http.createServer(app);
  base = `${await listen(api)}/api`;

  const listing = (id, over) => ({ providerId: id, name: id, category: 'Dentist', types: ['dentist'], address: `${id} Street, Leeds`, city: 'Leeds', region: 'England', postalCode: 'LS1 1AA', countryCode: 'GB',
    lat: 53.8 + Number(id.replace(/\D/g, '') || 0) / 1000, lng: -1.55, phone: null, website: null, mapsUrl: 'https://maps.example/x', rating: null, reviewCount: 0, reviews: null, businessStatus: 'OPERATIONAL', openNow: null, hours: null, social: {}, email: null, brand: null, startDate: null, ...over });
  PROVIDERS.push({
    id: 'fixture', name: 'Test fixture', kind: 'search', requiresKey: false, options: [], capabilities: { ratings: true, status: true, estimate: false, perQueryCap: 60 },
    plan: (config, areas) => areas.map((area) => ({ label: `fixture in ${area.label}`, payload: { area, industryId: 'dental', industryLabel: 'Dental clinics' } })),
    runs: 0,
    async *search(payload, ctx) {
      ctx.usage('fixture_request', 1);
      const later = ++this.runs > 1; // on later runs the source reports one more review
      yield { cursor: 'page2', items: [
        listing('p1', { name: 'Bright Smile Dental', phone: '0113 496 0000', website: `${siteUrl}/outdated/`, rating: 4.7, reviewCount: later ? 147 : 146 }),
        listing('p2', { name: 'Modern Dental Co', phone: '0113 496 0001', website: `${siteUrl}/modern/?utm_source=gmb`, rating: 4.5, reviewCount: 80 }),
        listing('p3', { name: 'Quiet Tooth Clinic' }),
      ] };
      yield { cursor: null, items: [
        listing('p4', { name: 'Popular Dental Lab', phone: '0113 496 0004', website: 'https://www.facebook.com/populardentallab', rating: 4.8, reviewCount: 120 }),
        listing('p5', { name: 'Bright Smile Dental Ltd', phone: '+44 113 496 0000', website: `${siteUrl}/outdated/`, rating: 4.7, reviewCount: 150 }), // a duplicate listing of p1
        listing('p6', { name: 'Closed Dental', businessStatus: 'CLOSED_PERMANENTLY', rating: 4.0, reviewCount: 30 }),
      ] };
    },
  });
  // A source that is busy on the first attempt of every query, then answers.
  const seen = new Set();
  PROVIDERS.push({
    id: 'flaky', name: 'Flaky fixture', kind: 'search', requiresKey: false, options: [], capabilities: { ratings: true, status: true, estimate: false, perQueryCap: 60 },
    plan: (config, areas) => areas.map((area) => ({ label: `flaky in ${area.label}`, payload: { area, industryId: 'dental', industryLabel: 'Dental clinics' } })),
    async *search(payload) {
      if (!seen.has(payload.area.label)) { seen.add(payload.area.label); throw new ProviderError('server at capacity', { retryable: true, code: 'busy', status: 503 }); }
      yield { cursor: null, items: [listing('f1', { name: 'Second Chance Dental', phone: '0113 496 0101' })] };
    },
  });
  PROVIDERS.push({
    id: 'plenty', name: 'Plenty fixture', kind: 'search', requiresKey: false, options: [], capabilities: { ratings: true, status: true, estimate: false, perQueryCap: 60 },
    plan: (config, areas) => areas.map((area) => ({ label: `plenty in ${area.label}`, payload: { area, industryId: 'dental', industryLabel: 'Dental clinics' } })),
    async *search(payload) {
      const tag = payload.area.label.slice(0, 3);
      yield { cursor: null, items: Array.from({ length: 20 }, (_, i) => listing(`${tag}-${i}`, { name: `${tag} Dental ${i}`, lat: 53 + i / 100 + tag.charCodeAt(0) / 1000 })) };
    },
  });
  PROVIDERS.push({
    id: 'broken', name: 'Broken fixture', kind: 'search', requiresKey: false, options: [], capabilities: { ratings: true, status: true, estimate: false, perQueryCap: 60 },
    plan: (config, areas) => areas.map((area) => ({ label: `broken in ${area.label}`, payload: { area } })),
    async *search() { throw new ProviderError('server at capacity', { retryable: true, code: 'busy', status: 503 }); }, // eslint-disable-line require-yield
  });
});
after(() => { site.close(); api.close(); });

function client(email = null) {
  let token = email ? `test:${email}` : null;
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'X-Requested-With': 'meridian', 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
  };
  return { as: (e) => { token = `test:${e}`; }, get: (p) => call('GET', p), post: (p, b = {}) => call('POST', p, b), patch: (p, b) => call('PATCH', p, b), put: (p, b) => call('PUT', p, b), del: (p) => call('DELETE', p) };
}
const CONFIG = { provider: 'fixture', geo: { country: 'GB', countryName: 'United Kingdom', areas: [{ kind: 'city', name: 'Leeds', stateCode: 'ENG', stateName: 'England', lat: 53.8, lng: -1.55 }], radiusKm: 10 }, industries: [{ id: 'dental', subs: [] }], business: { status: 'operational' } };
async function runSearch(c, config) {
  const started = await c.post('/searches', { config });
  assert.equal(started.status, 200, JSON.stringify(started.data));
  for (let i = 0; i < 100; i++) {
    const s = (await c.get(`/searches/${started.data.id}`)).data.search;
    if (!['running', 'queued'].includes(s.status)) return s;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('search did not finish');
}

test('website analyzer separates an outdated site from a modern one', async () => {
  const old = await analyzeWebsite(`${siteUrl}/outdated/`);
  assert.equal(old.ok, true);
  assert.equal(old.condition, 'outdated');
  assert.equal(old.flags.mobileFriendly, false);
  assert.equal(old.flags.https, false);
  assert.equal(old.flags.noCta, true);
  assert.equal(old.flags.noForm, true);
  assert.equal(old.flags.oldCopyright, true);
  assert.equal(old.extracted.copyrightYear, 2016);
  assert.equal(old.flags.brokenLinks, true, 'the /missing.html link returns 404');
  assert.ok(old.findings.every((f) => ['measured', 'heuristic'].includes(f.method)));

  const fresh = await analyzeWebsite(`${siteUrl}/modern/`);
  assert.equal(fresh.flags.mobileFriendly, true);
  assert.equal(fresh.flags.outdated, false);
  assert.equal(fresh.flags.noCta, false);
  assert.equal(fresh.flags.noForm, false);
  assert.equal(fresh.flags.missingContact, false);
  assert.equal(fresh.flags.oldCopyright, false);
  assert.deepEqual(fresh.extracted.emails, ['hello@moderndental.test']);
  assert.deepEqual(Object.keys(fresh.extracted.social), ['instagram'], 'share buttons are not profiles');

  const dead = await analyzeWebsite('http://127.0.0.1:9/');
  assert.equal(dead.ok, false);
  assert.equal(dead.condition, 'unreachable');
});

test('a live site whose host refuses "Mozilla" agents from non-browsers is not reported as unreachable', async () => {
  // Bot protection on some hosts drops the connection, or answers 502, when a non-browser sends a browser-style
  // User-Agent, and serves a plainly named agent normally.
  const picky = (refuse) => http.createServer((req, res) => {
    if (/^Mozilla\//.test(req.headers['user-agent'] || '')) return refuse(req, res);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(MODERN);
  });
  const resets = picky((req) => req.socket.destroy());
  const answers502 = picky((req, res) => { res.writeHead(502); res.end('bad gateway'); });
  const always502 = http.createServer((req, res) => { res.writeHead(502); res.end('bad gateway'); });
  try {
    for (const server of [resets, answers502]) {
      const r = await analyzeWebsite(`${await listen(server)}/`, { checkBrokenLinks: false });
      assert.equal(r.ok, true, r.error);
      assert.notEqual(r.condition, 'unreachable');
      assert.equal(r.flags.reachable, true);
      assert.deepEqual(r.extracted.emails, ['hello@moderndental.test']);
    }
    const down = await analyzeWebsite(`${await listen(always502)}/`, { checkBrokenLinks: false });
    assert.equal(down.condition, 'unreachable', 'a site that fails for every agent is still unreachable');
    assert.match(down.error, /HTTP 502/);
  } finally {
    for (const server of [resets, answers502, always502]) server.close();
  }
});

test('accounts: Firebase tokens, first sign-in, closed registration and the CSRF header', async () => {
  assert.equal((await client().get('/searches')).status, 401, 'no token');
  const forged = await fetch(`${base}/searches`, { headers: { Authorization: 'Bearer not-a-firebase-token' } });
  assert.equal(forged.status, 401, 'anything the verifier rejects is signed out');

  const me = await client('a@example.test').get('/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.loginRequired, true);
  assert.equal(me.data.searchEnabled, true, 'searching is only switched off on the hosted copy');
  assert.equal(me.data.user.email, 'a@example.test');
  assert.equal(me.data.user.id, 'uid_a_example_test');
  assert.ok(await C.users().get('uid_a_example_test'), 'the first sign-in creates the profile document');
  assert.equal((await client('a@example.test').get('/searches')).status, 200);
  assert.equal((await client().get('/auth/me')).data.user, null, 'no token: signed out, not an error');

  // With registration closed, known accounts still work but a new Firebase account cannot create a profile.
  await assert.rejects(() => ensureUser({ uid: 'uid_stranger', email: 'stranger@example.test' }, { allowRegistration: false }), (e) => e.status === 403);
  assert.equal((await ensureUser({ uid: 'uid_a_example_test', email: 'a@example.test' }, { allowRegistration: false })).email, 'a@example.test');
  assert.equal(await C.users().get('uid_stranger'), null, 'and no profile was written for them');

  const noHeader = await fetch(`${base}/presets`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test:a@example.test' }, body: '{}' });
  assert.equal(noHeader.status, 403, 'state-changing requests need the client header');
  const profile = await client('a@example.test').patch('/auth/profile', { name: '  Ada  ' });
  assert.equal(profile.data.user.name, 'Ada');
});

test('search → qualify → CRM → outreach → export, isolated per account', async () => {
  const c = client('a@example.test');

  // validation and preview
  assert.equal((await c.post('/searches', { config: { provider: 'fixture' } })).status, 400);
  const preview = await c.post('/searches/preview', { config: CONFIG });
  assert.equal(preview.data.queryCount, 1);
  assert.equal(preview.data.canEstimate, false);

  const search = await runSearch(c, CONFIG);
  assert.equal(search.status, 'completed');
  assert.equal(search.stats.discovered, 5, 'p5 duplicates p1 by phone and name');
  assert.equal(search.stats.qualified, 4, 'the permanently closed business is filtered out');
  assert.equal(search.rejections[0].reason, 'Not listed as operating');
  assert.equal(search.progress.analysisDone, 2);

  const rows = (await c.get(`/businesses?searchId=${search.id}&qualified=yes&sort=score&dir=desc`)).data.rows;
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  const bright = by['Bright Smile Dental'], modern = by['Modern Dental Co'], quiet = by['Quiet Tooth Clinic'], popular = by['Popular Dental Lab'];
  assert.equal(rows[0].name === 'Bright Smile Dental' || rows[0].name === 'Popular Dental Lab', true);
  assert.equal(bright.siteCondition, 'outdated');
  assert.ok(bright.score >= 75, `outdated site + 146 reviews should be high potential, got ${bright.score}`);
  assert.ok(bright.score > modern.score + 10);
  assert.equal(modern.email, 'hello@moderndental.test');
  assert.ok(modern.social.instagram);
  assert.equal(popular.siteCondition, 'social_only');
  assert.equal(popular.hasWebsite, false);
  assert.ok(popular.social.facebook);
  assert.ok(quiet.score < 45, `no website, no reviews, no phone must not score well, got ${quiet.score}`);
  assert.equal(bright.reviewCount, 146, 'a duplicate listing does not overwrite the original');

  // The dashboard's "Contact these first" list keeps to website states that give a reason to get in touch.
  const first = (await c.get('/dashboard')).data.topProspects;
  assert.ok(first.some((r) => r.name === 'Bright Smile Dental'), 'an outdated site is listed');
  assert.ok(first.every((r) => ['none', 'social_only', 'unreachable', 'outdated', 'needs_work'].includes(r.siteCondition)), `only contactable website states, got ${first.map((r) => r.siteCondition)}`);
  const strong = (await c.get('/businesses?saved=no&minScore=60&pageSize=200')).data.rows;
  assert.deepEqual(first.map((r) => r.name).sort(), strong.filter((r) => !['good', 'blocked', 'pending', 'not_analyzed'].includes(r.siteCondition)).map((r) => r.name).sort().slice(0, 8));

  // summary-strip filters: "no website" and "outdated or broken" widen each other, the rest narrow
  const names = async (qs) => (await c.get(`/businesses?searchId=${search.id}&qualified=yes&${qs}`)).data.rows.map((r) => r.name).sort();
  const noSite = rows.filter((r) => !r.hasWebsite).map((r) => r.name).sort();
  assert.ok(noSite.includes('Popular Dental Lab') && noSite.includes('Quiet Tooth Clinic'));
  assert.deepEqual(await names('conditions=no_website'), noSite);
  assert.deepEqual(await names('conditions=no_website&conditions=outdated&conditions=unreachable'), [...noSite, 'Bright Smile Dental'].sort());
  assert.deepEqual(await names('conditions=no_website&conditions=outdated&conditions=unreachable&minScore=75'), rows.filter((r) => r.score >= 75 && (!r.hasWebsite || r.siteCondition === 'outdated')).map((r) => r.name).sort());

  // detail: reasons, change tracking, outreach built from findings
  const detail = (await c.get(`/businesses/${bright.id}`)).data;
  assert.equal(detail.business.scoreDetail.breakdown.length, 7);
  assert.equal(detail.business.changes.length, 0);
  assert.match(detail.outreach.messages.cold_email.body, /isn’t set up for phones/);
  assert.match(detail.outreach.messages.cold_email.body, /I came across Bright Smile Dental in Leeds/);
  assert.ok(detail.outreach.findings.length >= 2);
  assert.equal(detail.lead, null);

  // website filter applied before results are returned (stage 2)
  const strict = await runSearch(c, { ...CONFIG, website: { presence: 'has', mobile: 'no' }, reviews: { minCount: 100 } });
  assert.equal(strict.stats.qualified, 1);
  assert.equal(strict.stats.newlyFound, 0, 'businesses are recognised across searches');
  assert.equal(strict.progress.analysisQueued, 0, 'cached analysis is reused; nothing is fetched twice');
  const later = (await c.get(`/businesses/${bright.id}`)).data.business;
  assert.equal(later.reviewCount, 147, 'fresh data from the same listing replaces the old value');
  assert.ok(later.changes.some((ch) => ch.field === 'review_count' && ch.oldValue === '146' && ch.newValue === '147'), 'and the change is recorded');
  assert.equal(later.seenCount >= 2, true);
  const cmp = (await c.get(`/searches/compare?a=${search.id}&b=${strict.id}`)).data;
  assert.equal(cmp.qualified.both.length, 1);
  assert.equal(cmp.qualified.onlyA.length, 3);

  // CRM
  assert.deepEqual((await c.post('/leads', { businessIds: [bright.id, popular.id], searchId: search.id })).data, { created: 2, existing: 0 });
  assert.deepEqual((await c.post('/leads', { businessIds: [bright.id] })).data, { created: 0, existing: 1 });
  const leadId = (await c.get(`/businesses/${bright.id}`)).data.lead.id;
  assert.equal((await c.patch(`/leads/${leadId}`, { status: 'nonsense' })).status, 400);
  assert.equal((await c.patch(`/leads/${leadId}`, { status: 'qualified' })).status, 400, 'Qualified is no longer a stage');
  await c.patch(`/leads/${leadId}`, { dealValue: 2500, followUpDate: '2030-01-15' });
  await c.post(`/leads/${leadId}/notes`, { content: 'Owner is Sam. Prefers email.' });
  const lead = (await c.post(`/leads/${leadId}/contact`, { channel: 'email', summary: 'Sent cold email' })).data.lead;
  assert.equal(lead.status, 'contacted', 'first contact moves a new lead to Contacted');
  assert.equal(lead.dealValue, 2500);
  assert.ok(lead.activity.length >= 6);
  await c.post('/businesses/tags', { ids: [bright.id], add: ['call first'] });
  const saved = (await c.get('/businesses?scope=saved&tags=call%20first')).data;
  assert.equal(saved.total, 1);
  const uncontacted = (await c.get('/businesses?scope=saved&contacted=no')).data;
  assert.deepEqual(uncontacted.rows.map((r) => r.id), [popular.id], 'contacted leads can be hidden');
  assert.deepEqual((await c.get('/businesses?scope=saved&contacted=yes')).data.rows.map((r) => r.id), [bright.id]);
  const board = (await c.get('/leads/pipeline')).data.columns;
  assert.ok(!board.some((col) => col.id === 'qualified'), 'the board has no Qualified column');
  // every lead on the board carries when it entered each stage, and the time zone of the business
  const card = (columns, id) => columns.flatMap((col) => col.leads).find((l) => l.leadId === id);
  const moved = card(board, leadId), untouched = card(board, popular.id);
  assert.deepEqual(moved.statusLog.map((e) => e.status), ['new', 'contacted']);
  assert.equal(moved.statusAt, moved.statusLog[1].at, 'the time on the card is when the lead entered its current stage');
  assert.ok(moved.statusLog[0].at <= moved.statusAt);
  assert.equal(moved.timeZone, 'Europe/London');
  assert.deepEqual(untouched.statusLog.map((e) => e.status), ['new']);
  assert.equal(untouched.statusAt, untouched.createdAt, 'a lead that never moved shows when it was saved');
  await c.post(`/leads/${leadId}/notes`, { content: 'Second note' });
  assert.equal(card((await c.get('/leads/pipeline')).data.columns, leadId).statusAt, moved.statusAt, 'a note does not move the status time');
  await c.patch(`/leads/${leadId}`, { status: 'replied' });
  const after = card((await c.get('/leads/pipeline')).data.columns, leadId);
  assert.deepEqual(after.statusLog.map((e) => e.status), ['new', 'contacted', 'replied']);
  assert.ok(after.statusAt >= moved.statusAt && after.statusAt === after.statusLog[2].at);
  // a lead saved before the log existed gets it rebuilt from its activity, once
  const uid = (await c.get('/auth/me')).data.user.id;
  await C.leads(uid).update(leadId, { status_log: null });
  const rebuilt = card((await c.get('/leads/pipeline')).data.columns, leadId);
  assert.deepEqual(rebuilt.statusLog, after.statusLog, 'same stages and times as the log that was kept');
  assert.deepEqual(JSON.parse((await C.leads(uid).get(leadId)).status_log), after.statusLog, 'and it is stored, so it is not rebuilt again');
  await c.patch(`/leads/${leadId}`, { status: 'contacted' });

  // tracking: a search can be set to repeat, and its re-runs point back at it
  assert.equal((await c.put(`/searches/${search.id}/schedule`, { every: 'weekly' })).data.schedule.every, 'weekly');
  assert.equal((await c.get(`/searches/${search.id}`)).data.search.schedule.every, 'weekly');
  assert.equal((await c.put(`/searches/${search.id}/schedule`, { every: 'sometimes' })).status, 400);
  await c.put(`/searches/${search.id}/schedule`, { every: null });
  assert.equal((await c.get(`/searches/${search.id}`)).data.search.schedule, null);
  assert.ok(Array.isArray((await c.get('/events')).data.events));
  const approach = (await c.get(`/businesses/${bright.id}`)).data.business.approach;
  assert.ok(approach.channel && approach.bestTime.text, 'each lead comes with a suggested channel and time');
  assert.equal(board.find((col) => col.id === 'contacted').value, 2500);

  // exports
  const csv = await c.post('/exports', { format: 'csv', scope: 'search_qualified', searchId: search.id });
  assert.equal(csv.status, 200);
  assert.equal(csv.headers.get('x-row-count'), '4');
  const lines = csv.data.trim().split('\r\n');
  assert.equal(lines.length, 5);
  assert.match(lines[0], /Business name,Industry.*Lead score.*Search filters,Exported at/);
  assert.match(csv.data, /Bright Smile Dental/);
  const json = await c.post('/exports', { format: 'json', scope: 'saved' });
  assert.equal(json.data.count, 2);
  assert.ok(json.data.leads[0].scoreBreakdown.length === 7);
  const xlsx = await c.post('/exports', { format: 'xlsx', scope: 'saved' });
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.headers.get('content-type'), /spreadsheetml/);
  const anonymous = await fetch(`${base}/exports`, { method: 'POST', headers: { 'X-Requested-With': 'meridian', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(anonymous.status, 401, 'exports require a signed-in user');
  assert.equal((await c.get('/exports')).data.exports.length, 3);

  // presets, usage, settings
  const preset = await c.post('/presets', { name: 'Leeds dentists', config: CONFIG });
  assert.equal((await c.get('/presets')).data.presets[0].name, 'Leeds dentists');
  await c.del(`/presets/${preset.data.id}`);
  const usage = (await c.get('/usage')).data;
  assert.equal(usage.sources.find((s) => s.id === 'site_audit').allTime, 2);
  const settings = await c.put('/settings', { weights: { website: 60, reputation: 10, credibility: 10, social: 5, contact: 10, industry: 5 } });
  assert.equal(settings.data.rescored, 5);

  // a second account sees none of it
  const other = client('b@example.test');
  assert.equal((await other.get('/businesses')).data.total, 0);
  assert.equal((await other.get(`/businesses/${bright.id}`)).status, 404);
  assert.equal((await other.get(`/searches/${search.id}`)).status, 404);
  assert.equal((await other.patch(`/leads/${leadId}`, { status: 'won' })).status, 404);
  assert.equal((await other.post('/exports', { format: 'csv', scope: 'search_all', searchId: search.id })).status, 404);
  assert.equal((await other.get('/searches')).data.searches.length, 0);
});

test('provider keys are stored encrypted and never returned', async () => {
  const c = client('a@example.test');
  const saved = await c.put('/providers/serpapi', { secret: 'serp-test-key-000000000000000001', enabled: true });
  const g = saved.data.providers.find((p) => p.id === 'serpapi');
  assert.equal(g.hasSecret, true);
  assert.equal(g.ready, true);
  assert.ok(!JSON.stringify(saved.data).includes('serp-test-key'));
  assert.match(g.secretMasked, /0001$/);
  const row = await C.providers('uid_a_example_test').get('serpapi');
  assert.ok(row.secret_enc && !row.secret_enc.includes('serp-test'), 'what Firestore holds is ciphertext');
  const cleared = await c.put('/providers/serpapi', { clearSecret: true });
  assert.equal(cleared.data.providers.find((p) => p.id === 'serpapi').ready, false);
});

test('a busy data source: failed queries get a second pass, and what still fails can be resumed', async () => {
  const c = client('c@example.test');
  const recovered = await runSearch(c, { ...CONFIG, provider: 'flaky', business: {} });
  assert.equal(recovered.status, 'completed', 'the second pass succeeded');
  assert.equal(recovered.stats.discovered, 1);
  assert.equal(recovered.tasks[0].status, 'done');

  const stuck = await runSearch(c, { ...CONFIG, provider: 'broken', business: {} });
  assert.equal(stuck.status, 'partial');
  assert.equal(stuck.resumable, true);
  assert.match(stuck.error, /1 of 1 queries failed/);
  assert.equal((await c.post(`/searches/${stuck.id}/resume`)).status, 200);
  assert.equal((await c.post(`/searches/${recovered.id}/resume`)).status, 400, 'a completed search has nothing to resume');
  const logs = (await c.get('/logs?level=error')).data.logs;
  assert.ok(logs.some((l) => /Query failed: broken in/.test(l.message)), 'failures are recorded in the system log');
});

test('the result limit is shared fairly: the first area cannot use it all up', async () => {
  const c = client('c@example.test');
  const city = (name, lat) => ({ kind: 'city', name, stateCode: 'ENG', stateName: 'England', lat, lng: -1.5 });
  const done = await runSearch(c, { ...CONFIG, provider: 'plenty', business: {}, options: { analyzeWebsites: false, maxResults: 30 },
    geo: { ...CONFIG.geo, areas: [city('Aaa', 53.1), city('Bbb', 53.2), city('Ccc', 53.3)] } });
  assert.equal(done.status, 'completed');
  assert.equal(done.stats.discovered, 30);
  assert.deepEqual(done.tasks.map((t) => t.status), ['done', 'done', 'done'], 'no area is skipped');
  const per = (await c.get(`/businesses?searchId=${done.id}&pageSize=100`)).data.rows.reduce((m, r) => ({ ...m, [r.name.slice(0, 3)]: (m[r.name.slice(0, 3)] || 0) + 1 }), {});
  assert.deepEqual(per, { 'Aaa': 10, 'Bbb': 10, 'Ccc': 10 });

  // The dashboard's "Contact these first" filter: businesses found by any of several searches.
  const options = (await c.get('/dashboard')).data.searchOptions;
  assert.equal(options[0].id, done.id, 'newest search first');
  const count = async (qs) => (await c.get(`/businesses?pageSize=1&${qs}`)).data.total;
  let older = null, olderOnly = 0; // an earlier search of this account that found something
  for (const o of options.slice(1)) { olderOnly = await count(`searchIds=${o.id}`); if (olderOnly) { older = o; break; } }
  const [all, oneOnly, both] = [await count(''), await count(`searchIds=${done.id}`), await count(`searchIds=${done.id},${older.id}`)];
  assert.equal(oneOnly, 30);
  assert.ok(olderOnly < all, 'one search narrows the list');
  assert.ok(both > oneOnly && both <= oneOnly + olderOnly && both <= all, 'several searches are combined, each business once');
  assert.equal(await count(`searchIds=${done.id},no-such-search`), 30, 'an unknown search adds nothing');
});

test('sharing a search sends an independent copy to another account', async () => {
  const sender = client('sender@example.test'), friend = client('friend@example.test'), outsider = client('outsider@example.test');
  const [me, them] = await Promise.all([sender.get('/auth/me'), friend.get('/auth/me')]); // signing in creates the profiles
  await sender.patch('/auth/profile', { name: 'Sam Sender' });

  const search = await runSearch(sender, CONFIG);
  assert.equal(search.stats.qualified, 4);
  assert.equal(search.sharedBy, null);
  const mine = (await sender.get(`/businesses?searchId=${search.id}&qualified=yes`)).data.rows;
  await sender.post('/businesses/tags', { ids: [mine[0].id], add: ['private note'] });
  await sender.post('/leads', { businessIds: [mine[0].id], searchId: search.id });

  // the picker lists the other accounts, never yourself
  const people = (await sender.get('/users')).data.users;
  assert.ok(people.some((u) => u.id === them.data.user.id && u.email === 'friend@example.test'));
  assert.ok(!people.some((u) => u.id === me.data.user.id));

  assert.equal((await sender.post(`/searches/${search.id}/share`, { userIds: [] })).status, 400);
  assert.equal((await sender.post(`/searches/${search.id}/share`, { userIds: [me.data.user.id] })).status, 400, 'not with yourself');
  assert.equal((await sender.post(`/searches/${search.id}/share`, { userIds: ['uid_nobody'] })).status, 404);
  assert.equal((await outsider.post(`/searches/${search.id}/share`, { userIds: [them.data.user.id] })).status, 404, 'only your own searches can be shared');
  assert.equal((await friend.get('/searches')).data.searches.length, 0, 'none of those attempts delivered anything');

  const sent = await sender.post(`/searches/${search.id}/share`, { userIds: [them.data.user.id] });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  assert.equal(sent.data.shared.length, 1);
  assert.equal(sent.data.sharedWith[0].email, 'friend@example.test');
  assert.equal((await sender.get(`/searches/${search.id}`)).data.search.sharedWith.length, 1, 'the sender can see who has it');

  // the recipient has their own complete copy
  const theirs = (await friend.get('/searches')).data.searches;
  assert.equal(theirs.length, 1);
  const copy = (await friend.get(`/searches/${theirs[0].id}`)).data.search;
  assert.notEqual(copy.id, search.id);
  assert.equal(copy.name, search.name);
  assert.equal(copy.status, 'completed');
  assert.deepEqual(copy.sharedBy, { id: me.data.user.id, name: 'Sam Sender', email: 'sender@example.test' });
  assert.deepEqual({ ...copy.stats, newlyFound: 0 }, { ...search.stats, newlyFound: 0 });
  assert.equal(copy.stats.newlyFound, 5, 'every business is new to the recipient');
  assert.deepEqual(copy.rejections, search.rejections);
  assert.equal(copy.tasks.length, search.tasks.length);
  const rows = (await friend.get(`/businesses?searchId=${copy.id}&qualified=yes&sort=name&dir=asc`)).data.rows;
  assert.deepEqual(rows.map((r) => r.name), mine.map((r) => r.name).sort());
  assert.ok(rows.every((r) => r.tags.length === 0 && r.lead === null), 'the sender’s tags and leads stay private');
  const bright = rows.find((r) => r.name === 'Bright Smile Dental');
  assert.equal(bright.siteCondition, 'outdated', 'the website analysis comes along');
  assert.equal((await friend.get(`/businesses/${bright.id}`)).data.business.analysis.condition, 'outdated');

  // the two copies are independent
  assert.deepEqual((await friend.post('/leads', { businessIds: [bright.id], searchId: copy.id })).data, { created: 1, existing: 0 });
  await friend.post('/businesses/tags', { ids: [bright.id], add: ['from Sam'] });
  assert.equal((await sender.get('/businesses?scope=saved')).data.total, 1, 'the sender’s leads are untouched');
  assert.equal((await sender.get('/businesses/tags')).data.tags.includes('from Sam'), false);
  assert.equal((await friend.get(`/searches/${search.id}`)).status, 404, 'the original stays out of reach');

  // sharing again does not duplicate businesses the recipient already has, and keeps what they did with them
  const again = await sender.post(`/searches/${search.id}/share`, { userIds: [them.data.user.id, them.data.user.id] });
  assert.equal(again.data.shared.length, 1, 'a repeated id is one recipient');
  assert.equal(again.data.sharedWith.length, 1);
  assert.equal((await friend.get('/businesses')).data.total, 5);
  const second = (await friend.get(`/searches/${again.data.shared[0].searchId}`)).data.search;
  assert.equal(second.stats.newlyFound, 0);
  assert.equal(second.stats.qualified, 4);
  assert.deepEqual((await friend.get(`/businesses/${bright.id}`)).data.business.tags, ['from Sam']);

  // A share delivered by ANOTHER server instance: this process still has its own cached copy of the recipient's
  // searches and businesses, which knows nothing of it. The stamp on the recipient's profile makes it re-read them.
  const fid = them.data.user.id, secondId = again.data.shared[0].searchId;
  assert.equal((await friend.get('/searches')).data.searches.length, 2);
  const [doc, firstBiz] = [await C.searches(fid).get(secondId), (await C.businesses(fid).all())[0]];
  (await C.searches(fid).byId()).delete(secondId); (await C.businesses(fid).byId()).delete(firstBiz.id); // what a second instance's cache looks like
  assert.equal((await friend.get('/searches')).data.searches.length, 1, 'a stale cache does not show it');
  assert.equal((await C.searches(fid).query({})).some((s) => s.id === doc.id), true, 'although it is in the database');
  await C.users().update(fid, { inbox_rev: 'delivered-by-another-instance' });
  const fresh = (await friend.get('/searches')).data.searches;
  assert.equal(fresh.length, 2, 'the delivery is picked up on the next visit');
  assert.equal(fresh.find((s) => s.id === secondId).stats.discovered, 5, 'with all of its businesses');
  assert.equal((await friend.get('/dashboard')).data.totals.businesses, 5);

  await friend.del(`/searches/${copy.id}`);
  assert.equal((await sender.get(`/searches/${search.id}`)).data.search.stats.qualified, 4, 'deleting a copy leaves the original alone');
  assert.ok((await friend.get('/logs')).data.logs.some((l) => /Sam Sender shared the search/.test(l.message)));
});
