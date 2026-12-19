// The processing program in the cloud: a Cloudflare container running `ra container` (tools/ra), driven
// by this Durable Object. There is one instance ("main"). It is started when there is work (after an
// upload, and by the cron in worker.ts), stops by itself once idle, and runs the nightly backup.
//
// It runs no longer than the plan includes (lib/quota/ledger.ts RunClock): past that it is not started, and one that
// is running is stopped. What waits then is done on a later day, or on a computer by `uv run ra worker`.
//
// The container reaches the site as http://site.internal: those requests never leave Cloudflare. They
// are handed straight to the site's own /admin/api/worker/* routes with WORKER_TOKEN added here, so the
// container holds no site secrets and does not pass Cloudflare Access.

import { handle } from '@astrojs/cloudflare/handler';
import { Container, getContainer } from '@cloudflare/containers';

import { backupSettings, PROCESSOR_NAME } from './lib/backup-settings';
import { asScope, countRequest } from './lib/quota';
import { limitsFrom, RUN_BEFORE, RunClock, type RunReport } from './lib/quota/ledger';

export { backupSettings, PROCESSOR_NAME };
const BUSY_LIMIT_MS = 3600_000; // a job that has shown no progress for this long is taken as stuck

/** Outbound handler: the container's calls to http://site.internal/admin/api/worker/*. */
async function siteCall(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/admin/api/worker/')) return new Response('not found', { status: 404 });
  const headers = new Headers(request.headers);
  headers.set('authorization', `Bearer ${env.WORKER_TOKEN}`);
  const forwarded = new Request(url, {
    method: request.method,
    headers,
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
    // @ts-expect-error -- streaming request bodies need duplex in the Fetch API
    duplex: 'half',
  });
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (p: Promise<unknown>) => void pending.push(p.catch(() => {})),
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext;
  countRequest('site');
  const response = await asScope('site', () => handle(forwarded, env, ctx));
  await Promise.all(pending);
  return response;
}

export interface ProcessorStatus {
  state: string; // running | healthy | stopping | stopped | stopped_with_code | unavailable | out_of_time
  /** How long it has run lately and may still run. */
  time?: RunReport;
  busy?: boolean;
  task?: string;
  video?: { name: string; since: number } | null; // the video being transcoded in its own lane
  up_since?: number;
  progress_at?: number;
  done?: number;
  failed?: number;
  errors?: string[];
  backup_requested?: boolean;
  last_backup?: Record<string, string | number | boolean | null> | null;
  error?: string;
}

export class Processor extends Container<Env> {
  defaultPort = 8080;
  sleepAfter = '2m';
  enableInternet = true; // the backup talks to Backblaze B2

  readonly #clock: RunClock;

  static {
    // Assigned (not declared as a static field, which would bypass the base class's setter that
    // registers the handler): the container's requests to http://site.internal come here.
    this.outboundByHost = { 'site.internal': (request: Request, env: unknown) => siteCall(request, env as Env) };
  }

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env);
    this.envVars = { RA_SITE: 'http://site.internal', ...(backupSettings(env) ?? {}) };
    this.#clock = new RunClock(ctx.storage.sql, limitsFrom(env.QUOTA_LIMITS).run, RUN_BEFORE);
  }

  /** Every start is counted, whatever started it; one with no time left to run is stopped again. */
  override onStart(): void {
    if (!this.#clock.counting && !this.#clock.begin(Date.now())) this.ctx.waitUntil(this.halt());
  }

  override onStop(): void {
    this.#clock.end(Date.now());
  }

  /** Scheduled by wake() for when the running time is used up. */
  async timeUp(): Promise<void> {
    if (!this.ctx.container!.running) return;
    console.warn('the processing container has run as long as the plan includes: stopping it');
    await this.halt();
  }

  /** Stop the container; one that ignores the stop signal would go on running (and using up its time): kill it. */
  private async halt(): Promise<void> {
    await this.stop();
    for (let i = 0; i < 30 && this.ctx.container!.running; i += 1) await new Promise((r) => setTimeout(r, 1000));
    if (this.ctx.container!.running) await this.destroy();
  }

  private running(status: string): boolean {
    return status === 'running' || status === 'healthy';
  }

  /**
   * The container's own account of what it is doing. Asked on its port directly: a request through
   * containerFetch counts as activity and would keep an idle container (and its bill) running for another
   * sleepAfter each time someone looks at /admin/storage.
   */
  private async peek(): Promise<ProcessorStatus> {
    const port = this.ctx.container!.getTcpPort(this.defaultPort);
    return (await (await port.fetch('http://container/status')).json()) as ProcessorStatus;
  }

  /**
   * Start the container if needed and have it look at the queue now (and run the backup). Not started when it has run
   * as long as it may (state «out_of_time»).
   */
  async wake(backup = false): Promise<ProcessorStatus> {
    if (!this.ctx.container!.running) {
      const seconds = this.#clock.begin(Date.now());
      if (!seconds) return { state: 'out_of_time', time: this.#clock.report(Date.now()) };
      // Stopped from here when the time is up; the program also ends itself a little later, should this object not get to it.
      this.envVars = { ...this.envVars, RA_STOP_AFTER: String(seconds + 60) };
      this.deleteSchedules('timeUp');
      await this.schedule(seconds, 'timeUp');
    }
    try {
      await this.startAndWaitForPorts();
      // On its port directly: containerFetch would start a container that has just stopped once more.
      this.renewActivityTimeout();
      const response = await this.ctx.container!.getTcpPort(this.defaultPort).fetch(`http://container/wake${backup ? '?backup=1' : ''}`, { method: 'POST' });
      return { state: 'healthy', ...((await response.json()) as object), time: this.#clock.report(Date.now()) };
    } finally {
      if (!this.ctx.container!.running) this.#clock.end(Date.now());
    }
  }

  /**
   * Stop the container (the work in hand is picked up again: claims not renewed for 20 minutes lapse)
   * and start it again, e.g. to run a newly deployed image right away.
   */
  async restart(): Promise<ProcessorStatus> {
    if (this.ctx.container!.running) await this.halt();
    return this.wake();
  }

  /** What the container is doing, without starting it. */
  async status(): Promise<ProcessorStatus> {
    const state = await this.getState();
    const time = this.#clock.report(Date.now());
    // Exit code 0 is how an idle container stops (SIGTERM, then a clean exit); only another code is a failure.
    if (state.status === 'stopped_with_code' && !state.exitCode) return { state: 'stopped', time };
    if (!this.running(state.status)) return { state: state.status, time };
    try {
      return { ...(await this.peek()), state: state.status, time };
    } catch (e) {
      return { state: state.status, time, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Idle for sleepAfter: stop, unless a long job (a video, the first backup) is still going. */
  override async onActivityExpired(): Promise<void> {
    const state = await this.getState();
    if (!this.running(state.status)) return;
    try {
      const s = await this.peek();
      if (s.busy && Date.now() - (s.progress_at ?? 0) * 1000 < BUSY_LIMIT_MS) return; // the timer is renewed after this
    } catch {
      // not answering: stop it
    }
    await this.halt();
  }
}

export function processor(env: Env) {
  return getContainer(env.PROCESSOR, PROCESSOR_NAME);
}
