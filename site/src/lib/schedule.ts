// Scheduled work (crons in wrangler.jsonc) and waking the processing container.

// The container's own module is not imported here: it imports the whole site (the Astro handler), and every page
// that wakes the container would get every page's styles in `astro dev`.
import { getContainer } from '@cloudflare/containers';
import type { ProcessorStatus } from '../processor';
import { backupSettings, PROCESSOR_NAME } from './backup-settings';
import { db, media } from './db';
import { readPending } from './embedded';
import { adoptCheckStatements, failAbandoned, pendingCounts } from './processing';

// The other cron, every 10 minutes, starts the processing container when anything is waiting (it stops by itself).
/** Every night at 04:17 in Japan: the encrypted backup. */
export const BACKUP_CRON = '17 19 * * *';

/** Start the container, unless it has run as long as the plan includes (state «out_of_time», lib/quota RunClock). */
export async function wakeProcessor(env: Env, backup = false): Promise<ProcessorStatus | null> {
  try {
    return await getContainer(env.PROCESSOR, PROCESSOR_NAME).wake(backup);
  } catch (e) {
    // Local development runs without the container (`uv run ra worker` does the work there).
    console.error('processing container not started:', e instanceof Error ? e.message : e);
    return null;
  }
}

/** After a request queued work (an upload): wake the container once the response has gone out. */
export function wakeAfter(locals: App.Locals, env: Env): void {
  locals.cfContext?.waitUntil(wakeProcessor(env));
}

/** Wake the container when there is work. */
export async function wakeIfPending(env: Env): Promise<void> {
  await failAbandoned(db());
  try {
    await db().batch(adoptCheckStatements(db()));
  } catch (e) {
    console.error('taking earlier check results failed:', e instanceof Error ? e.message : e);
  }
  const pending = await pendingCounts(db());
  if (Object.values(pending).some((n) => n > 0)) await wakeProcessor(env);
}

export async function onSchedule(cron: string, env: Env): Promise<void> {
  if (cron === BACKUP_CRON && backupSettings(env)) {
    await wakeProcessor(env, true);
    return;
  }
  // Each job on its own: one that fails must not hold up the other.
  try {
    await wakeIfPending(env);
  } catch (e) {
    console.error('looking for pending work failed:', e instanceof Error ? e.message : e);
  }
  // 文件原值: read the tags and pictures of stored audio not read yet (a few hundred per run).
  try {
    await readPending(db(), media(), 25_000);
  } catch (e) {
    console.error('reading embedded tags failed:', e instanceof Error ? e.message : e);
  }
}
