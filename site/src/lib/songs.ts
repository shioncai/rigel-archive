// Songs: one piece of music across releases (an album track, its single version, a remix, a DEMO).
// Merging moves every track of the merged songs to the one kept and deletes the others. A piece that is not the
// same song but comes from another one (a new arrangement with its own title, a movement, an XFD) stays a song of
// its own and is linked to it (song_links, migration 0019).

import { ChangeSet } from './changes';
import { db } from './db';
import { newId, titleKey } from './tracks';
import { foldLatin } from './titles';
import { N_, summary, UserError } from './i18n';

export interface SongVersion {
  track_id: string;
  song_id: string;
  release_id: string;
  catalog_no: string | null;
  release_title: string;
  release_date: string | null;
  disc: number;
  position: number;
  title: string;
  version_label: string | null;
  recording_note: string | null;
  duration_ms: number | null;
}

export async function versionsOf(songIds: string[]): Promise<SongVersion[]> {
  if (songIds.length === 0) return [];
  const { results } = await db()
    .prepare(
      `SELECT t.id AS track_id, t.song_id, r.id AS release_id, r.catalog_no, r.title AS release_title, r.release_date,
              t.disc, t.position, t.title, t.version_label, t.recording_note, t.duration_ms
       FROM tracks t JOIN releases r ON r.id = t.release_id
       WHERE t.song_id IN (SELECT value FROM json_each(?))
       ORDER BY coalesce((SELECT min(e.release_date) FROM edition_tracks et JOIN editions e ON e.id = et.edition_id WHERE et.track_id = t.id), r.release_date) NULLS LAST, r.catalog_no, t.disc, t.position`,
    )
    .bind(JSON.stringify(songIds))
    .all<SongVersion>();
  return results;
}

export interface SongSummary {
  id: string;
  title: string;
  n: number;
}

/**
 * Groups of songs that may be the same piece: the same title (width, case, punctuation, accents and notes in
 * brackets aside), tracks whose files decode to identical audio, or a recording of one heard in a file of the
 * other (acoustic fingerprints covering most of the shorter file: another master, an edit, a DEMO cut).
 * Fingerprints never join two songs listed in one edition (two tracks of one album), nor through a file that
 * holds several songs (an XFD, a medley), so that groups do not chain into one. The song to keep comes
 * first: the one with the most tracks, then the one written with its accents.
 */
export async function mergeCandidates(): Promise<{ songs: SongSummary[]; reasons: string[] }[]> {
  const database = db();
  const [{ results: songs }, { results: sameAudio }, { results: heard }, { results: listed }, { results: linked }] = await Promise.all([
    database
      .prepare('SELECT s.id, s.title, count(t.id) AS n FROM songs s LEFT JOIN tracks t ON t.song_id = s.id GROUP BY s.id')
      .all<SongSummary>(),
    database
      .prepare(
        `SELECT DISTINCT t1.song_id AS a, t2.song_id AS b
         FROM files f1 JOIN files f2 ON f2.pcm_md5 = f1.pcm_md5 AND f2.id != f1.id
         JOIN tracks t1 ON t1.id = f1.track_id JOIN tracks t2 ON t2.id = f2.track_id
         WHERE f1.pcm_md5 IS NOT NULL AND f1.track_id IS NOT NULL AND f2.track_id IS NOT NULL AND t1.song_id < t2.song_id`,
      )
      .all<{ a: string; b: string }>(),
    // Acoustic fingerprints: a recording heard over most of the shorter file.
    database
      .prepare(
        `SELECT DISTINCT m.a AS fa, m.b AS fb, t1.song_id AS a, t2.song_id AS b FROM acoustic_matches m
         JOIN fingerprints pa ON pa.sha256 = m.a JOIN fingerprints pb ON pb.sha256 = m.b
         JOIN files f1 ON f1.sha256 = m.a JOIN files f2 ON f2.sha256 = m.b
         JOIN tracks t1 ON t1.id = f1.track_id JOIN tracks t2 ON t2.id = f2.track_id
         WHERE t1.song_id IS NOT NULL AND t2.song_id IS NOT NULL AND t1.song_id != t2.song_id
           AND m.score >= 0.9 AND m.matched_ms >= 800 * min(pa.duration, pb.duration)`,
      )
      .all<{ fa: string; fb: string; a: string; b: string }>(),
    database.prepare('SELECT DISTINCT t.song_id, et.edition_id FROM edition_tracks et JOIN tracks t ON t.id = et.track_id WHERE t.song_id IS NOT NULL')
      .all<{ song_id: string; edition_id: string }>(),
    // Pairs whose relation an organizer has written down (another piece, or not the same one) are settled.
    database.prepare('SELECT song_id AS a, related_id AS b FROM song_links').all<{ a: string; b: string }>(),
  ]);
  const settled = new Set(linked.flatMap(({ a, b }) => [`${a}/${b}`, `${b}/${a}`]));
  const byId = new Map(songs.map((s) => [s.id, s]));
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    const p = parent.get(x) ?? x;
    if (p === x) return x;
    const root = find(p);
    parent.set(x, root);
    return root;
  };
  const union = (a: string, b: string) => parent.set(find(a), find(b));
  const reasons = new Map<string, Set<string>>();
  const byKey = new Map<string, string[]>();
  for (const s of songs.filter((s) => s.n > 0)) byKey.set(titleKey(s.title), [...(byKey.get(titleKey(s.title)) ?? []), s.id]);
  const note = (ids: string[], why: string) => {
    const joined = new Set<string>();
    for (const [i, a] of ids.entries()) {
      for (const b of ids.slice(i + 1)) {
        if (settled.has(`${a}/${b}`)) continue;
        union(a, b);
        joined.add(a).add(b);
      }
    }
    for (const id of joined) reasons.set(id, (reasons.get(id) ?? new Set()).add(why));
  };
  for (const ids of byKey.values()) if (ids.length > 1) note(ids, N_('同名'));
  for (const { a, b } of sameAudio) if (byId.has(a) && byId.has(b)) note([a, b], N_('音频相同'));
  // A file heard in three songs or more holds several pieces (an XFD, a medley): it joins none of them.
  const songsIn = new Map<string, Set<string>>();
  for (const m of heard) {
    songsIn.set(m.fa, (songsIn.get(m.fa) ?? new Set()).add(m.b));
    songsIn.set(m.fb, (songsIn.get(m.fb) ?? new Set()).add(m.a));
  }
  const editionsOf = new Map<string, Set<string>>();
  for (const r of listed) editionsOf.set(r.song_id, (editionsOf.get(r.song_id) ?? new Set()).add(r.edition_id));
  const together = (a: string, b: string) => [...(editionsOf.get(a) ?? [])].some((e) => editionsOf.get(b)?.has(e));
  for (const m of heard) {
    if (!byId.has(m.a) || !byId.has(m.b) || together(m.a, m.b)) continue;
    if ((songsIn.get(m.fa)?.size ?? 0) >= 3 || (songsIn.get(m.fb)?.size ?? 0) >= 3) continue;
    note([m.a, m.b], N_('声学指纹：同一录音'));
  }
  const accented = (x: SongSummary) => Number(foldLatin(x.title) !== x.title);
  const groups = new Map<string, SongSummary[]>();
  for (const id of reasons.keys()) groups.set(find(id), [...(groups.get(find(id)) ?? []), byId.get(id)!]);
  return [...groups.values()]
    .filter((g) => g.length > 1)
    .map((g) => ({
      songs: g.sort((x, y) => y.n - x.n || accented(y) - accented(x) || x.title.localeCompare(y.title, 'ja')),
      reasons: [...new Set(g.flatMap((s) => [...(reasons.get(s.id) ?? [])]))],
    }))
    .sort((x, y) => x.songs[0].title.localeCompare(y.songs[0].title, 'ja'));
}

/** Move all tracks of the given songs to the target song and delete the merged songs. */
export async function mergeSongs(actor: string, targetId: string, sourceIds: string[]): Promise<number> {
  const sources = [...new Set(sourceIds)].filter((id) => id !== targetId);
  if (sources.length === 0) throw new UserError('请至少再选一首要并入的乐曲');
  const database = db();
  const target = await database.prepare('SELECT id, title FROM songs WHERE id = ?').bind(targetId).first<{ id: string; title: string }>();
  if (!target) throw new UserError('找不到要保留的乐曲');
  const { results: tracks } = await database
    .prepare('SELECT id, song_id FROM tracks WHERE song_id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(sources))
    .all<{ id: string; song_id: string }>();
  const cs = new ChangeSet(database, actor, summary('乐曲：{n} 首并入「{title}」', { n: sources.length, title: target.title }));
  for (const t of tracks) cs.updateKnown('track', { id: t.id }, t, { song_id: targetId });
  await moveLinks(cs, sources, targetId);
  for (const id of sources) {
    if (!(await cs.delete('song', { id }))) throw new UserError('找不到乐曲 {id}', { id });
  }
  return cs.commit();
}

/** The links of merged songs go to the song kept; a link between two of them, or one already there, goes. */
async function moveLinks(cs: ChangeSet, sources: string[], targetId: string): Promise<void> {
  const { results } = await db()
    .prepare(
      `SELECT id, song_id, related_id, kind, note FROM song_links
       WHERE song_id IN (SELECT value FROM json_each(?1)) OR related_id IN (SELECT value FROM json_each(?1)) OR song_id = ?2 OR related_id = ?2
       ORDER BY created_at, id`,
    )
    .bind(JSON.stringify(sources), targetId)
    .all<SongLinkRow>();
  const moved = new Set(sources);
  const to = (id: string) => (moved.has(id) ? targetId : id);
  const seen = new Set<string>();
  for (const l of results) {
    const a = to(l.song_id);
    const b = to(l.related_id);
    const key = l.kind === 'related' || l.kind === 'distinct' ? [l.kind, ...[a, b].sort()].join('/') : `${l.kind}/${a}/${b}`;
    if (a === b || seen.has(key)) await cs.delete('song_link', { id: l.id });
    else if (a !== l.song_id || b !== l.related_id) cs.updateKnown('song_link', { id: l.id }, { ...l }, { song_id: a, related_id: b });
    seen.add(key);
  }
}

/** Links of songs about to be deleted (no track left): they go first, so that an undo brings both back. */
export async function dropLinksOf(cs: ChangeSet, songIds: string[]): Promise<void> {
  if (songIds.length === 0) return;
  const { results } = await db()
    .prepare('SELECT id FROM song_links WHERE song_id IN (SELECT value FROM json_each(?1)) OR related_id IN (SELECT value FROM json_each(?1))')
    .bind(JSON.stringify(songIds))
    .all<{ id: string }>();
  for (const { id } of results) await cs.delete('song_link', { id });
}

// ------------------------------------------------------------------------------------------ relations

export type SongLinkKind = 'based_on' | 'part_of' | 'medley' | 'related' | 'distinct';
export const SONG_LINK_KINDS: readonly SongLinkKind[] = ['based_on', 'part_of', 'medley', 'related', 'distinct'];
/** Kinds whose two ends read the same both ways. */
export const SYMMETRIC_LINKS: readonly SongLinkKind[] = ['related', 'distinct'];

export interface SongLinkRow {
  id: string;
  song_id: string;
  related_id: string;
  kind: SongLinkKind;
  note: string | null;
}

/** One relation seen from a song: `out` when the song is the link's song_id («这首改编自 …»). */
export interface SongRelation {
  id: string;
  kind: SongLinkKind;
  out: boolean;
  other: string;
  note: string | null;
}

export async function relationsOf(database: D1Database, songId: string): Promise<SongRelation[]> {
  const { results } = await database
    .prepare('SELECT id, song_id, related_id, kind, note FROM song_links WHERE song_id = ?1 OR related_id = ?1 ORDER BY created_at, id')
    .bind(songId)
    .all<SongLinkRow>();
  return results.map((l) => {
    const out = l.song_id === songId;
    return { id: l.id, kind: l.kind, out: out || SYMMETRIC_LINKS.includes(l.kind), other: out ? l.related_id : l.song_id, note: l.note };
  });
}

/**
 * Link two songs. `relation` is «kind:out» (this song is the link's song_id) or «kind:in» (the other one is);
 * symmetric kinds ignore the direction.
 */
export async function linkSongs(actor: string, songId: string, otherId: string, relation: string, note: string | null): Promise<number> {
  const [kind, dir] = relation.split(':') as [SongLinkKind, string | undefined];
  if (!SONG_LINK_KINDS.includes(kind)) throw new UserError('未知的关系');
  if (!otherId || otherId === songId) throw new UserError('请选择另一首乐曲');
  const database = db();
  const { results: found } = await database
    .prepare('SELECT id, title FROM songs WHERE id IN (?, ?)')
    .bind(songId, otherId)
    .all<{ id: string; title: string }>();
  const title = (id: string) => found.find((s) => s.id === id)?.title;
  if (!title(songId) || !title(otherId)) throw new UserError('找不到乐曲');
  const [a, b] = dir === 'in' && !SYMMETRIC_LINKS.includes(kind) ? [otherId, songId] : [songId, otherId];
  const same = await database
    .prepare(
      `SELECT 1 FROM song_links WHERE kind = ?3 AND ((song_id = ?1 AND related_id = ?2) OR (?4 AND song_id = ?2 AND related_id = ?1))`,
    )
    .bind(a, b, kind, SYMMETRIC_LINKS.includes(kind) ? 1 : 0)
    .first();
  if (same) throw new UserError('这两首乐曲已经有这个关系');
  const cs = new ChangeSet(database, actor, summary('乐曲关系：「{a}」与「{b}」', { a: title(a)!, b: title(b)! }));
  cs.create('song_link', { id: newId('sl'), song_id: a, related_id: b, kind, note: note?.trim() || null });
  return cs.commit();
}

export async function unlinkSongs(actor: string, songId: string, linkId: string): Promise<number> {
  const database = db();
  const link = await database
    .prepare('SELECT l.id, a.title AS a, b.title AS b FROM song_links l JOIN songs a ON a.id = l.song_id JOIN songs b ON b.id = l.related_id WHERE l.id = ? AND ? IN (l.song_id, l.related_id)')
    .bind(linkId, songId)
    .first<{ id: string; a: string; b: string }>();
  if (!link) throw new UserError('找不到这个关系');
  const cs = new ChangeSet(database, actor, summary('乐曲关系：删除「{a}」与「{b}」的关系', { a: link.a, b: link.b }));
  await cs.delete('song_link', { id: link.id });
  return cs.commit();
}

/** Save the recording notes («BMS 版», «伴奏版») of a song's tracks: form fields track_id[] and recording_note[]. */
export async function saveRecordingNotes(actor: string, songId: string, form: FormData): Promise<number> {
  const ids = form.getAll('track_id').map(String);
  const notes = form.getAll('recording_note').map((v) => String(v).trim());
  if (ids.length !== notes.length) throw new UserError('表单内容不完整，请刷新后再试');
  const database = db();
  const { results } = await database
    .prepare('SELECT id, recording_note FROM tracks WHERE song_id = ? AND id IN (SELECT value FROM json_each(?))')
    .bind(songId, JSON.stringify(ids))
    .all<{ id: string; recording_note: string | null }>();
  const song = await database.prepare('SELECT title FROM songs WHERE id = ?').bind(songId).first<{ title: string }>();
  const cs = new ChangeSet(database, actor, summary('乐曲：修改「{title}」各版本的录音说明', { title: song?.title ?? songId }));
  for (const t of results) {
    const note = notes[ids.indexOf(t.id)] || null;
    if ((t.recording_note ?? null) !== note) cs.updateKnown('track', { id: t.id }, t, { recording_note: note });
  }
  return cs.commit();
}

/** Give one track a song of its own (undoes a wrong merge for that track). */
export async function splitTrack(actor: string, trackId: string): Promise<string> {
  const database = db();
  const track = await database.prepare('SELECT id, title, song_id FROM tracks WHERE id = ?').bind(trackId).first<{ id: string; title: string; song_id: string | null }>();
  if (!track) throw new UserError('找不到曲目');
  const songId = newId('s');
  const cs = new ChangeSet(database, actor, summary('乐曲：「{title}」拆成独立乐曲', { title: track.title }));
  cs.create('song', { id: songId, title: track.title, note: null });
  cs.updateKnown('track', { id: track.id }, track, { song_id: songId });
  await cs.commit();
  return songId;
}

export async function saveSong(actor: string, id: string, form: FormData): Promise<number> {
  const title = String(form.get('title') ?? '').trim();
  if (!title) throw new UserError('标题不能为空');
  const cs = new ChangeSet(db(), actor, summary('乐曲：修改「{title}」', { title }));
  await cs.update('song', { id }, { title, note: String(form.get('note') ?? '').trim() || null });
  return cs.commit();
}

/** Delete songs no track belongs to any more (left over after merges or deleted tracks). */
export async function deleteOrphans(actor: string): Promise<number> {
  const database = db();
  const { results } = await database
    .prepare('SELECT id FROM songs s WHERE NOT EXISTS (SELECT 1 FROM tracks t WHERE t.song_id = s.id) LIMIT 250')
    .all<{ id: string }>();
  if (results.length === 0) return 0;
  const cs = new ChangeSet(database, actor, summary('乐曲：删除 {n} 首没有曲目的乐曲', { n: results.length }));
  await dropLinksOf(cs, results.map((r) => r.id));
  for (const { id } of results) await cs.delete('song', { id });
  return cs.commit();
}
