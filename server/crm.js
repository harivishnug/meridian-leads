import { C, now, parse, newId } from './store.js';
import { LEAD_STATUSES, statusLabel, leadStatus } from '../shared/constants.js';
import { getSettings } from './businesses.js';
import { timeZoneOf } from './geo.js';
import { log } from './log.js';
import { stampLeads } from './sync.js';

// A lead is stored at users/{uid}/leads/{businessId}: its id IS the business id, so a business can only be saved once
// (the create call below fails for an existing lead, which replaces the old UNIQUE(user_id, business_id) index).

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const VALID = new Set(LEAD_STATUSES.map((s) => s.id));
const act = (userId, leadId, type, content, meta = null, at = now()) =>
  C.activity(userId, leadId).set(newId(), { type, content, meta: meta ? JSON.stringify(meta) : null, created_at: at });

// Another server process may have saved a lead or received a business since this one last looked (see sync.js).
// So before saying "not found", the one document is read straight from the database.
const known = async (col, id) => (await col.get(id)) || (await col.fetch(id));

const ownLead = async (userId, leadId) => {
  const lead = await known(C.leads(userId), String(leadId));
  if (!lead) throw bad('Lead not found.', 404);
  return { ...lead, status: leadStatus(lead.status) };
};

// Every change to a lead is followed by one stamp on the account, which is how other server processes learn of it
// (see sync.js). `changed` is called once a change has been written; `stamped` wraps the functions the routes
// call, so a bulk edit of fifty leads stamps once, and so does an edit that fails part of the way through.
const dirty = new Map(); // uid -> ids of the leads removed since the last stamp
const changed = (userId, removedId) => {
  const removed = dirty.get(userId) || [];
  if (removedId) removed.push(removedId);
  dirty.set(userId, removed);
};
const stamped = (fn) => async (userId, ...rest) => {
  try { return await fn(userId, ...rest); } finally {
    const removed = dirty.get(userId);
    if (removed) { dirty.delete(userId); await stampLeads(userId, removed); }
  }
};

// ---------- status log ----------
// Every lead carries `status_log`: the stages it has been in, oldest first, as JSON [{ status, at }]. The first
// entry is the moment it was saved and the last one is when it entered its current stage. It lives on the lead
// itself so the pipeline board can show those times without reading each lead's activity.
const LOG_MAX = 100;
const byTime = (a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1);

/**
 * The status log of a lead. A lead saved before the log existed has none stored, so it is rebuilt from the
 * "created" and "status" entries of its activity (one small read; the caller stores the result).
 */
async function statusLog(userId, lead) {
  const stored = parse(lead.status_log);
  if (Array.isArray(stored) && stored.length) return stored;
  const rows = (await C.activity(userId, lead.id).query({ where: [['type', 'in', ['created', 'status']]] })).sort(byTime);
  const moves = rows.filter((a) => a.type === 'status').map((a) => ({ ...parse(a.meta, {}), at: a.created_at })).filter((m) => m.to);
  const current = leadStatus(lead.status);
  const entries = [{ status: leadStatus(moves[0]?.from || current), at: rows.find((a) => a.type === 'created')?.created_at || lead.created_at }];
  for (const m of moves) if (leadStatus(m.to) !== entries.at(-1).status) entries.push({ status: leadStatus(m.to), at: m.at });
  // Activity that does not end on the lead's stage (entries lost, or more than were kept): close it with the last change.
  if (entries.at(-1).status !== current) entries.push({ status: current, at: lead.updated_at || lead.created_at });
  return entries.slice(-LOG_MAX);
}

const filling = new Map(); // one rebuild at a time per account, however many board requests arrive together
/** Give every lead without a status log one, and store it, so this runs once per lead. Returns the logs by lead id. */
function fillStatusLogs(userId, leads) {
  if (!filling.has(userId)) {
    filling.set(userId, (async () => {
      const done = new Map();
      try {
        for (let i = 0; i < leads.length; i += 25) {
          await Promise.all(leads.slice(i, i + 25).map(async (l) => {
            const entries = await statusLog(userId, l);
            await C.leads(userId).update(l.id, { status_log: JSON.stringify(entries) });
            done.set(l.id, entries);
          }));
        }
      } catch (err) {
        // The board still loads; the leads not reached show no time and are tried again on the next visit.
        log('warn', 'crm', `Status times could not be rebuilt for ${leads.length - done.size} of ${leads.length} leads: ${err.message}`, null, userId);
      }
      return done;
    })().finally(() => filling.delete(userId)));
  }
  return filling.get(userId);
}

/** Save businesses as leads. Already-saved businesses are left untouched (no duplicates). */
async function saveLeads(userId, businessIds, { source = 'search', searchId = null } = {}) {
  const t = now();
  const currency = (await getSettings(userId)).defaults.currency || 'USD';
  const businesses = C.businesses(userId), leads = C.leads(userId);
  let created = 0, existing = 0;
  for (const id of businessIds) {
    if (!(await known(businesses, id))) continue;
    const ok = await leads.create(id, {
      business_id: id, status: 'new', deal_value: null, currency, follow_up_date: null, source, source_search_id: searchId,
      drafts: '{}', created_at: t, updated_at: t, last_contacted_at: null, status_log: JSON.stringify([{ status: 'new', at: t }]),
    });
    if (ok) { created++; changed(userId); await act(userId, id, 'created', searchId ? 'Saved from a search' : 'Saved', null, t); } else {
      existing++;
      await known(leads, id); // it exists in the database: if another process saved it, this one now has it too
    }
  }
  return { created, existing };
}

async function leadForBusiness(userId, businessId, searchId = null) {
  let lead = await C.leads(userId).get(businessId);
  if (!lead) {
    await saveLeads(userId, [businessId], { searchId });
    lead = await C.leads(userId).get(businessId);
    if (!lead) throw bad('Business not found.', 404);
  }
  return lead;
}

async function updateLead(userId, leadId, patch) {
  const lead = await ownLead(userId, leadId);
  const set = {}, t = now();
  if (patch.status !== undefined && patch.status !== lead.status) {
    if (!VALID.has(patch.status)) throw bad('Unknown lead status.');
    set.status = patch.status;
    set.status_log = JSON.stringify([...(await statusLog(userId, lead)), { status: patch.status, at: t }].slice(-LOG_MAX)); // read before the entry below is added
    await act(userId, leadId, 'status', `Status changed from ${statusLabel(lead.status)} to ${statusLabel(patch.status)}`, { from: lead.status, to: patch.status }, t); // the same moment as the log entry
  }
  if (patch.dealValue !== undefined) {
    const v = patch.dealValue === null || patch.dealValue === '' ? null : Number(patch.dealValue);
    if (v !== null && (!Number.isFinite(v) || v < 0)) throw bad('Deal value must be a positive number.');
    if (v !== lead.deal_value) { set.deal_value = v; await act(userId, leadId, 'deal', v == null ? 'Deal value cleared' : `Deal value set to ${v.toLocaleString('en-US')} ${patch.currency || lead.currency || ''}`.trim()); }
  }
  if (patch.currency !== undefined && patch.currency !== lead.currency) set.currency = String(patch.currency).toUpperCase().slice(0, 3);
  if (patch.followUpDate !== undefined) {
    const d = patch.followUpDate || null;
    if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw bad('Follow-up date must be a date.');
    if (d !== lead.follow_up_date) { set.follow_up_date = d; await act(userId, leadId, 'follow_up', d ? `Follow-up set for ${d}` : 'Follow-up date cleared'); }
  }
  if (Object.keys(set).length) { await C.leads(userId).update(leadId, { ...set, updated_at: t }); changed(userId); }
  return leadDetail(userId, leadId);
}

/** Inline status edits from tables: saves the business as a lead first if it is not one yet. */
async function setStatus(userId, businessIds, status, searchId = null) {
  if (!VALID.has(status)) throw bad('Unknown lead status.');
  let n = 0;
  for (const id of businessIds) { const lead = await leadForBusiness(userId, id, searchId); await updateLead(userId, lead.id, { status }); n++; }
  return n;
}

async function addNote(userId, leadId, content) {
  await ownLead(userId, leadId);
  const text = String(content || '').trim();
  if (!text) throw bad('Write a note first.');
  await act(userId, leadId, 'note', text.slice(0, 5000));
  await C.leads(userId).update(leadId, { updated_at: now() });
  changed(userId);
  return leadDetail(userId, leadId);
}

/** Record that the user contacted the lead themselves. Nothing is sent by the app. */
async function logContact(userId, leadId, { channel, summary }) {
  const lead = await ownLead(userId, leadId);
  const t = now();
  await act(userId, leadId, 'contact', String(summary || '').trim().slice(0, 5000) || `Contacted by ${channel}`, { channel });
  await C.leads(userId).update(leadId, { last_contacted_at: t, updated_at: t });
  changed(userId);
  if (lead.status === 'new') return updateLead(userId, leadId, { status: 'contacted' });
  return leadDetail(userId, leadId);
}

async function saveDraft(userId, leadId, kind, text) {
  const lead = await ownLead(userId, leadId);
  const drafts = parse(lead.drafts, {});
  if (text == null) delete drafts[kind]; else drafts[kind] = text;
  await C.leads(userId).update(leadId, { drafts: JSON.stringify(drafts), updated_at: now() });
  changed(userId);
}

async function removeLeads(userId, businessIds) {
  let n = 0;
  for (const id of businessIds) {
    if (!(await C.leads(userId).get(id))) continue;
    await C.leads(userId).del(id);
    changed(userId, id);
    await C.activity(userId, id).delAll(); // the lead's history goes with it
    n++;
  }
  return n;
}

const [saveLeadsS, updateLeadS, setStatusS, addNoteS, logContactS, saveDraftS, removeLeadsS] = [saveLeads, updateLead, setStatus, addNote, logContact, saveDraft, removeLeads].map(stamped);
export { saveLeadsS as saveLeads, updateLeadS as updateLead, setStatusS as setStatus, addNoteS as addNote, logContactS as logContact, saveDraftS as saveDraft, removeLeadsS as removeLeads };

export async function leadDetail(userId, leadId) {
  const l = await ownLead(userId, leadId);
  const search = l.source_search_id ? await C.searches(userId).get(l.source_search_id) : null;
  const rows = await C.activity(userId, l.id).query({ orderBy: [['created_at', 'desc']], limit: 200 });
  rows.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : a.id < b.id ? 1 : -1));
  return {
    id: l.id, businessId: l.business_id, status: l.status, dealValue: l.deal_value, currency: l.currency, followUpDate: l.follow_up_date,
    source: l.source, sourceSearch: search ? { id: search.id, name: search.name } : null, drafts: parse(l.drafts, {}), createdAt: l.created_at, updatedAt: l.updated_at, lastContactedAt: l.last_contacted_at,
    activity: rows.map((a) => ({ id: a.id, type: a.type, content: a.content, meta: parse(a.meta), createdAt: a.created_at })),
  };
}
export const leadDetailForBusiness = async (userId, businessId) => ((await C.leads(userId).get(businessId)) ? leadDetail(userId, businessId) : null);

/**
 * Every saved lead, grouped for the pipeline board. Each lead carries the details the board's search looks
 * through (address, tags, website, where it came from); its notes and contact entries come from pipelineHistory.
 * `statusLog` is every stage the lead has been in with the moment it entered it, `statusAt` the latest of those
 * moments, and `timeZone` the zone the business is in, so the board can show each time in the lead's own clock.
 */
export async function pipeline(userId) {
  const [leads, businesses, searches] = await Promise.all([C.leads(userId).all(), C.businesses(userId).byId(), C.searches(userId).byId()]);
  const logged = (l) => { const entries = parse(l.status_log); return Array.isArray(entries) && entries.length ? entries : null; };
  const unlogged = leads.filter((l) => businesses.has(l.business_id) && !logged(l));
  const rebuilt = unlogged.length ? await fillStatusLogs(userId, unlogged) : new Map();
  const rows = [];
  for (const l of leads) {
    const b = businesses.get(l.business_id);
    if (!b) continue;
    const entries = logged(l) || rebuilt.get(l.id) || [];
    rows.push({
      statusLog: entries, statusAt: entries.at(-1)?.at || null, timeZone: timeZoneOf(b),
      leadId: l.id, status: leadStatus(l.status), dealValue: l.deal_value, currency: l.currency, followUpDate: l.follow_up_date, updatedAt: l.updated_at, lastContactedAt: l.last_contacted_at,
      businessId: b.id, name: b.name, city: b.city, foundNear: b.found_near, industry: b.industry_label, score: b.score, scoreClass: b.score_class, siteCondition: b.site_condition, phone: b.phone, email: b.email,
      category: b.category, address: b.address, region: b.region, postalCode: b.postal_code, countryCode: b.country_code, phoneE164: b.phone_e164,
      website: b.website, websiteDomain: b.website_domain, tags: parse(b.tags, []), social: parse(b.social, {}), rating: b.rating, reviewCount: b.review_count,
      source: l.source, sourceSearch: (l.source_search_id && searches.get(l.source_search_id)?.name) || null, createdAt: l.created_at,
    });
  }
  rows.sort((a, b) => (a.score == null) - (b.score == null) || b.score - a.score);
  return LEAD_STATUSES.map((s) => {
    const inColumn = rows.filter((r) => r.status === s.id);
    return { ...s, leads: inColumn, count: inColumn.length, value: inColumn.reduce((sum, r) => sum + (r.dealValue || 0), 0) };
  });
}

/**
 * The notes and contact entries of saved leads, newest first, keyed by lead id: what the pipeline search reads
 * besides the board itself. `ids` narrows it to some leads (after one lead changed). Status, deal and follow-up
 * entries are left out: the board already carries their current values.
 */
export async function pipelineHistory(userId, ids = null) {
  const leads = (await C.leads(userId).all()).filter((l) => !ids || ids.includes(l.id));
  const out = {};
  for (let i = 0; i < leads.length; i += 25) {
    await Promise.all(leads.slice(i, i + 25).map(async (l) => {
      const rows = await C.activity(userId, l.id).query({ where: [['type', 'in', ['note', 'contact']]] });
      rows.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : a.id < b.id ? 1 : -1));
      out[l.id] = rows.map((a) => ({ id: a.id, type: a.type, content: a.content, channel: parse(a.meta)?.channel ?? null, createdAt: a.created_at }));
    }));
  }
  return out;
}
