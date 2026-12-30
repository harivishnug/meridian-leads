// How and when to approach a business, worked out from what is on record. These are rules of thumb,
// not facts about the owner: every suggestion carries the evidence it rests on.
import { getCategory } from '../shared/taxonomy.js';
import { platformLabel } from '../shared/constants.js';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const OSM_DAY = { su: 0, mo: 1, tu: 2, we: 3, th: 4, fr: 5, sa: 6 };
const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

// Trades whose owners are out on jobs during the day, and businesses with a service rush to avoid.
const ON_SITE = new Set(['home_improvement', 'home_specialty', 'painting', 'roofing', 'hvac', 'plumbing', 'electrical', 'landscaping', 'cleaning', 'pressure_washing', 'construction', 'moving', 'auto_detailing']);
const FOOD = new Set(['restaurants']);

function clock(h, m, ap) {
  let hour = Number(h);
  if (ap) { const pm = /p/i.test(ap); if (pm && hour < 12) hour += 12; if (!pm && hour === 12) hour = 0; }
  return hour * 60 + Number(m || 0);
}

/**
 * Opening hours as { dayIndex: [openMinute, closeMinute] } from either format on record:
 * Google's "Monday: 8 AM–6 PM" lines or OpenStreetMap's "Mo-Fr 08:00-17:00; Sa 09:00-12:00".
 * Days that are closed or cannot be read are left out. Returns null when nothing could be read.
 */
export function parseHours(hours) {
  if (!Array.isArray(hours) || !hours.length) return null;
  const out = {};
  for (const line of hours.map(String)) {
    const named = /^\s*(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\s*:\s*(.+)$/i.exec(line);
    if (named) {
      const day = DAYS.findIndex((d) => d.toLowerCase() === named[1].toLowerCase());
      if (/24 hours/i.test(named[2])) { out[day] = [0, 24 * 60]; continue; }
      const t = /(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?\s*[–—-]\s*(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?/i.exec(named[2]);
      if (!t) continue;
      const close = clock(t[4], t[5], t[6]);
      // "8–6 PM" style: an opening time without AM/PM takes the closing one only when that keeps it before closing.
      let open = clock(t[1], t[2], t[3]);
      if (!t[3] && t[6] && clock(t[1], t[2], t[6]) < close) open = clock(t[1], t[2], t[6]);
      if (close > open) out[day] = [open, close];
      continue;
    }
    for (const rule of line.split(';')) {
      if (/\b(off|closed)\b/i.test(rule)) continue;
      const t = /(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/.exec(rule);
      if (!t) continue;
      const span = [Number(t[1]) * 60 + Number(t[2]), Number(t[3]) * 60 + Number(t[4])];
      if (span[1] <= span[0]) continue;
      const spec = rule.slice(0, t.index).toLowerCase();
      const days = new Set();
      for (const m of spec.matchAll(/\b(mo|tu|we|th|fr|sa|su)\b(?:\s*-\s*\b(mo|tu|we|th|fr|sa|su)\b)?/g)) {
        const from = OSM_DAY[m[1]], to = m[2] ? OSM_DAY[m[2]] : from;
        for (let d = from; ; d = (d + 1) % 7) { days.add(d); if (d === to) break; }
      }
      if (!days.size && !spec.trim()) for (let d = 0; d < 7; d++) days.add(d); // "08:00-17:00" alone means every day
      for (const d of days) if (!out[d]) out[d] = span;
    }
  }
  return Object.keys(out).length ? out : null;
}

/** The most common weekday opening span, or null. */
function weekdaySpan(parsed) {
  const spans = [1, 2, 3, 4, 5].map((d) => parsed?.[d]).filter(Boolean);
  if (!spans.length) return null;
  const count = new Map();
  for (const s of spans) count.set(s.join('-'), (count.get(s.join('-')) || 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1])[0][0].split('-').map(Number);
}

function bestTime(b) {
  const cat = getCategory(b.industry_id)?.id || null;
  const span = weekdaySpan(parseHours(b.hours));
  const basis = span ? `Open ${hhmm(span[0])}–${hhmm(span[1])} on weekdays, their local time` : 'No opening hours on record, so this is the usual pattern for this kind of business';
  if (FOOD.has(cat)) return { text: 'Tuesday to Thursday, 14:30–16:30, between lunch and dinner service', basis };
  if (ON_SITE.has(cat)) {
    const open = span ? span[0] : 8 * 60;
    return { text: `Weekdays ${hhmm(Math.max(open - 30, 6 * 60 + 30))}–${hhmm(open + 60)}, before the day’s jobs start, or after ${hhmm(span ? Math.min(span[1], 17 * 60) : 16 * 60 + 30)}`, basis };
  }
  const open = span ? span[0] : 9 * 60, close = span ? span[1] : 17 * 60;
  const from = Math.min(open + 60, close - 120), to = Math.min(from + 90, close - 30);
  return { text: `Tuesday to Thursday, ${hhmm(from)}–${hhmm(to)}, once the morning rush is over`, basis };
}

/**
 * @param b       business row with JSON columns parsed
 * @param signals activitySignals(b)
 * @returns {{ channel, alternatives, bestTime }} — `channel` is null when no way to reach the business is on record.
 */
export function approachFor(b, signals) {
  const social = b.social || {}, via = b.social_via || {};
  const a = b.analysis?.ok ? b.analysis : null;
  const cat = getCategory(b.industry_id)?.id || null;
  const noSite = !b.has_website;
  const repliesOnline = signals.replies && signals.replies.replied / signals.replies.of >= 0.5;
  const options = [];
  const add = (id, label, target, points, why) => options.push({ id, label, target, points, why: why.filter(Boolean) });

  if (a?.extracted?.whatsapp) add('whatsapp', 'WhatsApp', a.extracted.whatsapp, 70, ['Their own website invites customers to message on WhatsApp']);
  if (b.email) {
    add('email', 'Email', b.email, 55 + (repliesOnline ? 12 : 0) + (signals.marketing?.analytics.length || signals.marketing?.ads.length ? 6 : 0) + (ON_SITE.has(cat) ? -8 : 6), [
      `A public email address is ${b.email_source === 'website' ? 'on their website' : 'on record'}`,
      repliesOnline && 'The owner answers reviews in writing, so written contact tends to get read',
      !ON_SITE.has(cat) && 'Desk-based businesses usually read email during the day',
    ]);
  }
  if (b.phone) {
    add('phone', 'Phone call', b.phone, 50 + (ON_SITE.has(cat) ? 14 : 0) + (!b.email && !Object.keys(social).length ? 10 : 0), [
      'A business phone number is listed',
      ON_SITE.has(cat) && 'Trades take most of their enquiries by phone',
      !b.email && !Object.keys(social).length && 'No email or social profile was found, so the phone is the only direct line',
    ]);
  }
  for (const p of ['instagram', 'facebook']) {
    if (!social[p]) continue;
    const unsure = via[p] === 'web_search_likely';
    add(p, `${platformLabel(p)} message`, social[p], 40 + (noSite ? 30 : 0) + (b.site_condition === 'social_only' ? 8 : 0) - (unsure ? 20 : 0), [
      noSite ? `With no website, ${platformLabel(p)} is where this business shows its work and talks to customers` : `Has a profile on ${platformLabel(p)}`,
      unsure && 'The profile was found by web search: check it is the right business first',
    ]);
  }
  if (a?.extracted?.hasContactForm && !b.email) add('form', 'Website contact form', b.website, 32, ['The website has an enquiry form and no email address is public']);

  options.sort((x, y) => y.points - x.points);
  const strip = ({ points, ...o }) => o;
  return { channel: options[0] ? strip(options[0]) : null, alternatives: options.slice(1, 4).map(strip), bestTime: bestTime(b) };
}
