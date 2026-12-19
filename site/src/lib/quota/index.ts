// The database and the file storage, for the whole site: nothing else may touch env.DB or env.MEDIA (tests/quota.test.ts
// checks the source for it), so that nothing reads or writes past what Cloudflare's plan includes. See ledger.ts.

import { AsyncLocalStorage } from 'node:async_hooks';
import { env, waitUntil } from 'cloudflare:workers';
import type { Scope } from './ledger';
import { Meter, meteredBucket, meteredDb, type Gate, type Visit } from './meter';

export type { Scope } from './ledger';
export { quotaError, QuotaError } from './meter';

/** The one account (src/quota.ts), near the database. */
export const quota = () => env.QUOTA.get(env.QUOTA.idFromName('main'), { locationHint: 'apac' });

const meter = new Meter({ ask: (m) => quota().settle(m), defer: (p) => waitUntil(p) });
const visits = new AsyncLocalStorage<Visit>();

/** The request being answered. Work that has lost track of its request is the site's own. */
const visit = (): Visit => visits.getStore() ?? meter.visit('site');

/** Run a request or a scheduled job as `scope`'s (worker.ts, processor.ts). */
export function asScope<R>(scope: Scope, run: () => R): R {
  return visits.run(meter.visit(scope), run);
}

/** Count a request to the Worker (by sampling). */
export function countRequest(scope: Scope): void {
  meter.request(scope);
}

const asking = (): Gate => {
  const v = visit();
  return { admit: () => meter.admit(v), spent: (rows, written) => meter.spent(v, rows, written), failed: () => meter.failed(v) };
};
const counting = (): Gate => {
  const { scope } = visit();
  return { admit: async () => {}, spent: (rows, written) => meter.looked(scope, rows, written), failed: () => {} };
};

const nearest = () => env.DB.withSession('first-unconstrained');

/** The database itself (the primary): the admin, writes, scheduled work. */
export const db = (): D1Database => meteredDb(env.DB, asking);

/**
 * The public site's reads: from the copy of the database nearest the visitor (D1 read replication, turned on
 * for the database in Cloudflare), so a page rendered in Europe or America does not wait on Asia for every
 * query. A copy may trail the admin's last change by a moment. Writes (e.g. tags read while a page renders)
 * still go to the primary (db()); without replication this is simply the database.
 */
export const publicDb = (): D1Database => meteredDb(env.DB, asking, nearest());

/**
 * For the few rows looked up by key that pages kept at the edge, songs already playing and the admin's sign-in depend
 * on: counted but never refused, so those go on when the day's quota is used up. Only for queries that read a handful
 * of rows whatever a visitor sends: what they can add up to is bounded by the requests a month may have.
 */
export const lookupDb = (from: 'nearest' | 'primary' = 'nearest'): D1Database => meteredDb(env.DB, counting, from === 'nearest' ? nearest() : undefined);

/** Stored files (R2). */
export const media = (): R2Bucket => meteredBucket(env.MEDIA, (kind) => meter.file(visit().scope, kind));
