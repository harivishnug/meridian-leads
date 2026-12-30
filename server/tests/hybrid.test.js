// STORE=hybrid: search data in a local file, accounts / settings / pipeline / shares in the cloud database.
// The cloud is a memory backend wrapped to count calls, so "this never reads the database" is asserted, not assumed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryBackend, inc } from '../store.js';
import { sqliteBackend, hybridBackend, isLocalPath } from '../localstore.js';

function counted(backend) {
  const calls = {};
  const proxy = new Proxy(backend, {
    get(target, prop) {
      const v = target[prop];
      if (typeof v !== 'function') return v;
      return (...args) => { calls[prop] = (calls[prop] || 0) + 1; return v.apply(target, args); };
    },
  });
  return { backend: proxy, calls, reads: () => (calls.get || 0) + (calls.list || 0), writes: () => (calls.set || 0) + (calls.merge || 0) + (calls.update || 0) + (calls.create || 0) + (calls.commit || 0) + (calls.del || 0) + (calls.delTree || 0), reset: () => { for (const k of Object.keys(calls)) delete calls[k]; } };
}
async function setup(cloud = memoryBackend()) {
  const c = counted(cloud);
  const warnings = [];
  const store = hybridBackend({ local: await sqliteBackend(':memory:'), cloud: c.backend, onWarn: (m) => warnings.push(m) });
  return { store, cloud: c, raw: cloud, warnings };
}
const U = 'users/u1';

test('local file: documents, dotted updates, counters, queries, batches and tree deletes', async () => {
  const db = await sqliteBackend(':memory:');
  await db.set('a/1', { name: 'One', n: 1, nested: { x: 1 } });
  assert.deepEqual(await db.get('a/1'), { name: 'One', n: 1, nested: { x: 1 } });
  assert.equal(await db.get('a/missing'), null);
  assert.equal(await db.update('a/1', { 'nested.y': 2, n: inc(4), skip: undefined }), true);
  assert.deepEqual(await db.get('a/1'), { name: 'One', n: 5, nested: { x: 1, y: 2 } });
  assert.equal(await db.update('a/missing', { n: 1 }), false);
  await db.merge('a/2', { by: { serpapi: inc(2) } });
  await db.merge('a/2', { by: { serpapi: inc(3), tavily: inc(1) }, day: '2026-12-28' });
  assert.deepEqual(await db.get('a/2'), { by: { serpapi: 5, tavily: 1 }, day: '2026-12-28' });
  assert.equal(await db.create('a/1', { name: 'Other' }), false);
  assert.equal(await db.create('a/3', { name: 'Three', n: 9 }), true);
  assert.deepEqual((await db.list('a', { where: [['n', '>=', 5]], orderBy: [['n', 'desc']] })).map((r) => r.id), ['3', '1']);
  assert.equal((await db.list('a', { limit: 2 })).length, 2);
  await db.commit([{ op: 'set', path: 'a/1/sub/x', data: { v: 1 } }, { op: 'update', path: 'a/3', data: { n: 10 } }, { op: 'del', path: 'a/2' }]);
  assert.equal((await db.get('a/3')).n, 10);
  assert.equal(await db.get('a/2'), null);
  await db.set('a/10', { name: 'Ten' }); // must survive deleting a/1 (a prefix of its path)
  await db.delTree('a/1');
  assert.equal(await db.get('a/1'), null);
  assert.equal(await db.get('a/1/sub/x'), null);
  assert.ok(await db.get('a/10'));
});

test('routing: search data is local; accounts, settings, pipeline and presets are in the database', () => {
  for (const p of ['users/u/businesses/b1', 'users/u/searches', 'users/u/searches/s1/results/b1', 'users/u/businesses/b1/changes/c', 'users/u/usage_months/2026-12', 'users/u/logs/x', 'site_cache/h', 'schedules/u_s', 'active_searches/s']) assert.equal(isLocalPath(p), true, p);
  for (const p of ['users', 'users/u', 'users/u/settings/main', 'users/u/providers/serpapi', 'users/u/leads/b1', 'users/u/leads/b1/activity/a', 'users/u/presets/p', 'users/u/views/v']) assert.equal(isLocalPath(p), false, p);
});

test('data already in the database is copied once, on first use, and never read again', async () => {
  const cloud = memoryBackend();
  await cloud.set(`${U}/businesses/b1`, { name: 'Old Firm', score: 70 });
  await cloud.set(`${U}/businesses/b2`, { name: 'Other Firm', score: 40 });
  const { store, cloud: c } = await setup(cloud);
  assert.deepEqual((await store.list(`${U}/businesses`)).map((b) => b.name).sort(), ['Old Firm', 'Other Firm']);
  assert.equal(c.calls.list, 1);
  c.reset();
  await store.list(`${U}/businesses`);
  assert.equal((await store.get(`${U}/businesses/b1`)).score, 70);
  await store.update(`${U}/businesses/b1`, { score: 44 });
  await store.set(`${U}/businesses/b3`, { name: 'New Firm' });
  assert.equal(c.reads(), 1, 'only the lead list is read (once), to know which businesses to mirror');
  assert.equal(c.writes(), 0, 'no search data is written to the database');
  assert.equal((await cloud.get(`${U}/businesses/b1`)).score, 70, 'the old database copy is left alone');
  assert.equal((await store.get(`${U}/businesses/b1`)).score, 44);
});

test('a write before the first read still sees what was in the database', async () => {
  const cloud = memoryBackend();
  await cloud.set(`${U}/searches/s0`, { name: 'Earlier search', status: 'completed' });
  const { store } = await setup(cloud);
  assert.equal(await store.update(`${U}/searches/s0`, { status: 'cancelled' }), true);
  assert.deepEqual(await store.get(`${U}/searches/s0`), { name: 'Earlier search', status: 'cancelled' });
});

test('a search made here, with its results, usage and caches, never touches the database', async () => {
  const { store, cloud: c } = await setup();
  for (const col of ['searches', 'businesses', 'usage_months']) await store.list(`${U}/${col}`); // first use: nothing to copy
  await store.list(`${U}/leads`); // the pipeline is loaded when the app opens
  c.reset();
  await store.set(`${U}/searches/s1`, { name: 'Law firms', status: 'running' });
  await store.commit([
    { op: 'set', path: `${U}/businesses/b1`, data: { name: 'Firm' } },
    { op: 'set', path: `${U}/searches/s1/results/b1`, data: { qualified: 1 } },
    { op: 'set', path: `${U}/searches/s1/tasks/t1`, data: { status: 'done' } },
  ]);
  await store.update(`${U}/businesses/b1`, { score: 61 });
  await store.merge(`${U}/usage_months/2026-12`, { by: { site_audit: inc(1) } });
  await store.set('site_cache/abc', { analysis: '{}' });
  await store.set(`${U}/logs/l1`, { message: 'done' });
  assert.equal((await store.list(`${U}/searches/s1/results`)).length, 1);
  assert.equal((await store.list(`${U}/businesses/b1/changes`)).length, 0);
  assert.equal((await store.get('site_cache/abc')).analysis, '{}');
  assert.equal(await store.get('site_cache/unknown'), null);
  assert.deepEqual(c.calls, {}, 'no database call of any kind');
});

test('settings, data-source keys and leads go to the database', async () => {
  const { store, raw } = await setup();
  await store.set(`${U}/settings/main`, { weights: '{}' });
  await store.set(`${U}/leads/b1`, { status: 'new' });
  await store.set(`${U}/leads/b1/activity/a1`, { type: 'note' });
  assert.ok(await raw.get(`${U}/settings/main`));
  assert.ok(await raw.get(`${U}/leads/b1`));
  assert.ok(await raw.get(`${U}/leads/b1/activity/a1`));
});

test('the business record of a saved lead is kept in the database too, and follows later changes', async () => {
  const { store, raw } = await setup();
  await store.set(`${U}/businesses/b1`, { name: 'Saved Firm', score: 60 });
  await store.set(`${U}/businesses/b2`, { name: 'Unsaved Firm', score: 50 });
  assert.equal(await raw.get(`${U}/businesses/b1`), null);
  await store.set(`${U}/leads/b1`, { status: 'new' }); // saving the lead sends its business up
  assert.deepEqual(await raw.get(`${U}/businesses/b1`), { name: 'Saved Firm', score: 60 });
  await store.update(`${U}/businesses/b1`, { score: 72 });
  await store.commit([{ op: 'update', path: `${U}/businesses/b1`, data: { email: 'office@example.org' } }, { op: 'update', path: `${U}/businesses/b2`, data: { score: 51 } }]);
  assert.deepEqual(await raw.get(`${U}/businesses/b1`), { name: 'Saved Firm', score: 72, email: 'office@example.org' });
  assert.equal(await raw.get(`${U}/businesses/b2`), null, 'a business that is not a lead stays on this machine');
  await store.del(`${U}/leads/b1`);
  await store.update(`${U}/businesses/b1`, { score: 10 });
  assert.equal((await raw.get(`${U}/businesses/b1`)).score, 72, 'no longer mirrored once the lead is removed');
});

test('a lead saved in an earlier run of the server is still mirrored', async () => {
  const cloud = memoryBackend();
  await cloud.set(`${U}/leads/b1`, { status: 'contacted' });
  await cloud.set(`${U}/businesses/b1`, { name: 'Firm', score: 60 });
  const { store, raw } = await setup(cloud);
  await store.update(`${U}/businesses/b1`, { score: 65 });
  assert.equal((await raw.get(`${U}/businesses/b1`)).score, 65);
});

test('a failing database does not fail local writes', async () => {
  const cloud = memoryBackend();
  const down = { ...cloud, list: async () => { throw new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.'); } };
  const warnings = [];
  const store = hybridBackend({ local: await sqliteBackend(':memory:'), cloud: down, onWarn: (m) => warnings.push(m) });
  await store.set('site_cache/abc', { analysis: '{}' });
  await assert.rejects(store.list(`${U}/businesses`), /Quota exceeded/, 'data not copied yet cannot be shown');
  assert.equal((await store.get('site_cache/abc')).analysis, '{}');
});

test('sharing travels through the database: pushed by the sender, pulled by the recipient on another machine', async () => {
  const cloud = memoryBackend();
  const sender = (await setup(cloud)).store;
  const recipient = await setup(cloud);
  const R = 'users/u2';
  await recipient.store.list(`${R}/searches`); await recipient.store.list(`${R}/businesses`);
  await recipient.store.set(`${R}/businesses/own`, { name: 'Their own firm' });

  // The sender's server writes the copy into the recipient's collections (locally), then pushes it.
  const at = new Date(Date.now() + 1000).toISOString();
  await sender.commit([
    { op: 'set', path: `${R}/businesses/b1`, data: { name: 'Shared Firm' } },
    { op: 'set', path: `${R}/searches/s9/results/b1`, data: { qualified: 1 } },
    { op: 'set', path: `${R}/searches/s9/results/own`, data: { qualified: 0 } },
    { op: 'set', path: `${R}/searches/s9/tasks/t1`, data: { status: 'done' } },
  ]);
  await sender.set(`${R}/searches/s9`, { name: 'Shared search', shared_at: at, shared_by: '{}' });
  assert.equal(await cloud.get(`${R}/searches/s9`), null, 'nothing is in the database until it is pushed');
  assert.equal(await sender.push([`${R}/businesses/b1`, `${R}/searches/s9/results/b1`, `${R}/searches/s9/results/own`, `${R}/searches/s9/tasks/t1`, `${R}/searches/s9`]), 5);

  assert.equal(await recipient.store.pullShared('u2'), 1);
  assert.equal((await recipient.store.get(`${R}/searches/s9`)).name, 'Shared search');
  assert.equal((await recipient.store.list(`${R}/searches/s9/results`)).length, 2);
  assert.equal((await recipient.store.get(`${R}/businesses/b1`)).name, 'Shared Firm');
  assert.equal((await recipient.store.get(`${R}/businesses/own`)).name, 'Their own firm', 'a business they already hold is kept');
  recipient.cloud.reset();
  assert.equal(await recipient.store.pullShared('u2'), 0, 'a delivery arrives once');
  assert.equal(recipient.cloud.calls.list, 1, 'a later look is one small query');
  await recipient.store.delTree(`${R}/searches/s9`);
  assert.equal(await recipient.store.pullShared('u2'), 0, 'a deleted shared search does not come back');
});

test('deleting removes old database copies, and skips the database for data made here', async () => {
  const cloud = memoryBackend();
  await cloud.set(`${U}/searches/old`, { name: 'Old' });
  await cloud.set(`${U}/searches/old/results/b1`, { qualified: 1 });
  const { store, cloud: c, raw } = await setup(cloud);
  await store.list(`${U}/searches`);
  await store.set(`${U}/searches/new`, { name: 'New' });
  await store.set(`${U}/searches/new/results/b1`, { qualified: 1 });
  c.reset();
  await store.delTree(`${U}/searches/new`);
  assert.deepEqual(c.calls, {}, 'a search made here is deleted without a database call');
  assert.equal(await store.get(`${U}/searches/new/results/b1`), null);
  await store.delTree(`${U}/searches/old`);
  assert.equal(await raw.get(`${U}/searches/old`), null);
  assert.equal(await raw.get(`${U}/searches/old/results/b1`), null);
  assert.equal((await store.list(`${U}/searches`)).length, 0);
});
