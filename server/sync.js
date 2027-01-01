// Keeping several server processes in step.
//
// Each process serves an account from its own in-memory copy of that account's collections (see store.js). That is
// exact while one process does all the writing. It stops being exact when there are several: the copy hosted on
// Vercel runs a few at once, and it shares the database with the server on your own machine. A lead saved by one
// process was unknown to the others, which then showed the business as not saved and refused the next status
// change ("Business not found": the lead could not be created because it already existed).
//
// So the account's profile document carries two stamps, and every request starts by comparing them with what this
// process last saw (one small read):
//   inbox_rev  moves when a search is shared with the account. The cached searches and businesses are re-read.
//   leads_rev  moves when a lead is saved, changed or removed. Only the leads touched since the last look are
//              read again: those with a newer `updated_at`, and the removals noted in lead_removals.
// A process does not skip its own stamps. Another process may have written one just before it, and the stamp only
// holds the latest, so the process looks (two small queries) rather than assume nothing else happened.
import { C, now, newId, pullShared } from './store.js';
import { log } from './log.js';
import { IS_TEST, SERVERLESS } from './config.js';

// On Vercel the next request is often answered by a different process, so each one looks. A server that stays
// running looks at most once a minute: pages refresh every few seconds while a search runs, and each look is a
// database read. There, a change made elsewhere shows up within a minute.
const CHECK_MS = IS_TEST || SERVERLESS ? 0 : 60e3;
// Leads are re-read from a little before the last look, in case the clocks of two machines disagree.
const CLOCK_SLACK_MS = 2 * 60e3;

const seen = new Map();    // uid -> { inbox, leads, at, since }: the stamps at the last look, and when that was
const looking = new Map(); // uid -> the look in progress, shared by requests that arrive together

/** Bring this process's copy of an account up to date with what other processes wrote. Never fails a request. */
export function syncAccount(userId) {
  const known = seen.get(userId);
  if (known && Date.now() - known.at < CHECK_MS) return Promise.resolve();
  if (!looking.has(userId)) looking.set(userId, look(userId, known).finally(() => looking.delete(userId)));
  return looking.get(userId);
}

async function look(userId, known) {
  const since = now();
  let profile;
  try { profile = await C.users().get(userId); } catch { return; } // best effort: the page still loads
  const next = { inbox: profile?.inbox_rev ?? null, leads: profile?.leads_rev ?? null, at: Date.now(), since };
  // A process that has never looked cannot tell what it missed, unless there has never been anything to miss.
  if (known ? known.inbox !== next.inbox : next.inbox !== null) {
    try {
      await pullShared(userId); // with search data kept on this machine, a delivery from elsewhere is still in the database
      C.searches(userId).expire(); C.businesses(userId).expire();
    } catch (err) {
      log('warn', 'share', `Shared searches could not be fetched: ${err.message}`, null, userId);
      next.inbox = known?.inbox ?? null; // tried again on the next look
    }
  }
  if (known ? known.leads !== next.leads : next.leads !== null) {
    try { await refreshLeads(userId, known?.since); } catch (err) {
      log('warn', 'crm', `Leads changed elsewhere could not be fetched: ${err.message}`, null, userId);
      next.leads = known?.leads ?? null;
    }
  }
  seen.set(userId, next);
}

async function refreshLeads(userId, since) {
  const leads = C.leads(userId);
  if (!leads.loaded) return;                 // nothing in memory yet: the first read fetches all of it
  if (!since) { leads.expire(); return; }    // in memory, but this process cannot tell from when: read it again
  const from = new Date(Date.parse(since) - CLOCK_SLACK_MS).toISOString();
  const mine = leads.watch();
  let changed, removed;
  try {
    [changed, removed] = await Promise.all([leads.query({ where: [['updated_at', '>', from]] }), C.leadRemovals(userId).query({ where: [['at', '>', from]] })]);
  } catch (err) { leads.unwatch(mine); throw err; }
  const present = new Set(changed.map((l) => l.id)); // removed and saved again since: it is a lead
  leads.absorb(changed, removed.map((r) => r.id).filter((id) => !present.has(id)), mine);
}

/** Tell other processes that this account's leads changed. Call it after the change has been written. */
export async function stampLeads(userId, removedIds = []) {
  try {
    const at = now();
    for (const id of removedIds) await C.leadRemovals(userId).set(id, { at });
    await C.users().update(userId, { leads_rev: newId() });
  } catch (err) {
    log('warn', 'crm', `Other servers could not be told that a lead changed: ${err.message}`, null, userId);
  }
}

/** A search was delivered to `userId` by this process: stamp it for the others. This one already has it. */
export async function stampInbox(userId, rev) {
  await C.users().update(userId, { inbox_rev: rev });
  const known = seen.get(userId);
  seen.set(userId, { leads: null, since: null, ...known, inbox: rev, at: known?.at ?? 0 });
}
