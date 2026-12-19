// 资料库 (设计文档「公开站方案 · 页面与网址」): the material beside the music — archived web pages (browsed in
// 官网博物馆), videos, MIDI and BMS charts by the kind of file the processing program found, and sheet music by what
// the 整理台 says a file is for (用途 score: a PDF may as well be a booklet) — wherever in the catalogue it was filed,
// unless the organizers chose another category or none (公开站内容 → 资料库, the file page, the 整理台's menu).
// Everything listed follows the public rules: third-party files are listed by name only.
//
// 官网博物馆: an edition with archived web pages is one copy of a site (a Wayback capture, a mirror kept in the
// 合辑, a crawl). Its files keep the site's folders below the edition's own folder, so a page and what it links to
// are served under /museum/<edition>/<the same path> (pages/museum/[edition]/[...path].ts), and the page's own
// relative links keep working.

import type { EditionAccessRow } from '../access';
import { mimeFor } from '../constants';
import { parseFormat } from '../db';
import { formatBytes } from '../format';
import { N_, type T } from '../i18n';
import { imageSrc, videoSources, type MediaUrls, type Source } from '../media';
import { derivedFor } from '../processing';
import { kept as keep } from './kept';
import { accessOf, isOpen, LISTED_FILE, OPEN_FILE, PREVIEW_EDGE, PUBLIC_EDITION, PUBLIC_RELEASE } from './rules';

export type ArchiveKind = 'web' | 'video' | 'midi' | 'chart' | 'score';
export const ARCHIVE_KINDS: ArchiveKind[] = ['web', 'video', 'midi', 'chart', 'score'];

/** What a category is called and says of itself (texts translated where shown). */
export const ARCHIVE_LABELS: Record<ArchiveKind, { name: string; unit: string; text: string }> = {
  web: { name: N_('官网与旧站存档'), unit: N_('{n} 个网页文件'), text: N_('rigeltheatre.com 与更早个人网站的存档，可在「官网博物馆」里浏览。') },
  video: { name: N_('视频'), unit: N_('{n} 个'), text: N_('PV、制作花絮与作者在社交网站发的短视频。') },
  midi: { name: N_('MIDI'), unit: N_('{n} 个'), text: N_('Delta Records 时期公开的 MIDI 曲，以及爱好者的扒谱。') },
  chart: { name: N_('BMS 谱面'), unit: N_('{n} 个'), text: N_('Grand Thaw 与 Delta Records 的 BMS 作品，含谱面文件。') },
  score: { name: N_('乐谱'), unit: N_('{n} 份'), text: N_('爱好者制作的非官方乐谱（PDF、MuseScore）。') },
};

/**
 * The files each category takes by themselves (they do not overlap): by the kind of file the processing program
 * found, and 乐谱 by what the 整理台 says a file is for (用途 score), of any type but MIDI.
 */
const AUTO: Record<ArchiveKind, string> = {
  web: "f.kind = 'web' AND f.role IS NOT 'score'",
  video: "f.kind = 'video' AND f.role IS NOT 'score'",
  midi: "f.kind = 'midi'",
  chart: "f.kind = 'chart' AND f.role IS NOT 'score'",
  score: "f.role = 'score' AND f.kind != 'midi'",
};
/** The category the organizers chose (files.archive, migration 0022) comes first; 'none' keeps a file out. */
const IN = Object.fromEntries(ARCHIVE_KINDS.map((k) => [k, `(f.archive = '${k}' OR (f.archive IS NULL AND ${AUTO[k]}))`])) as Record<ArchiveKind, string>;
/** The category a file would take by itself (the admin shows it beside the choice). */
export const AUTO_CATEGORY_SQL = `CASE ${ARCHIVE_KINDS.map((k) => `WHEN ${AUTO[k]} THEN '${k}'`).join(' ')} END`;
/** A file's category, or null when the 资料库 does not list it (lib/public/search.ts names files by it too). */
export const CATEGORY_SQL = `CASE WHEN f.archive = 'none' THEN NULL WHEN f.archive IS NOT NULL THEN f.archive ELSE ${AUTO_CATEGORY_SQL} END`;
const ANY_SQL = `(${ARCHIVE_KINDS.map((k) => `(${IN[k]})`).join(' OR ')})`;

/** How many files of each kind the 资料库 lists. */
export const archiveCounts = (database: D1Database) => keep('archive-counts', () => readCounts(database));

async function readCounts(database: D1Database): Promise<Record<ArchiveKind, number>> {
  const { results } = await database
    .prepare(
      `SELECT ${CATEGORY_SQL} AS kind, count(*) AS n FROM files f JOIN editions e ON e.id = f.edition_id JOIN releases r ON r.id = e.release_id
       WHERE ${ANY_SQL} AND ${LISTED_FILE} AND ${PUBLIC_EDITION} AND ${PUBLIC_RELEASE} GROUP BY 1`,
    )
    .all<{ kind: ArchiveKind; n: number }>();
  const out = Object.fromEntries(ARCHIVE_KINDS.map((k) => [k, 0])) as Record<ArchiveKind, number>;
  for (const r of results) out[r.kind] = r.n;
  return out;
}

export interface ArchiveFile {
  id: string;
  name: string;
  kind: ArchiveKind;
  size: string;
  work: { id: string; title: string; edition: string };
  /** Only listed (third party): no preview. */
  listed: boolean;
  /** Opens over the page (a picture) or in a new tab (a PDF, a text). */
  view: string | null;
  video: { sources: Source[]; poster: string | null } | null;
  /** A web page: its place in 官网博物馆. */
  museum: { edition: string; path: string } | null;
}

type Row = {
  id: string; name: string; download_name: string | null; kind: ArchiveKind; ext: string; size: number; sha256: string | null; blob_key: string | null; format: string | null;
  source_path: string | null; member_path: string | null;
  rights: string; pub_visible: number | null; pub_play: string | null; pub_clip: string | null; pub_quality: string | null; pub_download: number | null; folder_id: string | null;
  edition_id: string; release_id: string; release_title: string; edition_name: string;
  e_shown: number; e_visible: number; e_play: string; e_clip: string; e_quality: string; e_download: number;
};
const COLUMNS = `f.id, f.name, f.download_name, ${CATEGORY_SQL} AS kind, f.ext, f.size, f.sha256, f.blob_key, f.format, f.rights, f.folder_id, f.source_path, f.member_path,
  f.pub_visible, f.pub_play, f.pub_clip, f.pub_quality, f.pub_download, f.edition_id, r.id AS release_id, r.title AS release_title, e.name AS edition_name,
  e.pub_shown AS e_shown, e.pub_visible AS e_visible, e.pub_play AS e_play, e.pub_clip AS e_clip, e.pub_quality AS e_quality, e.pub_download AS e_download`;

/**
 * Files of the 资料库: of one kind, or the latest of all kinds but web pages (they come in hundreds; 官网博物馆
 * shows them), `limit` from `offset`. The total comes with them.
 */
export async function archiveFiles(
  database: D1Database, opts: { kind: ArchiveKind | null; limit: number; offset: number; urls: MediaUrls; t: T },
): Promise<{ files: ArchiveFile[]; total: number }> {
  const where = opts.kind ? IN[opts.kind] : `${ANY_SQL} AND NOT (${IN.web})`;
  const binds: string[] = [];
  const order = opts.kind ? 'ORDER BY coalesce(e.release_date, r.release_date) DESC NULLS LAST, r.title, coalesce(f.download_name, f.name)' : 'ORDER BY f.created_at DESC, f.name';
  const base = `FROM files f JOIN editions e ON e.id = f.edition_id JOIN releases r ON r.id = e.release_id
    WHERE ${where} AND ${LISTED_FILE} AND ${PUBLIC_EDITION} AND ${PUBLIC_RELEASE}`;
  const [{ results }, count] = await Promise.all([
    database.prepare(`SELECT ${COLUMNS} ${base} ${order} LIMIT ${Math.max(1, opts.limit)} OFFSET ${Math.max(0, opts.offset)}`).bind(...binds).all<Row>(),
    database.prepare(`SELECT count(*) AS n ${base}`).bind(...binds).first<{ n: number }>(),
  ]);
  const derived = await derivedFor(database, results.map((r) => r.sha256));
  const paths = await museumPaths(database, results.filter((r) => r.kind === 'web'));
  const files = results.map((r): ArchiveFile => {
    const access = accessOf(r as Parameters<typeof accessOf>[0], { pub_shown: r.e_shown, pub_visible: r.e_visible, pub_play: r.e_play, pub_clip: r.e_clip, pub_quality: r.e_quality, pub_download: r.e_download } as EditionAccessRow);
    const open = isOpen(access);
    const d = r.sha256 ? derived.get(r.sha256) : undefined;
    const fmt = parseFormat(r.format);
    let view: string | null = null;
    if (open && (r.kind === 'score' || /^(pdf|txt|png|jpe?g|gif|webp)$/i.test(r.ext))) {
      const small = !!fmt.width && !!fmt.height && Math.max(fmt.width, fmt.height) <= PREVIEW_EDGE;
      view = /^(png|jpe?g|gif|webp)$/i.test(r.ext) ? imageSrc(small ? opts.urls.original(r, true) : null, d, 1600, opts.urls) : opts.urls.original(r, false);
    }
    const video = open && r.kind === 'video' ? videoSources(opts.urls.original(r, false), d, mimeFor(r.ext), opts.urls) : null;
    const path = paths.get(r.id);
    return {
      id: r.id,
      name: r.download_name || r.name,
      kind: r.kind,
      size: open ? formatBytes(r.size) : opts.t('只列条目'),
      work: { id: r.release_id, title: r.release_title, edition: r.edition_name },
      listed: !open,
      view,
      video: video && video.sources.length ? video : null,
      museum: open && r.kind === 'web' && path !== undefined ? { edition: r.edition_id, path } : null,
    };
  });
  return { files, total: count?.n ?? 0 };
}

// ------------------------------------------------------------------ 官网博物馆

export interface Snapshot {
  edition: string;
  work: { id: string; title: string };
  name: string; // the edition's own name: which copy it is (Wayback Machine, 合辑镜像 2020-06-16 …)
  date: string | null;
  pages: number;
  /** The page it opens at: its home page (index.html nearest the top), else its first page. */
  start: string;
}

const HOME = /(^|\/)(index|default|top)\.html?$/i;

/**
 * Every copy of a site the 资料库 keeps: editions with public web pages, newest copies of each site first. With
 * `sitesOnly`, only works published on the web (网络发表: the sites themselves, 官网博物馆's list), not a CD's
 * extra pages or a game's manual.
 */
export const snapshots = (database: D1Database, sitesOnly = true) => keep(sitesOnly ? 'snapshots' : 'snapshots-all', () => readSnapshots(database, sitesOnly));

async function readSnapshots(database: D1Database, sitesOnly: boolean): Promise<Snapshot[]> {
  const { results } = await database
    .prepare(
      `SELECT e.id, e.name, e.release_date, r.id AS release_id, r.title, r.release_date AS release_date2, count(*) AS n
       FROM files f JOIN editions e ON e.id = f.edition_id JOIN releases r ON r.id = e.release_id
       WHERE f.kind = 'web' AND ${OPEN_FILE} AND ${PUBLIC_EDITION} AND ${PUBLIC_RELEASE}${sitesOnly ? " AND r.form = 'web'" : ''}
       GROUP BY e.id ORDER BY r.release_date DESC NULLS LAST, r.title, e.release_date DESC NULLS LAST`,
    )
    .all<{ id: string; name: string; release_date: string | null; release_id: string; title: string; n: number }>();
  const out: Snapshot[] = [];
  for (const r of results) {
    const tree = await editionTree(database, r.id);
    const pages = [...tree.files.keys()].filter((p) => /\.html?$/i.test(p));
    const start = pages.filter((p) => HOME.test(p)).sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))[0] ?? pages.sort()[0] ?? '';
    out.push({ edition: r.id, work: { id: r.release_id, title: r.title }, name: r.name, date: r.release_date, pages: pages.length, start });
  }
  return out;
}

export interface TreeFile { id: string; kind: string; ext: string; blob_key: string | null; size: number }
interface Tree { files: Map<string, TreeFile>; lower: Map<string, string>; at: number }

const TREE_KEEP = 300_000;
const trees = new Map<string, Tree>();

/**
 * The public files of an edition by their paths below its own folder («solros/solros_em.html»), kept for a few
 * minutes per Worker instance: a page of 官网博物馆 asks for its pictures and styles right after it.
 */
export async function editionTree(database: D1Database, editionId: string): Promise<Tree> {
  const kept = trees.get(editionId);
  if (kept && Date.now() - kept.at < TREE_KEEP) return kept;
  const { results } = await database
    .prepare(
      `WITH RECURSIVE tree(id, path) AS (
         SELECT id, '' FROM folders WHERE type = 'edition' AND edition_id = ?1
         UNION ALL
         SELECT c.id, tree.path || c.name || '/' FROM folders c JOIN tree ON c.parent_id = tree.id
       )
       SELECT coalesce(tree.path, '') || f.name AS path, f.id, f.kind, f.ext, f.blob_key, f.size
       FROM files f JOIN editions e ON e.id = f.edition_id JOIN releases r ON r.id = e.release_id LEFT JOIN tree ON tree.id = f.folder_id
       WHERE f.edition_id = ?1 AND ${OPEN_FILE} AND ${PUBLIC_EDITION} AND ${PUBLIC_RELEASE}`,
    )
    .bind(editionId)
    .all<TreeFile & { path: string }>();
  const files = new Map<string, TreeFile>();
  const lower = new Map<string, string>();
  for (const r of results) {
    if (files.has(r.path)) continue;
    files.set(r.path, { id: r.id, kind: r.kind, ext: r.ext, blob_key: r.blob_key, size: r.size });
    if (!lower.has(r.path.toLowerCase())) lower.set(r.path.toLowerCase(), r.path);
  }
  const tree = { files, lower, at: Date.now() };
  trees.set(editionId, tree);
  if (trees.size > 40) trees.delete(trees.keys().next().value!);
  return tree;
}

/** A file of a copy by the path a page asks for: as written, else in any case (the old servers did not mind), a folder by its index page. */
export function findInTree(tree: Tree, path: string): { path: string; file: TreeFile } | null {
  const clean = path.replace(/^\/+/, '');
  const tries = clean === '' || clean.endsWith('/') ? ['index.html', 'index.htm', 'default.htm', 'default.html'].map((n) => clean + n) : [clean];
  for (const p of tries) {
    const exact = tree.files.get(p);
    if (exact) return { path: p, file: exact };
    const other = tree.lower.get(p.toLowerCase());
    if (other) return { path: other, file: tree.files.get(other)! };
  }
  return null;
}

/** The paths of some web pages in their copies (for links from the 资料库's list into 官网博物馆). */
async function museumPaths(database: D1Database, rows: { id: string; edition_id: string }[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const edition of new Set(rows.map((r) => r.edition_id))) {
    const tree = await editionTree(database, edition);
    for (const [path, f] of tree.files) if (rows.some((r) => r.id === f.id)) out.set(f.id, path);
  }
  return out;
}
