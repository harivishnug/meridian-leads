// The timer behind scheduled re-runs. It only works while the server is running: a run that came due
// while the server was stopped starts on the first check after it is back.
import { log } from './log.js';
import { rerunSearch, isRunning } from './pipeline.js';
import { runDueSchedules } from './watch.js';

const CHECK_EVERY_MS = 10 * 60e3;
let checking = false;

export async function checkSchedules() {
  if (checking) return 0;
  checking = true;
  try {
    const started = await runDueSchedules({ run: (userId, searchId) => rerunSearch(userId, searchId, { scheduled: true }), busy: isRunning });
    if (started) log('info', 'search', `${started} scheduled search${started === 1 ? '' : 'es'} started`);
    return started;
  } catch (err) {
    log('error', 'search', `Scheduled searches could not be checked: ${err.message}`);
    return 0;
  } finally { checking = false; }
}

export function startScheduler() {
  setTimeout(checkSchedules, 60e3).unref();
  setInterval(checkSchedules, CHECK_EVERY_MS).unref();
}
