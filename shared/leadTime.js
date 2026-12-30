// Shared between the API and the web app: how a moment is written on the pipeline board.
// Pure functions only. Every time is shown twice, in Indian time and in the lead's own time zone.

export const IST = 'Asia/Kolkata';

const formats = new Map();
function format(timeZone, locale = 'en-GB') {
  const key = `${locale}|${timeZone}`;
  if (!formats.has(key)) {
    let f = null;
    try { f = new Intl.DateTimeFormat(locale, { timeZone, day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h12', timeZoneName: 'short' }); } catch { /* not a time zone this runtime knows */ }
    formats.set(key, f);
  }
  return formats.get(key);
}
const parts = (iso, timeZone, locale) => {
  const f = format(timeZone, locale), d = new Date(iso);
  if (!f || !iso || Number.isNaN(d.getTime())) return null;
  return Object.fromEntries(f.formatToParts(d).map((p) => [p.type, p.value]));
};

/** A moment as DD/MM/YY HH:MM AM/PM in a time zone, or null when the moment or the zone cannot be read. */
export function stamp(iso, timeZone = IST) {
  const p = parts(iso, timeZone);
  return p && `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute} ${String(p.dayPeriod).toUpperCase()}`;
}

/** The short name of a zone at that moment: "IST", "GMT", "BST", "EST", or an offset such as "GMT+4" when it has none. */
export function zoneName(iso, timeZone) {
  if (timeZone === IST) return 'IST';
  let offset = null;
  for (const locale of ['en-GB', 'en-US', 'en-AU', 'en-CA']) {
    const name = parts(iso, timeZone, locale)?.timeZoneName;
    if (!name) return null;
    if (!/^(GMT|UTC)[+\-−]/.test(name)) return name;
    offset ??= name;
  }
  return offset;
}

/**
 * The two readings of one moment: Indian time, and the lead's time when its zone is known and its clock
 * differs from India's at that moment. `{ ist, local, zone }`, where `local` and `zone` are null otherwise.
 */
export function bothTimes(iso, timeZone) {
  const ist = stamp(iso, IST);
  const local = timeZone && timeZone !== IST ? stamp(iso, timeZone) : null;
  if (!ist || !local || local === ist) return { ist, local: null, zone: null };
  return { ist, local, zone: zoneName(iso, timeZone) };
}

/** How long a lead stayed in a stage, in words: "under a minute", "45 min", "3 h", "12 days". */
export function stayed(fromIso, toIso) {
  const ms = new Date(toIso) - new Date(fromIso);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const min = Math.floor(ms / 60e3);
  if (min < 1) return 'under a minute';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? '1 day' : `${d} days`;
}
