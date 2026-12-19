// How much of what Cloudflare's plan includes the site may use, and the account kept of it.
//
// The owner pays the monthly subscription and the stored files, nothing else. Cloudflare has no spending limit for
// D1, R2 or containers, so the site stops itself before any of them goes past what the plan includes:
//   - every D1 query and every R2 operation goes through lib/quota/index.ts, which asks the one Quota object
//     (src/quota.ts) and is refused once a limit below is reached;
//   - the processing container runs only as long as RunClock allows (src/processor.ts).
// Worker requests and CPU time cannot be refused from inside a Worker: the spending limit set in Cloudflare's
// dashboard (Billing → Spend Management) stops those.
//
// Cloudflare's month starts on the day the subscription renews. Usage is limited over ANY 31 days in a row here, so
// the limits hold whatever that day is. Days are UTC.
//
// Plain logic over a few SQL statements: tests run it on node:sqlite (tests/quota.test.ts).

/** public: what visitors cause. site: the admin, the scheduled jobs, the processing program. */
export type Scope = 'public' | 'site';

export interface Limit {
  /** What the plan includes per month. */
  included: number;
  /** The site stops at this much in any 31 days; null: only shown (Cloudflare's own limit stops it). */
  window: number | null;
  /** Visitors alone stop at this much a day, so that a bad day never uses up the month or locks the admin out. */
  publicDay: number | null;
}

export const METERS = ['rows', 'written', 'reads', 'writes', 'requests', 'calls'] as const;
export type Meter = (typeof METERS)[number];
export type Limits = Record<Meter, Limit>;

/**
 * Prices and included amounts as of 2026-12 (Workers Paid, R2). The gaps between `window` and `included` are for what
 * is not counted here: database commands run from a computer (wrangler), and queries under way when a limit is reached.
 */
export const LIMITS: Limits = {
  rows: { included: 25e9, window: 22e9, publicDay: 500e6 }, // D1 rows read; a page not kept at the edge reads up to 0.1M
  written: { included: 50e6, window: 45e6, publicDay: 1e6 }, // D1 rows written
  reads: { included: 10e6, window: 9.5e6, publicDay: 280e3 }, // R2 class B (get, head)
  writes: { included: 1e6, window: 900e3, publicDay: 10e3 }, // R2 class A (put, list, multipart)
  requests: { included: 10e6, window: null, publicDay: null }, // Worker requests
  calls: { included: 1e6, window: null, publicDay: 26e3 }, // Durable Object requests: asking this very account
};

/**
 * Other limits, for trying out what happens at them:
 * `wrangler dev --var 'QUOTA_LIMITS:{"rows":{"publicDay":600000},"run":{"allowed":11300,"least":10}}'`. Not set in production.
 */
export function limitsFrom(json: string | undefined): { limits: Limits; run: RunLimit } {
  const given = json ? (JSON.parse(json) as Partial<Record<Meter, Partial<Limit>>> & { run?: Partial<RunLimit> }) : {};
  return {
    limits: Object.fromEntries(METERS.map((meter) => [meter, { ...LIMITS[meter], ...given[meter] }])) as Limits,
    run: { ...RUN, ...given.run },
  };
}

export const WINDOW_DAYS = 31;
const DAY = 86_400_000;

/** How long a lease is good for, and how much longer it is waited for before it counts as used up. */
export const LEASE_MS = 5 * 60_000;
const LEASE_GRACE_MS = 60_000;
/** Rows handed out at a time. */
export const LEASE_ROWS: Record<Scope, number> = { public: 3e6, site: 5e6 };
/** When visitors have caused this share of the day's calls, leases are kept rather than handed back (fewer calls). */
const QUIET = 0.5;
const QUIET_LEASE_MS = 10 * 60_000;
const QUIET_ROWS = 200e3;

/** What a Worker instance reports and asks for. Amounts are since its last report, so reports may arrive in any order. */
export interface Settlement {
  scope: Scope;
  lease: string;
  rows: number;
  written: number;
  reads: number;
  writes: number;
  requests: number;
  /** Leased rows handed back unused. */
  release: number;
  /** Rows wanted (0: only reporting). */
  want: number;
}

export interface Answer {
  granted: number;
  /** When the lease ends (ms). */
  until: number;
  /** Refused until then (ms), or 0: the database, reading files, storing files. */
  closed: { db: number; reads: number; writes: number };
  /** Keep the lease until it ends instead of handing it back when idle. */
  quiet: boolean;
}

export interface MeterReport extends Limit { meter: Meter; today: number; publicToday: number; total: number; full: boolean; publicFull: boolean }

/** The part of a Durable Object's SqlStorage used here. */
export interface Sql { exec(query: string, ...values: (string | number)[]): { toArray(): Record<string, unknown>[] } }

export const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);
/** The first day of the 31 that count. */
const firstDay = (now: number) => dayOf(now - (WINDOW_DAYS - 1) * DAY);
export const nextDay = (now: number) => (Math.floor(now / DAY) + 1) * DAY;

type Sums = Record<Meter, { publicToday: number; today: number; total: number }>;

/** Usage by day, with the rows handed out but not yet accounted for. */
export class Ledger {
  readonly #sql: Sql;
  readonly #limits: Limits;

  /** `before`: usage from before the account was kept, by day (used once, when the account is opened). */
  constructor(sql: Sql, limits: Limits = LIMITS, before: Record<string, number> = {}) {
    this.#sql = sql;
    this.#limits = limits;
    const fresh = sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'used'").toArray().length === 0;
    sql.exec('CREATE TABLE IF NOT EXISTS used (day TEXT NOT NULL, meter TEXT NOT NULL, scope TEXT NOT NULL, amount INTEGER NOT NULL, PRIMARY KEY (day, meter, scope)) WITHOUT ROWID');
    sql.exec('CREATE TABLE IF NOT EXISTS leases (id TEXT PRIMARY KEY, scope TEXT NOT NULL, held INTEGER NOT NULL, until INTEGER NOT NULL) WITHOUT ROWID');
    if (fresh) for (const [day, rows] of Object.entries(before)) this.#add(day, 'rows', 'site', rows);
  }

  #add(day: string, meter: Meter, scope: Scope, amount: number): void {
    if (!(amount > 0)) return;
    this.#sql.exec(
      'INSERT INTO used (day, meter, scope, amount) VALUES (?, ?, ?, ?) ON CONFLICT (day, meter, scope) DO UPDATE SET amount = amount + excluded.amount',
      day, meter, scope, Math.round(amount),
    );
  }

  /** Leases nobody settled (the instance is gone) count as used to the last row. */
  #lapse(now: number): void {
    const lapsed = this.#sql.exec('SELECT scope, sum(held) AS held FROM leases WHERE until < ? GROUP BY scope', now).toArray();
    if (lapsed.length === 0) return;
    for (const l of lapsed) this.#add(dayOf(now), 'rows', l.scope as Scope, Number(l.held));
    this.#sql.exec('DELETE FROM leases WHERE until < ?', now);
  }

  /** Every meter's use: visitors' today, all today, all in the window; rows handed out count as used. */
  #sums(now: number): Sums {
    const today = dayOf(now);
    const sums = Object.fromEntries(METERS.map((m) => [m, { publicToday: 0, today: 0, total: 0 }])) as Sums;
    const put = (meter: Meter, scope: string, isToday: boolean, amount: number) => {
      const s = sums[meter];
      if (!s) return;
      s.total += amount;
      if (isToday) s.today += amount;
      if (isToday && scope === 'public') s.publicToday += amount;
    };
    for (const r of this.#sql.exec('SELECT meter, scope, day = ? AS today, sum(amount) AS n FROM used WHERE day >= ? GROUP BY 1, 2, 3', today, firstDay(now)).toArray()) {
      put(r.meter as Meter, String(r.scope), !!r.today, Number(r.n));
    }
    for (const r of this.#sql.exec('SELECT scope, sum(held) AS n FROM leases GROUP BY scope').toArray()) put('rows', String(r.scope), true, Number(r.n));
    return sums;
  }

  /** What is left of a meter for a scope. */
  #room(sums: Sums, meter: Meter, scope: Scope): number {
    const { window, publicDay } = this.#limits[meter];
    return Math.min(window === null ? Infinity : window - sums[meter].total, scope === 'public' && publicDay !== null ? publicDay - sums[meter].publicToday : Infinity);
  }

  settle(m: Settlement, now: number): Answer {
    const day = dayOf(now);
    this.#lapse(now);
    this.#add(day, 'calls', m.scope, 1);
    for (const meter of ['rows', 'written', 'reads', 'writes', 'requests'] as const) this.#add(day, meter, m.scope, m[meter]);
    if (m.rows > 0 || m.release > 0) {
      this.#sql.exec('UPDATE leases SET held = max(0, held - ?) WHERE id = ?', Math.round(m.rows + m.release), m.lease);
      this.#sql.exec('DELETE FROM leases WHERE id = ? AND held = 0', m.lease);
    }

    const sums = this.#sums(now);
    const room = (meter: Meter) => this.#room(sums, meter, m.scope);
    const calls = this.#limits.calls.publicDay;
    const quiet = m.scope === 'public' && calls !== null && sums.calls.publicToday > calls * QUIET;
    const reopen = nextDay(now);
    const closed = {
      db: room('rows') < Math.max(1, m.want) || room('written') <= 0 || room('calls') <= 0 ? reopen : 0,
      reads: room('reads') <= 0 ? reopen : 0,
      writes: room('writes') <= 0 ? reopen : 0,
    };
    let granted = 0;
    const until = now + (quiet ? QUIET_LEASE_MS : LEASE_MS);
    if (m.want > 0 && !closed.db) {
      granted = Math.round(Math.min(room('rows'), Math.max(m.want, quiet ? QUIET_ROWS : LEASE_ROWS[m.scope])));
      this.#sql.exec(
        'INSERT INTO leases (id, scope, held, until) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET held = held + excluded.held, until = max(until, excluded.until)',
        m.lease, m.scope, granted, until + LEASE_GRACE_MS,
      );
    }
    if (sums.calls.today <= 1) this.#sql.exec('DELETE FROM used WHERE day < ?', dayOf(now - 2 * WINDOW_DAYS * DAY));
    return { granted, until, closed, quiet };
  }

  report(now: number): MeterReport[] {
    this.#lapse(now);
    const sums = this.#sums(now);
    return METERS.map((meter) => ({
      meter, ...this.#limits[meter], ...sums[meter],
      full: this.#room(sums, meter, 'site') <= 0,
      publicFull: this.#room(sums, meter, 'public') <= 0,
    }));
  }
}

// ------------------------------------------------------------------ the processing container's running time

/**
 * The plan includes 25 GiB-hours of memory, 375 vCPU-minutes and 200 GB-hours of disk a month. The container is a
 * standard-4 (4 vCPU, 12 GiB, 20 GB), so 90 minutes stay inside all three even with every core busy (18 GiB-hours,
 * 360 vCPU-minutes, 30 GB-hours). Change this together with instance_type in wrangler.jsonc.
 */
export const RUN_SECONDS = 90 * 60;
/** A start with less left than `least` would only be cut short: wait for more. */
export const RUN: RunLimit = { allowed: RUN_SECONDS, least: 10 * 60 };
export interface RunLimit { allowed: number; least: number }

export interface RunReport { used: number; allowed: number; left: number; /** The day more is free again (UTC), when there is not enough left. */ freeOn: string | null }

/** How long the container has run in the last 31 days, and how long it may still run. */
export class RunClock {
  readonly #sql: Sql;
  readonly #allowed: number;
  readonly #least: number;

  constructor(sql: Sql, { allowed, least } = RUN, before: Record<string, number> = {}) {
    this.#sql = sql;
    this.#allowed = allowed;
    this.#least = least;
    const fresh = sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'ran'").toArray().length === 0;
    sql.exec('CREATE TABLE IF NOT EXISTS ran (day TEXT PRIMARY KEY, seconds INTEGER NOT NULL) WITHOUT ROWID');
    sql.exec('CREATE TABLE IF NOT EXISTS running (one INTEGER PRIMARY KEY CHECK (one = 1), since INTEGER NOT NULL, stop_by INTEGER NOT NULL)');
    if (fresh) for (const [day, seconds] of Object.entries(before)) this.#add(day, seconds);
  }

  #add(day: string, seconds: number): void {
    this.#sql.exec('INSERT INTO ran (day, seconds) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET seconds = seconds + excluded.seconds', day, Math.ceil(seconds));
  }

  #open(): { since: number; stopBy: number } | null {
    const row = this.#sql.exec('SELECT since, stop_by FROM running').toArray()[0];
    return row ? { since: Number(row.since), stopBy: Number(row.stop_by) } : null;
  }

  #used(now: number): number {
    const run = this.#open();
    const past = Number(this.#sql.exec('SELECT coalesce(sum(seconds), 0) AS n FROM ran WHERE day >= ?', firstDay(now)).toArray()[0].n);
    return past + (run ? Math.max(0, Math.ceil((now - run.since) / 1000)) : 0);
  }

  /** The container is about to start: how many seconds it may run, or 0 (then it must not start). */
  begin(now: number): number {
    this.end(now); // a run whose end was never seen
    const left = this.#allowed - this.#used(now);
    if (left < this.#least) return 0;
    this.#sql.exec('INSERT INTO running (one, since, stop_by) VALUES (1, ?, ?)', now, now + left * 1000);
    return left;
  }

  /**
   * The container has stopped. When it stopped is not always seen at once, and it cannot have run on for long after
   * its time was up (it ends itself then, tools/ra container.py): no more than two minutes past that are counted.
   */
  end(now: number): void {
    const run = this.#open();
    if (!run) return;
    this.#sql.exec('DELETE FROM running');
    this.#add(dayOf(run.since), (Math.min(now, run.stopBy + 120_000) - run.since) / 1000);
    this.#sql.exec('DELETE FROM ran WHERE day < ?', dayOf(now - 2 * WINDOW_DAYS * DAY));
  }

  /** Is a run being counted? */
  get counting(): boolean {
    return this.#open() !== null;
  }

  report(now: number): RunReport {
    const used = this.#used(now);
    const left = Math.max(0, this.#allowed - used);
    let freeOn: string | null = null;
    if (left < this.#least) {
      // Days leave the window one by one, oldest first.
      let free = this.#allowed - used;
      for (const r of this.#sql.exec('SELECT day, seconds FROM ran WHERE day >= ? ORDER BY day', firstDay(now)).toArray()) {
        free += Number(r.seconds);
        if (free >= this.#least) {
          freeOn = dayOf(Date.parse(`${r.day}T00:00:00Z`) + WINDOW_DAYS * DAY);
          break;
        }
      }
    }
    return { used, allowed: this.#allowed, left, freeOn };
  }
}

// ------------------------------------------------------------------ before the account was kept

/**
 * Cloudflare's own figures for the 31 days before this went live (2026-12-19), so that the limits hold from the first
 * day: D1 rows read (millions) and the container's running time (seconds). They leave the window by 2027-01-19 and can
 * be deleted then.
 */
const ROWS_BEFORE = { '2026-11': [[18, 31], [19, 27], [20, 30], [21, 38], [22, 31], [23, 31], [24, 29], [25, 41], [26, 45], [27, 66], [28, 33], [29, 114], [30, 105]],
  '2026-12': [[1, 101], [2, 53], [3, 85], [4, 101], [5, 91], [6, 70], [7, 109], [8, 175], [9, 81], [10, 79], [11, 105], [12, 252], [13, 107], [14, 89], [15, 85], [16, 154], [17, 4308], [18, 916], [19, 100]] };
export const ROWS_USED_BEFORE: Record<string, number> = Object.fromEntries(
  Object.entries(ROWS_BEFORE).flatMap(([month, days]) => days.map(([d, millions]) => [`${month}-${String(d).padStart(2, '0')}`, millions * 1e6])),
);
export const RUN_BEFORE: Record<string, number> = { '2026-11-26': 1800, '2026-11-27': 4800, '2026-11-29': 1800, '2026-11-30': 620, '2026-12-08': 2210 };
