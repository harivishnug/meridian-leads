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
 */
export async function recordUsage(userId, provider, kind, units = 1, searchId = null) {
  const t = now();
  const jobs = [
    C.usageMonths(userId).merge(t.slice(0, 7), { by: { [provider]: inc(units) } }),
    C.usageMonths(userId).merge('all', { by: { [provider]: inc(units) } }),
    C.usageDays(userId).merge(t.slice(0, 10), { day: t.slice(0, 10), by: { [provider]: inc(units) } }),
  ];
  if (searchId) jobs.push(C.searchUsage(userId).merge(searchId, { by: { [provider]: inc(units) } }));
  try { await Promise.all(jobs); } catch (err) { if (!IS_TEST) console.error(JSON.stringify({ t, level: 'error', scope: 'usage', message: err.message })); }
}

export async function usageThisMonth(userId, provider) {
  const doc = await C.usageMonths(userId).get(now().slice(0, 7));
  return doc?.by?.[provider] || 0;
}
