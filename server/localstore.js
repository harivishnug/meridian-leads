// Local storage for search data, and the router that splits documents between it and the cloud database.
//
// STORE=hybrid keeps the bulky, fast-changing data on this machine and only the small, shared data in Firestore:
//
//   local file (DATA_DIR/local-store.db)        cloud (Firestore)
//   ------------------------------------        -------------------------------------------
//   searches, their tasks and results           accounts (users) and the sharing stamp
//   every business a search found               settings and data-source keys
//   listing changes, events, exports            the pipeline: leads and their activity
//   usage counters, logs, schedules             saved presets and views
//   website and geocode caches                  a copy of each saved lead's business record
//                                               a copy of every search that is shared
//
// A search analyses thousands of websites and writes several documents for each, which is what uses up a
// database quota. Leads, settings and shares are a few hundred documents, so they stay where every
// machine can reach them.
//
// Both stores implement the small backend interface from store.js (get, set, merge, update, create, del,
// list, delTree, commit, ping), so nothing above this file knows where a document lives.
import fs from 'node:fs';
import path from 'node:path';

const isInc = (v) => v !== null && typeof v === 'object' && Object.keys(v).length === 1 && '__inc' in v;
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && !isInc(v);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const parentOf = (p) => p.slice(0, p.lastIndexOf('/'));
const idOf = (p) => p.slice(p.lastIndexOf('/') + 1);

function setPath(obj, dotted, value) {
  const keys = dotted.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = (o[k] = isPlain(o[k]) ? o[k] : {});
  const last = keys.at(-1);
  o[last] = isInc(value) ? (Number(o[last]) || 0) + value.__inc : value;
}
function deepMerge(target, src) {
  for (const [k, v] of Object.entries(src)) {
    if (isPlain(v)) target[k] = deepMerge(isPlain(target[k]) ? target[k] : {}, v);
    else target[k] = isInc(v) ? (Number(target[k]) || 0) + v.__inc : v;
  }
  return target;
}
const OPS = {
  '==': (a, b) => a === b, '!=': (a, b) => a !== b, '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b,
  in: (a, b) => b.includes(a), 'array-contains': (a, b) => Array.isArray(a) && a.includes(b),
};
/** Filter, sort and limit rows the way a Firestore query does (a document missing a queried field never matches). */
function runQuery(rows, { where = [], orderBy = [], limit = 0 } = {}) {
  for (const [f, op, v] of where) rows = rows.filter((r) => r[f] !== undefined && r[f] !== null && OPS[op](r[f], v));
  for (const [f] of orderBy) rows = rows.filter((r) => r[f] !== undefined);
  rows.sort((a, b) => { for (const [f, dir] of orderBy) { const c = cmp(a[f], b[f]); if (c) return dir === 'desc' ? -c : c; } return cmp(a.id, b.id); });
  return limit ? rows.slice(0, limit) : rows;
}

// ---------- the local file ----------
/**
 * One SQLite file holding documents by path. Uses the SQLite engine built into Node (no extra package).
 * `file` may be ':memory:' for tests.
 */
export async function sqliteBackend(file) {
  const { DatabaseSync } = await import('node:sqlite');
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS docs (path TEXT PRIMARY KEY, col TEXT NOT NULL, data TEXT NOT NULL) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS docs_col ON docs (col);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID;`);
  const q = {
    get: db.prepare('SELECT data FROM docs WHERE path = ?'),
    has: db.prepare('SELECT 1 AS x FROM docs WHERE path = ?'),
    put: db.prepare('INSERT INTO docs (path, col, data) VALUES (?, ?, ?) ON CONFLICT (path) DO UPDATE SET data = excluded.data'),
    add: db.prepare('INSERT OR IGNORE INTO docs (path, col, data) VALUES (?, ?, ?)'),
    del: db.prepare('DELETE FROM docs WHERE path = ?'),
    list: db.prepare('SELECT path, data FROM docs WHERE col = ?'),
    delTree: db.prepare("DELETE FROM docs WHERE path = ? OR path LIKE ? ESCAPE '\\'"),
    metaGet: db.prepare('SELECT value FROM meta WHERE key = ?'),
    metaPut: db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value'),
    metaList: db.prepare("SELECT key, value FROM meta WHERE key LIKE ? ESCAPE '\\'"),
    metaDelTree: db.prepare("DELETE FROM meta WHERE key LIKE ? ESCAPE '\\'"),
  };
  const like = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
  const read = (p) => { const r = q.get.get(p); return r ? JSON.parse(r.data) : null; };
  const write = (p, data) => q.put.run(p, parentOf(p), JSON.stringify(data));
  const tx = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (err) { db.exec('ROLLBACK'); throw err; } };
  const apply = {
    set: (p, data) => write(p, data),
    update: (p, fields) => { const d = read(p); if (!d) return false; for (const [k, v] of Object.entries(fields)) if (v !== undefined) setPath(d, k, v); write(p, d); return true; },
    del: (p) => q.del.run(p),
  };
  return {
    name: 'local file',
    async get(p) { return read(p); },
    async has(p) { return Boolean(q.has.get(p)); },
    async set(p, data) { write(p, data); },
    async merge(p, data) { write(p, deepMerge(read(p) || {}, JSON.parse(JSON.stringify(data)))); },
    async update(p, fields) { return apply.update(p, fields); },
    async create(p, data) { return Number(q.add.run(p, parentOf(p), JSON.stringify(data)).changes) > 0; },
    async del(p) { q.del.run(p); },
    async list(col, query) { return runQuery(q.list.all(col).map((r) => ({ id: idOf(r.path), ...JSON.parse(r.data) })), query); },
    async delTree(p) { tx(() => { q.delTree.run(p, `${like(p)}/%`); q.metaDelTree.run(`%:${like(p)}/%`); }); },
    async commit(ops) { tx(() => { for (const o of ops) apply[o.op](o.path, o.data); }); },
    /** Add documents that are not here yet, in one transaction. Returns how many were added. */
    async addMissing(rows) { return tx(() => rows.reduce((n, [p, data]) => n + Number(q.add.run(p, parentOf(p), JSON.stringify(data)).changes), 0)); },
    async ping() { q.metaGet.get('created_at'); },
    meta: {
      get: (key) => q.metaGet.get(key)?.value ?? null,
      set: (key, value) => { q.metaPut.run(key, String(value)); },
      del: (key) => { q.metaDelTree.run(like(key)); },
      keys: (prefix) => q.metaList.all(`${like(prefix)}%`).map((r) => r.key),
    },
    close() { db.close(); },
  };
}

// ---------- which store a document belongs to ----------
const LOCAL_TOP = new Set(['site_cache', 'geocode_cache', 'system_logs', 'active_searches', 'schedules']);
const LOCAL_SUB = new Set(['businesses', 'searches', 'usage_months', 'usage_days', 'search_usage', 'logs', 'events', 'exports']);
/** Caches and logs start empty on this machine: copying years of them out of the cloud would cost more than it saves. */
const NO_IMPORT = new Set(['site_cache', 'geocode_cache', 'system_logs', 'logs']);

/** True when a document or collection path is kept in the local file. */
export function isLocalPath(p) {
  const s = p.split('/');
  return s[0] === 'users' ? s.length >= 3 && LOCAL_SUB.has(s[2]) : LOCAL_TOP.has(s[0]);
}
const leadOf = (p) => /^users\/([^/]+)\/leads\/([^/]+)$/.exec(p);
const businessOf = (p) => /^users\/([^/]+)\/businesses\/([^/]+)$/.exec(p);

/**
 * Route every call to the local file or the cloud database, and keep three promises:
 *  1. Data that was in the cloud before this mode was switched on is copied to the local file the first time its
 *     collection is used (once, then never read from the cloud again).
 *  2. The business record of every saved lead is also written to the cloud, so the pipeline is complete there.
 *  3. Shared searches travel through the cloud: `push` sends a delivery up, `pullShared` brings new ones down.
 */
export function hybridBackend({ local, cloud, onWarn = () => {} }) {
  const meta = local.meta;
  if (!meta.get('created_at')) meta.set('created_at', new Date().toISOString());
  const imported = new Set(meta.keys('imported:').map((k) => k.slice('imported:'.length)));
  const born = new Set(meta.keys('born:').map((k) => k.slice('born:'.length))); // documents first created on this machine
  const importing = new Map();

  /** Copy a collection out of the cloud once. Documents already here are kept as they are. */
  const ensureImported = (col) => {
    if (imported.has(col)) return null;
    const top = col.split('/');
    const done = () => { imported.add(col); meta.set(`imported:${col}`, '1'); };
    // Nothing to fetch for caches and logs, or for anything under a document that was created on this machine.
    if (NO_IMPORT.has(top[0] === 'users' ? top[2] : top[0]) || [...ancestors(col)].some((d) => born.has(d))) { done(); return null; }
    if (!importing.has(col)) {
      importing.set(col, cloud.list(col)
        .then((rows) => local.addMissing(rows.map(({ id, ...d }) => [`${col}/${id}`, d])))
        .then(done)
        .finally(() => importing.delete(col)));
    }
    return importing.get(col);
  };
  function* ancestors(col) { // the document paths above a collection path: a/b/c/d/e -> a/b/c/d, a/b
    const s = col.split('/');
    for (let n = s.length - 1; n >= 2; n -= 2) yield s.slice(0, n).join('/');
  }
  const ready = async (p) => { const w = ensureImported(parentOf(p)); if (w) await w; };
  /**
   * Remember that a search or a business is new here, so its subcollections (results, tasks, changes) are never
   * looked for in the cloud. Call before the write, once the collection has been imported.
   */
  const HAS_CHILDREN = /^users\/[^/]+\/(searches|businesses)\/[^/]+$/;
  const noteBirth = async (p) => {
    if (!HAS_CHILDREN.test(p) || born.has(p) || await local.has(p)) return;
    born.add(p); meta.set(`born:${p}`, '1');
  };
  /** Could the cloud still hold a copy of this local document (from before this mode, or a mirrored one)? */
  const cloudMayHave = (p) => {
    const s = p.split('/');
    if (NO_IMPORT.has(s[0] === 'users' ? s[2] : s[0])) return false;
    if (businessOf(p)) return true; // a saved lead's record is mirrored even when the business was found here
    const col = s.length % 2 ? p : parentOf(p); // `p` may be a collection or a document
    return !born.has(p) && ![...ancestors(col)].some((d) => born.has(d));
  };

  // -- saved leads: their business records are mirrored to the cloud --
  const leadIds = new Map(); // uid -> Promise of a Set of business ids
  const leadsFailedAt = new Map(); // uid -> when the lead list last could not be read (not retried for a while)
  const leadsOf = async (uid) => {
    if (Date.now() - (leadsFailedAt.get(uid) || 0) < 5 * 60e3) throw new Error('the lead list could not be read a moment ago');
    if (!leadIds.has(uid)) leadIds.set(uid, cloud.list(`users/${uid}/leads`).then((rows) => new Set(rows.map((r) => r.id))));
    try { return await leadIds.get(uid); } catch (err) { leadIds.delete(uid); leadsFailedAt.set(uid, Date.now()); throw err; }
  };
  const mirrorBusiness = async (p) => {
    const doc = await local.get(p);
    if (doc) await cloud.set(p, doc); else await cloud.del(p);
  };
  /** After local writes: send the saved leads' business records up. Never fails the write it follows. */
  let warnedAt = 0;
  const warnMirror = (err) => { if (Date.now() - warnedAt > 60e3) { warnedAt = Date.now(); onWarn(`A saved lead's business record could not be copied to the database: ${err.message}`); } };
  const mirror = async (paths) => {
    for (const p of new Set(paths)) {
      const m = businessOf(p);
      if (!m) continue;
      try { if ((await leadsOf(m[1])).has(m[2])) await mirrorBusiness(p); } catch (err) { warnMirror(err); }
    }
  };
  const noteLead = async (p, exists) => {
    const m = leadOf(p);
    if (!m) return;
    const set = await leadsOf(m[1]).catch(() => null);
    if (!set) return;
    if (!exists) { set.delete(m[2]); return; }
    set.add(m[2]);
    try { await mirrorBusiness(`users/${m[1]}/businesses/${m[2]}`); } catch (err) { warnMirror(err); }
  };

  const localWrite = async (p, fn) => { await ready(p); const out = await fn(); await mirror([p]); return out; };
  const api = {
    name: 'hybrid',
    async get(p) { if (!isLocalPath(p)) return cloud.get(p); await ready(p); return local.get(p); },
    async set(p, data) {
      if (!isLocalPath(p)) { await cloud.set(p, data); return noteLead(p, true); }
      return localWrite(p, async () => { await noteBirth(p); await local.set(p, data); });
    },
    async merge(p, data) {
      if (!isLocalPath(p)) return cloud.merge(p, data);
      return localWrite(p, async () => { await noteBirth(p); await local.merge(p, data); });
    },
    async update(p, fields) { return isLocalPath(p) ? localWrite(p, () => local.update(p, fields)) : cloud.update(p, fields); },
    async create(p, data) {
      if (!isLocalPath(p)) { const ok = await cloud.create(p, data); if (ok) await noteLead(p, true); return ok; }
      return localWrite(p, async () => { await noteBirth(p); return local.create(p, data); });
    },
    async del(p) {
      if (!isLocalPath(p)) { await cloud.del(p); return noteLead(p, false); }
      await ready(p); await local.del(p);
      // An older copy may still sit in the cloud (from before this mode, or as a saved lead's record).
      if (cloudMayHave(p)) await cloud.del(p).catch((err) => onWarn(`An old copy could not be removed from the database: ${err.message}`));
      if (born.delete(p)) meta.del(`born:${p}`);
    },
    async list(col, query) {
      if (!isLocalPath(col)) {
        const rows = await cloud.list(col, query);
        const m = /^users\/([^/]+)\/leads$/.exec(col);
        if (m && !query) leadIds.set(m[1], Promise.resolve(new Set(rows.map((r) => r.id))));
        return rows;
      }
      const w = ensureImported(col); if (w) await w;
      return local.list(col, query);
    },
    async delTree(p) {
      const inCloud = !isLocalPath(p) || cloudMayHave(p);
      await local.delTree(p); // also drops the markers kept for anything below `p`
      for (const k of [...imported]) if (k.startsWith(`${p}/`)) imported.delete(k); // `p` itself stays imported: it must not be fetched again
      for (const k of [...born]) if (k.startsWith(`${p}/`)) born.delete(k);
      if (born.delete(p)) meta.del(`born:${p}`);
      if (!isLocalPath(p)) return cloud.delTree(p);
      if (inCloud) await cloud.delTree(p).catch((err) => onWarn(`An old copy could not be removed from the database: ${err.message}`));
    },
    async commit(ops) {
      const here = ops.filter((o) => isLocalPath(o.path)), there = ops.filter((o) => !isLocalPath(o.path));
      for (const col of new Set(here.map((o) => parentOf(o.path)))) { const w = ensureImported(col); if (w) await w; }
      for (const o of here) if (o.op === 'set') await noteBirth(o.path);
      if (here.length) await local.commit(here);
      if (there.length) await cloud.commit(there);
      for (const o of there) if (o.op !== 'update') await noteLead(o.path, o.op === 'set');
      await mirror(here.map((o) => o.path));
    },
    async ping() { await local.ping(); await cloud.ping(); },

    /** Send local documents up to the cloud as they are now (used when a search is shared). */
    async push(paths) {
      const ops = [];
      for (const p of paths) { const data = await local.get(p); if (data) ops.push({ op: 'set', path: p, data }); }
      if (ops.length) await cloud.commit(ops);
      return ops.length;
    },
    /** Bring down searches that were shared with this account since the last look. Returns how many arrived. */
    async pullShared(uid) {
      const col = `users/${uid}/searches`;
      const w = ensureImported(col); if (w) await w;
      let since = meta.get(`pulled:${uid}`) || meta.get('created_at');
      const rows = (await cloud.list(col, { where: [['shared_at', '>', since]] })).sort((a, b) => cmp(a.shared_at, b.shared_at));
      let n = 0;
      for (const { id, ...doc } of rows) {
        if (!(await local.has(`${col}/${id}`))) {
          const bizCol = `users/${uid}/businesses`;
          const wb = ensureImported(bizCol); if (wb) await wb;
          for (const sub of ['results', 'tasks']) {
            const subCol = `${col}/${id}/${sub}`;
            const items = await cloud.list(subCol);
            await local.addMissing(items.map(({ id: iid, ...d }) => [`${subCol}/${iid}`, d]));
            imported.add(subCol); meta.set(`imported:${subCol}`, '1');
            if (sub !== 'results') continue;
            for (const r of items) {
              if (await local.has(`${bizCol}/${r.id}`)) continue;
              const b = await cloud.get(`${bizCol}/${r.id}`);
              if (b) await local.set(`${bizCol}/${r.id}`, b);
            }
          }
          await local.set(`${col}/${id}`, doc); // last, so it appears only once it is complete
          n++;
        }
        since = doc.shared_at;
        meta.set(`pulled:${uid}`, since);
      }
      return n;
    },
  };
  return api;
}
