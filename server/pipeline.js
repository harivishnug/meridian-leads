// Search execution: plan → fetch listings → early filters → enrich qualifying records → score → qualify.
// Listing retrieval and website analysis run concurrently; analysis never blocks the listing stage.
import { C, now, parse, newId, batch, deleteTree, hashId } from './store.js';
import { log, recordUsage, usageThisMonth } from './log.js';
import { normalizeConfig, describeConfig, FREE_ALLOWANCE, billableRequests } from '../shared/constants.js';
import { taxonomyLabel } from '../shared/taxonomy.js';
import { resolveAreas } from './geo.js';
import { sleep } from './http.js';
import { IS_TEST } from './config.js';
import { resolveSearchProvider, providerConfig, pagespeed, getProvider } from './providers/index.js';
import { stage1, stage2, requiresAnalysis, ignoredFilters } from './filters.js';
import { upsertListing, applyAnalysis, rescore, rescoreMany, computeRescore, nameKeyCounts, hydrate, getSettings, hasReviewGrowth, searchStats } from './businesses.js';
import { analyzeWebsite } from './analyzer.js';
import { normalizeUrl } from './normalize.js';

const jobs = new Map(); // searchId -> { controller, progress }
const FATAL = new Set(['invalid_key', 'api_disabled', 'billing', 'key_restricted', 'quota', 'missing_key', 'budget']);
const RESUMABLE = new Set(['cancelled', 'interrupted', 'partial', 'failed']);
const bad = (message, status = 400) => Object.assign(new Error(message), { status });

function validate(config) {
  if (!config.geo.country) throw bad('Choose a country.');
  if (!config.geo.areas.length && !config.geo.wholeCountry) throw bad('Add at least one region, city, postal code or custom area, or choose to search the whole country.');
  if (!config.industries.length && !config.keywords.custom.length) throw bad('Choose at least one industry or add a search phrase.');
}

export const monthUsage = usageThisMonth;
/** Searches running in this process (used by the health check). */
export const runningSearches = () => jobs.size;

async function budgetLeft(userId, providerId) {
  const budget = Number((await getSettings(userId)).budgets[providerId]) || 0;
  return budget > 0 ? budget - await monthUsage(userId, providerId) : Infinity;
}

async function buildPlan(userId, rawConfig) {
  const config = normalizeConfig(rawConfig);
  validate(config);
  const { provider, cfg } = await resolveSearchProvider(userId, config.provider);
  const { areas, warnings } = await resolveAreas(config, { needsBoundary: Boolean(provider.needsBoundary) });
  if (!areas.length) throw bad(warnings[0] || 'None of the selected areas could be located.');
  const tasks = provider.plan(config, areas);
  if (!tasks.length) throw bad('The selected industries have no mapping for this data source. Add a search phrase or pick another industry.');
  if (tasks.length > 400) throw bad(`This search would run ${tasks.length} queries. Reduce the number of areas or industries (limit 400).`);
  return { config, provider, cfg, areas, tasks, warnings: [...warnings, ...ignoredFilters(config, provider.capabilities)] };
}

/** What a search will do, without running it. */
export async function previewSearch(userId, rawConfig) {
  const { config, provider, areas, tasks, warnings } = await buildPlan(userId, rawConfig);
  const settings = await getSettings(userId);
  const left = await budgetLeft(userId, provider.id);
  const used = await monthUsage(userId, provider.id);
  const free = FREE_ALLOWANCE[provider.id] || 0;
  const maxRequests = provider.id === 'google_places' ? tasks.length * 3 : tasks.length;
  if (maxRequests > left) warnings.push(`This search may need up to ${maxRequests} requests but only ${Math.max(0, left)} remain in this month’s budget for ${provider.name}. It will stop when the budget is reached.`);
  if (provider.id === 'osm' && areas.some((a) => a.kind === 'state' || a.kind === 'country')) {
    warnings.push('Whole regions and countries are very heavy requests for OpenStreetMap’s free public servers, which are shared and often busy or time out. Choosing cities gives much more reliable results.');
  }
  const analysis = requiresAnalysis(config) ? 'required' : config.options.analyzeWebsites ? 'on' : 'off';
  return {
    provider: { id: provider.id, name: provider.name, capabilities: provider.capabilities },
    areas: areas.map((a) => ({ label: a.label, kind: a.kind, radiusKm: a.radiusKm })),
    queryCount: tasks.length, queries: tasks.slice(0, 40).map((t) => t.label),
    maxRequests, maxRecords: provider.id === 'google_places' ? tasks.length * provider.capabilities.perQueryCap : null,
    resultCap: config.options.maxResults,
    estimatedCost: Math.round(billableRequests(used, maxRequests, free) * (Number(settings.costs[provider.id]) || 0) / 10) / 100,
    freeAllowance: free || null, usedThisMonth: free ? used : null,
    canEstimate: Boolean(provider.capabilities.estimate),
    analysis, pagespeed: (await providerConfig(userId, 'pagespeed')).enabled,
    warnings,
  };
}

/** Real record counts from providers that support counting (OpenStreetMap). */
export async function estimateSearch(userId, rawConfig) {
  const { provider, cfg, tasks } = await buildPlan(userId, rawConfig);
  if (!provider.estimate) return { supported: false };
  const sample = tasks.slice(0, 12);
  let total = 0; const byQuery = [];
  const ctx = { secret: cfg.secret, options: cfg.options, signal: AbortSignal.timeout(150000), usage: (kind, n) => recordUsage(userId, provider.id, kind, n), log: () => {} };
  try {
    for (const t of sample) { const n = await provider.estimate(t.payload, ctx); total += n; byQuery.push({ label: t.label, count: n }); }
  } catch (err) {
    if (err.code === 'cancelled') throw bad(`${provider.name} is taking too long to answer. Try the estimate again in a moment, or run the search (it retries for longer).`, 503);
    throw err;
  }
  return { supported: true, total, byQuery, partial: tasks.length > sample.length, queryCount: tasks.length, note: 'Listings before your filters are applied. Businesses matched by more than one query are counted once in the real search.' };
}

function defaultName(config, areas) {
  const what = [...config.industries.map((i) => taxonomyLabel(i.id)), ...config.keywords.custom].slice(0, 2).join(', ') + (config.industries.length + config.keywords.custom.length > 2 ? ' and more' : '');
  const where = areas.slice(0, 2).map((a) => a.label.split(',')[0]).join(', ') + (areas.length > 2 ? ` +${areas.length - 2}` : '');
  return `${what} in ${where}`;
}

export async function startSearch(userId, rawConfig) {
  const { config, provider, areas, tasks, warnings } = await buildPlan(userId, rawConfig);
  if (await budgetLeft(userId, provider.id) <= 0) throw bad(`This month’s request budget for ${provider.name} is used up. Raise it under Usage, or wait for next month.`);
  const name = (config.name || '').trim() || defaultName(config, areas);
  const id = newId();
  await C.searches(userId).set(id, {
    name, provider: provider.id, config: JSON.stringify({ ...config, name }), plan: JSON.stringify({ areas: areas.map((a) => a.label), warnings }),
    status: 'queued', progress: '{}', error: null, created_at: now(), started_at: null, finished_at: null,
  });
  const out = batch();
  const tasksCol = C.tasks(userId, id);
  tasks.forEach((t, i) => out.set(tasksCol, String(i).padStart(4, '0'), { seq: i, label: t.label, payload: JSON.stringify(t.payload), status: 'pending', attempts: 0, cursor: null, fetched: 0, error: null, updated_at: null }));
  await out.commit();
  log('info', 'search', `Search ${id} queued: ${name}`, { provider: provider.id, queries: tasks.length }, userId);
  runSearch(userId, id).catch((err) => log('error', 'search', `Search ${id} crashed: ${err.stack || err.message}`, null, userId));
  return id;
}

function makeQueue(concurrency, worker) {
  const items = []; let active = 0; const waiters = [];
  const pump = () => {
    while (active < concurrency && items.length) {
      const it = items.shift(); active++;
      Promise.resolve().then(() => worker(it)).catch(() => {}).finally(() => { active--; pump(); if (!active && !items.length) waiters.splice(0).forEach((r) => r()); });
    }
  };
  return {
    push(it) { items.push(it); pump(); },
    clear() { items.length = 0; if (!active) waiters.splice(0).forEach((r) => r()); },
    drain: () => (!active && !items.length ? Promise.resolve() : new Promise((r) => waiters.push(r))),
    get size() { return items.length + active; },
  };
}

async function runSearch(userId, searchId) {
  const searches = C.searches(userId);
  const search = await searches.get(searchId);
  if (!search || jobs.has(searchId)) return;
  const config = normalizeConfig(parse(search.config, {}));
  const settings = await getSettings(userId);
  const controller = new AbortController();
  const signal = controller.signal;
  const resultsCol = C.results(userId, searchId);
  const bizCol = C.businesses(userId);
  const tasksCol = C.tasks(userId, searchId);
  const existing = await resultsCol.all();
  const progress = { stage: 'listing', tasksTotal: 0, tasksDone: 0, tasksFailed: 0, discovered: existing.length, passed: existing.reduce((n, r) => n + (r.stage1_pass ? 1 : 0), 0), analysisQueued: 0, analysisDone: 0, current: null, retries: 0 };
  jobs.set(searchId, { controller, progress });
  // Remembered outside the search document so a restart can find searches that were mid-flight (see markInterrupted).
  await C.activeSearches().set(`${userId}_${searchId}`, { user_id: userId, search_id: searchId, started_at: now() }).catch(() => {});

  // Progress is saved at most every 5 seconds (live progress is served from memory); writes are chained to stay in order.
  let lastSave = 0, saving = Promise.resolve();
  const save = (force) => {
    if (force || Date.now() - lastSave > 5000) {
      lastSave = Date.now();
      const body = JSON.stringify(progress);
      saving = saving.then(() => searches.update(searchId, { progress: body })).catch(() => {});
    }
    return saving;
  };
  const slog = (level, message, meta) => log(level, 'search', `[${searchId}] ${message}`, meta, userId);
  let fatal = null;

  try {
    const { provider, cfg } = await resolveSearchProvider(userId, search.provider);
    const caps = provider.capabilities;
    const doAnalysis = config.options.analyzeWebsites || requiresAnalysis(config);
    const psiCfg = await providerConfig(userId, 'pagespeed');
    const cacheMs = Math.max(0, Number(settings.analysis.cacheDays) || 0) * 864e5;
    await searches.update(searchId, { status: 'running', started_at: search.started_at || now(), finished_at: null, error: null });

    const finalize = async (businessId) => {
      const b = await rescore(userId, businessId, settings.weights);
      if (!b) return;
      const r = stage2(b, config);
      await resultsCol.update(businessId, { qualified: r.pass ? 1 : 0, reject_reason: r.reason ?? null });
    };

    const analyse = async (businessId) => {
      if (signal.aborted) return;
      const row = await bizCol.get(businessId);
      if (!row) return;
      try {
        const key = normalizeUrl(row.website)?.key;
        const cached = key && cacheMs ? await C.siteCache().get(hashId(key)) : null;
        let analysis = cached && Date.now() - Date.parse(cached.analyzed_at) < cacheMs ? parse(cached.analysis) : null;
        if (!analysis) {
          await bizCol.update(businessId, { analysis_status: 'running' });
          analysis = await analyzeWebsite(row.website, {
            checkBrokenLinks: settings.analysis.checkBrokenLinks, respectRobots: settings.analysis.respectRobots, signal,
            psi: psiCfg.enabled && (await budgetLeft(userId, 'pagespeed')) > 0 ? (url) => { recordUsage(userId, 'pagespeed', 'analysis', 1, searchId); return pagespeed.run(url, psiCfg.secret, signal); } : null,
          });
          recordUsage(userId, 'site_audit', 'analysis', 1, searchId);
          if (key) await C.siteCache().set(hashId(key), { url_key: key, analysis: JSON.stringify(analysis), analyzed_at: analysis.fetchedAt });
        }
        await applyAnalysis(userId, businessId, analysis);
      } catch (err) {
        if (err.code === 'cancelled' || signal.aborted) {
          if ((await bizCol.get(businessId))?.analysis_status === 'running') await bizCol.update(businessId, { analysis_status: 'none' });
          return;
        }
        slog('error', `Website analysis failed for business ${businessId}: ${err.message}`);
        await bizCol.update(businessId, { analysis_status: 'error', site_condition: 'blocked' });
      }
      await finalize(businessId);
      progress.analysisDone++; save();
    };
    const queue = makeQueue(Math.min(8, Math.max(1, Number(settings.analysis.concurrency) || 4)), analyse);

    const route = async (businessId, row) => {
      if (!row.has_website) return finalize(businessId);
      if (!doAnalysis) {
        if ((await bizCol.get(businessId))?.site_condition === 'pending') await bizCol.update(businessId, { site_condition: 'not_analyzed' });
        return finalize(businessId);
      }
      const fresh = row.analysis_status === 'done' && row.analyzed_at && cacheMs && Date.now() - Date.parse(row.analyzed_at) < cacheMs;
      if (fresh) return finalize(businessId);
      progress.analysisQueued++; queue.push(businessId);
    };

    // Resume: records that passed the first stage but were never finalised.
    for (const r of existing) if (r.stage1_pass === 1 && r.qualified == null) { const row = await bizCol.get(r.id); if (row) await route(r.id, row); }

    const tasks = (await tasksCol.all()).sort((a, b) => a.seq - b.seq);
    progress.tasksTotal = tasks.length;
    progress.tasksDone = tasks.filter((t) => t.status === 'done' || t.status === 'skipped').length;
    const setTask = async (id, status, attemptsDelta, cursor, fetched, error) => {
      const cur = await tasksCol.get(id);
      await tasksCol.update(id, { status, attempts: (cur?.attempts || 0) + attemptsDelta, cursor, fetched, error, updated_at: now() });
    };
    const cap = Math.max(1, Number(config.options.maxResults) || 300);

    const retryLater = [];
    let tasksLeft = tasks.filter((t) => t.status !== 'done' && t.status !== 'skipped').length;
    // Runs one query. Returns 'stop' when the whole search must stop (cancelled or a fatal error).
    const runTask = async (task, lastPass) => {
      try { return await runTaskInner(task, lastPass); } finally { tasksLeft = Math.max(0, tasksLeft - 1); }
    };
    const runTaskInner = async (task, lastPass) => {
      if (signal.aborted || fatal) return 'stop';
      if (task.status === 'done' || task.status === 'skipped') return null;
      if (progress.passed >= cap) { await setTask(task.id, 'skipped', 0, null, task.fetched, 'Result limit reached'); progress.tasksDone++; return null; }
      if ((await budgetLeft(userId, provider.id)) <= 0) { fatal = Object.assign(new Error(`Monthly request budget for ${provider.name} reached. Raise it under Usage to continue.`), { code: 'budget' }); return 'stop'; }
      const payload = parse(task.payload);
      progress.current = task.label; save(true);
      let fetched = task.fetched, cursor = task.cursor;
      // The result limit is shared across queries, so the first city cannot use it all up. Unused share rolls forward.
      const allowance = Math.max(1, Math.ceil((cap - progress.passed) / Math.max(1, tasksLeft)));
      let taken = 0;
      const ctx = {
        secret: cfg.secret, options: cfg.options, config, signal, cursor,
        usage: (kind, n) => recordUsage(userId, provider.id, kind, n, searchId),
        log: (level, message) => { if (level === 'warn') { progress.retries++; progress.note = message; save(true); } slog(level, `${task.label}: ${message}`); },
      };
      try {
        for await (const page of provider.search(payload, ctx)) {
          for (const item of page.items) {
            if (!item.name || !item.providerId || progress.passed >= cap || taken >= allowance) continue;
            const { id, isNew } = await upsertListing(userId, item, { provider: provider.id, industryId: payload.industryId, industryLabel: payload.industryLabel, areaLabel: payload.area.label, countryCode: payload.area.countryCode, caps });
            if (await resultsCol.get(id)) continue; // same business from an overlapping query
            const row = await bizCol.get(id);
            const s1 = stage1(hydrate(row), config, caps, { isNew, reviewGrowth: config.reviews.growing ? await hasReviewGrowth(userId, id) : false });
            await resultsCol.set(id, { is_new: isNew ? 1 : 0, stage1_pass: s1.pass ? 1 : 0, qualified: s1.pass ? null : 0, reject_reason: s1.reason ?? null, added_at: now() });
            progress.discovered++;
            if (s1.pass) { progress.passed++; taken++; await route(id, row); }
          }
          progress.note = null;
          fetched += page.items.length; cursor = page.cursor;
          await setTask(task.id, 'running', 0, cursor, fetched, null);
          save();
          if (signal.aborted || progress.passed >= cap || taken >= allowance) break;
        }
        if (signal.aborted) { await setTask(task.id, 'pending', 0, cursor, fetched, null); return 'stop'; }
        await setTask(task.id, 'done', 1, null, fetched, null);
        progress.tasksDone++;
      } catch (err) {
        if (err.code === 'cancelled' || signal.aborted) { await setTask(task.id, 'pending', 0, cursor, fetched, null); return 'stop'; }
        await setTask(task.id, 'failed', 1, cursor, fetched, err.message);
        progress.tasksFailed++;
        slog('error', `Query failed: ${task.label}: ${err.message}`, { code: err.code, status: err.status });
        if (FATAL.has(err.code)) fatal = err; // configuration problems will fail every query: stop early
        else if (err.retryable && !lastPass) retryLater.push(task.id);
      }
      save(true);
      return null;
    };

    for (const task of tasks) if ((await runTask(task, false)) === 'stop') break;

    // A busy data source often frees up within a minute or two: give failed queries one more pass.
    if (retryLater.length && !signal.aborted && !fatal) {
      slog('info', `Retrying ${retryLater.length} failed ${retryLater.length === 1 ? 'query' : 'queries'} once more`);
      progress.current = 'Waiting to retry failed queries'; save(true);
      await sleep(IS_TEST ? 20 : 20000, signal).catch(() => {});
      tasksLeft = retryLater.length;
      for (const id of retryLater) {
        const task = await tasksCol.get(id);
        progress.tasksFailed = Math.max(0, progress.tasksFailed - 1);
        if ((await runTask({ ...task, status: 'pending' }, true)) === 'stop') break;
      }
    }

    progress.current = null; progress.stage = 'analysis'; save(true);
    if (signal.aborted) queue.clear();
    await queue.drain();

    if (!signal.aborted) {
      // Chain detection depends on the whole result set, so qualification is re-evaluated once at the end.
      progress.stage = 'scoring'; save(true);
      const byId = await bizCol.byId();
      const counts = await nameKeyCounts(userId);
      const out = batch();
      for (const r of await resultsCol.all()) {
        const row = byId.get(r.id);
        if (r.stage1_pass !== 1 || !row) continue;
        if (!(row.has_website === 0 || ['done', 'error'].includes(row.analysis_status) || row.site_condition === 'not_analyzed')) continue;
        const { fields, result } = computeRescore(row, counts, settings.weights);
        const verdict = stage2(result, config);
        out.update(bizCol, r.id, fields);
        out.update(resultsCol, r.id, { qualified: verdict.pass ? 1 : 0, reject_reason: verdict.reason ?? null });
      }
      await out.commit();
    }
  } catch (err) {
    fatal = fatal || err;
    slog('error', `Search stopped: ${err.message}`);
  }

  const failedTasks = (await tasksCol.all()).filter((t) => t.status === 'failed').length;
  const status = signal.aborted ? 'cancelled' : fatal ? 'failed' : failedTasks ? 'partial' : 'completed';
  progress.stage = 'done'; progress.tasksFailed = failedTasks;
  await saving;
  await searches.update(searchId, {
    status, error: fatal ? fatal.message : failedTasks ? `${failedTasks} of ${progress.tasksTotal} queries failed. Resume to retry them.` : null,
    finished_at: now(), progress: JSON.stringify(progress),
  });
  jobs.delete(searchId);
  await C.activeSearches().del(`${userId}_${searchId}`).catch(() => {});
  slog(status === 'completed' ? 'info' : 'warn', `Search finished: ${status}`, { discovered: progress.discovered, passed: progress.passed, analysed: progress.analysisDone });
}

export async function cancelSearch(userId, id) {
  const s = await C.searches(userId).get(id);
  if (!s) throw bad('Search not found.', 404);
  const job = jobs.get(id);
  if (job) job.controller.abort();
  else if (['running', 'queued'].includes(s.status)) await C.searches(userId).update(id, { status: 'cancelled', finished_at: now() });
  log('info', 'search', `Search ${id} cancelled by user`, null, userId);
}

export async function resumeSearch(userId, id) {
  const s = await C.searches(userId).get(id);
  if (!s) throw bad('Search not found.', 404);
  if (jobs.has(id)) throw bad('This search is already running.');
  if (!RESUMABLE.has(s.status)) throw bad('This search has nothing left to resume.');
  for (const t of await C.tasks(userId, id).all()) if (['failed', 'running'].includes(t.status)) await C.tasks(userId, id).update(t.id, { status: 'pending', error: null });
  await C.searches(userId).update(id, { status: 'queued', error: null });
  log('info', 'search', `Search ${id} resumed`, null, userId);
  runSearch(userId, id).catch((err) => log('error', 'search', `Search ${id} crashed: ${err.message}`, null, userId));
}

/** After a restart, searches that were mid-flight can no longer be running. */
export async function markInterrupted() {
  let n = 0;
  for (const a of await C.activeSearches().all()) {
    const { user_id: userId, search_id: searchId } = a;
    const s = await C.searches(userId).get(searchId);
    if (s && ['running', 'queued'].includes(s.status)) {
      await C.searches(userId).update(searchId, { status: 'interrupted', error: 'The server restarted while this search was running. Resume to continue.', finished_at: now() });
      n++;
    }
    for (const b of await C.businesses(userId).all()) if (b.analysis_status === 'running') await C.businesses(userId).update(b.id, { analysis_status: 'none' });
    await C.activeSearches().del(a.id);
  }
  if (n) log('warn', 'search', `${n} search(es) marked interrupted after restart`);
}

const shape = async (userId, s, { detail = false } = {}) => {
  const live = jobs.get(s.id);
  const config = parse(s.config, {});
  const provider = getProvider(s.provider);
  const out = {
    id: s.id, name: s.name, provider: s.provider, providerName: provider?.name || s.provider, status: live ? 'running' : s.status,
    progress: live ? live.progress : parse(s.progress, {}), error: s.error, createdAt: s.created_at, startedAt: s.started_at, finishedAt: s.finished_at,
    resumable: !live && RESUMABLE.has(s.status), stats: await searchStats(userId, s.id),
  };
  if (detail) {
    out.config = config;
    out.plan = parse(s.plan, {});
    out.conditions = describeConfig(config, { industryLabel: taxonomyLabel, caps: provider?.capabilities });
    out.capabilities = provider?.capabilities || {};
    out.tasks = (await C.tasks(userId, s.id).all()).sort((a, b) => a.seq - b.seq).map((t) => ({ label: t.label, status: t.status, fetched: t.fetched, error: t.error }));
    out.usage = Object.entries((await C.searchUsage(userId).get(s.id))?.by || {}).map(([p, units]) => ({ provider: p, units }));
    const reasons = new Map();
    for (const r of await C.results(userId, s.id).all()) if (r.qualified === 0) reasons.set(r.reject_reason, (reasons.get(r.reject_reason) || 0) + 1);
    out.rejections = [...reasons].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n).slice(0, 12);
  }
  return out;
};

const byNewest = (a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : a.id < b.id ? 1 : -1);

export async function listSearches(userId, limit = 100) {
  const rows = (await C.searches(userId).all()).sort(byNewest).slice(0, limit);
  return Promise.all(rows.map((s) => shape(userId, s)));
}
export async function getSearch(userId, id) {
  const s = await C.searches(userId).get(String(id));
  if (!s) throw bad('Search not found.', 404);
  return shape(userId, s, { detail: true });
}
export async function deleteSearch(userId, id) {
  if (jobs.has(id)) throw bad('Cancel the search before deleting it.');
  if (!(await C.searches(userId).get(id))) throw bad('Search not found.', 404);
  await C.searches(userId).del(id);
  await deleteTree(`users/${userId}/searches/${id}`); // its queries and results
  await C.searchUsage(userId).del(id);
}
export async function rerunSearch(userId, id) {
  const s = await C.searches(userId).get(id);
  if (!s) throw bad('Search not found.', 404);
  const config = parse(s.config, {});
  return startSearch(userId, { ...config, name: `${String(config.name || 'Search').replace(/ \(re-run.*\)$/, '')} (re-run ${new Date().toISOString().slice(0, 10)})` });
}

/** Overlap between two searches: what each found that the other did not. */
export async function compareSearches(userId, aId, bId) {
  const a = await getSearch(userId, aId), b = await getSearch(userId, bId);
  const [ra, rb, byId] = await Promise.all([C.results(userId, aId).all(), C.results(userId, bId).all(), C.businesses(userId).byId()]);
  const inA = new Map(ra.map((r) => [r.id, r])), inB = new Map(rb.map((r) => [r.id, r]));
  const qualified = (mine, other, both) => mine
    .filter((r) => r.qualified === 1 && Boolean(other.get(r.id)?.qualified === 1) === both && byId.has(r.id))
    .map((r) => { const x = byId.get(r.id); return { id: x.id, name: x.name, city: x.city, foundNear: x.found_near, score: x.score, scoreClass: x.score_class, siteCondition: x.site_condition }; })
    .sort((x, y) => (x.score == null) - (y.score == null) || y.score - x.score).slice(0, 200);
  const count = (mine, other, inBoth) => mine.filter((r) => other.has(r.id) === inBoth).length;
  return {
    a: { id: a.id, name: a.name, createdAt: a.createdAt, stats: a.stats, conditions: a.conditions },
    b: { id: b.id, name: b.name, createdAt: b.createdAt, stats: b.stats, conditions: b.conditions },
    discovered: { onlyA: count(ra, inB, false), onlyB: count(rb, inA, false), both: count(ra, inB, true) },
    qualified: { onlyA: qualified(ra, inB, false), onlyB: qualified(rb, inA, false), both: qualified(ra, inB, true) },
  };
}

/** Re-run website analysis for one business on demand (bypasses the cache). */
export async function reanalyze(userId, businessId) {
  const row = await C.businesses(userId).get(businessId);
  if (!row) throw bad('Business not found.', 404);
  if (!row.website) throw bad('This business has no website to analyze.');
  const settings = await getSettings(userId);
  const psiCfg = await providerConfig(userId, 'pagespeed');
  const analysis = await analyzeWebsite(row.website, {
    checkBrokenLinks: settings.analysis.checkBrokenLinks, respectRobots: settings.analysis.respectRobots,
    psi: psiCfg.enabled ? (url) => { recordUsage(userId, 'pagespeed', 'analysis', 1); return pagespeed.run(url, psiCfg.secret, null); } : null,
  });
  recordUsage(userId, 'site_audit', 'analysis', 1);
  const key = normalizeUrl(row.website)?.key;
  if (key) await C.siteCache().set(hashId(key), { url_key: key, analysis: JSON.stringify(analysis), analyzed_at: analysis.fetchedAt });
  await applyAnalysis(userId, businessId, analysis);
  await rescore(userId, businessId, settings.weights);
}

/** Rescore every business a user holds (after changing scoring weights). */
export async function rescoreAll(userId) {
  const weights = (await getSettings(userId)).weights;
  const ids = (await C.businesses(userId).all()).map((b) => b.id);
  return rescoreMany(userId, ids, weights);
}
