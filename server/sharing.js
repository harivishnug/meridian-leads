// Sharing a search with another account.
//
// Everything an account owns lives under users/{uid}, and no request ever reads another account's data.
// Sharing keeps it that way: it SENDS A COPY. The recipient gets their own search, with its result list and the
// businesses it found, and from then on the two copies are independent (saving leads, tagging, re-running or
// deleting on one side never touches the other). Leads, notes, tags and usage are never copied.
import { C, now, parse, newId, batch, pushToCloud, pullShared } from './store.js';
import { log } from './log.js';
import { isRunning } from './pipeline.js';
import { REQUIRE_LOGIN, IS_TEST } from './config.js';

const LOCAL_ID = 'local';
const MAX_RECIPIENTS = 25;
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const person = (u) => ({ id: u.id, name: u.name || null, email: u.email });
const label = (u) => u.name || u.email;

/** The other accounts on this instance (anyone who has signed in at least once). Empty when sign-in is off. */
export async function listPeople(userId) {
  if (!REQUIRE_LOGIN) return [];
  return (await C.users().all())
    .filter((u) => u.id !== userId && u.id !== LOCAL_ID && u.email)
    .map(person)
    .sort((a, b) => label(a).localeCompare(label(b)));
}

/** Who a search came from and who it has been sent to, for the search list and detail. */
export const shareInfo = (s) => ({
  sharedBy: parse(s.shared_by), sharedAt: s.shared_at || null,
  sharedWith: Object.values(parse(s.shared_with, {})).sort((a, b) => (a.at < b.at ? 1 : -1)),
});

/** Copy one search into `to`'s workspace. Returns the id of their new search. */
async function copyInto(from, to, s, results, tasks, sourceBiz) {
  const t = now();
  const id = newId();
  const biz = C.businesses(to.id), resultsCol = C.results(to.id, id), tasksCol = C.tasks(to.id, id);

  // The recipient may already hold some of these businesses, under the same id or as another listing of the
  // same place (matched the way a search does: phone + name, then name + coordinates). Theirs is kept as it is.
  const mine = await biz.all();
  const have = new Set(mine.map((b) => b.id));
  const byPhone = new Map(), byPlace = new Map();
  const index = (b) => {
    if (b.phone_e164) byPhone.set(b.phone_e164, [...(byPhone.get(b.phone_e164) || []), b]);
    if (b.dedupe_key) byPlace.set(b.dedupe_key, b.id);
  };
  mine.forEach(index);
  const sameName = (a, b) => a === b || (a && b && (a.includes(b) || b.includes(a)));
  const match = (b) => (b.phone_e164 && byPhone.get(b.phone_e164)?.find((r) => sameName(r.name_key, b.name_key))?.id) || (b.dedupe_key && byPlace.get(b.dedupe_key)) || null;

  const out = batch();
  const flush = async (force) => { if (force || out.size >= 100) await out.commit(); }; // business documents can be large
  const placed = new Map(); // recipient business id -> its result row
  const delivered = []; // every document of this delivery, so it can also travel to another machine (see pushToCloud)
  for (const r of results) {
    const b = sourceBiz.get(r.id);
    if (!b) continue;
    let target = have.has(b.id) ? b.id : match(b);
    const isNew = !target;
    if (isNew) {
      target = b.id;
      const { id: _id, ...fields } = b;
      out.set(biz, target, { ...fields, tags: '[]', first_seen_at: t, seen_count: 1 });
      delivered.push(`${biz.path}/${target}`); // only businesses this delivery adds: theirs are never overwritten
      have.add(target); index(b);
      await flush();
    }
    const prior = placed.get(target);
    if (prior && (prior.qualified === 1 || r.qualified !== 1)) continue; // two listings of one business: keep the qualified one
    placed.set(target, { is_new: prior ? prior.is_new : isNew ? 1 : 0, stage1_pass: r.stage1_pass ?? 0, qualified: r.qualified ?? null, reject_reason: r.reject_reason ?? null, added_at: t });
  }
  for (const [bid, row] of placed) { out.set(resultsCol, bid, row); delivered.push(`${resultsCol.path}/${bid}`); await flush(); }
  for (const { id: tid, ...task } of tasks) { out.set(tasksCol, tid, task); delivered.push(`${tasksCol.path}/${tid}`); await flush(); }
  await flush(true);

  // The search document goes in last, so it only appears in the recipient's history once it is complete.
  await C.searches(to.id).set(id, {
    name: s.name, provider: s.provider, config: s.config, plan: s.plan, status: s.status, progress: s.progress, error: s.error,
    created_at: t, started_at: s.started_at, finished_at: s.finished_at,
    shared_by: JSON.stringify(person(from)), shared_at: t,
  });
  // When search data is kept on this machine, the delivery also goes to the database, where the recipient's own
  // server picks it up. The search document goes last there too.
  await pushToCloud([...delivered, `${C.searches(to.id).path}/${id}`]);
  // Tell other server instances that this account received something (see syncInbox). Written last, after the data.
  await C.users().update(to.id, { inbox_rev: id });
  inboxSeen.set(to.id, { rev: id, at: Date.now() }); // this instance's cache already has it
  log('info', 'share', `${label(from)} shared the search “${s.name}” with you`, { searchId: id, businesses: placed.size }, to.id);
  return id;
}

// A share writes into ANOTHER account's collections. When that account is served by a different server process
// (a second machine pointed at the same database), that process still holds its own cached copy of them and would
// not show the delivery until the cache aged out. So every delivery stamps the recipient's profile with a new
// `inbox_rev`, and the pages where new searches show up call syncInbox: one small read, and if the stamp moved
// (or this process has never looked), the recipient's cached searches and businesses are re-read.
// Those pages refresh every few seconds while a search runs, and each look is a database read, so the stamp is
// checked at most once a minute: a share from another machine shows up within a minute, not within seconds.
const INBOX_CHECK_MS = IS_TEST ? 0 : 60e3;
const inboxSeen = new Map(); // uid -> { rev, at }
export async function syncInbox(userId) {
  const known = inboxSeen.get(userId);
  if (known && Date.now() - known.at < INBOX_CHECK_MS) return;
  inboxSeen.set(userId, { rev: known?.rev ?? null, at: Date.now() }); // concurrent requests do not all look
  let rev;
  try { rev = (await C.users().get(userId))?.inbox_rev ?? null; } catch { return; } // best effort: the page still loads
  if (known ? known.rev !== rev : rev !== null) {
    // With search data kept on this machine, a delivery from elsewhere is still in the database: fetch it first.
    try { await pullShared(userId); } catch (err) { log('warn', 'share', `Shared searches could not be fetched: ${err.message}`, null, userId); return; }
    C.searches(userId).expire(); C.businesses(userId).expire();
  }
  inboxSeen.set(userId, { rev, at: Date.now() });
}

/** Send a copy of a search to other accounts. `from` is the signed-in user ({ id, name, email }). */
export async function shareSearch(from, searchId, userIds) {
  const s = await C.searches(from.id).get(String(searchId));
  if (!s) throw bad('Search not found.', 404);
  if (isRunning(s.id) || ['running', 'queued'].includes(s.status)) throw bad('This search is still running. Share it once it has finished, or cancel it first.');
  const wanted = [...new Set(userIds)].filter((id) => id !== from.id && id !== LOCAL_ID);
  if (!wanted.length) throw bad('Choose at least one person to share with.');
  if (wanted.length > MAX_RECIPIENTS) throw bad(`Share with up to ${MAX_RECIPIENTS} people at a time.`);
  const people = [];
  for (const id of wanted) {
    const u = await C.users().get(id);
    if (!u) throw bad('One of the selected accounts no longer exists. Reload and try again.', 404);
    people.push(person(u));
  }

  const [results, tasks, sourceBiz] = await Promise.all([C.results(from.id, s.id).all(), C.tasks(from.id, s.id).all(), C.businesses(from.id).byId()]);
  const shared = [];
  const sentTo = parse(s.shared_with, {});
  for (const to of people) {
    const copyId = await copyInto(from, to, s, results, tasks, sourceBiz);
    shared.push({ userId: to.id, searchId: copyId });
    sentTo[to.id] = { ...to, at: now() };
  }
  await C.searches(from.id).update(s.id, { shared_with: JSON.stringify(sentTo) });
  log('info', 'share', `Shared the search “${s.name}” with ${people.map(label).join(', ')}`, { searchId: s.id }, from.id);
  return { shared, ...shareInfo({ ...s, shared_with: JSON.stringify(sentTo) }) };
}
