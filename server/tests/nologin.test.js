// Sign-in is off by default. This starts the real server as a child process (config is read at startup)
// with a throwaway data folder and the in-memory store, and checks that the app works without any account or token.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let child, dir, base;
const PORT = 20000 + Math.floor(Math.random() * 20000);

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meridian-nologin-'));
  const env = { ...process.env, DATA_DIR: dir, API_PORT: String(PORT), NODE_ENV: 'development', STORE: 'memory', MERIDIAN_NO_DOTENV: '1' };
  delete env.REQUIRE_LOGIN; delete env.HOST;
  child = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'index.js')], { env, stdio: 'ignore' });
  base = `http://127.0.0.1:${PORT}/api`;
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${base}/health`)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});
after(() => { child?.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

const call = (method, p, body) => fetch(base + p, { method, headers: { 'X-Requested-With': 'meridian', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

test('without sign-in the app uses one local workspace and needs no token', async () => {
  const me = await (await call('GET', '/auth/me')).json();
  assert.equal(me.loginRequired, false);
  assert.equal(me.user.local, true);
  assert.equal((await call('GET', '/searches')).status, 200);
  assert.equal((await call('GET', '/settings')).status, 200);
  const preset = await call('POST', '/presets', { name: 'Local preset', config: {} });
  assert.equal(preset.status, 200);
  assert.equal((await (await call('GET', '/presets')).json()).presets.length, 1);
});

test('without sign-in there is no Firebase sign-in to offer, a token is ignored, and the CSRF header is still required', async () => {
  const me = await (await call('GET', '/auth/me')).json();
  assert.equal(me.firebase, null, 'no Firebase web config is handed out when sign-in is off');
  assert.equal(me.registrationOpen, false);
  const withToken = await fetch(`${base}/auth/me`, { headers: { Authorization: 'Bearer anything' } });
  assert.equal((await withToken.json()).user.local, true, 'the local workspace does not depend on any token');
  const noHeader = await fetch(`${base}/presets`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"name":"x","config":{}}' });
  assert.equal(noHeader.status, 403, 'a web page on another site must not be able to write to the local workspace');
});
