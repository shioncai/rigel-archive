// A Worker instance's side of the account (ledger.ts): it leases rows from the Quota object before anything reads the
// database, counts what each query really read, and reports back. What it does not report (the instance is gone)
// counts as used, so the account is never below the truth by more than the queries under way.
//
// A Durable Object request is itself counted against the plan, so it is asked once for many queries: a lease serves
// every request of the instance for a few minutes, files read are reported by sampling, and an instance that has been told
// «closed» does not ask again for a while.

import type { Answer, Scope, Settlement } from './ledger.ts';

const N_ = <S extends string>(text: S): S => text; // lib/i18n.ts's marker (tests load this file on its own)

/** The site has used what it may for now, or cannot find out whether it has. `until`: when to try again (ms). */
export class QuotaError extends Error {
  readonly until: number;
  readonly unknown: boolean;
  constructor(until: number, unknown = false) {
    super(unknown ? N_('暂时无法确认网站的用量，为避免产生额外费用先不读写数据，请过一会儿再试') : N_('网站的用量到了上限，为避免产生额外费用暂停读写数据。每天 UTC 0 点（北京时间 8 点）会恢复一部分，详情见「用量」页'));
    this.name = 'QuotaError';
    this.until = until;
    this.unknown = unknown;
  }
}

export function quotaError(e: unknown): QuotaError | null {
  for (let x = e, depth = 0; x instanceof Error && depth < 4; x = x.cause, depth += 1) if (x instanceof QuotaError) return x;
  return null;
}

/** Rows one request may read once it was let in, before it is asked about again: a page is not stopped halfway. */
const CREDIT: Record<Scope, number> = { public: 2e6, site: 20e6 };
/** The least a lease is worth asking for. */
const WANT: Record<Scope, number> = { public: 200e3, site: 1e6 };
/** One operation in this many is reported, as this many. */
export const SAMPLE = { reads: 100, writes: 20, requests: 500 };
/** A lease is handed back after this long without a query. */
const IDLE_MS = 5000;
/** A Worker may go on for 30 s after its answer (waitUntil). */
const TEND_MS = 25_000;
const ASK_TIMEOUT_MS = 5000;
/** After «closed», ask again no sooner than this (the owner may have raised a limit). */
const RECHECK_MS = 10 * 60_000;
const UNKNOWN_MS = 15_000;
/** What a failed query is taken to have read (D1 does not say). */
const FAILED_ROWS = 10_000;

export interface Tools {
  ask: (m: Settlement) => Promise<Answer>;
  /** waitUntil: keep the Worker going for this after its answer. */
  defer: (p: Promise<unknown>) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  id?: () => string;
}

/** One request's (or scheduled run's) passage through the meter. */
export interface Visit { scope: Scope; credit: number; tending: boolean }

interface Pool {
  lease: string;
  left: number;
  until: number;
  /** Not reported yet. */
  rows: number; written: number;
  touched: number;
  asking: number;
  closed: { db: number; reads: number; writes: number };
  unknown: boolean;
  quiet: boolean;
}

export class Meter {
  readonly #tools: Required<Tools>;
  readonly #pools: Record<Scope, Pool>;

  constructor(tools: Tools) {
    this.#tools = {
      now: () => Date.now(), sleep: (ms) => new Promise((r) => { setTimeout(r, ms); }), random: () => Math.random(), id: () => crypto.randomUUID(), ...tools,
    };
    // The ids are made when first needed: a Worker may not make random values while it is being loaded.
    const pool = (): Pool => ({ lease: '', left: 0, until: 0, rows: 0, written: 0, touched: 0, asking: 0, closed: { db: 0, reads: 0, writes: 0 }, unknown: false, quiet: false });
    this.#pools = { public: pool(), site: pool() };
  }

  visit(scope: Scope): Visit {
    return { scope, credit: 0, tending: false };
  }

  /** Before a query: returns once there are rows to read, or throws QuotaError. */
  async admit(visit: Visit): Promise<void> {
    const { now, sleep } = this.#tools;
    const pool = this.#pools[visit.scope];
    while (visit.credit <= 0) {
      if (pool.closed.db > now()) throw new QuotaError(pool.closed.db, pool.unknown);
      if (pool.left > 0 && pool.until > now()) {
        visit.credit = CREDIT[visit.scope];
        this.#tend(visit);
        return;
      }
      if (pool.asking && now() - pool.asking < ASK_TIMEOUT_MS) {
        // Another request of this instance is asking. (Waited for with this request's own timer: a Worker's request
        // must not wait on another's promise.)
        await sleep(20);
        continue;
      }
      pool.asking = now();
      try {
        await this.#tell(visit.scope, { want: WANT[visit.scope], release: pool.until > now() ? 0 : Math.max(0, pool.left) });
      } finally {
        pool.asking = 0;
      }
    }
  }

  /** After a query. */
  spent(visit: Visit, rows: number, written: number): void {
    const pool = this.#pools[visit.scope];
    visit.credit -= rows;
    pool.left -= rows;
    pool.rows += rows;
    pool.written += written;
    pool.touched = this.#tools.now();
  }

  failed(visit: Visit): void {
    this.spent(visit, FAILED_ROWS, 0);
  }

  /** A few rows read by their key without asking (lookupDb): counted, and reported along with the next report. */
  looked(scope: Scope, rows: number, written: number): void {
    this.#pools[scope].rows += rows;
    this.#pools[scope].written += written;
  }

  /** Before an operation on stored files (reads: get, head; writes: put, list, parts). */
  file(scope: Scope, kind: 'reads' | 'writes'): void {
    const pool = this.#pools[scope];
    if (pool.closed[kind] > this.#tools.now()) throw new QuotaError(pool.closed[kind], pool.unknown);
    this.#sample(scope, kind);
  }

  request(scope: Scope): void {
    this.#sample(scope, 'requests');
  }

  #sample(scope: Scope, kind: keyof typeof SAMPLE): void {
    if (this.#tools.random() * SAMPLE[kind] >= 1) return;
    this.#tools.defer(this.#tell(scope, { want: 0, release: 0, [kind]: SAMPLE[kind] }).catch(() => {}));
  }

  /** Report what was read since the last report, and take what comes back. Amounts are differences, so reports may cross. */
  async #tell(scope: Scope, more: { want: number; release: number; reads?: number; writes?: number; requests?: number }, again = false): Promise<void> {
    const { ask, now, sleep, id } = this.#tools;
    const pool = this.#pools[scope];
    pool.lease ||= id();
    const { lease, rows, written } = pool;
    pool.rows = 0;
    pool.written = 0;
    pool.left -= more.release;
    const message: Settlement = { scope, lease, rows, written, reads: 0, writes: 0, requests: 0, ...more };
    const asked = now();
    let answer: Answer | null;
    try {
      answer = await Promise.race([ask(message), sleep(ASK_TIMEOUT_MS).then(() => null)]);
      if (!answer) throw new Error('no answer');
    } catch (e) {
      console.error('asking the quota failed:', e instanceof Error ? e.message : e);
      if (more.want === 0) return; // only a report: the lease covers what it said, once it lapses
      // Not known: closed for a moment. The lease is left to lapse, which counts all of it as used.
      if (pool.lease === lease) Object.assign(pool, { lease: id(), left: 0, until: 0 });
      // A deployment or a move resets the Quota object: it answers again at once.
      if (!again && now() - asked < 1000) return this.#tell(scope, { want: more.want, release: 0 }, true);
      pool.closed.db = now() + UNKNOWN_MS;
      pool.unknown = true;
      return;
    }
    const t = now();
    const until = (closed: number) => (closed > t ? Math.min(closed, t + RECHECK_MS) : 0);
    pool.closed = { db: until(answer.closed.db), reads: until(answer.closed.reads), writes: until(answer.closed.writes) };
    pool.unknown = false;
    pool.quiet = answer.quiet;
    if (answer.granted > 0) {
      pool.left = Math.max(0, pool.left) + answer.granted;
      pool.until = answer.until;
    } else if (more.want > 0 && !pool.closed.db) {
      pool.closed.db = t + UNKNOWN_MS; // neither rows nor «closed»: never ask in a circle
    }
  }

  /** Hand the lease back once the instance has been idle for a moment. Each request that read something sees to it. */
  #tend(visit: Visit): void {
    if (visit.tending) return;
    visit.tending = true;
    const { now, sleep, defer } = this.#tools;
    const pool = this.#pools[visit.scope];
    const start = now();
    pool.touched = Math.max(pool.touched, start);
    defer((async () => {
      while (now() - start < TEND_MS) {
        const idle = now() - pool.touched;
        if (idle >= IDLE_MS) {
          if (!pool.quiet && (pool.left > 0 || pool.rows > 0)) await this.#tell(visit.scope, { want: 0, release: Math.max(0, pool.left) });
          return;
        }
        await sleep(IDLE_MS - idle);
      }
      visit.tending = false; // still busy: a long request tends again at its next admission, others see to theirs
    })().catch(() => {}));
  }
}

// ------------------------------------------------------------------ the database and the file storage, metered

type Meta = { rows_read?: number; rows_written?: number };

/** How a database's queries are let through and counted: asked about (db(), publicDb()), or only counted (lookupDb()). */
export interface Gate {
  admit: () => Promise<void>;
  spent: (rows: number, written: number) => void;
  failed: () => void;
}

class Statement implements D1PreparedStatement {
  readonly inner: D1PreparedStatement;
  readonly #gate: () => Gate;
  constructor(inner: D1PreparedStatement, gate: () => Gate) {
    this.inner = inner;
    this.#gate = gate;
  }
  bind(...values: unknown[]): D1PreparedStatement {
    return new Statement(this.inner.bind(...values), this.#gate);
  }
  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return metered(this.#gate(), () => this.inner.all<T>(), (r) => [r.meta]);
  }
  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return metered(this.#gate(), () => this.inner.run<T>(), (r) => [r.meta]);
  }
  /** D1's own first() keeps what the query read to itself: the same answer from all(). */
  async first<T = unknown>(column?: string): Promise<T | null> {
    const row = (await this.all<Record<string, unknown>>()).results[0];
    if (!row) return null;
    if (column === undefined) return row as T;
    if (!(column in row)) throw new Error(`D1_COLUMN_NOTFOUND: Column not found (${column})`);
    return row[column] as T;
  }
  /** raw() does not say what it read: taken as the rows it gave (only the admin's table export uses it, row by row). */
  async raw(options?: { columnNames?: boolean }): Promise<never> {
    const read = () => (options?.columnNames ? this.inner.raw({ columnNames: true }) : this.inner.raw()) as Promise<unknown[]>;
    return (await metered(this.#gate(), read, (rows) => [{ rows_read: rows.length }])) as never;
  }
}

async function metered<R>(gate: Gate, run: () => Promise<R>, metas: (result: R) => Meta[]): Promise<R> {
  await gate.admit();
  let result: R;
  try {
    result = await run();
  } catch (e) {
    gate.failed();
    throw e;
  }
  let rows = 0;
  let written = 0;
  for (const meta of metas(result)) {
    rows += meta?.rows_read ?? 0;
    written += meta?.rows_written ?? 0;
  }
  gate.spent(rows, written);
  return result;
}

const bare = (s: D1PreparedStatement): D1PreparedStatement => (s instanceof Statement ? s.inner : s);

/** The database (or a session on it), every query let through by the gate and counted. */
export function meteredDb(database: D1Database, gate: () => Gate, session?: D1DatabaseSession): D1Database {
  const on = session ?? database;
  return {
    prepare: (query) => new Statement(on.prepare(query), gate),
    batch: <T = unknown>(statements: D1PreparedStatement[]) => metered(gate(), () => on.batch<T>(statements.map(bare)), (results) => results.map((r) => r.meta)),
    exec: (query) => metered(gate(), () => database.exec(query), () => []),
    withSession: () => { throw new Error('use publicDb()'); },
    dump: () => { throw new Error('not metered'); },
  };
}

/** File storage, every operation counted and refused past the limit. Deleting is free and never refused. */
export function meteredBucket(bucket: R2Bucket, file: (kind: 'reads' | 'writes') => void): R2Bucket {
  const upload = (u: R2MultipartUpload): R2MultipartUpload => ({
    key: u.key,
    uploadId: u.uploadId,
    uploadPart: async (...args) => { file('writes'); return u.uploadPart(...args); },
    complete: async (parts) => { file('writes'); return u.complete(parts); },
    abort: () => u.abort(),
  });
  return {
    head: async (key: string) => { file('reads'); return bucket.head(key); },
    get: async (...args: Parameters<R2Bucket['get']>) => { file('reads'); return bucket.get(...args); },
    put: async (...args: Parameters<R2Bucket['put']>) => { file('writes'); return bucket.put(...args); },
    list: async (options?: R2ListOptions) => { file('writes'); return bucket.list(options); },
    createMultipartUpload: async (...args: Parameters<R2Bucket['createMultipartUpload']>) => { file('writes'); return upload(await bucket.createMultipartUpload(...args)); },
    resumeMultipartUpload: (key: string, uploadId: string) => upload(bucket.resumeMultipartUpload(key, uploadId)),
    delete: (keys: string | string[]) => bucket.delete(keys),
  } as R2Bucket;
}
