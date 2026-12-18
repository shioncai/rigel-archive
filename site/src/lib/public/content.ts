// What the organizers add to the public site by hand (migration 0021, the admin's 公开站内容): the author's posts on
// the home page (近况), the notice pinned above them, and the 年表 — the works' releases and the events they name,
// changed or hidden where the organizers say so, with entries of its own.

import { textsFor, type Context, type Work } from './catalog';
import { pagesFor } from './paths';

// ------------------------------------------------------------------ 近况

export interface Post {
  id: string;
  platform: 'x' | 'facebook' | 'other';
  url: string;
  author: string;
  date: string;
  body: string;
  /** In the page's language, when the organizers gave one (the card can switch between the two). */
  translation: string | null;
  /** The work it is about: its cover and page. */
  work: Work | null;
}

export async function latestPosts(database: D1Database, ctx: Context, works: Work[], n = 2): Promise<Post[]> {
  const { results } = await database
    .prepare('SELECT id, platform, url, author, posted_on, body, release_id FROM posts WHERE hidden = 0 ORDER BY posted_on DESC, created_at DESC LIMIT ?')
    .bind(n)
    .all<{ id: string; platform: Post['platform']; url: string; author: string; posted_on: string; body: string; release_id: string | null }>();
  const texts = await textsFor(database, 'post', results.map((r) => r.id));
  const byId = new Map(works.map((w) => [w.id, w]));
  return results.map((r) => {
    const tr = texts.get(`${r.id}/body/${ctx.lang}`);
    return {
      id: r.id, platform: r.platform, url: r.url, author: r.author, date: r.posted_on, body: r.body,
      translation: tr && tr !== r.body ? tr : null,
      work: r.release_id ? byId.get(r.release_id) ?? null : null,
    };
  });
}

// ------------------------------------------------------------------ 置顶公告

export interface Notice { id: string; body: string; link: string | null }

/** The notices showing today (Japan time, where the circle is), newest first. */
export async function currentNotices(database: D1Database, ctx: Context): Promise<Notice[]> {
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  const { results } = await database
    .prepare('SELECT id, body, link FROM notices WHERE (starts_on IS NULL OR starts_on <= ?1) AND (ends_on IS NULL OR ends_on >= ?1) ORDER BY created_at DESC LIMIT 3')
    .bind(today)
    .all<Notice>();
  const texts = await textsFor(database, 'notice', results.map((r) => r.id));
  return results.map((r) => ({ ...r, body: texts.get(`${r.id}/body/${ctx.lang}`) ?? r.body }));
}

// ------------------------------------------------------------------ 年表

export type TimelineKind = 'release' | 'event' | 'era' | 'game' | 'other';
export const TIMELINE_KINDS: TimelineKind[] = ['release', 'event', 'era', 'game', 'other'];

export interface TimelineEntry {
  key: string; // 'release:<id>', 'event:<name>', or an entry's own id
  date: string; // YYYY, YYYY-MM or YYYY-MM-DD
  kind: TimelineKind;
  title: string;
  detail: string | null;
  href: string | null;
  external: boolean;
  featured: boolean;
  work: Work | null;
}

export interface EntryRow {
  id: string; auto_key: string | null; date: string | null; kind: TimelineKind | null; title: string | null; detail: string | null;
  link: string | null; featured: number | null; hidden: number;
}

/** A work's release counts as 重点 by itself when it is an album with one of the circle's catalogue numbers. */
const featuredWork = (w: Work) => w.formId === 'album' && /^RTCD/i.test(w.catalog ?? '');

/** An entry as the admin's 年表 lists it: hidden ones too, with what it would be by itself and the row that changes it. */
export interface TimelineItem extends TimelineEntry {
  hidden: boolean;
  /** The automatic entry before the organizers' change (null for an entry of their own). */
  auto: TimelineEntry | null;
  /** The organizers' row: an entry of their own, or their change to an automatic one. */
  row: EntryRow | null;
  /** The works that name an event (its 「首发活动」), themselves or by one of their editions. */
  works: Work[];
}

/** Every entry of the 年表, hidden ones included, newest first. */
export async function timelineItems(database: D1Database, ctx: Context, works: Work[]): Promise<TimelineItem[]> {
  const { t, lang } = ctx;
  const pages = pagesFor(lang);
  const { results: rows } = await database.prepare('SELECT * FROM timeline_entries').all<EntryRow>();
  const texts = await textsFor(database, 'timeline', rows.map((r) => r.id));
  const text = (r: EntryRow, field: 'title' | 'detail') => texts.get(`${r.id}/${field}/${lang}`) ?? r[field];
  const changes = new Map(rows.filter((r) => r.auto_key).map((r) => [r.auto_key!, r]));

  const auto: { entry: TimelineEntry; works: Work[] }[] = [];
  for (const w of works) {
    if (!w.date) continue;
    auto.push({
      entry: {
        key: `release:${w.id}`,
        date: w.date,
        kind: 'release',
        title: w.title,
        detail: [w.form, w.catalog, w.tracks ? t('{n} 首', { n: w.tracks }) : null].filter(Boolean).join(' · '),
        href: pages.work(w.id),
        external: false,
        featured: featuredWork(w),
        work: w,
      },
      works: [w],
    });
  }
  // An event the works name: where they, or a later press of them, were first sold, on the day the first of these came out.
  const events = new Map<string, { date: string; work: Work; reissue: string | null }[]>();
  const sold = (name: string, at: { date: string; work: Work; reissue: string | null }) => events.set(name, [...(events.get(name) ?? []), at]);
  for (const w of works) {
    if (w.event && w.date) sold(w.event, { date: w.date, work: w, reissue: null });
    for (const r of w.reissues) sold(r.event, { date: r.date, work: w, reissue: r.name });
  }
  for (const [name, list] of events) {
    const sorted = list.sort((a, b) => a.date.localeCompare(b.date));
    const names = (some: typeof sorted) => some.map((x) => [x.work.title, x.reissue].filter(Boolean).join(' ')).join(t('、'));
    const [first, again] = [sorted.filter((x) => !x.reissue), sorted.filter((x) => x.reissue)];
    auto.push({
      entry: {
        key: `event:${name}`,
        date: sorted[0].date,
        kind: 'event',
        title: name,
        detail: [first.length ? t('首发：{works}', { works: names(first) }) : null, again.length ? t('再版：{works}', { works: names(again) }) : null].filter(Boolean).join(' · '),
        href: null,
        external: false,
        featured: false,
        work: null,
      },
      works: [...new Set(sorted.map((x) => x.work))],
    });
  }

  const out: TimelineItem[] = [];
  for (const { entry: e, works: named } of auto) {
    const c = changes.get(e.key);
    out.push({
      ...(c ? {
        ...e,
        date: c.date || e.date,
        title: text(c, 'title') || e.title,
        detail: text(c, 'detail') ?? e.detail,
        href: c.link || e.href,
        external: !!c.link,
        featured: c.featured === null ? e.featured : !!c.featured,
      } : e),
      hidden: !!c?.hidden,
      auto: e,
      row: c ?? null,
      works: named,
    });
  }
  for (const r of rows) {
    if (r.auto_key || !r.date || !r.title) continue;
    out.push({
      key: r.id,
      date: r.date,
      kind: r.kind ?? 'other',
      title: text(r, 'title') ?? r.title,
      detail: text(r, 'detail'),
      href: r.link,
      external: !!r.link,
      featured: !!r.featured,
      work: null,
      hidden: !!r.hidden,
      auto: null,
      row: r,
      works: [],
    });
  }
  // Newest first; on one day an event before the works it saw first sold, then the works by catalogue.
  const order: Record<TimelineKind, number> = { era: 0, event: 1, game: 2, release: 3, other: 4 };
  return out.sort((a, b) => b.date.localeCompare(a.date) || order[a.kind] - order[b.kind] || (a.work?.catalog ?? '~').localeCompare(b.work?.catalog ?? '~'));
}

/** Every entry of the 年表 the public site shows, newest first: the works' releases, the events they name, and the organizers' own entries. */
export async function publicTimeline(database: D1Database, ctx: Context, works: Work[]): Promise<TimelineEntry[]> {
  return (await timelineItems(database, ctx, works)).filter((e) => !e.hidden);
}
