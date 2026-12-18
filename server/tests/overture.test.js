import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overture, toListing, CATEGORY_MAP } from '../providers/overture.js';
import { TAXONOMY } from '../../shared/taxonomy.js';
import { normalizeConfig } from '../../shared/constants.js';

const houston = { kind: 'city', label: 'Houston, Texas', lat: 29.76, lng: -95.36, radiusKm: 15, countryCode: 'US' };

test('every industry subcategory is mapped to Overture categories or name matches', () => {
  for (const c of TAXONOMY) for (const s of c.subs) assert.ok(s.id in CATEGORY_MAP, `${s.id} is not mapped`);
});

test('plan: one query per industry and area, with categories merged', () => {
  const config = normalizeConfig({ industries: [{ id: 'roofing', subs: [] }, { id: 'plumbing', subs: ['plumbing.drain'] }], keywords: { custom: ['epoxy floors'] } });
  const tasks = overture.plan(config, [houston]);
  assert.equal(tasks.length, 3);
  const roofing = tasks.find((t) => t.payload.industryId === 'roofing').payload;
  assert.deepEqual(roofing.categories.sort(), ['gutter_service', 'roofing', 'siding']);
  const drain = tasks.find((t) => t.payload.industryId === 'plumbing').payload;
  assert.deepEqual(drain.categories, ['septic_service']);
  assert.ok(drain.names.includes('sewer'), 'trades without a category are found by name');
  assert.deepEqual(tasks.find((t) => t.payload.industryId === null).payload.names, ['epoxy floors']);
});

test('plan: short words like "wrap" only match inside car and sign categories', () => {
  const config = normalizeConfig({ industries: [{ id: 'auto_detailing', subs: ['auto_detailing.wraps', 'auto_detailing.ceramic'] }] });
  const [task] = overture.plan(config, [houston]);
  assert.deepEqual(task.payload.categories, ['vehicle_wrap']);
  assert.ok(task.payload.names.includes('vinyl wrap') && task.payload.names.includes('ceramic coat'));
  assert.ok(!task.payload.names.includes('wrap'), 'a bare "wrap" would match sandwich shops');
  const wrap = task.payload.scoped.find((x) => x.names.includes('wrap'));
  assert.ok(wrap.within.includes('auto') && wrap.within.includes('sign_making'));
});

test('rows become listings: status mapped, empty values dropped, social links classified, placeholders never invented', () => {
  const l = toListing({
    id: 'abc', name: 'Prime Roofs', tax: 'roofing', alts: ['contractor'], status: 'temporarily_closed', confidence: 0.97,
    street: '2417 North Fwy', city: 'Houston', region: 'US-TX', zip: '77009', country: 'US',
    phone: '+18329937507', website: '', email: null, socials: ['https://www.facebook.com/primeroofs', 'https://example.com/x'], brand: null, lat: 29.8, lng: -95.4,
  }, houston);
  assert.equal(l.businessStatus, 'CLOSED_TEMPORARILY');
  assert.equal(l.website, null, 'an empty website string is not a website');
  assert.deepEqual(l.social, { facebook: 'https://www.facebook.com/primeroofs' });
  assert.equal(l.region, 'TX');
  assert.equal(l.address, '2417 North Fwy, Houston, TX, 77009');
  assert.equal(l.rating, null);
  assert.equal(l.reviewCount, null);
  assert.equal(toListing({ id: 'x', name: 'N', status: null }, houston).businessStatus, null);
});

test('overture works without any key and reports no review data', () => {
  assert.equal(overture.requiresKey, false);
  assert.equal(overture.capabilities.ratings, false);
  assert.equal(overture.capabilities.status, true);
});
