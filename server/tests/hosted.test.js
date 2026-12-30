// The copy hosted on Vercel: sign-in is forced on, searching is switched off, and shared searches can still be read.
// Config is read when the modules load, and every test file runs in its own process, so setting VERCEL here is
// enough to put the real app in hosted mode (with the in-memory store, like every other test).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.VERCEL = '1';
const { app } = await import('../index.js');
const { setTokenVerifier } = await import('../auth.js');
const { C, now } = await import('../store.js');
const { shareSearch } = await import('../sharing.js');
const config = await import('../config.js');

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
after(() => server?.close());

const client = (email) => {
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'X-Requested-With': 'meridian', 'Content-Type': 'application/json', ...(email ? { Authorization: `Bearer test:${email}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  return { get: (p) => call('GET', p), post: (p, b = {}) => call('POST', p, b), put: (p, b = {}) => call('PUT', p, b) };
};

test('hosted on Vercel: sign-in is always on and searching is switched off', async () => {
  assert.equal(config.SERVERLESS, true);
  assert.equal(config.REQUIRE_LOGIN, true, 'whatever REQUIRE_LOGIN says');
  assert.equal(config.SEARCH_ENABLED, false);
  assert.equal((await client().get('/searches')).status, 401, 'nothing is readable without signing in');

  const sender = client('owner@example.test'), friend = client('friend@example.test');
  const [me, them] = [await sender.get('/auth/me'), await friend.get('/auth/me')];
  assert.equal(me.data.searchEnabled, false, 'the web app is told, so it can leave the search pages out');
  await C.users().update(me.data.user.id, { name: 'Olive Owner' });

  // Nothing may start, resume, repeat or schedule a search here.
  for (const [method, path] of [['post', '/searches'], ['post', '/searches/preview'], ['post', '/searches/estimate'], ['post', '/searches/s1/resume'], ['post', '/searches/s1/rerun'], ['put', '/searches/s1/schedule']]) {
    const r = await friend[method](path, { config: {}, every: 'daily' });
    assert.equal(r.status, 403, `${method} ${path}`);
    assert.match(r.data.error, /switched off on this hosted copy/);
  }

  // A search shared from the owner's account is listed for the recipient, with who sent it, and can be opened.
  const uid = me.data.user.id;
  await C.searches(uid).set('s1', { name: 'Dentists in Leeds', provider: 'overture', config: '{}', status: 'completed', created_at: now(), finished_at: now() });
  await C.businesses(uid).set('b1', { name: 'Bright Smile Dental', name_key: 'bright smile dental', country_code: 'GB' });
  await C.results(uid, 's1').set('b1', { is_new: 1, stage1_pass: 1, qualified: 1, added_at: now() });
  await shareSearch({ id: uid, name: 'Olive Owner', email: 'owner@example.test' }, 's1', [them.data.user.id]);

  const list = (await friend.get('/searches')).data.searches;
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'Dentists in Leeds');
  assert.deepEqual(list[0].sharedBy, { id: uid, name: 'Olive Owner', email: 'owner@example.test' });
  assert.ok(list[0].sharedAt);
  const opened = await friend.get(`/searches/${list[0].id}`);
  assert.equal(opened.status, 200);
  assert.equal(opened.data.search.sharedBy.email, 'owner@example.test');
  const rows = (await friend.get(`/businesses?searchId=${list[0].id}`)).data.rows;
  assert.deepEqual(rows.map((b) => b.name), ['Bright Smile Dental'], 'the businesses it found came with it');

  // The sender sees who it went to.
  const mine = (await sender.get('/searches')).data.searches.find((s) => s.id === 's1');
  assert.deepEqual(mine.sharedWith.map((p) => p.email), ['friend@example.test']);
});
