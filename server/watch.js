// Tracking: changes worth acting on are recorded as events while searches run, and a schedule can
// re-run a search on its own so those changes are noticed without anyone asking.
import { C, now, newId, parse } from './store.js';
import { EVENT_TYPES, SCHEDULE_DAYS, leadStatus } from '../shared/constants.js';

const DAY = 864e5;
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const LIVE_SITE = ['good', 'needs_work', 'outdated'];

// ---------- events ----------
/** Record one event for a business. `detail` is a short sentence fragment shown after the event's label. */
export async function recordEvent(userId, type, business, detail, searchId = null) {
  if (!EVENT_TYPES[type] || !business?.id) return;
  await C.events(userId).set(newId(), {
    type, business_id: business.id, name: business.name || null, detail: detail || null, search_id: searchId,
    at: now(), expire_at: new Date(Date.now() + 180 * DAY),
  });
}

/** Events for what a listing refresh changed. `changes` is upsertListing's list of [field, old, new]. */
export async function recordListingChanges(userId, business, changes, searchId = null) {
  for (const [field, was, is] of changes || []) {
    if (field === 'review_count') {
      const a = Number(was), b = Number(is), gain = b - a;
      if (gain >= 3 && gain >= a * 0.1) await recordEvent(userId, 'reviews_up', business, `${gain} new reviews (${a} → ${b})`, searchId);
    } else if (field === 'website') {
      await recordEvent(userId, 'website_changed', business, `${was} → ${is}`, searchId);
    } else if (field === 'business_status' && /^CLOSED/.test(is) && !/^CLOSED/.test(was)) {
      await recordEvent(userId, 'closed', business, is === 'CLOSED_PERMANENTLY' ? 'Listed as permanently closed' : 'Listed as temporarily closed', searchId);
    }
  }
}

/** A website that loaded when last checked and does not now, or the other way round. */
export async function recordSiteChange(userId, business, before, analysis, searchId = null) {
  if (LIVE_SITE.includes(before) && analysis.condition === 'unreachable') await recordEvent(userId, 'site_down', business, analysis.error || 'The website no longer loads', searchId);
  else if (before === 'unreachable' && LIVE_SITE.includes(analysis.condition)) await recordEvent(userId, 'site_back', business, 'The website loads again', searchId);
}

/** Newest events first, each with the business and lead it concerns. Events for deleted businesses are skipped. */
export async function listEvents(userId, { searchId = null, limit = 30 } = {}) {
  const rows = searchId
    ? (await C.events(userId).query({ where: [['search_id', '==', String(searchId)]] })).sort((a, b) => (a.at < b.at ? 1 : -1))
    : await C.events(userId).query({ orderBy: [['at', 'desc']], limit: Math.min(200, limit * 2) });
  const [businesses, leads] = await Promise.all([C.businesses(userId).byId(), C.leads(userId).byId()]);
  const out = [];
  for (const e of rows) {
    const b = businesses.get(e.business_id);
    if (!b) continue;
    const lead = leads.get(e.business_id);
    out.push({
      id: e.id, type: e.type, label: EVENT_TYPES[e.type] || e.type, detail: e.detail, at: e.at, searchId: e.search_id,
      businessId: b.id, name: b.name, city: b.city, foundNear: b.found_near, score: b.score, scoreClass: b.score_class,
      leadStatus: lead ? leadStatus(lead.status) : null,
    });
    if (out.length >= limit) break;
  }
  return out;
}

// ---------- schedules ----------
// A schedule belongs to the search it was first set on (the "origin"); each run is a new search that points back to it.
// One document per schedule in a top-level collection lets the timer find what is due without reading any user's data.
const scheduleId = (userId, searchId) => `${userId}_${searchId}`;
const nextRun = (every, from = Date.now()) => new Date(from + SCHEDULE_DAYS[every] * DAY).toISOString();

/** The search a schedule hangs on: the original search of a re-run, or the search itself. */
export async function originOf(userId, search) {
  const origin = search.rerun_of ? await C.searches(userId).get(search.rerun_of) : null;
  return origin || search;
}
export const shapeSchedule = (origin) => {
  const s = parse(origin?.schedule, null);
  return s?.every ? { every: s.every, nextAt: s.next_at, lastRunAt: s.last_run_at || null, lastRunId: s.last_run_id || null, lastError: s.last_error || null, searchId: origin.id, searchName: origin.name } : null;
};

/** Set, change or clear (every = null) how often a search re-runs on its own. */
export async function setSchedule(userId, searchId, every) {
  const search = await C.searches(userId).get(String(searchId));
  if (!search) throw bad('Search not found.', 404);
  const origin = await originOf(userId, search);
  if (!every || every === 'off') {
    await C.schedules().del(scheduleId(userId, origin.id));
    await C.searches(userId).update(origin.id, { schedule: null });
    return null;
  }
  if (!SCHEDULE_DAYS[every]) throw bad('Choose daily, weekly or monthly.');
  const prev = parse(origin.schedule, {}) || {};
  const sch = { every, next_at: nextRun(every), last_run_at: prev.last_run_at || null, last_run_id: prev.last_run_id || null, last_error: null };
  await C.schedules().set(scheduleId(userId, origin.id), { user_id: userId, search_id: origin.id, ...sch });
  await C.searches(userId).update(origin.id, { schedule: JSON.stringify(sch) });
  return shapeSchedule({ ...origin, schedule: JSON.stringify(sch) });
}
export async function dropSchedule(userId, searchId) {
  await C.schedules().del(scheduleId(userId, searchId)).catch(() => {});
}

/**
 * Run every schedule that is due. `run(userId, searchId)` starts the re-run and resolves to the new search's id;
 * `busy(searchId)` says whether a search is still running. Returns how many re-runs were started.
 */
export async function runDueSchedules({ run, busy, at = Date.now() }) {
  let started = 0;
  for (const sch of await C.schedules().all()) {
    if (!SCHEDULE_DAYS[sch.every] || Date.parse(sch.next_at) > at) continue;
    if (sch.last_run_id && busy(sch.last_run_id)) continue; // the previous run has not finished yet
    const origin = await C.searches(sch.user_id).get(sch.search_id);
    if (!origin) { await C.schedules().del(sch.id); continue; }
    // Move the date on first, so a run that fails is retried next period rather than every few minutes.
    const next = { every: sch.every, next_at: nextRun(sch.every, at), last_run_at: sch.last_run_at || null, last_run_id: sch.last_run_id || null, last_error: null };
    try {
      next.last_run_id = await run(sch.user_id, sch.search_id);
      next.last_run_at = new Date(at).toISOString();
      started++;
    } catch (err) { next.last_error = err.message; }
    await C.schedules().update(sch.id, next);
    await C.searches(sch.user_id).update(sch.search_id, { schedule: JSON.stringify(next) });
  }
  return started;
}
