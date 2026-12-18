// A work's later presses for the 年表: its editions that were first sold at an event of their own (版本资料「首发活动」).

import type { EditionRow } from '../db';

export interface Reissue { edition: string; event: string; date: string; name: string }

const FORMAT = /\s+-\s+(?:\d+bit\s+)?(?:wav|flac|mp3|m4a|ogg|aac|alac|aiff?)$/i;

/**
 * One per event and name, on its earliest day, oldest first. The name is what the editions of one press share:
 * «第 2 版», not «第 2 版 - flac» and «第 2 版 - wav» (an edition without a name goes by its type). An edition without a
 * date cannot be placed on the 年表, and one that names the work's own event is no later press.
 */
export function reissuesOf(event: string | null, editions: Pick<EditionRow, 'id' | 'slot' | 'name' | 'event' | 'release_date'>[], typeName: (e: { slot: string }) => string): Reissue[] {
  const out = new Map<string, Reissue>();
  for (const e of [...editions].sort((a, b) => (a.release_date ?? '').localeCompare(b.release_date ?? ''))) {
    const at = e.event?.trim();
    if (!at || !e.release_date || at === event?.trim()) continue;
    const name = e.name.replace(FORMAT, '').trim() || typeName(e);
    if (!out.has(`${at}/${name}`)) out.set(`${at}/${name}`, { edition: e.id, event: at, date: e.release_date, name });
  }
  return [...out.values()];
}
