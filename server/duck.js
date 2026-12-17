// One shared in-process DuckDB connection for the open datasets (Overture Maps, Foursquare OS Places).
// DuckDB reads only the parts of the remote Parquet files a query needs. Queries run one at a time.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { ProviderError } from './http.js';

export const sqlStr = (v) => `'${String(v).replace(/'/g, "''")}'`;

let connPromise = null;
let chain = Promise.resolve();

async function connect() {
  if (!connPromise) {
    connPromise = (async () => {
      let duck;
      try { duck = await import('@duckdb/node-api'); } catch (err) { throw new ProviderError(`The DuckDB engine could not be loaded (${err.message}). Run "npm install" again.`, { code: 'engine_missing' }); }
      const instance = await duck.DuckDBInstance.create(':memory:');
      const conn = await instance.connect();
      const extDir = path.join(DATA_DIR, 'duckdb');
      fs.mkdirSync(extDir, { recursive: true });
      await conn.run(`SET extension_directory=${sqlStr(extDir)}`);
      await conn.run("SET memory_limit='1500MB'; SET threads=4;");
      try { await conn.run('LOAD httpfs'); } catch { await conn.run('INSTALL httpfs'); await conn.run('LOAD httpfs'); }
      await conn.run("SET s3_region='us-west-2'; SET s3_url_style='path';");
      // The public mirror of Foursquare OS Places lives on its own S3-compatible endpoint (anonymous access).
      await conn.run("CREATE SECRET IF NOT EXISTS fsq_mirror (TYPE S3, PROVIDER CONFIG, KEY_ID '', SECRET '', ENDPOINT 'data.source.coop', URL_STYLE 'path', REGION 'us-west-2', SCOPE 's3://fused')");
      const proxy = (process.env.https_proxy || process.env.HTTPS_PROXY || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
      if (proxy) await conn.run(`SET http_proxy=${sqlStr(proxy)}`);
      return conn;
    })().catch((err) => { connPromise = null; throw err; });
  }
  return connPromise;
}

/** Run a query and return rows as plain objects. `what` names the dataset in error messages. */
export async function query(sql, signal, what = 'the open dataset') {
  const run = async () => {
    if (signal?.aborted) throw new ProviderError('Cancelled', { code: 'cancelled' });
    const conn = await connect();
    const onAbort = () => { try { conn.interrupt(); } catch { /* nothing running */ } };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const reader = await conn.runAndReadAll(sql);
      return reader.getRowObjectsJson();
    } catch (err) {
      if (signal?.aborted) throw new ProviderError('Cancelled', { code: 'cancelled' });
      const msg = String(err.message || err);
      if (/HTTP|IO Error|Could not (establish|resolve)|Connection|timeout|S3|curl/i.test(msg)) throw new ProviderError(`Could not read ${what} (${msg.split('\n')[0].slice(0, 160)}). Check your internet connection and try again.`, { code: 'network', retryable: true });
      throw new ProviderError(`Query on ${what} failed: ${msg.split('\n')[0].slice(0, 200)}`, { code: 'dataset_error' });
    } finally { signal?.removeEventListener('abort', onAbort); }
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}
