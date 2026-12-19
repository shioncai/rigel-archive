import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { db } from '../../../../lib/db';
import { fail, json, readJson } from '../../../../lib/api';
import { pendingCounts } from '../../../../lib/processing';
import { quota, quotaError } from '../../../../lib/quota';
import { backupSettings, processor } from '../../../../processor';

// The processing container, for operators (`uv run ra processor …`): its status, the queue and the plan's usage; start it,
// restart it on a newly deployed image, or run the backup now.

export const GET: APIRoute = async () => {
  // The usage first and by itself: it is what one looks for when the database no longer answers.
  const usage = await quota().report().catch(() => null);
  const [status, pending] = await Promise.all([
    processor(env).status().catch((e) => ({ state: 'unavailable', error: e instanceof Error ? e.message : String(e) })),
    pendingCounts(db()).catch((e) => { if (quotaError(e)) return null; throw e; }),
  ]);
  return json({
    status, pending, backup_configured: backupSettings(env) !== null,
    usage: usage && Object.fromEntries(usage.map((m) => [m.meter, { today: m.today, visitors_today: m.publicToday, last_31_days: m.total, stops_at: m.window, included: m.included }])),
  });
};

export const POST: APIRoute = async ({ request }) => {
  try {
    const body = await readJson(request);
    const stub = processor(env);
    switch (body.action) {
      case 'wake':
        return json({ status: await stub.wake() });
      case 'restart':
        return json({ status: await stub.restart() });
      case 'backup':
        if (!backupSettings(env)) return fail('备份还没有设置');
        return json({ status: await stub.wake(true) });
      default:
        return fail('未知的操作');
    }
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
};
