import { C, now, newId, inc } from './store.js';
import { IS_TEST } from './config.js';

const LOG_TTL_DAYS = 30;

/**
 * Structured log: goes to stdout (for your log collector) and to Firestore (for the in-app System log).
 * Firestore entries carry `expire_at`; enable a TTL policy on that field of the `logs` collection group
 * (see the README) and Firestore deletes them automatically.
 * Logging must never throw or slow a request down, so the write is fire-and-forget.
 */
export function log(level, scope, message, meta = null, userId = null) {
  const t = now();
  const entry = { t, level, scope, message, ...(meta ? { meta } : {}), ...(userId ? { userId } : {}) };
  if (!IS_TEST) (level === 'error' ? console.error : console.log)(JSON.stringify(entry));
  try {
    const target = userId ? C.logs(userId) : C.systemLogs();
    target.set(newId(), {
      level, scope, message: String(message).slice(0, 1000), meta: meta ? JSON.stringify(meta).slice(0, 4000) : null,
      created_at: t, expire_at: new Date(Date.now() + LOG_TTL_DAYS * 864e5),
    }).catch(() => {});
  } catch { /* logging must never throw */ }
}

/**
 * Usage is kept as counters, not one row per request, so budget checks stay cheap:
 *   usage_months/{YYYY-MM}  { total: {provider: n} }   this month and (under "all") all time
 *   usage_days/{YYYY-MM-DD} { day, by: {provider: n} } for the 30-day chart
 *   search_usage/{searchId} { by: {provider: n} }       per-search totals
 *
 * A search counts one unit per website it analyses. Writing four counters for each of those would cost more
 * database writes than the analysis itself, so units are added up in memory and written every FLUSH_MS.
 * Reads below add what is still waiting, so budgets and the usage shown are never behind.
 */
const FLUSH_MS = 30e3;
const MEMO_MS = IS_TEST ? 0 : 30e3;
const waiting = new Map(); // `${userId}\0${day}` -> { userId, day, by: {provider: n}, searches: Map(searchId -> {provider: n}) }
const monthMemo = new Map(); // userId -> { at, month, by }
const searchMemo = new Map(); // searchId -> { at, by }
let flushTimer = null;
const add = (into, provider, units) => { into[provider] = (into[provider] || 0) + units; };

export async function recordUsage(userId, provider, kind, units = 1, searchId = null) {
  const day = now().slice(0, 10);
  const key = `${userId}\u0000${day}`;
  if (!waiting.has(key)) waiting.set(key, { userId, day, by: {}, searches: new Map() });
  const w = waiting.get(key);
  add(w.by, provider, units);
  if (searchId) { if (!w.searches.has(searchId)) w.searches.set(searchId, {}); add(w.searches.get(searchId), provider, units); }
  if (IS_TEST) return flushUsage(); // tests read the counters straight after
  if (!flushTimer) { flushTimer = setTimeout(() => { flushTimer = null; flushUsage(); }, FLUSH_MS); flushTimer.unref(); }
  return undefined;
}

/** Write the units that are waiting. Called on a timer, before the usage page is built, and when the server stops. */
export async function flushUsage() {
  const batch = [...waiting.values()];
  waiting.clear();
  const incs = (by) => Object.fromEntries(Object.entries(by).map(([p, n]) => [p, inc(n)]));
  for (const w of batch) {
    const jobs = [
      C.usageMonths(w.userId).merge(w.day.slice(0, 7), { by: incs(w.by) }),
      C.usageMonths(w.userId).merge('all', { by: incs(w.by) }),
      C.usageDays(w.userId).merge(w.day, { day: w.day, by: incs(w.by) }),
      ...[...w.searches].map(([searchId, by]) => C.searchUsage(w.userId).merge(searchId, { by: incs(by) })),
    ];
    try { await Promise.all(jobs); } catch (err) { if (!IS_TEST) console.error(JSON.stringify({ t: now(), level: 'error', scope: 'usage', message: err.message })); }
    monthMemo.delete(w.userId);
    for (const searchId of w.searches.keys()) searchMemo.delete(searchId);
  }
}

const waitingFor = (userId, month, provider) => [...waiting.values()]
  .filter((w) => w.userId === userId && w.day.startsWith(month))
  .reduce((n, w) => n + (w.by[provider] || 0), 0);

export async function usageThisMonth(userId, provider) {
  const month = now().slice(0, 7);
  let hit = monthMemo.get(userId);
  if (!hit || hit.month !== month || Date.now() - hit.at >= MEMO_MS) {
    hit = { at: Date.now(), month, by: (await C.usageMonths(userId).get(month))?.by || {} };
    monthMemo.set(userId, hit);
  }
  return (hit.by[provider] || 0) + waitingFor(userId, month, provider);
}

/** Units one search has used so far, per provider. The results page asks every two seconds while a search runs. */
export async function searchUsage(userId, searchId) {
  let hit = searchMemo.get(searchId);
  if (!hit || Date.now() - hit.at >= MEMO_MS) {
    hit = { at: Date.now(), by: (await C.searchUsage(userId).get(searchId))?.by || {} };
    searchMemo.set(searchId, hit);
    if (searchMemo.size > 500) searchMemo.delete(searchMemo.keys().next().value);
  }
  const by = { ...hit.by };
  for (const w of waiting.values()) if (w.userId === userId) for (const [p, n] of Object.entries(w.searches.get(searchId) || {})) add(by, p, n);
  return by;
}
