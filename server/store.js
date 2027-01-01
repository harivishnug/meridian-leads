// Data access for Cloud Firestore.
//
// Firestore has no joins, no LIKE and no ad-hoc multi-filter sorting, so the app keeps its hot collections
// (businesses, leads, searches, search results, settings, provider configs) in a write-through cache:
// a collection is read once, every write goes to Firestore AND the cached copy, and reads are served from memory.
// That keeps Firestore reads proportional to data size rather than to page views, and lets the table
// filters/sorting in businesses.js stay plain JavaScript.
//
// Consequence: the cache is per process, so one server instance is the normal case. Entries older than
// CACHE_TTL_MS (CACHE_TTL_MINUTES, six hours unless set) are re-read as a safety net, and every refresh costs one
// read per document, so a short interval is expensive. Where several processes do serve one account (the copy on
// Vercel runs a few at once, and it shares the database with your own machine), sync.js keeps them in step for
// shared searches and leads; other data written by one process reaches the others when their cache ages out.
//
// Two backends implement the same small interface: 'firestore' (production) and 'memory' (tests, trials).
// A third mode, 'hybrid', routes search data to a local file and the rest to Firestore (see localstore.js).
import crypto from 'node:crypto';
import path from 'node:path';
import { STORE, FIREBASE, DATA_DIR, CACHE_TTL_MINUTES } from './config.js';
import { firebaseApp, explainFirebaseError } from './firebase.js';
import { sqliteBackend, hybridBackend } from './localstore.js';

export const now = () => new Date().toISOString();
export const parse = (text, fallback = null) => {
  if (text == null || text === '') return fallback;
  try { return JSON.parse(text); } catch { return fallback; }
};

// ---------- field-value sentinels ----------
/** Atomic counter increment, usable in `merge` and in dotted-path `update` calls. */
export const inc = (n = 1) => ({ __inc: n });
const isInc = (v) => v !== null && typeof v === 'object' && Object.keys(v).length === 1 && '__inc' in v;
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && !isInc(v);

// ---------- ids ----------
let seq = 0;
/** Time-sortable unique id: newer ids sort after older ones, so `ORDER BY id` style listings keep working. */
export const newId = () => Date.now().toString(36).padStart(9, '0') + (seq = (seq + 1) % 1296).toString(36).padStart(2, '0') + crypto.randomBytes(4).toString('hex');
/** Stable id from arbitrary text (Firestore ids cannot contain "/"). */
export const hashId = (...parts) => crypto.createHash('sha1').update(parts.join('\u0000')).digest('hex').slice(0, 20);

function strip(v) {
  if (Array.isArray(v)) return v.map(strip);
  if (isPlain(v)) { const o = {}; for (const [k, x] of Object.entries(v)) if (x !== undefined) o[k] = strip(x); return o; }
  return v;
}

// ---------- memory backend ----------
export function memoryBackend() {
  const docs = new Map();
  const clone = (d) => structuredClone(d);
  const parentOf = (path) => path.slice(0, path.lastIndexOf('/'));
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const setPath = (obj, dotted, value) => {
    const keys = dotted.split('.');
    let o = obj;
    for (const k of keys.slice(0, -1)) o = (o[k] = isPlain(o[k]) ? o[k] : {});
    const last = keys.at(-1);
    o[last] = isInc(value) ? (Number(o[last]) || 0) + value.__inc : value;
  };
  const deepMerge = (target, src) => {
    for (const [k, v] of Object.entries(src)) {
      if (isPlain(v)) target[k] = deepMerge(isPlain(target[k]) ? target[k] : {}, v);
      else target[k] = isInc(v) ? (Number(target[k]) || 0) + v.__inc : v;
    }
    return target;
  };
  const OPS = {
    '==': (a, b) => a === b, '!=': (a, b) => a !== b, '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b,
    in: (a, b) => b.includes(a), 'array-contains': (a, b) => Array.isArray(a) && a.includes(b),
  };
  const api = {
    name: 'memory',
    async get(path) { const d = docs.get(path); return d ? clone(d) : null; },
    async set(path, data) { docs.set(path, clone(strip(data))); },
    async merge(path, data) { docs.set(path, deepMerge(docs.get(path) || {}, clone(strip(data)))); },
    async update(path, fields) {
      const d = docs.get(path);
      if (!d) return false;
      for (const [k, v] of Object.entries(strip(fields))) setPath(d, k, v);
      return true;
    },
    async create(path, data) { if (docs.has(path)) return false; docs.set(path, clone(strip(data))); return true; },
    async del(path) { docs.delete(path); },
    async list(col, { where = [], orderBy = [], limit = 0 } = {}) {
      let rows = [];
      for (const [p, d] of docs) if (parentOf(p) === col) rows.push({ id: p.slice(col.length + 1), ...clone(d) });
      for (const [f, op, v] of where) rows = rows.filter((r) => r[f] !== undefined && OPS[op](r[f], v));
      for (const [f] of orderBy) rows = rows.filter((r) => r[f] !== undefined);
      rows.sort((a, b) => { for (const [f, dir] of orderBy) { const c = cmp(a[f], b[f]); if (c) return dir === 'desc' ? -c : c; } return cmp(a.id, b.id); });
      return limit ? rows.slice(0, limit) : rows;
    },
    async delTree(path) { for (const p of [...docs.keys()]) if (p === path || p.startsWith(`${path}/`)) docs.delete(p); },
    async commit(ops) {
      for (const o of ops) {
        if (o.op === 'set') await api.set(o.path, o.data); else if (o.op === 'update') await api.update(o.path, o.data); else await api.del(o.path);
      }
    },
    async ping() {},
  };
  return api;
}

// ---------- firestore backend ----------
async function firestoreBackend() {
  const app = await firebaseApp();
  const { getFirestore, FieldValue } = await import('firebase-admin/firestore');
  const db = getFirestore(app);
  db.settings({ ignoreUndefinedProperties: true });
  const convert = (v) => {
    if (isInc(v)) return FieldValue.increment(v.__inc);
    if (Array.isArray(v) || v === null || typeof v !== 'object' || v instanceof Date) return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, convert(x)]));
  };
  const ref = (path) => db.doc(path);
  return {
    name: 'firestore',
    async get(path) { const s = await ref(path).get(); return s.exists ? s.data() : null; },
    async set(path, data) { await ref(path).set(strip(data)); },
    async merge(path, data) { await ref(path).set(convert(strip(data)), { merge: true }); },
    async update(path, fields) {
      try { await ref(path).update(convert(strip(fields))); return true; } catch (err) { if (err.code === 5) return false; throw err; }
    },
    async create(path, data) {
      try { await ref(path).create(strip(data)); return true; } catch (err) { if (err.code === 6) return false; throw err; }
    },
    async del(path) { await ref(path).delete(); },
    async list(col, { where = [], orderBy = [], limit = 0 } = {}) {
      let q = db.collection(col);
      for (const [f, op, v] of where) q = q.where(f, op, v);
      for (const [f, dir] of orderBy) q = q.orderBy(f, dir);
      if (limit) q = q.limit(limit);
      return (await q.get()).docs.map((d) => ({ id: d.id, ...d.data() }));
    },
    // `path` is a document (and everything under it) or, with an odd number of segments, a whole collection.
    async delTree(path) { await db.recursiveDelete(path.split('/').length % 2 ? db.collection(path) : ref(path)); },
    async commit(ops) {
      for (let i = 0; i < ops.length; i += 400) {
        const batch = db.batch();
        for (const o of ops.slice(i, i + 400)) {
          if (o.op === 'set') batch.set(ref(o.path), strip(o.data));
          else if (o.op === 'update') batch.update(ref(o.path), convert(strip(o.data)));
          else batch.delete(ref(o.path));
        }
        await batch.commit();
      }
    },
    async ping() { await db.collection('_meta').doc('ping').get(); },
  };
}

if (STORE === 'memory' && process.env.NODE_ENV !== 'test') console.warn('[store] STORE=memory: all data lives in RAM and is lost when the server stops. Use it for trials only.');
const cloudBackend = () => firestoreBackend().catch((err) => { throw new Error(explainFirebaseError(err)); });
// `npm run test:hybrid` runs the whole suite through the hybrid router, with RAM standing in for both stores.
const testHybrid = STORE === 'memory' && process.env.NODE_ENV === 'test' && process.env.MERIDIAN_TEST_STORE === 'hybrid';
const backend = testHybrid ? hybridBackend({ local: await sqliteBackend(':memory:'), cloud: memoryBackend() })
  : STORE === 'memory' ? memoryBackend()
  : STORE === 'hybrid' ? hybridBackend({
    local: await sqliteBackend(path.join(DATA_DIR, 'local-store.db')), cloud: await cloudBackend(),
    onWarn: (message) => console.warn(JSON.stringify({ t: now(), level: 'warn', scope: 'store', message })),
  })
  : await cloudBackend();
export const backendName = backend.name;
export const projectId = FIREBASE.projectId;

/** Resolves when the database answers; rejects with a readable message otherwise. */
export const ready = () => backend.ping().catch((err) => { throw new Error(explainFirebaseError(err)); });

// Sharing across machines, in hybrid mode: a delivery is sent up to the cloud and fetched by the recipient's server.
// In the other modes every document is already in one place, so both do nothing.
/** Copy these local documents to the cloud as they are now. */
export const pushToCloud = async (paths) => (backend.push ? backend.push(paths) : 0);
/** Fetch searches shared with this account since the last look. Resolves to how many arrived. */
export const pullShared = async (userId) => (backend.pullShared ? backend.pullShared(userId) : 0);

// ---------- collections ----------
const CACHE_TTL_MS = CACHE_TTL_MINUTES * 60e3;
const MAX_CACHES = 300;
const freeze = (o) => Object.freeze(o);
const cols = new Map();

class Col {
  constructor(path, cached) {
    this.path = path; this.cached = cached;
    this.map = null; this.loadedAt = 0; this.loading = null; this.pending = []; this.inflight = 0; this.touched = Date.now();
    this.writing = new Map(); this.watching = new Set(); // ids being written now, and the lists kept for absorb()
  }

  // -- cache plumbing --
  async ensure() {
    this.touched = Date.now();
    const fresh = this.map && (Date.now() - this.loadedAt < CACHE_TTL_MS || this.inflight > 0);
    if (fresh) return this.map;
    if (!this.loading) {
      this.loading = backend.list(this.path).then((rows) => {
        const map = new Map(rows.map(({ id, ...d }) => [id, freeze({ id, ...d })]));
        for (const fn of this.pending) fn(map); // writes that raced with the read
        this.pending = []; this.map = map; this.loadedAt = Date.now();
      }).finally(() => { this.loading = null; });
    }
    await this.loading;
    return this.map;
  }
  /** Apply a change to the cached copy now (and to the snapshot being loaded, if any). */
  op(fn) {
    if (this.map) fn(this.map);
    if (this.loading) this.pending.push(fn);
  }
  begin(id) {
    this.inflight++; this.writing.set(id, (this.writing.get(id) || 0) + 1);
    for (const ids of this.watching) ids.add(id);
  }
  end(id) {
    this.inflight--;
    const n = this.writing.get(id) - 1;
    if (n > 0) this.writing.set(id, n); else this.writing.delete(id);
  }
  async write(id, fn) { this.begin(id); try { return await fn(); } finally { this.end(id); } }
  clear() { this.map = null; this.pending = []; }
  /** Re-read from the database on the next read (once writes in flight have landed), as when the cache ages out. */
  expire() { this.loadedAt = 0; }
  /** True while a copy of the collection is held in memory. */
  get loaded() { return Boolean(this.map); }

  // -- documents another server process wrote (see sync.js) --
  /**
   * One document read straight from the database and added to the cached copy. For the moment the cache says
   * "no such document" and being wrong would fail the request: another process may have written it.
   */
  async fetch(id) {
    const d = await backend.get(`${this.path}/${id}`);
    if (!d) return null;
    this.op((m) => { if (!m.has(id)) m.set(id, freeze({ id, ...d })); });
    return (this.cached && this.map?.get(id)) || { id, ...d };
  }
  /** Start a list of the documents this process writes from now on. Hand it to absorb(), or to unwatch(). */
  watch() { const ids = new Set(this.writing.keys()); this.watching.add(ids); return ids; }
  unwatch(ids) { this.watching.delete(ids); }
  /**
   * Put documents just read from the database into the cached copy and drop the ids in `gone`. Documents this
   * process wrote since watch() are left alone: its own copy of those is the newer one.
   */
  absorb(rows, gone, ids) {
    this.unwatch(ids);
    this.op((m) => {
      for (const { id, ...d } of rows) if (!ids.has(id)) m.set(id, freeze({ id, ...d }));
      for (const id of gone) if (!ids.has(id)) m.delete(id);
    });
  }

  // -- reads --
  /** Every document, as `{ id, ...fields }`. Cached collections are served from memory. */
  async all() {
    if (!this.cached) return backend.list(this.path);
    return [...(await this.ensure()).values()];
  }
  async get(id) {
    if (this.cached) return (await this.ensure()).get(id) ?? null;
    const d = await backend.get(`${this.path}/${id}`);
    return d ? { id, ...d } : null;
  }
  /** One document without loading the whole collection (uses the cache only if it is already loaded). */
  async peek(id) {
    if (this.map) return this.map.get(id) ?? null;
    const d = await backend.get(`${this.path}/${id}`);
    return d ? { id, ...d } : null;
  }
  /** The live id -> document Map of a cached collection. Read-only: change data through set/update/del. */
  async byId() { return this.ensure(); }
  /** A filtered/ordered read straight from the database (never cached). */
  query(q) { return backend.list(this.path, q); }

  // -- writes (cache first, so readers see the change immediately) --
  async set(id, data) {
    const { id: _ignored, ...fields } = data;
    this.op((m) => m.set(id, freeze({ id, ...strip(fields) })));
    await this.write(id, () => backend.set(`${this.path}/${id}`, fields));
  }
  /** Change some fields of an existing document. A missing document is left missing. */
  async update(id, fields) {
    this.op((m) => { const cur = m.get(id); if (cur) m.set(id, freeze({ ...cur, ...strip(fields) })); });
    return this.write(id, () => backend.update(`${this.path}/${id}`, fields));
  }
  /** Create only if absent. Resolves true when created. */
  async create(id, data) {
    const { id: _ignored, ...fields } = data;
    const ok = await this.write(id, () => backend.create(`${this.path}/${id}`, fields));
    if (ok) this.op((m) => m.set(id, freeze({ id, ...strip(fields) })));
    return ok;
  }
  /** Upsert with deep merge; supports `inc()` counters. Uncached collections only. */
  async merge(id, data) { await this.write(id, () => backend.merge(`${this.path}/${id}`, data)); }
  async del(id) {
    this.op((m) => m.delete(id));
    await this.write(id, () => backend.del(`${this.path}/${id}`));
  }
  /** Delete the whole collection (and anything below it). */
  async delAll() { this.clear(); await backend.delTree(this.path); }
}

/** A collection handle. Handles are shared per path so the cache stays coherent. */
export function col(path, { cache = false } = {}) {
  let c = cols.get(path);
  if (!c) {
    c = new Col(path, cache);
    cols.set(path, c);
    if (cols.size > MAX_CACHES) {
      const idle = [...cols.values()].filter((x) => !x.loading && !x.inflight && Date.now() - x.touched > 5 * 60e3).sort((a, b) => a.touched - b.touched);
      for (const x of idle.slice(0, cols.size - MAX_CACHES)) cols.delete(x.path);
    }
  }
  return c;
}

/** Delete a document and everything beneath it; forget cached copies under that path. */
export async function deleteTree(path) {
  for (const [p, c] of cols) if (p === path || p.startsWith(`${path}/`)) { c.clear(); cols.delete(p); }
  await backend.delTree(path);
}

/** Group many writes into chunked batches. Cache updates apply immediately on `commit()`. */
export function batch() {
  const ops = [];
  const add = (c, o, cache) => { ops.push({ ...o, path: `${c.path}/${o.id}`, cache, c }); return api; };
  const api = {
    set: (c, id, data) => { const { id: _i, ...fields } = data; return add(c, { op: 'set', id, data: fields }, (m) => m.set(id, freeze({ id, ...strip(fields) }))); },
    update: (c, id, fields) => add(c, { op: 'update', id, data: fields }, (m) => { const cur = m.get(id); if (cur) m.set(id, freeze({ ...cur, ...strip(fields) })); }),
    del: (c, id) => add(c, { op: 'del', id }, (m) => m.delete(id)),
    get size() { return ops.length; },
    async commit() {
      if (!ops.length) return;
      for (const o of ops) { o.c.op(o.cache); o.c.begin(o.id); }
      try { await backend.commit(ops.map(({ op, path, data }) => ({ op, path, data }))); } finally { for (const o of ops) o.c.end(o.id); }
      ops.length = 0;
    },
  };
  return api;
}

// ---------- the app's collections ----------
// Everything a user owns lives under users/{uid}/..., which makes "a second account sees none of it" structural.
const U = (uid) => `users/${uid}`;
export const C = {
  users: () => col('users'),
  settings: (uid) => col(`${U(uid)}/settings`, { cache: true }),
  providers: (uid) => col(`${U(uid)}/providers`, { cache: true }),
  businesses: (uid) => col(`${U(uid)}/businesses`, { cache: true }),
  changes: (uid, bid) => col(`${U(uid)}/businesses/${bid}/changes`),
  leads: (uid) => col(`${U(uid)}/leads`, { cache: true }),       // doc id = business id (one lead per business)
  activity: (uid, bid) => col(`${U(uid)}/leads/${bid}/activity`),
  leadRemovals: (uid) => col(`${U(uid)}/lead_removals`),          // doc id = business id: when a lead was last removed (see sync.js)
  searches: (uid) => col(`${U(uid)}/searches`, { cache: true }),
  tasks: (uid, sid) => col(`${U(uid)}/searches/${sid}/tasks`, { cache: true }),
  results: (uid, sid) => col(`${U(uid)}/searches/${sid}/results`, { cache: true }), // doc id = business id
  presets: (uid) => col(`${U(uid)}/presets`),
  views: (uid) => col(`${U(uid)}/views`),
  exports: (uid) => col(`${U(uid)}/exports`),
  usageMonths: (uid) => col(`${U(uid)}/usage_months`),
  usageDays: (uid) => col(`${U(uid)}/usage_days`),
  searchUsage: (uid) => col(`${U(uid)}/search_usage`),
  logs: (uid) => col(`${U(uid)}/logs`),
  systemLogs: () => col('system_logs'),
  events: (uid) => col(`${U(uid)}/events`),                     // changes worth acting on (see watch.js)
  schedules: () => col('schedules'),                           // doc id = `${uid}_${searchId}`: searches that re-run on their own
  activeSearches: () => col('active_searches'),
  siteCache: () => col('site_cache'),
  geocodeCache: () => col('geocode_cache'),
};
export const userPath = U;
export const businessId = (provider, providerId) => `b${hashId(provider, providerId)}`;
