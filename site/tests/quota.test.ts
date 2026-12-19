// The quota (lib/quota): the account of usage, the container's clock and a Worker instance's meter: npm test.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { dayOf, Ledger, LEASE_ROWS, LIMITS, nextDay, RunClock, RUN_SECONDS, type Answer, type Limits, type Scope, type Settlement, type Sql } from '../src/lib/quota/ledger.ts';
import { Meter, meteredBucket, meteredDb, quotaError, QuotaError, SAMPLE } from '../src/lib/quota/meter.ts';

const DAY = 86_400_000;
const NOON = Date.parse('2027-03-10T12:00:00Z');

function storage(): Sql {
  const db = new DatabaseSync(':memory:');
  return { exec: (query, ...values) => ({ toArray: () => db.prepare(query).all(...values) as Record<string, unknown>[] }) };
}
const eager = (sql: Sql): Sql => ({ exec: (q, ...v) => { const rows = sql.exec(q, ...v).toArray(); return { toArray: () => rows }; } });
const limits = (change: Partial<Record<keyof Limits, object>>): Limits => Object.fromEntries(Object.entries(LIMITS).map(([k, v]) => [k, { ...v, ...change[k as keyof Limits] }])) as Limits;
const report = (m: Partial<Settlement>): Settlement => ({ scope: 'public', lease: 'a', rows: 0, written: 0, reads: 0, writes: 0, requests: 0, release: 0, want: 0, ...m });
const ledgerOf = (change = {}, before = {}) => new Ledger(eager(storage()), limits(change), before);
const row = (l: Ledger, meter: string, now: number) => l.report(now).find((m) => m.meter === meter)!;

test('a limit never allows more than the plan includes, whatever day the month starts on', () => {
  for (const [meter, l] of Object.entries(LIMITS)) {
    if (l.window !== null) assert.ok(l.window < l.included, meter);
    if (l.publicDay !== null) assert.ok(l.publicDay * 31 < (l.window ?? l.included), `${meter}: visitors alone must never fill the month`);
  }
  // standard-4: 12 GiB, 4 vCPU, 20 GB, with five minutes of slack for stopping.
  const hours = (RUN_SECONDS + 180) / 3600;
  assert.ok(hours * 12 < 25 && hours * 60 * 4 < 375 && hours * 20 < 200);
  assert.match(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'), /"instance_type": "standard-4",\s*"max_instances": 1/);
});

test('rows are leased, settled and handed back', () => {
  const l = ledgerOf();
  const a = l.settle(report({ want: 500e3 }), NOON);
  assert.equal(a.granted, LEASE_ROWS.public);
  assert.equal(row(l, 'rows', NOON).publicToday, LEASE_ROWS.public, 'what is handed out counts as used');
  l.settle(report({ rows: 120e3, release: LEASE_ROWS.public - 120e3 }), NOON + 5000);
  assert.equal(row(l, 'rows', NOON + 5000).total, 120e3);
  assert.equal(row(l, 'calls', NOON + 5000).today, 2);
});

test('a lease nobody settles counts as used in full', () => {
  const l = ledgerOf();
  l.settle(report({ want: 1 }), NOON);
  assert.equal(row(l, 'rows', NOON + 10 * 60_000).total, LEASE_ROWS.public);
  // The report that comes after all is counted on top: never too little.
  l.settle(report({ rows: 1000, release: LEASE_ROWS.public }), NOON + 11 * 60_000);
  assert.equal(row(l, 'rows', NOON + 11 * 60_000).total, LEASE_ROWS.public + 1000);
});

test('visitors stop at their share of the day, the admin goes on, the next day is open again', () => {
  const l = ledgerOf({ rows: { publicDay: 1e6 } });
  assert.equal(l.settle(report({ want: 500e3 }), NOON).granted, 1e6, 'no more than is left');
  const b = l.settle(report({ lease: 'b', want: 500e3 }), NOON);
  assert.deepEqual([b.granted, b.closed.db], [0, nextDay(NOON)]);
  l.settle(report({ rows: 1e6 }), NOON);
  assert.ok(l.settle(report({ lease: 'b', want: 1 }), NOON).closed.db);
  assert.ok(row(l, 'rows', NOON).publicFull && !row(l, 'rows', NOON).full);
  assert.equal(l.settle(report({ scope: 'site', lease: 'c', want: 1e6 }), NOON).granted, LEASE_ROWS.site);
  assert.equal(l.settle(report({ lease: 'b', want: 500e3 }), NOON + DAY).granted, 1e6);
});

test('no 31 days in a row go past the window', () => {
  const l = ledgerOf({ rows: { window: 100e6, publicDay: 5e6 } });
  const used: number[] = [];
  for (let day = 0; day < 120; day += 1) {
    const now = NOON + day * DAY;
    let today = 0;
    for (let i = 0; i < 40; i += 1) {
      for (const scope of ['public', 'site'] as Scope[]) {
        const a = l.settle(report({ scope, lease: scope, want: 1e6 }), now);
        today += a.granted;
        l.settle(report({ scope, lease: scope, rows: a.granted }), now);
      }
    }
    used.push(today);
    const window = used.slice(-31).reduce((x, y) => x + y, 0);
    assert.ok(window <= 100e6, `day ${day}: ${window}`);
  }
  assert.ok(used.slice(31).some((n) => n > 0), 'it opens again as old days leave the window');
});

test('usage from before the account was kept counts, once', () => {
  const sql = eager(storage());
  const before = { [dayOf(NOON - DAY)]: 30e6, [dayOf(NOON - 40 * DAY)]: 70e6 };
  assert.equal(row(new Ledger(sql, LIMITS, before), 'rows', NOON).total, 30e6);
  assert.equal(row(new Ledger(sql, LIMITS, before), 'rows', NOON).total, 30e6);
});

test('files, writes and the calls themselves have limits of their own', () => {
  const l = ledgerOf({ reads: { publicDay: 250 }, written: { publicDay: 10 }, calls: { publicDay: 8 } });
  assert.equal(l.settle(report({ reads: 100 }), NOON).closed.reads, 0);
  assert.equal(l.settle(report({ reads: 200 }), NOON).closed.reads, nextDay(NOON));
  assert.equal(l.settle(report({ scope: 'site' }), NOON).closed.reads, 0);
  assert.equal(l.settle(report({ want: 1 }), NOON).closed.db, 0);
  assert.ok(l.settle(report({ written: 10, want: 1 }), NOON).closed.db);
  const c = ledgerOf({ calls: { publicDay: 8 } });
  const answers = Array.from({ length: 8 }, () => c.settle(report({ want: 1 }), NOON));
  assert.deepEqual(answers.map((a) => a.quiet), [false, false, false, false, true, true, true, true]);
  assert.ok(answers[7].closed.db && !answers[6].closed.db);
});

// ------------------------------------------------------------------ the container's clock

test('the container runs no longer than its time in any 31 days', () => {
  const c = new RunClock(eager(storage()), { allowed: 5400, least: 600 });
  assert.equal(c.begin(NOON), 5400);
  assert.ok(c.counting);
  assert.equal(c.report(NOON + 600_000).used, 600);
  c.end(NOON + 3000_000);
  assert.equal(c.report(NOON + 4000_000).used, 3000);
  assert.equal(c.begin(NOON + DAY), 2400);
  c.end(NOON + DAY + 2000_000);
  assert.equal(c.begin(NOON + 2 * DAY), 0, 'less than ten minutes left: not started');
  const r = c.report(NOON + 2 * DAY);
  assert.deepEqual([r.left, r.freeOn], [400, dayOf(NOON + 31 * DAY)]);
  assert.equal(c.begin(NOON + 30 * DAY), 0);
  assert.equal(c.begin(NOON + 31 * DAY), 3400);
});

test('a run whose end was not seen is closed by the next start, and counts no more than it can have run', () => {
  const c = new RunClock(eager(storage()), { allowed: 5400, least: 600 });
  c.begin(NOON);
  assert.equal(c.begin(NOON + 5 * DAY), 0);
  assert.equal(c.report(NOON + 5 * DAY).used, 5520);
  const d = new RunClock(eager(storage()), { allowed: 5400, least: 600 });
  d.begin(NOON);
  assert.equal(d.begin(NOON + 60_000), 5340, 'two requests starting it at once');
});

// ------------------------------------------------------------------ the meter in a Worker instance

/** Virtual time: sleeping moves the clock on; everything under way runs to its end with run(). */
function world(change = {}) {
  let now = NOON;
  const waiting: { at: number; go: () => void }[] = [];
  const ledger = ledgerOf(change);
  const calls: Settlement[] = [];
  const deferred: Promise<unknown>[] = [];
  const w = {
    ledger, calls, down: false, random: 0.999, get now() { return now; },
    tick: async (ms: number) => {
      const end = now + ms;
      for (;;) {
        for (let i = 0; i < 20; i += 1) await null;
        waiting.sort((a, b) => a.at - b.at);
        if (!waiting.length || waiting[0].at > end) break;
        const next = waiting.shift()!;
        now = next.at;
        next.go();
      }
      now = end;
    },
    meter: () => new Meter({
      ask: async (m): Promise<Answer> => { calls.push(m); await w.sleep(30); if (w.down) throw new Error('down'); return ledger.settle(m, now); },
      defer: (p) => void deferred.push(p), now: () => now, sleep: (ms) => w.sleep(ms), random: () => w.random, id: () => `lease${Math.round(Math.random() * 1e9)}`,
    }),
    sleep: (ms: number) => new Promise<void>((go) => { waiting.push({ at: now + ms, go }); }),
  };
  return w;
}
const outcome = async (w: ReturnType<typeof world>, p: Promise<unknown>) => {
  let result: unknown = 'pending';
  p.then(() => { result = 'ok'; }, (e) => { result = e; });
  await w.tick(100);
  return result;
};

test('many requests at once ask once; the lease is handed back when they are done', async () => {
  const w = world();
  const m = w.meter();
  const visits = Array.from({ length: 30 }, () => m.visit('public'));
  const all = Promise.all(visits.map(async (v) => { for (let i = 0; i < 10; i += 1) { await m.admit(v); m.spent(v, 2000, 0); } }));
  assert.equal(await outcome(w, all), 'ok');
  assert.equal(w.calls.length, 1);
  await w.tick(30_000);
  assert.equal(w.calls.length, 2);
  assert.equal(row(w.ledger, 'rows', w.now).total, 600e3, 'exactly what was read');
});

test('a steady stream of requests asks every few minutes', async () => {
  const w = world();
  const m = w.meter();
  for (let i = 0; i < 600; i += 1) {
    const v = m.visit('public');
    const p = m.admit(v).then(() => m.spent(v, 500, 0));
    await w.tick(1000);
    await p;
  }
  await w.tick(40_000);
  assert.ok(w.calls.length <= 5, String(w.calls.length));
  assert.ok(row(w.ledger, 'rows', w.now).total >= 300e3);
});

test('at the limit pages are refused, without asking again and again; a page under way is finished', async () => {
  const w = world({ rows: { publicDay: 1e6 } });
  const m = w.meter();
  const v = m.visit('public');
  assert.equal(await outcome(w, m.admit(v)), 'ok');
  m.spent(v, 1.2e6, 0);
  assert.equal(await outcome(w, m.admit(v)), 'ok', 'the page goes on');
  for (let i = 0; i < 50; i += 1) {
    const e = await outcome(w, m.admit(m.visit('public')));
    assert.ok(quotaError(e) && !quotaError(e)!.unknown);
  }
  assert.ok(w.calls.length <= 3, String(w.calls.length));
  assert.equal(await outcome(w, m.admit(m.visit('site'))), 'ok', 'the admin goes on');
  await w.tick(DAY);
  assert.equal(await outcome(w, m.admit(m.visit('public'))), 'ok', 'the next day it opens');
});

test('a request that reads on and on is stopped too', async () => {
  const w = world({ rows: { publicDay: 10e6 } });
  const m = w.meter();
  const v = m.visit('public');
  let read = 0;
  let stopped: unknown = null;
  for (let i = 0; i < 200 && !stopped; i += 1) {
    const r = await outcome(w, m.admit(v));
    if (r === 'ok') { m.spent(v, 500e3, 0); read += 500e3; } else stopped = r;
  }
  assert.ok(quotaError(stopped));
  assert.ok(read <= 12e6, String(read));
});

test('when the account cannot be reached nothing is read', async () => {
  const w = world();
  w.down = true;
  const m = w.meter();
  const e = await outcome(w, m.admit(m.visit('public')));
  assert.ok(quotaError(e)?.unknown);
  assert.ok(quotaError(await outcome(w, m.admit(m.visit('public')))));
  assert.equal(w.calls.length, 2, 'asked twice, then not again at once');
  w.down = false;
  await w.tick(20_000);
  assert.equal(await outcome(w, m.admit(m.visit('public'))), 'ok');

  // A reset (a deployment) loses one question: the second is answered, and no visitor notices.
  const r = world();
  const n = r.meter();
  r.down = true;
  const p = outcome(r, n.admit(n.visit('public')));
  r.sleep(40).then(() => { r.down = false; });
  assert.equal(await p, 'ok');
});

test('stored files are counted by sampling and refused past the limit', async () => {
  const w = world({ reads: { publicDay: 150 } });
  const m = w.meter();
  m.file('public', 'reads');
  assert.equal(w.calls.length, 0);
  w.random = 0;
  m.file('public', 'reads');
  await w.tick(100);
  assert.equal(row(w.ledger, 'reads', w.now).publicToday, SAMPLE.reads);
  m.file('public', 'reads');
  await w.tick(100);
  assert.throws(() => m.file('public', 'reads'), QuotaError);
  m.file('public', 'writes');
  m.file('site', 'reads');
});

test('the database wrapper counts every kind of query', async () => {
  const meta = (rows_read: number, rows_written = 0) => ({ rows_read, rows_written });
  const bound: unknown[] = [];
  const statement = (q: string): unknown => ({
    q, bind(...v: unknown[]) { bound.push(...v); return statement(q); },
    all: async () => { if (q === 'bad') throw new Error('D1_ERROR'); return { results: q === 'none' ? [] : [{ n: 7, name: null }], meta: meta(100) }; },
    run: async () => ({ results: [], meta: meta(5, 3) }),
    raw: async (o?: { columnNames?: boolean }) => (o?.columnNames ? [['n'], [1], [2]] : [[1], [2]]),
  });
  let batched: unknown[] = [];
  const inner = { prepare: statement, batch: async (list: unknown[]) => { batched = list; return list.map(() => ({ results: [], meta: meta(10, 1) })); } } as unknown as D1Database;
  const seen = { asked: 0, rows: 0, written: 0, failed: 0 };
  const db = meteredDb(inner, () => ({ admit: async () => { seen.asked += 1; }, spent: (r, w) => { seen.rows += r; seen.written += w; }, failed: () => { seen.failed += 1; } }));
  assert.deepEqual(await db.prepare('q').bind(1, 2).first(), { n: 7, name: null });
  assert.equal(await db.prepare('q').first('n'), 7);
  assert.equal(await db.prepare('q').first('name'), null);
  await assert.rejects(db.prepare('q').first('other'), /COLUMN_NOTFOUND/);
  assert.equal(await db.prepare('none').first(), null);
  await db.prepare('q').run();
  assert.deepEqual(await db.prepare('q').raw({ columnNames: true }), [['n'], [1], [2]]);
  await db.batch([db.prepare('a').bind(3), db.prepare('b')]);
  assert.deepEqual(batched.map((s) => (s as { q: string }).q), ['a', 'b'], 'D1 gets its own statements');
  await assert.rejects(db.prepare('bad').all(), /D1_ERROR/);
  assert.deepEqual(bound, [1, 2, 3]);
  assert.deepEqual(seen, { asked: 9, rows: 500 + 5 + 3 + 20, written: 3 + 2, failed: 1 });

  const closed = meteredDb(inner, () => ({ admit: async () => { throw new QuotaError(1); }, spent: () => {}, failed: () => {} }));
  batched = [];
  await assert.rejects(closed.batch([closed.prepare('a')]), QuotaError);
  assert.equal(batched.length, 0, 'a refused query never reaches the database');
});

test('the storage wrapper tells reads from writes', async () => {
  const done: string[] = [];
  const part = { uploadPart: async () => { done.push('part'); }, complete: async () => { done.push('complete'); }, abort: async () => { done.push('abort'); } };
  const inner = new Proxy({}, { get: (_, name: string) => (name === 'resumeMultipartUpload' ? () => part : async () => { done.push(name); return part; }) }) as unknown as R2Bucket;
  const counted: string[] = [];
  const b = meteredBucket(inner, (k) => { counted.push(k); });
  await b.get('k'); await b.head('k'); await b.put('k', 'x'); await b.list(); await b.delete('k');
  const u = await b.createMultipartUpload('k');
  await u.uploadPart(1, 'x'); await u.complete([]);
  await b.resumeMultipartUpload('k', 'id').abort();
  assert.deepEqual(counted, ['reads', 'reads', 'writes', 'writes', 'writes', 'writes', 'writes']);
  assert.deepEqual(done, ['get', 'head', 'put', 'list', 'delete', 'createMultipartUpload', 'part', 'complete', 'abort']);
  const shut = meteredBucket(inner, () => { throw new QuotaError(1); });
  await assert.rejects(shut.get('k'), QuotaError);
  await shut.delete('k');
});

test('nothing else in the source touches the database or the storage directly', () => {
  const root = new URL('../src/', import.meta.url).pathname;
  const found: string[] = [];
  (function walk(dir: string) {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) { walk(path); continue; }
      if (!/\.(ts|astro)$/.test(name) || path.endsWith('lib/quota/index.ts')) continue;
      const text = readFileSync(path, 'utf8');
      if (/\benv(\.|\[['"])(DB|MEDIA)\b(?!_)/.test(text) || /\{[^}]*\b(DB|MEDIA)\b[^}]*\}\s*=\s*(env|Astro|context)/.test(text)) found.push(path.slice(root.length));
    }
  })(root);
  assert.deepEqual(found, []);
});
