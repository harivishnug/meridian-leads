#!/usr/bin/env node
// One-time copy of a Meridian SQLite database (data/meridian.db) into Cloud Firestore.
// The SQLite file is only read, never modified: keep it as your backup.
//
//   npm run migrate -- --dry-run                      validate everything against an in-memory store (touches no Firebase)
//   npm run migrate -- --uid local                    sign-in OFF: copy into the single local workspace
//   npm run migrate -- --uid <firebase-uid>           sign-in ON: copy into that Firebase Authentication user
//   npm run migrate -- --map 1=<uidA>,2=<uidB>        several local accounts, each to its own Firebase user
//
// Options: --db <file>   --force (write even if the target account already has data)   --skip-caches
// Credentials come from the same environment as the server (.env: FIREBASE_PROJECT_ID, GOOGLE_APPLICATION_CREDENTIALS, ...).
import path from 'node:path';
import fs from 'node:fs';

const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : null; };
const DRY = flag('dry-run');
if (DRY) process.env.STORE = 'memory'; // must be set before the server modules load

const { ROOT, DATA_DIR } = await import('../server/config.js');
const store = await import('../server/store.js');
const { C, batch, businessId, hashId, now } = store;

let Database;
try { ({ default: Database } = await import('better-sqlite3')); } catch {
  console.error('better-sqlite3 is needed to read the old database. Run "npm install" (it is a dev dependency).'); process.exit(1);
}

const dbFile = path.resolve(ROOT, opt('db') || path.join(path.relative(ROOT, DATA_DIR), 'meridian.db'));
if (!fs.existsSync(dbFile)) { console.error(`No SQLite database at ${dbFile}. Use --db <file>.`); process.exit(1); }
const sql = new Database(dbFile, { readonly: true, fileMustExist: true });
const all = (q, ...p) => sql.prepare(q).all(...p);

// ---- which Firebase user receives which SQLite account ----
const users = all('SELECT id, email, name, created_at FROM users ORDER BY id');
const targets = new Map();
if (opt('map')) {
  for (const pair of opt('map').split(',')) { const [from, to] = pair.split('='); if (from && to) targets.set(Number(from), to.trim()); }
} else if (opt('uid')) {
  if (users.length > 1) { console.error(`The database has ${users.length} accounts (${users.map((u) => `${u.id}=${u.email}`).join(', ')}). Use --map <id>=<uid>,... instead of --uid.`); process.exit(1); }
  if (users[0]) targets.set(users[0].id, opt('uid'));
} else if (DRY && users[0]) {
  users.forEach((u) => targets.set(u.id, u.id === users[0].id ? 'local' : `dryrun-${u.id}`));
} else {
  console.error('Say where the data goes: --uid local (sign-in off) or --uid <Firebase user id>. Add --dry-run to rehearse first.');
  console.error(`Accounts in the database: ${users.map((u) => `${u.id}=${u.email}`).join(', ') || '(none)'}`);
  process.exit(1);
}

// ids derived from the old integer ids, so the script can be re-run safely
const sid = (id) => `legacy${id}`;
const sortable = (iso, n) => `${Date.parse(iso || 0).toString(36).padStart(9, '0')}${String(n).padStart(8, '0')}`;
const month = (iso) => String(iso).slice(0, 7), day = (iso) => String(iso).slice(0, 10);
const bump = (obj, key, n) => { obj[key] = (obj[key] || 0) + n; };

const report = {};
const count = (what, n = 1) => { report[what] = (report[what] || 0) + n; };

for (const user of users) {
  const uid = targets.get(user.id);
  if (!uid) { console.log(`Skipping account ${user.id} (${user.email}): not in --map.`); continue; }
  console.log(`\nAccount ${user.id} (${user.email}) → users/${uid}`);

  const existing = await C.businesses(uid).all();
  if (existing.length && !flag('force') && !DRY) {
    console.error(`users/${uid} already holds ${existing.length} businesses. Migrating again would mix data; pass --force if that is what you want.`);
    process.exit(1);
  }

  const out = batch();
  const put = (col, id, data, what) => { out.set(col, id, data); count(what); };

  // profile
  const profile = await C.users().get(uid);
  if (!profile) put(C.users(), uid, { email: uid === 'local' ? 'local@localhost' : user.email, name: user.name || null, created_at: user.created_at }, 'profile');

  for (const r of all('SELECT * FROM settings WHERE user_id = ?', user.id)) put(C.settings(uid), r.key, { value: r.value }, 'settings');
  for (const r of all('SELECT * FROM provider_configs WHERE user_id = ?', user.id)) {
    put(C.providers(uid), r.provider, { secret_enc: r.secret_enc, options: r.options, enabled: r.enabled, status: r.status, status_message: r.status_message, validated_at: r.validated_at, updated_at: r.updated_at }, 'provider configs');
  }

  // businesses (+ their change history)
  const bizMap = new Map();
  for (const { id, user_id, ...row } of all('SELECT * FROM businesses WHERE user_id = ?', user.id)) {
    const bid = businessId(row.provider, row.provider_id);
    bizMap.set(id, bid);
    put(C.businesses(uid), bid, row, 'businesses');
  }
  for (const c of all('SELECT c.* FROM business_changes c JOIN businesses b ON b.id = c.business_id WHERE b.user_id = ?', user.id)) {
    put(C.changes(uid, bizMap.get(c.business_id)), sortable(c.detected_at, c.id), { field: c.field, old_value: c.old_value, new_value: c.new_value, detected_at: c.detected_at }, 'business changes');
  }

  // searches, their queries and results
  const searchMap = new Map();
  for (const s of all('SELECT * FROM searches WHERE user_id = ?', user.id)) {
    searchMap.set(s.id, sid(s.id));
    const interrupted = ['running', 'queued'].includes(s.status);
    put(C.searches(uid), sid(s.id), {
      name: s.name, provider: s.provider, config: s.config, plan: s.plan, status: interrupted ? 'interrupted' : s.status, progress: s.progress,
      error: interrupted ? 'This search was still running when the data was migrated. Resume to continue.' : s.error,
      created_at: s.created_at, started_at: s.started_at, finished_at: s.finished_at,
    }, 'searches');
    for (const t of all('SELECT * FROM search_tasks WHERE search_id = ?', s.id)) {
      put(C.tasks(uid, sid(s.id)), String(t.seq).padStart(4, '0'), { seq: t.seq, label: t.label, payload: t.payload, status: t.status === 'running' ? 'pending' : t.status, attempts: t.attempts, cursor: t.cursor, fetched: t.fetched, error: t.error, updated_at: t.updated_at }, 'search queries');
    }
    for (const r of all('SELECT * FROM search_results WHERE search_id = ?', s.id)) {
      if (!bizMap.has(r.business_id)) continue;
      put(C.results(uid, sid(s.id)), bizMap.get(r.business_id), { is_new: r.is_new, stage1_pass: r.stage1_pass, qualified: r.qualified, reject_reason: r.reject_reason, added_at: r.added_at }, 'search results');
    }
  }

  // leads (a lead's id is its business id) and their activity
  for (const l of all('SELECT * FROM leads WHERE user_id = ?', user.id)) {
    const bid = bizMap.get(l.business_id);
    if (!bid) continue;
    put(C.leads(uid), bid, {
      business_id: bid, status: l.status, deal_value: l.deal_value, currency: l.currency, follow_up_date: l.follow_up_date, source: l.source,
      source_search_id: searchMap.get(l.source_search_id) || null, drafts: l.drafts, created_at: l.created_at, updated_at: l.updated_at, last_contacted_at: l.last_contacted_at,
    }, 'leads');
    for (const a of all('SELECT * FROM lead_activity WHERE lead_id = ?', l.id)) {
      put(C.activity(uid, bid), sortable(a.created_at, a.id), { type: a.type, content: a.content, meta: a.meta, created_at: a.created_at }, 'lead activity');
    }
  }

  for (const p of all('SELECT * FROM presets WHERE user_id = ?', user.id)) put(C.presets(uid), sid(p.id), { name: p.name, config: p.config, created_at: p.created_at, updated_at: p.updated_at }, 'presets');
  for (const v of all('SELECT * FROM saved_views WHERE user_id = ?', user.id)) put(C.views(uid), sid(v.id), { scope: v.scope, name: v.name, config: v.config, created_at: v.created_at }, 'saved views');
  for (const e of all('SELECT * FROM exports WHERE user_id = ?', user.id)) put(C.exports(uid), sid(e.id), { format: e.format, label: e.label, row_count: e.row_count, params: e.params, created_at: e.created_at }, 'export history');

  // usage: one row per request becomes counters (set, not incremented, so a re-run cannot double count)
  const months = { all: { by: {} } }, days = {}, perSearch = {};
  for (const u of all('SELECT * FROM usage_events WHERE user_id = ?', user.id)) {
    bump((months[month(u.created_at)] ||= { by: {} }).by, u.provider, u.units);
    bump(months.all.by, u.provider, u.units);
    bump((days[day(u.created_at)] ||= { day: day(u.created_at), by: {} }).by, u.provider, u.units);
    if (u.search_id && searchMap.has(u.search_id)) bump((perSearch[sid(u.search_id)] ||= { by: {} }).by, u.provider, u.units);
  }
  for (const [k, v] of Object.entries(months)) put(C.usageMonths(uid), k, v, 'usage months');
  for (const [k, v] of Object.entries(days)) put(C.usageDays(uid), k, v, 'usage days');
  for (const [k, v] of Object.entries(perSearch)) put(C.searchUsage(uid), k, v, 'per-search usage');

  if (!DRY) console.log(`  writing ${out.size} documents...`);
  await out.commit();
}

// shared caches (not per user): saves re-fetching websites and re-geocoding places
if (!flag('skip-caches')) {
  const out = batch();
  for (const c of all('SELECT * FROM site_cache')) { out.set(C.siteCache(), hashId(c.url_key), { url_key: c.url_key, analysis: c.analysis, analyzed_at: c.analyzed_at }); count('website analysis cache'); }
  for (const g of all('SELECT * FROM geocode_cache')) { out.set(C.geocodeCache(), hashId(g.q), { q: g.q, result: g.result, created_at: g.created_at }); count('geocode cache'); }
  await out.commit();
}

console.log(`\n${DRY ? 'Dry run (nothing was written to Firebase)' : 'Migrated'}:`);
for (const [what, n] of Object.entries(report)) console.log(`  ${String(n).padStart(6)}  ${what}`);

// read back what landed (straight from the database, not the cache) and compare with what the SQLite file holds
let ok = true;
for (const user of users) {
  const uid = targets.get(user.id);
  if (!uid) continue;
  const checks = [
    ['businesses', all('SELECT COUNT(*) n FROM businesses WHERE user_id = ?', user.id)[0].n, (await C.businesses(uid).query({})).length],
    ['leads', all('SELECT COUNT(*) n FROM leads WHERE user_id = ?', user.id)[0].n, (await C.leads(uid).query({})).length],
    ['searches', all('SELECT COUNT(*) n FROM searches WHERE user_id = ?', user.id)[0].n, (await C.searches(uid).query({})).length],
  ];
  for (const [what, want, got] of checks) { const same = want === got; ok &&= same; console.log(`  verify users/${uid} ${what}: sqlite ${want}, firestore ${got} ${same ? 'OK' : 'MISMATCH'}`); }
}
if (!ok) process.exit(1);
if (!DRY) console.log(`\nDone at ${now()}. Keep ${path.relative(ROOT, dbFile)} as a backup; the app no longer reads it.`);
