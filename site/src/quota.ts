// The one account of what the site uses of Cloudflare's plan (lib/quota/ledger.ts): a Durable Object, so that every
// Worker instance in the world asks the same one.
import { DurableObject } from 'cloudflare:workers';
import { Ledger, limitsFrom, ROWS_USED_BEFORE, type Answer, type MeterReport, type Settlement } from './lib/quota/ledger';

export class Quota extends DurableObject<Env> {
  readonly #ledger: Ledger;

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env);
    this.#ledger = new Ledger(ctx.storage.sql, limitsFrom(env.QUOTA_LIMITS).limits, ROWS_USED_BEFORE);
  }

  settle(m: Settlement): Answer {
    return this.#ledger.settle(m, Date.now());
  }

  report(): MeterReport[] {
    return this.#ledger.report(Date.now());
  }
}
