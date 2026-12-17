// 公开站内容 (pages/admin/site.astro; migration 0021): what the organizers add to the public site by hand — the
// author's posts for the home page (近况), the notice pinned above them, and the 年表's own entries and changes to
// its automatic ones (lib/public/content.ts reads them). Every save goes through a ChangeSet, so it shows in 修改记录,
// can be undone, and renews the public pages (meta.public_version).

import { ChangeSet } from './changes';
import { ARCHIVE_CHOICE_LABELS, ARCHIVE_CHOICES } from './constants';
import { db } from './db';
import { N_, summary, UserError } from './i18n';
import { AUTO_CATEGORY_SQL, CATEGORY_SQL } from './public/archive';
import { FILED_FILE, LISTED_FILE, PUBLIC_EDITION, PUBLIC_RELEASE } from './public/rules';

export const CONTENT_LANGS = ['zh', 'ja', 'en'] as const;
type Lang = (typeof CONTENT_LANGS)[number];
export type Platform = 'x' | 'facebook' | 'other';
export const TIMELINE_KINDS = ['event', 'era', 'game', 'other', 'release'] as const;

export interface PostRow { id: string; platform: Platform; url: string; author: string; posted_on: string; body: string; release_id: string | null; hidden: number; created_at: string }
export interface NoticeRow { id: string; body: string; link: string | null; starts_on: string | null; ends_on: string | null; created_at: string }
export interface EntryRow { id: string; auto_key: string | null; date: string | null; kind: string | null; title: string | null; detail: string | null; link: string | null; featured: number | null; hidden: number; created_at: string }
export type Texts = Map<string, string>; // `${id}/${field}/${lang}` → value

const text = (form: FormData, name: string) => String(form.get(name) ?? '').trim();
const orNull = (v: string) => (v === '' ? null : v);
const DATE = /^\d{4}(-\d{2}(-\d{2})?)?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function link(v: string): string | null {
  if (!v) return null;
  if (v.startsWith('/')) return v;
  try {
    const u = new URL(v);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {
    // below
  }
  throw new UserError('链接要以 https:// 或 / 开头');
}

export function platformOf(url: string): Platform {
  try {
    const host = new URL(url).hostname.replace(/^www\.|^mobile\./, '');
    if (host === 'x.com' || host === 'twitter.com') return 'x';
    if (host === 'facebook.com' || host === 'fb.com' || host === 'm.facebook.com') return 'facebook';
  } catch {
    // not an address
  }
  return 'other';
}

export async function loadContent() {
  const database = db();
  const [posts, notices, entries, texts] = await Promise.all([
    database.prepare('SELECT * FROM posts ORDER BY posted_on DESC, created_at DESC').all<PostRow>(),
    database.prepare('SELECT * FROM notices ORDER BY created_at DESC').all<NoticeRow>(),
    database.prepare('SELECT * FROM timeline_entries ORDER BY coalesce(date, auto_key) DESC').all<EntryRow>(),
    database.prepare("SELECT entity, entity_id, field, lang, value FROM translations WHERE entity IN ('post', 'notice', 'timeline')").all<{ entity: string; entity_id: string; field: string; lang: string; value: string }>(),
  ]);
  const byEntity = new Map<string, Texts>([['post', new Map()], ['notice', new Map()], ['timeline', new Map()]]);
  for (const r of texts.results) byEntity.get(r.entity)?.set(`${r.entity_id}/${r.field}/${r.lang}`, r.value);
  return { posts: posts.results, notices: notices.results, entries: entries.results, texts: byEntity };
}

/** The translations of `fields` from the form (`<field>_<lang>`), written for one row. */
async function saveTexts(cs: ChangeSet, entity: string, id: string, fields: readonly string[], form: FormData) {
  const { results } = await db()
    .prepare('SELECT field, lang, value, status FROM translations WHERE entity = ? AND entity_id = ?')
    .bind(entity, id)
    .all<{ field: string; lang: string; value: string; status: string }>();
  for (const field of fields) {
    for (const lang of CONTENT_LANGS) {
      if (!form.has(`${field}_${lang}`)) continue;
      const value = text(form, `${field}_${lang}`);
      const key = { entity, entity_id: id, field, lang };
      const existing = results.find((r) => r.field === field && r.lang === lang);
      if (existing && !value) await cs.delete('translation', key);
      else if (existing && value && value !== existing.value) cs.updateKnown('translation', key, existing, { value });
      else if (!existing && value) cs.create('translation', { ...key, value, status: 'approved' });
    }
  }
}

async function dropTexts(cs: ChangeSet, entity: string, id: string) {
  const { results } = await db().prepare('SELECT field, lang FROM translations WHERE entity = ? AND entity_id = ?').bind(entity, id).all<{ field: string; lang: Lang }>();
  for (const r of results) await cs.delete('translation', { entity, entity_id: id, field: r.field, lang: r.lang });
}

// ------------------------------------------------------------------ 近况

/**
 * A post on X as its oEmbed gives it (publish.twitter.com, no account needed): the text, who posted it and the
 * day. Null when X does not answer (a deleted or private post, the service down): the organizer types it in.
 * X cuts a long post short there (it ends in …): its whole text then comes from fxtwitter, when it answers.
 */
export async function fetchXPost(url: string): Promise<{ body: string; author: string; date: string | null } | null> {
  try {
    const res = await fetch(`https://publish.twitter.com/oembed?omit_script=1&dnt=true&url=${encodeURIComponent(url)}`, { headers: { accept: 'application/json' } });
    if (!res.ok) return null;
    const data = (await res.json()) as { html?: string; author_name?: string };
    const html = data.html ?? '';
    const p = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(html)?.[1] ?? '';
    const decode = (s: string) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
      .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
    const body = decode(p.replace(/<br\s*\/?>/gi, '\n').replace(/<a [^>]*>(pic\.twitter\.com\/\w+)<\/a>/gi, '').replace(/<[^>]+>/g, '')).trim();
    const when = /<a [^>]*>([A-Z][a-z]+ \d{1,2}, \d{4})<\/a>\s*<\/blockquote>/.exec(html)?.[1];
    const parsed = when ? new Date(`${when} UTC`) : null;
    const whole = cutShort(body) ? await fullXText(url) : null;
    return { body: whole ?? body, author: data.author_name ?? '', date: parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString().slice(0, 10) : null };
  } catch {
    return null;
  }
}

/** A text X gave only the start of. */
const cutShort = (body: string) => /(…|\.\.\.)\s*(https:\/\/t\.co\/\w+)?\s*$/.test(body);

/**
 * The whole text of a post on X from fxtwitter (api.fxtwitter.com: public, no account), links written out in
 * full. Null when it does not answer.
 */
async function fullXText(url: string): Promise<string | null> {
  const id = /\/status(?:es)?\/(\d+)/.exec(url)?.[1];
  if (!id) return null;
  try {
    const res = await fetch(`https://api.fxtwitter.com/status/${id}`, { headers: { accept: 'application/json', 'user-agent': 'RigelArchive/1.0' } });
    if (!res.ok) return null;
    const data = (await res.json()) as { tweet?: { text?: string } };
    return data.tweet?.text?.trim() || null;
  } catch {
    return null;
  }
}

export async function savePost(actor: string, id: string | null, form: FormData): Promise<number> {
  const url = link(text(form, 'url'));
  if (!url || url.startsWith('/')) throw new UserError('请填写帖子的链接');
  const platform = platformOf(url);
  let body = text(form, 'body');
  let author = text(form, 'author');
  let date = text(form, 'posted_on');
  // An empty text on X: asked from X itself. A text X gave only the start of: its whole text, when it can be had.
  if (body && platform === 'x' && cutShort(body)) body = (await fullXText(url)) ?? body;
  if ((!body || !author || !date) && platform === 'x') {
    const got = await fetchXPost(url);
    if (got) {
      body ||= got.body;
      author ||= got.author;
      date ||= got.date ?? '';
    }
  }
  if (!body) throw new UserError('没能从 X 取到帖子正文，请手动填写');
  if (!author) author = 'Rigël Theatre';
  if (!DAY.test(date)) throw new UserError('日期请写成 2026-12-01 这样');
  const row = { platform, url, author, posted_on: date, body, release_id: orNull(text(form, 'release_id')), hidden: form.get('hidden') ? 1 : 0 };
  const database = db();
  const cs = new ChangeSet(database, actor, summary(id ? '公开站：修改近况帖子 {date}' : '公开站：收录近况帖子 {date}', { date }));
  const postId = id ?? `post_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  if (id) {
    if (!(await cs.update('post', { id }, row))) throw new UserError('找不到这条帖子');
  } else {
    cs.create('post', { id: postId, ...row });
  }
  await saveTexts(cs, 'post', postId, ['body'], form);
  return cs.commit();
}

export async function deletePost(actor: string, id: string): Promise<number> {
  const cs = new ChangeSet(db(), actor, summary('公开站：删除近况帖子'));
  await dropTexts(cs, 'post', id);
  if (!(await cs.delete('post', { id }))) throw new UserError('找不到这条帖子');
  return cs.commit();
}

// ------------------------------------------------------------------ 置顶公告

export async function saveNotice(actor: string, id: string | null, form: FormData): Promise<number> {
  const body = text(form, 'body');
  if (!body) throw new UserError('请填写公告内容');
  const starts = orNull(text(form, 'starts_on'));
  const ends = orNull(text(form, 'ends_on'));
  if ((starts && !DAY.test(starts)) || (ends && !DAY.test(ends))) throw new UserError('日期请写成 2026-12-01 这样');
  const row = { body, link: link(text(form, 'link')), starts_on: starts, ends_on: ends };
  const cs = new ChangeSet(db(), actor, summary(id ? '公开站：修改置顶公告' : '公开站：新建置顶公告'));
  const noticeId = id ?? `notice_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  if (id) {
    if (!(await cs.update('notice', { id }, row))) throw new UserError('找不到这条公告');
  } else {
    cs.create('notice', { id: noticeId, ...row });
  }
  await saveTexts(cs, 'notice', noticeId, ['body'], form);
  return cs.commit();
}

export async function deleteNotice(actor: string, id: string): Promise<number> {
  const cs = new ChangeSet(db(), actor, summary('公开站：删除置顶公告'));
  await dropTexts(cs, 'notice', id);
  if (!(await cs.delete('notice', { id }))) throw new UserError('找不到这条公告');
  return cs.commit();
}

// ------------------------------------------------------------------ 年表

/**
 * An entry of the 年表's own (no auto_key), or a change to an automatic one (auto_key 'release:<id>' or
 * 'event:<name>'; its empty fields keep the automatic values).
 */
export async function saveEntry(actor: string, id: string | null, form: FormData): Promise<number> {
  const autoKey = orNull(text(form, 'auto_key'));
  const date = orNull(text(form, 'date'));
  if (date && !DATE.test(date)) throw new UserError('日期请写成 2026、2026-12 或 2026-12-01');
  const featuredRaw = text(form, 'featured');
  const featured = featuredRaw === '1' ? 1 : featuredRaw === '0' ? 0 : null;
  const kind = text(form, 'kind');
  const row = {
    auto_key: autoKey,
    date,
    kind: autoKey ? null : (TIMELINE_KINDS as readonly string[]).includes(kind) ? kind : 'other',
    title: orNull(text(form, 'title')),
    detail: orNull(text(form, 'detail')),
    link: link(text(form, 'link')),
    featured: autoKey ? featured : featured ?? 0,
    hidden: form.get('hidden') ? 1 : 0,
  };
  if (!autoKey && (!row.date || !row.title)) throw new UserError('自己的条目需要日期和标题');
  const database = db();
  if (autoKey && !id) {
    const taken = await database.prepare('SELECT id FROM timeline_entries WHERE auto_key = ?').bind(autoKey).first<{ id: string }>();
    if (taken) id = taken.id;
  }
  const cs = new ChangeSet(database, actor, summary(autoKey ? '公开站：修改年表的自动条目 {key}' : id ? '公开站：修改年表条目 {key}' : '公开站：新建年表条目 {key}', { key: autoKey ?? row.title ?? '' }));
  const entryId = id ?? `tl_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  if (id) {
    if (!(await cs.update('timeline_entry', { id }, row))) throw new UserError('找不到这个条目');
  } else {
    cs.create('timeline_entry', { id: entryId, ...row });
  }
  await saveTexts(cs, 'timeline', entryId, ['title', 'detail'], form);
  return cs.commit();
}

export async function deleteEntry(actor: string, id: string): Promise<number> {
  const cs = new ChangeSet(db(), actor, summary('公开站：删除年表条目'));
  await dropTexts(cs, 'timeline', id);
  if (!(await cs.delete('timeline_entry', { id }))) throw new UserError('找不到这个条目');
  return cs.commit();
}

/**
 * 重点 or 隐藏 on one entry of the 年表, from the list's buttons: `key` is an automatic entry's key
 * ('release:<id>', 'event:<name>') or an own entry's id. 重点 on an automatic entry may go back to automatic
 * ('' = null): a change that then changes nothing is removed.
 */
export async function setEntryFlag(actor: string, key: string, flag: 'featured' | 'hidden', raw: string): Promise<number> {
  const value = raw === '1' ? 1 : raw === '0' ? 0 : null;
  if (flag === 'hidden' && value === null) throw new UserError('未知的表单');
  const database = db();
  const auto = /^(release|event):/.test(key);
  const row = await database
    .prepare(auto ? 'SELECT * FROM timeline_entries WHERE auto_key = ?' : 'SELECT * FROM timeline_entries WHERE id = ?')
    .bind(key)
    .first<EntryRow>();
  if (!auto && !row) throw new UserError('找不到这个条目');
  const label = auto ? key.replace(/^(release|event):/, '') : row?.title ?? '';
  const what = flag === 'hidden' ? (value ? N_('隐藏') : N_('取消隐藏')) : value === 1 ? N_('标为重点') : value === 0 ? N_('取消重点') : N_('重点改回自动');
  const cs = new ChangeSet(database, actor, summary('公开站：年表条目 {key} {what}', { key: label, what }));
  if (!row) {
    cs.create('timeline_entry', {
      id: `tl_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`, auto_key: key, date: null, kind: null, title: null, detail: null, link: null,
      featured: flag === 'featured' ? value : null, hidden: flag === 'hidden' ? value : 0,
    });
    return cs.commit();
  }
  const next = { ...row, [flag]: flag === 'featured' && !auto ? value ?? 0 : value };
  // An automatic entry's change that keeps nothing of its own goes away.
  const empty = auto && !next.hidden && next.featured === null && !next.date && !next.title && !next.detail && !next.link;
  if (empty) {
    const texts = await database.prepare("SELECT 1 FROM translations WHERE entity = 'timeline' AND entity_id = ? LIMIT 1").bind(row.id).first();
    if (!texts) {
      await cs.delete('timeline_entry', { id: row.id });
      return cs.commit();
    }
  }
  cs.updateKnown('timeline_entry', { id: row.id }, { [flag]: row[flag] }, { [flag]: next[flag] });
  return cs.commit();
}

// ------------------------------------------------------------------ 名义

export interface EraEdit { id: string; name: string; years: string | null; sort: number; works: number; texts: Texts }

export async function loadEras(): Promise<EraEdit[]> {
  const database = db();
  const [{ results: eras }, { results: texts }] = await Promise.all([
    database
      .prepare('SELECT e.id, e.name, e.years, e.sort, (SELECT count(*) FROM releases r WHERE r.era_id = e.id) AS works FROM eras e ORDER BY e.sort, e.name')
      .all<{ id: string; name: string; years: string | null; sort: number; works: number }>(),
    database.prepare("SELECT entity_id, field, lang, value FROM translations WHERE entity = 'era'").all<{ entity_id: string; field: string; lang: string; value: string }>(),
  ]);
  return eras.map((e) => ({ ...e, texts: new Map(texts.filter((x) => x.entity_id === e.id).map((x) => [`${e.id}/${x.field}/${x.lang}`, x.value])) }));
}

/**
 * A 名义's name (its folder in the 整理台 keeps it), the years it covers, and its name and description in each
 * language (the public site shows the Japanese description where a language has none).
 */
export async function saveEra(actor: string, id: string, form: FormData): Promise<number> {
  const database = db();
  const era = await database.prepare('SELECT id, name, years FROM eras WHERE id = ?').bind(id).first<{ id: string; name: string; years: string | null }>();
  if (!era) throw new UserError('找不到这个名义');
  const name = text(form, 'name');
  if (!name) throw new UserError('名称不能为空');
  if (name !== era.name && (await database.prepare('SELECT 1 FROM eras WHERE name = ? AND id != ?').bind(name, id).first())) throw new UserError('已有同名的名义');
  const cs = new ChangeSet(database, actor, summary('公开站：修改名义 {name}', { name }));
  cs.updateKnown('era', { id }, { name: era.name, years: era.years }, { name, years: orNull(text(form, 'years')) });
  await saveTexts(cs, 'era', id, ['name', 'description'], form);
  return cs.commit();
}

/** Move a 名义 one place earlier (-1) or later (1) in the order the site lists them (oldest first). */
export async function moveEra(actor: string, id: string, step: number): Promise<number> {
  const database = db();
  const { results } = await database.prepare('SELECT id, name, sort FROM eras ORDER BY sort, name').all<{ id: string; name: string; sort: number }>();
  const i = results.findIndex((e) => e.id === id);
  const j = i + Math.sign(step);
  if (i < 0 || j < 0 || j >= results.length) return 0;
  const order = [...results];
  [order[i], order[j]] = [order[j], order[i]];
  const cs = new ChangeSet(database, actor, summary('公开站：调整名义顺序'));
  order.forEach((e, n) => {
    if (e.sort !== n) cs.updateKnown('era', { id: e.id }, { sort: e.sort }, { sort: n });
  });
  return cs.commit();
}

// ------------------------------------------------------------------ 资料库分类

export { ARCHIVE_CHOICES, ARCHIVE_CHOICE_LABELS } from './constants';

/** The 资料库 category of some files: one of ARCHIVE_CHOICES, or '' for 自动 (by the kind of file). */
export async function setArchiveCategory(actor: string, ids: string[], value: string): Promise<number> {
  if (value !== '' && !(ARCHIVE_CHOICES as readonly string[]).includes(value)) throw new UserError('未知的分类');
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) throw new UserError('没有选中文件');
  const cs = new ChangeSet(db(), actor, summary('资料库：{n} 个文件改为「{category}」', { n: unique.length, category: ARCHIVE_CHOICE_LABELS[value] }));
  cs.updateFiles(unique, { archive: value || null });
  return cs.commit();
}

export interface ArchiveRow {
  id: string; name: string; ext: string; kind: string; archive: string | null; cat: string | null; auto: string | null; shown: number;
  release_id: string; release_title: string; catalog_no: string | null; edition_id: string; edition_name: string; slot: string;
}
export const ARCHIVE_PAGE = 100;

/**
 * The 资料库 as the admin sorts it: how many filed files each category holds (and how many of them the public
 * site lists), and one page of the files of a category ('none': kept out by hand) or of the files whose name
 * has `q`, whatever their category.
 */
export async function archiveOverview(cat: string, q: string, page: number) {
  const database = db();
  const category = `CASE WHEN f.archive = 'none' THEN 'none' ELSE ${CATEGORY_SQL} END`;
  const shown = `CASE WHEN ${LISTED_FILE} AND ${PUBLIC_EDITION} AND ${PUBLIC_RELEASE} THEN 1 ELSE 0 END`;
  const from = `FROM files f JOIN editions e ON e.id = f.edition_id JOIN releases r ON r.id = e.release_id WHERE ${FILED_FILE}`;
  const where = q ? 'instr(lower(coalesce(f.download_name, f.name)), lower(?)) > 0' : `${category} = ?`;
  const [{ results: counts }, { results: rows }, total] = await Promise.all([
    database.prepare(`SELECT ${category} AS cat, count(*) AS n, sum(${shown}) AS shown ${from} AND ${category} IS NOT NULL GROUP BY 1`).all<{ cat: string; n: number; shown: number }>(),
    database
      .prepare(
        `SELECT f.id, coalesce(f.download_name, f.name) AS name, f.ext, f.kind, f.archive, ${category} AS cat, ${AUTO_CATEGORY_SQL} AS auto, ${shown} AS shown,
                r.id AS release_id, r.title AS release_title, r.catalog_no, e.id AS edition_id, e.name AS edition_name, e.slot
         ${from} AND ${where}
         ORDER BY r.release_date DESC NULLS LAST, r.title, e.sort, name LIMIT ${ARCHIVE_PAGE} OFFSET ${Math.max(0, page) * ARCHIVE_PAGE}`,
      )
      .bind(q || cat)
      .all<ArchiveRow>(),
    database.prepare(`SELECT count(*) AS n ${from} AND ${where}`).bind(q || cat).first<{ n: number }>(),
  ]);
  return { counts: new Map(counts.map((c) => [c.cat, c])), rows, total: total?.n ?? 0 };
}
