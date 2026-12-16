import dns from 'node:dns/promises';
import net from 'node:net';

export class ProviderError extends Error {
  constructor(message, { status = null, code = 'provider_error', retryable = false, detail = null } = {}) {
    super(message);
    this.status = status; this.code = code; this.retryable = retryable; this.detail = detail;
  }
}

export const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new ProviderError('Cancelled', { code: 'cancelled' }));
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new ProviderError('Cancelled', { code: 'cancelled' })); }, { once: true });
});

/** Serialises calls so they are at least `minIntervalMs` apart (provider rate limits). */
export class Throttle {
  constructor(minIntervalMs) { this.min = minIntervalMs; this.next = 0; this.chain = Promise.resolve(); }
  wait(signal) {
    const run = async () => {
      const delay = this.next - Date.now();
      if (delay > 0) await sleep(delay, signal);
      this.next = Date.now() + this.min;
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => {});
    return p;
  }
}

/**
 * fetch with a timeout, bounded retries and exponential backoff.
 * Retries network errors and 429/5xx; honours Retry-After. Never retries other 4xx.
 */
export async function fetchRetry(url, init = {}, { retries = 3, timeoutMs = 25000, baseDelayMs = 1000, signal = null, onRetry = null } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) throw new ProviderError('Cancelled', { code: 'cancelled' });
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const res = await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      if (res.status === 429 || res.status >= 500) {
        const retryAfter = Number(res.headers.get('retry-after'));
        lastError = new ProviderError(`Upstream responded ${res.status}`, { status: res.status, retryable: true, code: res.status === 429 ? 'rate_limited' : 'upstream_error' });
        await res.arrayBuffer().catch(() => {});
        if (attempt < retries) {
          const delay = Math.min(60000, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : baseDelayMs * 2 ** attempt);
          onRetry?.(attempt + 1, lastError, delay);
          await sleep(delay, signal);
          continue;
        }
        throw lastError;
      }
      return res;
    } catch (err) {
      if (err instanceof ProviderError && !err.retryable) throw err;
      if (signal?.aborted) throw new ProviderError('Cancelled', { code: 'cancelled' });
      lastError = err instanceof ProviderError ? err : new ProviderError(err.name === 'TimeoutError' ? 'Request timed out' : `Network error: ${err.cause?.code || err.message}`, { retryable: true, code: 'network' });
      if (attempt < retries) {
        const delay = baseDelayMs * 2 ** attempt;
        onRetry?.(attempt + 1, lastError, delay);
        await sleep(delay, signal);
        continue;
      }
    }
  }
  throw lastError;
}

// ---- SSRF protection: website audits must never reach private networks ----
function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateAddress(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}
export async function assertPublicUrl(rawUrl) {
  const u = new URL(rawUrl);
  if (!['http:', 'https:'].includes(u.protocol)) throw new ProviderError('Unsupported URL scheme', { code: 'blocked_url' });
  if (process.env.ALLOW_PRIVATE_HOSTS === 'true') return u;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) throw new ProviderError('Private host', { code: 'blocked_url' });
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => { throw new ProviderError('Domain does not resolve', { code: 'dns' }); });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new ProviderError('Private or unresolvable host', { code: 'blocked_url' });
  return u;
}

/** Run `worker` over `items` with bounded concurrency; never rejects. */
export async function pool(items, concurrency, worker) {
  let i = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (i < items.length) { const idx = i++; try { await worker(items[idx], idx); } catch { /* handled by worker */ } }
  });
  await Promise.all(runners);
}
