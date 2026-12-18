// The translations table: catalog texts (a work's title and 介绍, an edition's public note, a post …) in each of the
// site's languages, saved from the admin's forms as `<field>_<lang>` inputs.

import type { ChangeSet } from './changes';
import { db } from './db';
import { SITE_LANGS } from './i18n';

interface Row { field: string; lang: string; value: string; status: string }

/** The translations of `fields` from the form (those it has), written for one row of `entity` into `cs`. */
export async function saveTexts(cs: ChangeSet, entity: string, id: string, fields: readonly string[], form: FormData): Promise<void> {
  const { results } = await db()
    .prepare('SELECT field, lang, value, status FROM translations WHERE entity = ? AND entity_id = ?')
    .bind(entity, id)
    .all<Row>();
  for (const field of fields) {
    for (const lang of SITE_LANGS) {
      if (!form.has(`${field}_${lang}`)) continue;
      const value = String(form.get(`${field}_${lang}`) ?? '').trim();
      const key = { entity, entity_id: id, field, lang };
      const existing = results.find((r) => r.field === field && r.lang === lang);
      if (existing && !value) await cs.delete('translation', key);
      else if (existing && value && value !== existing.value) cs.updateKnown('translation', key, existing as unknown as Record<string, unknown>, { value });
      else if (!existing && value) cs.create('translation', { ...key, value, status: 'approved' });
    }
  }
}

/** Every translation of some rows of `entity`, deleted with them. */
export async function dropTexts(cs: ChangeSet, entity: string, ...ids: string[]): Promise<void> {
  const { results } = await db()
    .prepare('SELECT entity_id, field, lang FROM translations WHERE entity = ? AND entity_id IN (SELECT value FROM json_each(?))')
    .bind(entity, JSON.stringify(ids))
    .all<{ entity_id: string; field: string; lang: string }>();
  for (const r of results) await cs.delete('translation', { entity, entity_id: r.entity_id, field: r.field, lang: r.lang });
}

/** One row's translations as the forms show them: `${field}/${lang}` → text. */
export async function textsOf(entity: string, id: string): Promise<Map<string, string>> {
  const { results } = await db().prepare('SELECT field, lang, value FROM translations WHERE entity = ? AND entity_id = ?').bind(entity, id).all<Row>();
  return new Map(results.map((r) => [`${r.field}/${r.lang}`, r.value]));
}
