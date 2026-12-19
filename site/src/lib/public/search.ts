// 搜索 (设计文档「公开站方案 · 页面与网址」): songs, recordings, works and the 资料库's files, by their titles in
// any language, case and accents aside — «aventyr» finds Äventyr, «erdelaten» Erdelåten. The catalogue is small
// (some thousand titles), so the titles are read and compared here rather than indexed in the database: once per
// change of the catalogue (kept.ts), not for every query. The page is kept at the edge per query like every public page.

import type { Context, TrackLine, Work } from './catalog';
import { trackLines } from './catalog';
import { CATEGORY_SQL } from './archive';
import { kept } from './kept';
import { LISTED_FILE, PUBLIC_EDITION, PUBLIC_RELEASE } from './rules';

export { fold, marked } from './fold';
import { fold } from './fold';

export interface SongHit { id: string; title: string; recordings: number; works: string[] }
export interface RecordingHit { line: TrackLine; date: string | null }
export interface FileHit { id: string; name: string; kind: string; work: { id: string; title: string } }

export interface SearchResult {
  songs: SongHit[];
  recordings: RecordingHit[];
  works: Work[];
  files: FileHit[];
}

const LIMIT = { songs: 24, recordings: 60, works: 48, files: 60 };

/** Every title the search looks through. */
async function titles(database: D1Database) {
  const [{ results: rows }, { results: files }, { results: names }] = await Promise.all([
    database
      .prepare(
        `SELECT t.id AS track_id, t.song_id, s.title AS song_title, coalesce(json_extract(et.tags, '$.title[0]'), t.title) AS title, t.title AS entry_title,
                e.release_id, coalesce(e.release_date, r.release_date) AS date
         FROM edition_tracks et JOIN editions e ON e.id = et.edition_id JOIN releases r ON r.id = e.release_id
         JOIN tracks t ON t.id = et.track_id LEFT JOIN songs s ON s.id = t.song_id
         WHERE ${PUBLIC_RELEASE} AND ${PUBLIC_EDITION}`,
      )
      .all<{ track_id: string; song_id: string | null; song_title: string | null; title: string; entry_title: string; release_id: string; date: string | null }>(),
    database
      .prepare(
        `SELECT f.id, coalesce(f.download_name, f.name) AS name, coalesce(${CATEGORY_SQL}, nullif(upper(f.ext), ''), f.kind) AS kind, r.id AS release_id, r.title AS release_title
         FROM files f JOIN editions e ON e.id = f.edition_id JOIN releases r ON r.id = e.release_id
         WHERE f.kind IN ('video', 'midi', 'chart', 'score', 'text', 'image', 'web') AND ${LISTED_FILE} AND ${PUBLIC_EDITION} AND ${PUBLIC_RELEASE}`,
      )
      .all<{ id: string; name: string; kind: string; release_id: string; release_title: string }>(),
    database
      .prepare("SELECT entity_id, value FROM translations WHERE entity = 'release' AND field = 'title' AND status = 'approved'")
      .all<{ entity_id: string; value: string }>(),
  ]);
  return { rows, files, names };
}

export async function search(database: D1Database, ctx: Context, query: string, works: Work[]): Promise<SearchResult> {
  const q = fold(query.trim());
  if (!q) return { songs: [], recordings: [], works: [], files: [] };
  const has = (text: string | null | undefined) => !!text && fold(text).includes(q);
  const { rows, files, names } = await kept('titles', () => titles(database));

  // Songs: by their own title or a title one of their recordings goes by.
  const songs = new Map<string, { title: string; tracks: Set<string>; works: Set<string>; hit: boolean }>();
  for (const r of rows) {
    if (!r.song_id) continue;
    const s = songs.get(r.song_id) ?? { title: r.song_title ?? r.title, tracks: new Set<string>(), works: new Set<string>(), hit: has(r.song_title) };
    s.tracks.add(r.track_id);
    s.works.add(r.release_id);
    if (!s.hit && (has(r.title) || has(r.entry_title))) s.hit = true;
    songs.set(r.song_id, s);
  }
  const songHits = [...songs.entries()]
    .filter(([, s]) => s.hit)
    .map(([id, s]) => ({ id, title: s.title, recordings: s.tracks.size, works: [...s.works] }))
    .sort((a, b) => Number(fold(b.title) === q) - Number(fold(a.title) === q) || b.recordings - a.recordings || a.title.localeCompare(b.title))
    .slice(0, LIMIT.songs);

  // Recordings: track entries whose title matches, oldest first.
  const trackIds = [...new Set(rows.filter((r) => has(r.title) || has(r.entry_title)).map((r) => r.track_id))];
  const firstDate = new Map<string, string>();
  for (const r of rows) if (r.date && (!firstDate.has(r.track_id) || r.date < firstDate.get(r.track_id)!)) firstDate.set(r.track_id, r.date);
  const lines = trackIds.length
    ? await trackLines(database, ctx, 't.id IN (SELECT value FROM json_each(?))', [JSON.stringify(trackIds.slice(0, 400))], 'ORDER BY coalesce(e.release_date, r.release_date), et.disc, et.position')
    : [];
  const byTrack = new Map<string, TrackLine>();
  for (const l of lines) if (!byTrack.has(l.track) || (!byTrack.get(l.track)!.sources && l.sources)) byTrack.set(l.track, l);
  const recordings = [...byTrack.values()]
    .map((line) => ({ line, date: firstDate.get(line.track) ?? line.release.date }))
    .sort((a, b) => (a.date || '~').localeCompare(b.date || '~'))
    .slice(0, LIMIT.recordings);

  // Works: title, catalogue number, translated titles.
  const translated = new Map<string, string[]>();
  for (const n of names) translated.set(n.entity_id, [...(translated.get(n.entity_id) ?? []), n.value]);
  const workHits = works
    .filter((w) => has(w.title) || has(w.catalog) || has(w.subtitle) || (translated.get(w.id) ?? []).some(has))
    .slice(0, LIMIT.works);

  const fileHits = files
    .filter((f) => has(f.name))
    .slice(0, LIMIT.files)
    .map((f) => ({ id: f.id, name: f.name, kind: f.kind, work: { id: f.release_id, title: f.release_title } }));

  return { songs: songHits, recordings, works: workHits, files: fileHits };
}
