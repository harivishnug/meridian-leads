import { C, now, parse, newId } from './store.js';
import { LEAD_STATUSES, statusLabel } from '../shared/constants.js';
import { getSettings } from './businesses.js';

// A lead is stored at users/{uid}/leads/{businessId}: its id IS the business id, so a business can only be saved once
// (the create call below fails for an existing lead, which replaces the old UNIQUE(user_id, business_id) index).

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const VALID = new Set(LEAD_STATUSES.map((s) => s.id));
const act = (userId, leadId, type, content, meta = null) =>
  C.activity(userId, leadId).set(newId(), { type, content, meta: meta ? JSON.stringify(meta) : null, created_at: now() });

const ownLead = async (userId, leadId) => {
  const lead = await C.leads(userId).get(String(leadId));
  if (!lead) throw bad('Lead not found.', 404);
  return lead;
};

/** Save businesses as leads. Already-saved businesses are left untouched (no duplicates). */
export async function saveLeads(userId, businessIds, { source = 'search', searchId = null } = {}) {
  const t = now();
  const currency = (await getSettings(userId)).defaults.currency || 'USD';
  const businesses = await C.businesses(userId).byId();
  let created = 0, existing = 0;
  for (const id of businessIds) {
    if (!businesses.has(id)) continue;
    const ok = await C.leads(userId).create(id, {
      business_id: id, status: 'new', deal_value: null, currency, follow_up_date: null, source, source_search_id: searchId,
      drafts: '{}', created_at: t, updated_at: t, last_contacted_at: null,
    });
    if (ok) { created++; await act(userId, id, 'created', searchId ? 'Saved from a search' : 'Saved'); } else existing++;
  }
  return { created, existing };
}

async function leadForBusiness(userId, businessId, searchId = null) {
  let lead = await C.leads(userId).get(businessId);
  if (!lead) {
    if (!(await saveLeads(userId, [businessId], { searchId })).created) throw bad('Business not found.', 404);
    lead = await C.leads(userId).get(businessId);
  }
  return lead;
}

export async function updateLead(userId, leadId, patch) {
  const lead = await ownLead(userId, leadId);
  const set = {}, t = now();
  if (patch.status !== undefined && patch.status !== lead.status) {
    if (!VALID.has(patch.status)) throw bad('Unknown lead status.');
    set.status = patch.status;
    await act(userId, leadId, 'status', `Status changed from ${statusLabel(lead.status)} to ${statusLabel(patch.status)}`, { from: lead.status, to: patch.status });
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
  if (Object.keys(set).length) await C.leads(userId).update(leadId, { ...set, updated_at: t });
  return leadDetail(userId, leadId);
}

/** Inline status edits from tables: saves the business as a lead first if it is not one yet. */
export async function setStatus(userId, businessIds, status, searchId = null) {
  if (!VALID.has(status)) throw bad('Unknown lead status.');
  let n = 0;
  for (const id of businessIds) { const lead = await leadForBusiness(userId, id, searchId); await updateLead(userId, lead.id, { status }); n++; }
  return n;
}

export async function addNote(userId, leadId, content) {
  await ownLead(userId, leadId);
  const text = String(content || '').trim();
  if (!text) throw bad('Write a note first.');
  await act(userId, leadId, 'note', text.slice(0, 5000));
  await C.leads(userId).update(leadId, { updated_at: now() });
  return leadDetail(userId, leadId);
}

/** Record that the user contacted the lead themselves. Nothing is sent by the app. */
export async function logContact(userId, leadId, { channel, summary }) {
  const lead = await ownLead(userId, leadId);
  const t = now();
  await act(userId, leadId, 'contact', String(summary || '').trim().slice(0, 5000) || `Contacted by ${channel}`, { channel });
  await C.leads(userId).update(leadId, { last_contacted_at: t, updated_at: t });
  if (['new', 'qualified'].includes(lead.status)) return updateLead(userId, leadId, { status: 'contacted' });
  return leadDetail(userId, leadId);
}

export async function saveDraft(userId, leadId, kind, text) {
  const lead = await ownLead(userId, leadId);
  const drafts = parse(lead.drafts, {});
  if (text == null) delete drafts[kind]; else drafts[kind] = text;
  await C.leads(userId).update(leadId, { drafts: JSON.stringify(drafts), updated_at: now() });
}

export async function removeLeads(userId, businessIds) {
  let n = 0;
  for (const id of businessIds) {
    if (!(await C.leads(userId).get(id))) continue;
    await C.leads(userId).del(id);
    await C.activity(userId, id).delAll(); // the lead's history goes with it
    n++;
  }
  return n;
}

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

/** Every saved lead, grouped for the pipeline board. */
export async function pipeline(userId) {
  const [leads, businesses] = await Promise.all([C.leads(userId).all(), C.businesses(userId).byId()]);
  const rows = [];
  for (const l of leads) {
    const b = businesses.get(l.business_id);
    if (!b) continue;
    rows.push({
      leadId: l.id, status: l.status, dealValue: l.deal_value, currency: l.currency, followUpDate: l.follow_up_date, updatedAt: l.updated_at, lastContactedAt: l.last_contacted_at,
      businessId: b.id, name: b.name, city: b.city, foundNear: b.found_near, industry: b.industry_label, score: b.score, scoreClass: b.score_class, siteCondition: b.site_condition, phone: b.phone, email: b.email,
    });
  }
  rows.sort((a, b) => (a.score == null) - (b.score == null) || b.score - a.score);
  return LEAD_STATUSES.map((s) => {
    const inColumn = rows.filter((r) => r.status === s.id);
    return { ...s, leads: inColumn, count: inColumn.length, value: inColumn.reduce((sum, r) => sum + (r.dealValue || 0), 0) };
  });
}
