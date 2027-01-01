import { Router } from 'express';
import { C, now, parse, newId } from './store.js';
import { log, flushUsage } from './log.js';
import * as auth from './auth.js';
import * as geo from './geo.js';
import { TAXONOMY } from '../shared/taxonomy.js';
import { normalizeConfig, DEFAULT_SETTINGS, LEAD_STATUSES, FREE_ALLOWANCE, CONTACT_FIRST_CONDITIONS, leadStatus } from '../shared/constants.js';
import { listProviders, saveProviderConfig, validateProvider, PROVIDERS } from './providers/index.js';
import * as pipeline from './pipeline.js';
import * as watch from './watch.js';
import { queryBusinesses, businessDetail, setTags, allTags, getSettings, saveSettings } from './businesses.js';
import * as crm from './crm.js';
import { generateOutreach } from './outreach.js';
import { buildExport, listExports, SCOPES } from './exporter.js';
import { REQUIRE_LOGIN, SEARCH_ENABLED } from './config.js';
import * as sharing from './sharing.js';
import { syncAccount } from './sync.js';

export const api = Router();
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const ids = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
const CLOSED = ['won', 'lost', 'not_interested'];

api.get('/health', (req, res) => res.json({ ok: true, time: now(), searchesRunning: pipeline.runningSearches() }));

// ---------- auth ----------
// Accounts are Firebase Authentication accounts: the browser signs in with the Firebase SDK and sends its ID token
// as a Bearer header. There are no passwords, sessions or cookies on this server.
api.get('/auth/me', h(async (req, res) => {
  const user = REQUIRE_LOGIN && !auth.bearerToken(req) ? null : await auth.currentUser(req);
  res.json({ user, loginRequired: REQUIRE_LOGIN, registrationOpen: await auth.registrationOpen(), firebase: auth.webConfig(), searchEnabled: SEARCH_ENABLED });
}));

api.use(auth.requireAuth, auth.csrfGuard);
// Another server process may have changed this account's leads or delivered a shared search to it (see sync.js).
api.use(h(async (req, res, next) => { await syncAccount(req.user.id); next(); }));

api.patch('/auth/profile', h(async (req, res) => {
  res.json({ user: await auth.updateProfile(req.user.id, { name: req.body?.name }) });
}));

// ---------- reference data ----------
api.get('/taxonomy', (req, res) => res.json({ taxonomy: TAXONOMY.map((c) => ({ id: c.id, label: c.label, subs: c.subs.map((s) => ({ id: s.id, label: s.label, phrase: s.phrase })) })) }));
api.get('/geo/countries', (req, res) => res.json({ countries: geo.countries() }));
api.get('/geo/states', (req, res) => res.json({ states: geo.states(String(req.query.country || '')) }));
api.get('/geo/cities', (req, res) => res.json({ cities: geo.cities(String(req.query.country || ''), { stateCodes: String(req.query.states || '').split(',').filter(Boolean), q: String(req.query.q || ''), limit: 80 }) }));
api.get('/geo/locate', h(async (req, res) => {
  const { q, country, postal } = req.query;
  const hit = postal ? await geo.geocodePostal(String(postal), String(country)) : await geo.geocodePlace(String(q || ''), country ? String(country) : null);
  if (!hit) throw bad(postal ? `Postal code ${postal} was not found in that country.` : `“${q}” could not be located.`, 404);
  res.json({ place: { label: hit.label, name: hit.name, lat: hit.lat, lng: hit.lng } });
}));

// ---------- data sources ----------
api.get('/providers', h(async (req, res) => res.json({ providers: await listProviders(req.user.id) })));
api.put('/providers/:id', h(async (req, res) => { await saveProviderConfig(req.user.id, req.params.id, req.body || {}); res.json({ providers: await listProviders(req.user.id) }); }));
api.post('/providers/:id/validate', h(async (req, res) => { const result = await validateProvider(req.user.id, req.params.id); res.json({ result, providers: await listProviders(req.user.id) }); }));

// ---------- searches ----------
// Where searching is switched off (the copy hosted on Vercel), nothing may start, resume, repeat or schedule one.
// Reading, renaming, sharing and deleting searches still work: that is how shared results are viewed.
const searching = (req, res, next) => (SEARCH_ENABLED ? next() : next(bad('Searches are switched off on this hosted copy. Run them on your own machine and share the results here.', 403)));
api.post(['/searches', '/searches/preview', '/searches/estimate', '/searches/:id/resume', '/searches/:id/rerun'], searching);
api.put('/searches/:id/schedule', searching);
api.post('/searches/preview', h(async (req, res) => res.json(await pipeline.previewSearch(req.user.id, req.body?.config))));
api.post('/searches/estimate', h(async (req, res) => res.json(await pipeline.estimateSearch(req.user.id, req.body?.config))));
api.post('/searches', h(async (req, res) => res.json({ id: await pipeline.startSearch(req.user.id, req.body?.config) })));
api.get('/searches', h(async (req, res) => res.json({ searches: await pipeline.listSearches(req.user.id) })));
api.get('/searches/compare', h(async (req, res) => res.json(await pipeline.compareSearches(req.user.id, String(req.query.a), String(req.query.b)))));
api.get('/searches/:id', h(async (req, res) => res.json({ search: await pipeline.getSearch(req.user.id, req.params.id) })));
api.post('/searches/:id/cancel', h(async (req, res) => { await pipeline.cancelSearch(req.user.id, req.params.id); res.json({ ok: true }); }));
api.post('/searches/:id/resume', h(async (req, res) => { await pipeline.resumeSearch(req.user.id, req.params.id); res.json({ ok: true }); }));
api.post('/searches/:id/rerun', h(async (req, res) => res.json({ id: await pipeline.rerunSearch(req.user.id, req.params.id) })));
api.patch('/searches/:id', h(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) throw bad('Give the search a name.');
  if (!(await C.searches(req.user.id).get(req.params.id))) throw bad('Search not found.', 404);
  await C.searches(req.user.id).update(req.params.id, { name: name.slice(0, 200) });
  res.json({ ok: true });
}));
// Re-run a search on its own: body { every: 'daily' | 'weekly' | 'monthly' | null }.
api.put('/searches/:id/schedule', h(async (req, res) => res.json({ schedule: await watch.setSchedule(req.user.id, req.params.id, req.body?.every || null) })));
// What changed for the businesses you have found: one search's re-run, or everything, newest first.
api.get('/events', h(async (req, res) => res.json({ events: await watch.listEvents(req.user.id, { searchId: req.query.searchId || null, limit: Math.min(100, Number(req.query.limit) || 30) }) })));
api.delete('/searches/:id', h(async (req, res) => { await pipeline.deleteSearch(req.user.id, req.params.id); res.json({ ok: true }); }));

// ---------- sharing ----------
// Sharing sends a copy of a search (results and businesses included) to another account; see sharing.js.
api.get('/users', h(async (req, res) => res.json({ users: await sharing.listPeople(req.user.id) })));
api.post('/searches/:id/share', h(async (req, res) => res.json(await sharing.shareSearch(req.user, req.params.id, ids(req.body?.userIds)))));

// ---------- businesses ----------
api.get('/businesses', h(async (req, res) => res.json(await queryBusinesses(req.user.id, req.query))));
api.get('/businesses/tags', h(async (req, res) => res.json({ tags: await allTags(req.user.id) })));
api.get('/businesses/:id', h(async (req, res) => {
  const business = await businessDetail(req.user.id, req.params.id);
  if (!business) throw bad('Business not found.', 404);
  const lead = business.leadId ? await crm.leadDetail(req.user.id, business.leadId) : null;
  res.json({ business, lead, outreach: generateOutreach(business, (await getSettings(req.user.id)).sender) });
}));
api.post('/businesses/:id/analyze', h(async (req, res) => { await pipeline.reanalyze(req.user.id, req.params.id); res.json({ ok: true }); }));
api.post('/businesses/:id/reviews', h(async (req, res) => res.json(await pipeline.fetchReviews(req.user.id, req.params.id))));
api.post('/businesses/tags', h(async (req, res) => res.json({ updated: await setTags(req.user.id, ids(req.body?.ids), { add: req.body?.add || [], remove: req.body?.remove || [] }) })));

// ---------- leads / CRM ----------
api.post('/leads', h(async (req, res) => res.json(await crm.saveLeads(req.user.id, ids(req.body?.businessIds), { searchId: req.body?.searchId || null, source: req.body?.searchId ? 'search' : 'manual' }))));
api.post('/leads/status', h(async (req, res) => res.json({ updated: await crm.setStatus(req.user.id, ids(req.body?.businessIds), req.body?.status, req.body?.searchId || null) })));
api.post('/leads/remove', h(async (req, res) => res.json({ removed: await crm.removeLeads(req.user.id, ids(req.body?.businessIds)) })));
api.get('/leads/pipeline', h(async (req, res) => res.json({ columns: await crm.pipeline(req.user.id) })));
// Notes and contact entries for the pipeline search: every lead's, or only `ids` (comma separated).
api.get('/leads/pipeline/history', h(async (req, res) => res.json({ history: await crm.pipelineHistory(req.user.id, req.query.ids ? ids(String(req.query.ids).split(',')) : null) })));
api.patch('/leads/:id', h(async (req, res) => res.json({ lead: await crm.updateLead(req.user.id, req.params.id, req.body || {}) })));
api.post('/leads/:id/notes', h(async (req, res) => res.json({ lead: await crm.addNote(req.user.id, req.params.id, req.body?.content) })));
api.post('/leads/:id/contact', h(async (req, res) => res.json({ lead: await crm.logContact(req.user.id, req.params.id, req.body || {}) })));
api.put('/leads/:id/drafts/:kind', h(async (req, res) => { await crm.saveDraft(req.user.id, req.params.id, req.params.kind, req.body?.text ?? null); res.json({ ok: true }); }));

// ---------- presets and saved table views ----------
api.get('/presets', h(async (req, res) => {
  const rows = (await C.presets(req.user.id).all()).sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
  res.json({ presets: rows.map((p) => ({ id: p.id, name: p.name, config: normalizeConfig(parse(p.config, {})), createdAt: p.created_at, updatedAt: p.updated_at })) });
}));
api.post('/presets', h(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) throw bad('Give the preset a name.');
  const t = now(), id = newId();
  await C.presets(req.user.id).set(id, { name: name.slice(0, 120), config: JSON.stringify(normalizeConfig(req.body?.config)), created_at: t, updated_at: t });
  res.json({ id });
}));
api.put('/presets/:id', h(async (req, res) => {
  const p = await C.presets(req.user.id).get(req.params.id);
  if (!p) throw bad('Preset not found.', 404);
  const name = req.body?.name !== undefined ? String(req.body.name).trim() : p.name;
  if (!name) throw bad('Give the preset a name.');
  await C.presets(req.user.id).update(p.id, { name: name.slice(0, 120), config: req.body?.config ? JSON.stringify(normalizeConfig(req.body.config)) : p.config, updated_at: now() });
  res.json({ ok: true });
}));
api.delete('/presets/:id', h(async (req, res) => { await C.presets(req.user.id).del(req.params.id); res.json({ ok: true }); }));

api.get('/views', h(async (req, res) => {
  const scope = String(req.query.scope || 'results');
  const rows = (await C.views(req.user.id).all()).filter((v) => v.scope === scope).sort((a, b) => (a.name < b.name ? -1 : 1));
  res.json({ views: rows.map((v) => ({ id: v.id, name: v.name, config: parse(v.config, {}) })) });
}));
api.post('/views', h(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) throw bad('Give the view a name.');
  const id = newId();
  await C.views(req.user.id).set(id, { scope: String(req.body?.scope || 'results'), name: name.slice(0, 80), config: JSON.stringify(req.body?.config || {}), created_at: now() });
  res.json({ id });
}));
api.delete('/views/:id', h(async (req, res) => { await C.views(req.user.id).del(req.params.id); res.json({ ok: true }); }));

// ---------- exports ----------
api.get('/exports', h(async (req, res) => res.json({ exports: await listExports(req.user.id), scopes: SCOPES })));
api.post('/exports', h(async (req, res) => {
  const out = await buildExport(req.user.id, { ...req.body, ids: ids(req.body?.ids) });
  log('info', 'export', `Exported ${out.rowCount} leads as ${req.body?.format}`, { scope: req.body?.scope }, req.user.id);
  res.setHeader('Content-Type', out.mime);
  res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
  res.setHeader('X-Row-Count', String(out.rowCount));
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Row-Count');
  res.send(out.buffer);
}));

// ---------- settings ----------
api.get('/settings', h(async (req, res) => res.json({ settings: await getSettings(req.user.id), defaults: DEFAULT_SETTINGS })));
api.put('/settings', h(async (req, res) => {
  const before = JSON.stringify((await getSettings(req.user.id)).weights);
  const settings = await saveSettings(req.user.id, req.body || {});
  const rescored = JSON.stringify(settings.weights) !== before ? await pipeline.rescoreAll(req.user.id) : 0;
  res.json({ settings, rescored });
}));

// ---------- usage ----------
// Usage is kept as counters (see log.js), so this page costs a handful of reads however much was used.
api.get('/usage', h(async (req, res) => {
  const uid = req.user.id;
  await flushUsage(); // units still waiting in memory are written first, so the page is exact
  const settings = await getSettings(uid);
  const monthKey = now().slice(0, 7);
  const monthStart = `${monthKey}-01`;
  const [monthDoc, allDoc] = await Promise.all([C.usageMonths(uid).get(monthKey), C.usageMonths(uid).get('all')]);
  const month = monthDoc?.by || {}, allTime = allDoc?.by || {};
  const sources = [
    ...PROVIDERS.map((p) => ({ id: p.id, name: p.name, unit: p.id === 'pagespeed' ? 'analyses' : 'requests' })),
    { id: 'site_audit', name: 'Website analyzer (built in)', unit: 'websites analyzed' },
  ].map((s) => {
    const used = month[s.id] || 0, budget = Number(settings.budgets[s.id]) || 0;
    const free = FREE_ALLOWANCE[s.id] || 0;
    return { ...s, usedThisMonth: used, allTime: allTime[s.id] || 0, budget, remaining: budget ? Math.max(0, budget - used) : null, freeAllowance: free, freeLeft: free ? Math.max(0, free - used) : null };
  });
  const since = new Date(Date.now() - 29 * 864e5).toISOString().slice(0, 10);
  const daily = (await C.usageDays(uid).query({ where: [['day', '>=', since]], orderBy: [['day', 'asc']] }))
    .flatMap((d) => Object.entries(d.by || {}).map(([provider, n]) => ({ day: d.day, provider, n })));
  const perSearch = new Map((await C.searchUsage(uid).all()).map((u) => [u.id, u.by || {}]));
  const bySearch = [];
  for (const s of (await C.searches(uid).all()).sort((a, b) => (a.created_at < b.created_at ? 1 : -1))) {
    for (const [provider, units] of Object.entries(perSearch.get(s.id) || {})) bySearch.push({ id: s.id, name: s.name, createdAt: s.created_at, provider, units });
    if (bySearch.length >= 60) break;
  }
  res.json({ monthStart, sources, daily, bySearch: bySearch.slice(0, 60) });
}));

api.get('/logs', h(async (req, res) => {
  const level = String(req.query.level || '');
  const filter = ['error', 'warn', 'info'].includes(level);
  // Your own entries plus server-level ones (start-up, configuration warnings).
  const recent = { orderBy: [['created_at', 'desc']], limit: 400 };
  const rows = [...await C.logs(req.user.id).query(recent), ...await C.systemLogs().query(recent)]
    .filter((l) => !filter || l.level === level)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : a.id < b.id ? 1 : -1))
    .slice(0, 300);
  res.json({ logs: rows.map((r) => ({ id: r.id, level: r.level, scope: r.scope, message: r.message, meta: parse(r.meta), createdAt: r.created_at })) });
}));

// ---------- dashboard ----------
api.get('/dashboard', h(async (req, res) => {
  const uid = req.user.id;
  const [businesses, storedLeads, searches, providers, settings] = await Promise.all([C.businesses(uid).all(), C.leads(uid).all(), C.searches(uid).all(), listProviders(uid), getSettings(uid)]);
  const leads = storedLeads.map((l) => ({ ...l, status: leadStatus(l.status) }));
  const byId = new Map(businesses.map((b) => [b.id, b]));
  const today = new Date().toISOString().slice(0, 10);
  const soon = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  const statusCounts = {};
  for (const l of leads) { const c = (statusCounts[l.status] ||= { n: 0, v: 0 }); c.n++; c.v += l.deal_value || 0; }
  const sumValue = (pred) => leads.filter(pred).reduce((n, l) => n + (l.deal_value || 0), 0);
  res.json({
    totals: {
      businesses: businesses.length,
      highPotential: businesses.filter((b) => b.score >= 75).length,
      savedLeads: leads.length,
      searches: searches.length,
      websitesAnalyzed: businesses.filter((b) => b.analysis_status === 'done').length,
      openValue: sumValue((l) => !CLOSED.includes(l.status)),
      wonValue: sumValue((l) => l.status === 'won'),
      currency: settings.defaults.currency,
    },
    pipeline: LEAD_STATUSES.map((s) => ({ ...s, count: statusCounts[s.id]?.n || 0, value: statusCounts[s.id]?.v || 0 })),
    followUps: leads
      .filter((l) => l.follow_up_date && l.follow_up_date <= soon && !CLOSED.includes(l.status) && byId.has(l.business_id))
      .sort((a, b) => (a.follow_up_date < b.follow_up_date ? -1 : a.follow_up_date > b.follow_up_date ? 1 : 0)).slice(0, 12)
      .map((l) => { const b = byId.get(l.business_id); return { leadId: l.id, followUpDate: l.follow_up_date, status: l.status, businessId: b.id, name: b.name, city: b.city, foundNear: b.found_near, overdue: l.follow_up_date < today }; }),
    recentSearches: await pipeline.listSearches(uid, 6),
    changes: await watch.listEvents(uid, { limit: 12 }),
    // Every search, name only, for the "Contact these first" filter.
    searchOptions: [...searches].sort((x, y) => (x.created_at < y.created_at ? 1 : -1)).map((x) => ({ id: x.id, name: x.name, createdAt: x.created_at })),
    topProspects: (await queryBusinesses(uid, { saved: 'no', minScore: 60, conditions: CONTACT_FIRST_CONDITIONS, sort: 'score', dir: 'desc', pageSize: 8 })).rows,
    setup: {
      ratingsReady: providers.some((p) => p.can?.ratings && p.ready),
      anySourceReady: providers.some((p) => p.kind === 'search' && p.ready),
      senderSet: Boolean(settings.sender.name),
    },
  });
}));
