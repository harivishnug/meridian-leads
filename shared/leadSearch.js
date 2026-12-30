// Search over the leads of the pipeline board. Pure functions, used by the pipeline page (which matches in the
// browser as the user types) and by the server tests.
//
// A query is a list of words that must ALL match; each word may match a different detail of the lead. Matching
// ignores case and accents, and a word made of digits also matches phone numbers and amounts whatever their
// spacing or punctuation. On top of plain words the query understands:
//   "left a voicemail"   an exact phrase            -dental        leads that do NOT match
//   tag:vip  city:leeds  one detail only            has:email  no:phone
//   value>5000  score>=75  rating<4  reviews>100    numbers
import { LEAD_STATUSES, SITE_CONDITIONS, CLASSES, PLATFORMS } from './constants.js';

// ---------- text folding ----------
const MARKS = /[̀-ͯ]/g;
const LETTERS = { ß: 'ss', ø: 'o', æ: 'ae', œ: 'oe', đ: 'd', ł: 'l', ı: 'i', þ: 'th', ð: 'd' };
const foldChar = (ch) => {
  if (ch <= '\u007f') return ch >= 'A' && ch <= 'Z' ? ch.toLowerCase() : ch <= ' ' ? ' ' : ch;
  const f = ch.normalize('NFKD').replace(MARKS, '').toLowerCase();
  return /\s/.test(f) ? ' ' : f.replace(/[ßøæœđłıþð]/g, (c) => LETTERS[c]);
};
/** Lower-case, accent-free copy of a text, for comparing. "Café  Zoë" and "cafe zoe" fold to the same thing. */
export function fold(text) {
  const src = String(text ?? '');
  let out = '';
  for (const ch of src) out += foldChar(ch);
  return out;
}
/** `fold` (or, with `digits`, only the digits) plus where each folded character came from in the original. */
function foldMap(text, digits = false) {
  const src = String(text ?? '');
  let s = '';
  const from = [], to = [];
  for (let i = 0; i < src.length;) {
    const ch = String.fromCodePoint(src.codePointAt(i));
    const f = digits ? (/\d/.test(ch) ? ch : '') : foldChar(ch);
    for (let k = 0; k < f.length; k++) { from.push(i); to.push(i + ch.length); }
    s += f; i += ch.length;
  }
  return { s, from, to };
}
const onlyDigits = (text) => String(text ?? '').replace(/\D/g, '');
/** The digits of a word that is written like a number, phone or amount ("+44 113-496", "$2,500"), else null. */
function digitsOf(word) {
  if (!/^[\d\s+().,\-/$€£₹¥]+$/.test(word)) return null;
  const d = onlyDigits(word);
  return d.length >= 3 ? d : null;
}

// ---------- the query ----------
const PLACE = ['place', 'region', 'address', 'postcode', 'country', 'foundNear'];
const SCOPES = {
  name: ['name'], business: ['name'],
  industry: ['industry', 'category'], category: ['industry', 'category'],
  city: PLACE, place: PLACE, location: PLACE, area: PLACE, address: PLACE, region: PLACE, country: ['country'],
  phone: ['phone'], tel: ['phone'], mobile: ['phone'],
  email: ['email'], mail: ['email'],
  site: ['website', 'condition'], website: ['website', 'condition'], web: ['website', 'condition'], domain: ['website'],
  tag: ['tag'], tags: ['tag'],
  stage: ['status'], status: ['status'],
  note: ['note'], notes: ['note'],
  contact: ['contact'], history: ['note', 'contact'],
  value: ['deal'], deal: ['deal'], price: ['deal'],
  followup: ['followUp'], 'follow-up': ['followUp'], follow: ['followUp'], due: ['followUp'],
  source: ['source'], search: ['source'],
  social: ['social'], saved: ['saved'], contacted: ['lastContacted'],
  potential: ['class'], class: ['class'],
};
const NUMBERS = { value: 'dealValue', deal: 'dealValue', price: 'dealValue', score: 'score', rating: 'rating', reviews: 'reviewCount' };
const HAS = {
  email: (l) => l.email != null && l.email !== '', phone: (l) => l.phone != null && l.phone !== '',
  website: (l) => Boolean(l.website), site: (l) => Boolean(l.website),
  tag: (l) => (l.tags || []).length > 0, tags: (l) => (l.tags || []).length > 0,
  value: (l) => l.dealValue != null, deal: (l) => l.dealValue != null, price: (l) => l.dealValue != null,
  followup: (l) => Boolean(l.followUpDate), 'follow-up': (l) => Boolean(l.followUpDate),
  social: (l) => Object.values(l.social || {}).some(Boolean),
  rating: (l) => l.rating != null,
  note: (l, h) => h.some((a) => a.type === 'note'), notes: (l, h) => h.some((a) => a.type === 'note'),
  contact: (l, h) => Boolean(l.lastContactedAt) || h.some((a) => a.type === 'contact'),
};
const CMP = { '>': (a, b) => a > b, '>=': (a, b) => a >= b, '<': (a, b) => a < b, '<=': (a, b) => a <= b, '=': (a, b) => a === b };

/**
 * Split what the user typed into terms. Each term is one of
 *   { kind: 'text', text, digits, keys, negate }   a word or "phrase"; `keys` limits it to some details
 *   { kind: 'has', test, negate }                  has:email, no:phone
 *   { kind: 'number', prop, op, value, negate }    value>5000
 */
export function parseQuery(query) {
  const terms = [];
  for (const raw of String(query ?? '').match(/-?(?:[a-z-]+:)?"[^"]*"?|\S+/gi) || []) {
    let token = raw, negate = false;
    if (token.length > 1 && token.startsWith('-') && !/^-[\d.,]+$/.test(token)) { negate = true; token = token.slice(1); }
    const num = /^([a-z]+)(>=|<=|>|<|=|:)\$?(\d[\d,]*(?:\.\d+)?)([km]?)$/i.exec(token);
    if (num && NUMBERS[num[1].toLowerCase()] && !(num[2] === ':' && NUMBERS[num[1].toLowerCase()] === 'dealValue')) {
      const value = Number(num[3].replace(/,/g, '')) * ({ k: 1e3, m: 1e6 }[num[4].toLowerCase()] || 1);
      terms.push({ kind: 'number', prop: NUMBERS[num[1].toLowerCase()], op: num[2] === ':' ? '=' : num[2], value, negate });
      continue;
    }
    const scoped = /^([a-z-]+):(.+)$/i.exec(token);
    const scope = scoped?.[1].toLowerCase();
    const unquote = (t) => t.replace(/^"|"$/g, '');
    if (scoped && (scope === 'has' || scope === 'no')) {
      const test = HAS[fold(unquote(scoped[2]))];
      if (test) { terms.push({ kind: 'has', test, negate: (scope === 'no') !== negate }); continue; }
    }
    const keys = scoped && SCOPES[scope] ? SCOPES[scope] : null;
    const text = fold(unquote(keys ? scoped[2] : token)).replace(/ +/g, ' ').trim();
    if (text) terms.push({ kind: 'text', text, digits: digitsOf(text), keys, negate });
  }
  return terms;
}
/** The words to highlight on a card: the plain and scoped words of a query, not the excluded ones. */
export const needles = (terms) => terms.filter((t) => t.kind === 'text' && !t.negate);

// ---------- the details of a lead ----------
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** A date in every way someone might type it: "30 Dec 2026" to show, plus 2026-12-30, 30/12/2026 and the month's name. */
function dateText(iso) {
  if (!iso) return null;
  const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(iso);
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const [y, m, day] = dayOnly ? iso.split('-').map(Number) : [d.getFullYear(), d.getMonth() + 1, d.getDate()];
  const p = (n) => String(n).padStart(2, '0');
  return { show: `${day} ${MONTHS[m - 1].slice(0, 3)} ${y}`, also: `${y}-${p(m)}-${p(day)} ${p(day)}/${p(m)}/${y} ${day} ${MONTHS[m - 1]} ${y}` };
}
const money = (v, currency) => {
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(v); } catch { return `${Number(v).toLocaleString('en-US')} ${currency}`; }
};
let regionNames;
const countryName = (code) => {
  try { regionNames ||= new Intl.DisplayNames(['en'], { type: 'region' }); return regionNames.of(code); } catch { return null; }
};
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/**
 * Every searchable detail of one pipeline lead, in the order a matching detail is shown on its card.
 * Each is { key, label, text, also, digits, onCard }: `text` is what is shown, `also` is extra wording that
 * matches too (a date typed another way, a status id), `digits` is matched by number-like words,
 * and `onCard` says the pipeline card already displays it.
 */
export function leadFields(lead, { history = [], currency = 'USD', today = new Date().toISOString().slice(0, 10) } = {}) {
  const out = [];
  const add = (key, label, text, extra = {}) => { if (text != null && String(text).trim() !== '') out.push({ key, label, text: String(text), also: '', digits: '', onCard: false, ...extra }); };
  const status = LEAD_STATUSES.find((s) => s.id === lead.status);
  const place = lead.city || lead.foundNear?.split(',')[0];

  add('name', 'Name', lead.name, { onCard: true });
  add('industry', 'Industry', lead.industry, { onCard: true });
  add('place', 'City', place, { onCard: true });
  add('status', 'Stage', status?.label || lead.status, { also: lead.status, onCard: true });
  if (lead.dealValue != null) {
    const cur = lead.currency || currency;
    add('deal', lead.status === 'won' ? 'Won price' : 'Deal value', money(lead.dealValue, cur), { also: `${lead.dealValue} ${Number(lead.dealValue).toLocaleString('en-US')} ${cur}`, digits: String(Math.round(lead.dealValue)), onCard: true });
  }
  const due = dateText(lead.followUpDate);
  if (due) {
    const when = lead.followUpDate < today ? 'overdue due' : lead.followUpDate === today ? 'today due' : lead.followUpDate === addDays(today, 1) ? 'tomorrow upcoming' : 'upcoming';
    add('followUp', 'Follow-up', `Follow up ${due.show}`, { also: `${due.also} ${when}`, onCard: true });
  }

  add('email', 'Email', lead.email);
  add('phone', 'Phone', lead.phone, { also: lead.phoneE164 || '', digits: `${onlyDigits(lead.phone)} ${onlyDigits(lead.phoneE164)}` });
  add('website', 'Website', lead.website || lead.websiteDomain, { also: lead.websiteDomain || '' });
  for (const tag of lead.tags || []) add('tag', 'Tag', tag);
  if (lead.category && fold(lead.category) !== fold(lead.industry)) add('category', 'Category', lead.category);
  add('address', 'Address', lead.address);
  add('region', 'Region', lead.region);
  add('postcode', 'Postcode', lead.postalCode, { also: String(lead.postalCode ?? '').replace(/\s/g, '') });
  if (lead.countryCode) add('country', 'Country', countryName(lead.countryCode) || lead.countryCode, { also: lead.countryCode });
  if (lead.foundNear && lead.foundNear !== place) add('foundNear', 'Found near', lead.foundNear);
  for (const a of history) {
    const at = dateText(a.createdAt);
    add(a.type === 'note' ? 'note' : 'contact', a.type === 'note' ? 'Note' : 'Contact', a.content, { also: `${a.channel || ''} ${at ? `${at.show} ${at.also}` : ''}` });
  }
  add('source', 'Lead source', lead.sourceSearch || (lead.source === 'manual' ? 'Saved manually' : null));
  add('condition', 'Website', SITE_CONDITIONS[lead.siteCondition]);
  add('class', 'Potential', CLASSES.find((c) => c.id === lead.scoreClass)?.label);
  for (const p of PLATFORMS) add('social', p.label, lead.social?.[p.id], { also: p.label });
  const saved = dateText(lead.createdAt), contacted = dateText(lead.lastContactedAt);
  if (saved) add('saved', 'Saved', saved.show, { also: saved.also });
  if (contacted) add('lastContacted', 'Last contacted', contacted.show, { also: contacted.also });
  return out;
}

// ---------- matching ----------
/** Prepare a lead for matching: its details, folded once. `history` is its notes and contact entries, if loaded. */
export function indexLead(lead, opts = {}) {
  const fields = leadFields(lead, opts).map((f) => ({ ...f, f: fold(f.text), x: fold(f.also) }));
  return { lead, history: opts.history || [], fields };
}

function fieldMatches(field, term) {
  if (term.keys && !term.keys.includes(field.key)) return false;
  if (field.key === 'status' && term.keys) {
    // "stage:interested" must not also bring "Not interested": an exact stage name wins over a part of one.
    const exact = LEAD_STATUSES.filter((s) => fold(s.label) === term.text || s.id === term.text);
    if (exact.length) return exact.some((s) => s.id === field.also);
  }
  if (field.f.includes(term.text) || field.x.includes(term.text)) return true;
  if (!term.digits || !field.digits) return false;
  const local = term.digits.replace(/^0+/, ''); // "0113 496" is written +44 113 496 in the international form
  return field.digits.includes(term.digits) || (local.length >= 3 && local !== term.digits && field.digits.includes(local));
}

/**
 * Does a lead match every term? Returns null when it does not, otherwise { hits }: the details that matched
 * and are NOT already visible on the card (a line of a note, the email), one per word at most, three in all.
 */
export function matchLead(entry, terms) {
  const hits = [];
  for (const term of terms) {
    if (term.kind === 'has') { if (Boolean(term.test(entry.lead, entry.history)) === term.negate) return null; continue; }
    if (term.kind === 'number') {
      const v = entry.lead[term.prop];
      if ((v != null && CMP[term.op](Number(v), term.value)) === term.negate) return null;
      continue;
    }
    const found = entry.fields.filter((f) => fieldMatches(f, term));
    if (term.negate) { if (found.length) return null; continue; }
    if (!found.length) return null;
    if (!found.some((f) => f.onCard || hits.includes(f))) hits.push(found[0]); // a detail already listed explains this word too
  }
  return { hits: hits.slice(0, 3).map(({ key, label, text }) => ({ key, label, text })) };
}

/**
 * Search pipeline leads. `history` maps a lead id to its notes and contact entries (omit it until it has loaded).
 * Returns a Map of leadId -> { hits } for the leads that match; every lead matches an empty query.
 */
export function searchLeads(leads, query, { history = {}, currency, today } = {}) {
  const terms = Array.isArray(query) ? query : parseQuery(query);
  const out = new Map();
  for (const lead of leads) {
    const m = terms.length ? matchLead(indexLead(lead, { history: history[lead.leadId] || [], currency, today }), terms) : { hits: [] };
    if (m) out.set(lead.leadId, m);
  }
  return out;
}

// ---------- showing a match ----------
/**
 * Cut a text into [{ text, hit }] pieces with the searched words marked. A long text (a note) is trimmed to
 * about `max` characters around its first match.
 */
export function highlight(text, words, max = 0) {
  let src = String(text ?? '');
  const find = (s) => {
    const ranges = [];
    const plain = foldMap(s);
    let numeric = null;
    for (const w of words) {
      let found = false;
      for (let i = plain.s.indexOf(w.text); i !== -1; i = plain.s.indexOf(w.text, i + w.text.length)) { ranges.push([plain.from[i], plain.to[i + w.text.length - 1]]); found = true; }
      if (found || !w.digits) continue;
      numeric ||= foldMap(s, true);
      for (const d of [w.digits, w.digits.replace(/^0+/, '')]) {
        const i = d.length >= 3 ? numeric.s.indexOf(d) : -1;
        if (i !== -1) { ranges.push([numeric.from[i], numeric.to[i + d.length - 1]]); break; }
      }
    }
    return ranges.sort((a, b) => a[0] - b[0]);
  };
  let ranges = find(src);
  if (max && src.length > max) {
    let start = Math.max(0, (ranges[0]?.[0] ?? 0) - Math.round(max / 3));
    if (start > 0) { const space = src.indexOf(' ', start); if (space !== -1 && space < (ranges[0]?.[0] ?? 0)) start = space + 1; }
    const end = Math.min(src.length, start + max);
    src = `${start > 0 ? '…' : ''}${src.slice(start, end).trim()}${end < src.length ? '…' : ''}`;
    ranges = find(src);
  }
  const parts = [];
  let at = 0;
  for (const [a, b] of ranges) {
    if (b <= at) continue;
    const from = Math.max(a, at);
    if (from > at) parts.push({ text: src.slice(at, from), hit: false });
    parts.push({ text: src.slice(from, b), hit: true });
    at = b;
  }
  if (at < src.length) parts.push({ text: src.slice(at), hit: false });
  return parts;
}
