// The pipeline board's search: the matching itself (shared/leadSearch.js, which the page runs in the browser) and
// the two API calls that feed it, against the real HTTP API on the in-memory store.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { app } from '../index.js';
import { setTokenVerifier } from '../auth.js';
import { C, now } from '../store.js';
import { upsertListing } from '../businesses.js';
import { fold, parseQuery, needles, searchLeads, leadFields, highlight } from '../../shared/leadSearch.js';

// ---------- matching ----------
const TODAY = '2026-12-28';
const lead = (over = {}) => ({
  leadId: 'b1', businessId: 'b1', status: 'contacted', dealValue: 2500, currency: 'GBP', followUpDate: '2030-01-15', updatedAt: '2026-12-20T10:00:00.000Z', lastContactedAt: '2026-12-20T10:00:00.000Z',
  name: 'Bright Smile Dental', city: 'Leeds', foundNear: 'Leeds, England', industry: 'Dental clinics', score: 82, scoreClass: 'high', siteCondition: 'outdated',
  phone: '+44 113 496 0000', phoneE164: '+441134960000', email: 'hello@brightsmile.example', category: 'Dentist', address: '12 Park Row, Leeds', region: 'England', postalCode: 'LS1 5HD', countryCode: 'GB',
  website: 'https://www.brightsmile.example/contact', websiteDomain: 'brightsmile.example', tags: ['call first', 'VIP'], social: { instagram: 'https://www.instagram.com/brightsmileleeds' }, rating: 4.7, reviewCount: 146,
  source: 'search', sourceSearch: 'Dentists around Leeds', createdAt: '2026-11-03T09:00:00.000Z', ...over,
});
const HISTORY = {
  b1: [
    { id: 'a2', type: 'contact', content: 'Called, left a voicemail with the receptionist', channel: 'manual', createdAt: '2026-12-20T10:00:00.000Z' },
    { id: 'a1', type: 'note', content: 'Owner is Sam Okoye. Prefers email, wants a new booking page before the spring.', channel: null, createdAt: '2026-12-01T10:00:00.000Z' },
  ],
};
const LEADS = [
  lead(),
  lead({ leadId: 'b2', businessId: 'b2', name: 'Café Zoë Müller', industry: 'Cafés', category: 'Coffee shop', city: 'Köln', foundNear: 'Köln, Germany', region: 'Nordrhein-Westfalen', address: 'Weißstraße 4, Köln', postalCode: '50667', countryCode: 'DE',
    phone: '+49 221 5550142', phoneE164: '+492215550142', email: null, website: null, websiteDomain: null, tags: [], social: {}, status: 'not_interested', dealValue: null, followUpDate: '2026-12-01', siteCondition: 'none', scoreClass: 'good', score: 61,
    rating: 3.9, reviewCount: 12, source: 'manual', sourceSearch: null, lastContactedAt: null }),
  lead({ leadId: 'b3', businessId: 'b3', name: 'Harbour Roofing', industry: 'Roofing contractors', category: 'Roofer', city: null, foundNear: 'Hull, England', address: null, postalCode: null, phone: null, phoneE164: null,
    email: 'jobs@harbour-roofing.example', website: 'https://harbour-roofing.example', websiteDomain: 'harbour-roofing.example', tags: ['vip'], social: {}, status: 'won', dealValue: 12000, followUpDate: TODAY, score: null, scoreClass: null, rating: null, reviewCount: null, lastContactedAt: null }),
  lead({ leadId: 'b4', businessId: 'b4', name: 'Interested Party Planners', industry: 'Event planners', category: 'Event planner', city: 'York', foundNear: 'York, England', address: '3 Shambles, York', postalCode: 'YO1 7LZ', phone: '+44 1904 555010', phoneE164: '+441904555010', score: 55, scoreClass: 'moderate',
    email: null, website: null, websiteDomain: null, tags: [], social: {}, status: 'interested', dealValue: 800, followUpDate: null, lastContactedAt: null }),
];
const find = (q, opts = {}) => [...searchLeads(LEADS, q, { history: HISTORY, currency: 'GBP', today: TODAY, ...opts }).keys()];
const hitsOf = (q, id = 'b1') => searchLeads(LEADS, q, { history: HISTORY, currency: 'GBP', today: TODAY }).get(id)?.hits;

test('pipeline search finds a lead by any detail held about it', () => {
  const each = {
    'bright smile': 'name', 'dental clinics': 'industry', dentist: 'category', leeds: 'city', england: 'region', 'park row': 'address', 'ls1 5hd': 'postcode', ls15hd: 'postcode without the space',
    'united kingdom': 'country', 'hello@brightsmile': 'email', 'brightsmile.example': 'website domain', 'call first': 'tag', okoye: 'a note', voicemail: 'a contact entry',
    contacted: 'stage', 2500: 'deal value', '2,500': 'deal value with a comma', '£2,500': 'deal value as money', '2030-01-15': 'follow-up date', '15 jan 2030': 'follow-up as shown', '15/01/2030': 'follow-up with slashes',
    'dentists around leeds': 'the search it was saved from', outdated: 'website condition', 'high potential': 'score class', brightsmileleeds: 'a social profile', '3 nov 2026': 'the day it was saved',
  };
  for (const [q, what] of Object.entries(each)) assert.deepEqual(find(q).filter((id) => id === 'b1'), ['b1'], `found by ${what}: ${q}`);
  assert.deepEqual(find(''), ['b1', 'b2', 'b3', 'b4'], 'an empty search shows every lead');
  assert.deepEqual(find('   '), ['b1', 'b2', 'b3', 'b4']);
  assert.deepEqual(find('zzzz'), []);
});

test('phone numbers match on their digits, however they are written', () => {
  for (const q of ['0113 496 0000', '(0113) 496-0000', '01134960000', '+44 113 496 0000', '+441134960000', '113-496', '4960000']) assert.deepEqual(find(q), ['b1'], q);
  assert.deepEqual(find('0221-555'), ['b2']);
  assert.deepEqual(find('phone:0142'), ['b2']);
});

test('every word must match, each in any detail; case and accents do not matter', () => {
  assert.deepEqual(find('LEEDS sam voicemail'), ['b1'], 'city + note + contact entry');
  assert.deepEqual(find('leeds sam roofing'), [], 'one word that matches nothing rules the lead out');
  assert.deepEqual(find('england'), ['b1', 'b3', 'b4']);
  assert.deepEqual(find('england vip'), ['b1', 'b3']);
  assert.deepEqual(find('cafe zoe muller'), ['b2']);
  assert.deepEqual(find('CAFÉ koln'), ['b2']);
  assert.deepEqual(find('weissstrasse'), ['b2'], 'ß reads as ss');
  assert.equal(fold('Café  ZOË\nİstanbul'), 'cafe  zoe istanbul');
});

test('a match that the card does not show is reported, so the page can display it', () => {
  assert.deepEqual(hitsOf('bright leeds contacted'), [], 'name, city and stage are already on the card');
  assert.deepEqual(hitsOf('okoye'), [{ key: 'note', label: 'Note', text: HISTORY.b1[1].content }]);
  assert.deepEqual(hitsOf('hello@ voicemail').map((h) => h.label), ['Email', 'Contact']);
  assert.deepEqual(hitsOf('4960000').map((h) => h.label), ['Phone']);
  assert.deepEqual(hitsOf('vip sam email'), [{ key: 'tag', label: 'Tag', text: 'VIP' }, { key: 'note', label: 'Note', text: HISTORY.b1[1].content }], 'one line per detail, not per word');
  assert.deepEqual(hitsOf('12000', 'b3'), [], 'the won price is on the card');
  assert.equal(leadFields(LEADS[2], { today: TODAY }).find((f) => f.key === 'deal').label, 'Won price');
  // Without the notes loaded, the rest of the lead is still searchable.
  assert.deepEqual(find('okoye', { history: {} }), []);
  assert.deepEqual(find('park row', { history: {} }), ['b1']);
});

test('phrases, exclusions, single details, has/no and numbers', () => {
  assert.deepEqual(find('"left a voicemail"'), ['b1']);
  assert.deepEqual(find('"voicemail left"'), []);
  assert.deepEqual(find('england -dental'), ['b3', 'b4']);
  assert.deepEqual(find('tag:vip'), ['b1', 'b3']);
  assert.deepEqual(find('tag:"call first"'), ['b1']);
  assert.deepEqual(find('city:leeds'), ['b1'], 'not the lead that was only saved from a search named after Leeds');
  assert.deepEqual(find('note:email'), ['b1']);
  assert.deepEqual(find('name:interested'), ['b4']);
  assert.deepEqual(find('interested'), ['b2', 'b4'], 'plain words match part of a stage name too');
  assert.deepEqual(find('stage:interested'), ['b4'], 'an exact stage name does not bring "Not interested"');
  assert.deepEqual(find('stage:"not interested"'), ['b2']);
  assert.deepEqual(find('stage:won'), ['b3']);
  assert.deepEqual(find('has:email'), ['b1', 'b3']);
  assert.deepEqual(find('no:email'), ['b2', 'b4']);
  assert.deepEqual(find('-has:email'), ['b2', 'b4']);
  assert.deepEqual(find('has:note'), ['b1']);
  assert.deepEqual(find('no:website has:phone'), ['b2', 'b4']);
  assert.deepEqual(find('value>1000'), ['b1', 'b3']);
  assert.deepEqual(find('value>=12k'), ['b3']);
  assert.deepEqual(find('value<1000'), ['b4'], 'a lead with no value is neither above nor below');
  assert.deepEqual(find('score>=80'), ['b1']);
  assert.deepEqual(find('rating<4'), ['b2']);
  assert.deepEqual(find('overdue'), ['b2']);
  assert.deepEqual(find('today'), ['b3']);
  assert.deepEqual(find('http://nothing'), [], 'an unknown prefix is just text');
  assert.equal(parseQuery('tag:vip -"old site" has:email value>5').length, 4);
  assert.deepEqual(needles(parseQuery('leeds -dental has:email')).map((t) => t.text), ['leeds']);
});

test('matched words are marked in the original text, and long notes are trimmed around the match', () => {
  const mark = (text, q, max) => highlight(text, needles(parseQuery(q)), max);
  assert.deepEqual(mark('Café Zoë Müller', 'zoe'), [{ text: 'Café ', hit: false }, { text: 'Zoë', hit: true }, { text: ' Müller', hit: false }]);
  assert.deepEqual(mark('+44 113 496 0000', '0113 496'), [{ text: '+44 ', hit: false }, { text: '113', hit: true }, { text: ' ', hit: false }, { text: '496', hit: true }, { text: ' 0000', hit: false }]);
  assert.deepEqual(mark('+44 113 496 0000', '01134960000'), [{ text: '+44 ', hit: false }, { text: '113 496 0000', hit: true }], 'a national number is marked inside the international one');
  assert.deepEqual(mark('Bright Smile', 'bright smile').filter((p) => p.hit).map((p) => p.text), ['Bright', 'Smile']);
  const long = `${'Spoke to the front desk about the old site. '.repeat(6)}They want a booking page by spring. ${'More to follow next week. '.repeat(6)}`;
  const cut = mark(long, 'booking', 90);
  const text = cut.map((p) => p.text).join('');
  assert.ok(text.length <= 92 && text.startsWith('…') && text.endsWith('…'), text);
  assert.deepEqual(cut.filter((p) => p.hit).map((p) => p.text), ['booking']);
});

// ---------- the API that feeds it ----------
let server, base;
before(async () => {
  setTokenVerifier(async (token) => {
    if (!token.startsWith('test:')) throw new Error('invalid token');
    const email = token.slice(5);
    return { uid: `uid_${email.replace(/\W/g, '_')}`, email };
  });
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => server.close());

function client(email) {
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'X-Requested-With': 'meridian', 'Content-Type': 'application/json', Authorization: `Bearer test:${email}` }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json() };
  };
  return { get: (p) => call('GET', p), post: (p, b = {}) => call('POST', p, b), patch: (p, b) => call('PATCH', p, b) };
}

test('the pipeline carries every searchable detail, and notes and contact entries come from /leads/pipeline/history', async () => {
  const c = client('search@example.test');
  const uid = (await c.get('/auth/me')).data.user.id;
  const meta = { provider: 'fixture', countryCode: 'GB', industryId: 'dental', industryLabel: 'Dental clinics', areaLabel: 'Leeds, England', caps: { ratings: true } };
  const listing = (id, over) => ({ providerId: id, name: id, category: 'Dentist', types: ['dentist'], address: `${id} Street, Leeds`, city: 'Leeds', region: 'England', postalCode: 'LS1 1AA', countryCode: 'GB', lat: 53.8, lng: -1.55,
    phone: null, website: null, mapsUrl: null, rating: null, reviewCount: null, reviews: null, businessStatus: 'OPERATIONAL', openNow: null, hours: null, social: {}, email: null, brand: null, startDate: null, ...over });
  const bright = (await upsertListing(uid, listing('s1', { name: 'Bright Smile Dental', phone: '0113 496 0000', website: 'https://www.brightsmile.example/', email: 'hello@brightsmile.example', lat: 53.801, social: { instagram: 'https://www.instagram.com/brightsmileleeds' } }), meta)).id;
  const quiet = (await upsertListing(uid, listing('s2', { name: 'Quiet Tooth Clinic', address: '9 Mill Lane, Otley', city: 'Otley', postalCode: 'LS21 1AB', lat: 53.905 }), meta)).id;
  await C.searches(uid).set('found1', { name: 'Dentists around Leeds', created_at: now() });

  assert.deepEqual((await c.post('/leads', { businessIds: [bright], searchId: 'found1' })).data, { created: 1, existing: 0 });
  assert.deepEqual((await c.post('/leads', { businessIds: [quiet] })).data, { created: 1, existing: 0 });
  await c.patch(`/leads/${bright}`, { dealValue: 2500, followUpDate: '2030-01-15' });
  await c.post(`/leads/${bright}/notes`, { content: 'Owner is Sam Okoye. Prefers email.' });
  await c.post(`/leads/${bright}/contact`, { channel: 'email', summary: 'Sent the cold email' });
  await c.post(`/leads/${bright}/notes`, { content: 'Wants a new booking page.' });
  await c.post('/businesses/tags', { ids: [bright], add: ['call first'] });

  const columns = (await c.get('/leads/pipeline')).data.columns;
  const leads = columns.flatMap((col) => col.leads);
  const row = leads.find((l) => l.leadId === bright);
  assert.deepEqual(
    { status: row.status, category: row.category, address: row.address, region: row.region, postalCode: row.postalCode, countryCode: row.countryCode, phone: row.phone, phoneE164: row.phoneE164, email: row.email,
      websiteDomain: row.websiteDomain, tags: row.tags, social: row.social, source: row.source, sourceSearch: row.sourceSearch, dealValue: row.dealValue, followUpDate: row.followUpDate },
    { status: 'contacted', category: 'Dentist', address: 's1 Street, Leeds', region: 'England', postalCode: 'LS1 1AA', countryCode: 'GB', phone: '+44 113 496 0000', phoneE164: '+441134960000', email: 'hello@brightsmile.example',
      websiteDomain: 'brightsmile.example', tags: ['call first'], social: { instagram: 'https://www.instagram.com/brightsmileleeds' }, source: 'search', sourceSearch: 'Dentists around Leeds', dealValue: 2500, followUpDate: '2030-01-15' },
  );
  assert.ok(row.createdAt && row.website.startsWith('https://www.brightsmile.example'));
  assert.equal(leads.find((l) => l.leadId === quiet).sourceSearch, null);

  // Notes and contact entries only, newest first; status, deal and follow-up entries stay out.
  const history = (await c.get('/leads/pipeline/history')).data.history;
  assert.deepEqual(Object.keys(history).sort(), [bright, quiet].sort());
  assert.deepEqual(history[quiet], []);
  assert.deepEqual(history[bright].map((a) => [a.type, a.content, a.channel]), [['note', 'Wants a new booking page.', null], ['contact', 'Sent the cold email', 'email'], ['note', 'Owner is Sam Okoye. Prefers email.', null]]);
  assert.ok(history[bright].every((a) => a.id && a.createdAt));
  assert.deepEqual(Object.keys((await c.get(`/leads/pipeline/history?ids=${quiet}`)).data.history), [quiet], 'one lead can be re-read on its own');

  // What the page does with the two answers.
  const found = (q) => [...searchLeads(leads, q, { history }).keys()];
  assert.deepEqual(found('okoye'), [bright]);
  assert.deepEqual(found('leeds booking 0113-496'), [bright], 'address, note and phone together');
  assert.deepEqual(found('dentists around leeds'), [bright]);
  assert.deepEqual(found('otley'), [quiet]);
  assert.deepEqual(found('stage:new'), [quiet]);
  assert.deepEqual(searchLeads(leads, 'cold email', { history }).get(bright).hits.map((h) => h.label), ['Contact']);

  // Search results stay correct while leads move and go.
  await c.patch(`/leads/${quiet}`, { status: 'proposal' });
  const moved = (await c.get('/leads/pipeline')).data.columns;
  assert.deepEqual(moved.find((col) => col.id === 'proposal').leads.map((l) => l.leadId), [quiet]);
  assert.deepEqual([...searchLeads(moved.flatMap((col) => col.leads), 'stage:proposal otley', { history }).keys()], [quiet]);
  // The stage once called "Proposal sent" is "Quoted": same id, new name. Its amount is the stage's pipeline value,
  // and can be changed or taken off without moving the lead.
  assert.equal(moved.find((col) => col.id === 'proposal').label, 'Quoted');
  assert.deepEqual([...searchLeads(moved.flatMap((col) => col.leads), 'stage:quoted', { history }).keys()], [quiet]);
  await c.patch(`/leads/${quiet}`, { dealValue: 2400 });
  assert.equal((await c.get('/leads/pipeline')).data.columns.find((col) => col.id === 'proposal').value, 2400);
  await c.patch(`/leads/${quiet}`, { dealValue: null });
  const cleared = (await c.get('/leads/pipeline')).data.columns.find((col) => col.id === 'proposal');
  assert.equal(cleared.value, 0);
  assert.equal(cleared.leads[0].dealValue, null);
  assert.deepEqual((await c.post('/leads/remove', { businessIds: [bright] })).data, { removed: 1 });
  assert.deepEqual(Object.keys((await c.get('/leads/pipeline/history')).data.history), [quiet], 'a deleted lead takes its notes with it');

  // Another account sees none of it.
  const other = client('someone-else@example.test');
  assert.deepEqual((await other.get('/leads/pipeline/history')).data.history, {});
  assert.equal((await other.get('/leads/pipeline')).data.columns.reduce((n, col) => n + col.count, 0), 0);
  assert.equal((await fetch(`${base}/leads/pipeline/history`, { headers: { 'X-Requested-With': 'meridian' } })).status, 401);
});
