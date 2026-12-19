// The public site's songs (乐曲): the index of every song with a public recording (乐曲索引), what a song page shows
// beside its recordings (the music games that carry it), and the 音游收录 page. Recordings are track entries:
// a work's several editions of one track count once, as on the song page (catalog.ts songPage).

import { SITE } from '../site';
import { isLyricsFile, lyricsFileFor, type Named } from '../sidecar';
import type { Context } from './catalog';
import { trackLines, type TrackLine } from './catalog';
import { kept } from './kept';
import { OPEN_FILE, PUBLIC_EDITION, PUBLIC_RELEASE } from './rules';

/** A date a row of a work gives: its own date tag when it reads as one (a web page of songs grew over years), else its edition's. */
const DATE_OF = `CASE WHEN json_extract(et.tags, '$.date[0]') GLOB '[12][0-9][0-9][0-9]*' THEN substr(json_extract(et.tags, '$.date[0]'), 1, 10)
                  ELSE coalesce(e.release_date, r.release_date) END`;

export interface SongIndexRow {
  id: string;
  title: string;
  recordings: number;
  /** The earliest date of its recordings, and the work it is in. */
  first: string | null;
  firstWork: { id: string; title: string } | null;
  /** The latest of its recordings, the same way. */
  last: string | null;
  lastWork: { id: string; title: string } | null;
  /** The works it is in, oldest first. */
  works: string[];
  /** Music games that carry it (editions of SITE.gamesRelease). */
  games: number;
  lyrics: boolean;
  playable: boolean;
}

interface IndexRow {
  song_id: string; song_title: string; track_id: string; release_id: string; release_title: string; edition_id: string;
  date: string | null; playable: number;
}

/** Every song with a public recording. */
export async function songsIndex(database: D1Database): Promise<SongIndexRow[]> {
  return [...await kept('songs', () => readSongs(database))];
}

async function readSongs(database: D1Database): Promise<SongIndexRow[]> {
  const [{ results }, lyrics] = await Promise.all([
    database
      .prepare(
        `SELECT t.song_id, s.title AS song_title, t.id AS track_id, r.id AS release_id, r.title AS release_title, e.id AS edition_id, ${DATE_OF} AS date,
                EXISTS (SELECT 1 FROM files f WHERE f.edition_id = et.edition_id AND f.track_id = et.track_id AND f.kind = 'audio' AND ${OPEN_FILE}) AS playable
         FROM edition_tracks et JOIN editions e ON e.id = et.edition_id JOIN releases r ON r.id = e.release_id
         JOIN tracks t ON t.id = et.track_id JOIN songs s ON s.id = t.song_id
         WHERE ${PUBLIC_RELEASE} AND ${PUBLIC_EDITION}`,
      )
      .all<IndexRow>(),
    songsWithLyrics(database),
  ]);
  const bySong = new Map<string, { rows: IndexRow[] }>();
  for (const r of results) {
    const s = bySong.get(r.song_id);
    if (s) s.rows.push(r);
    else bySong.set(r.song_id, { rows: [r] });
  }
  return [...bySong.entries()].map(([id, { rows }]) => {
    const dated = rows.filter((r) => r.date).sort((a, b) => a.date!.localeCompare(b.date!));
    const earliest = dated[0] ?? rows.find((r) => r.release_id !== SITE.gamesRelease) ?? rows[0];
    const latest = dated.filter((r) => r.release_id !== SITE.gamesRelease).at(-1) ?? dated.at(-1) ?? null;
    return {
      id,
      title: rows[0].song_title,
      recordings: new Set(rows.map((r) => r.track_id)).size,
      first: dated[0]?.date ?? null,
      firstWork: earliest ? { id: earliest.release_id, title: earliest.release_title } : null,
      last: latest?.date ?? null,
      lastWork: latest ? { id: latest.release_id, title: latest.release_title } : null,
      works: [...new Set([...dated, ...rows].map((r) => r.release_id))],
      games: new Set(rows.filter((r) => r.release_id === SITE.gamesRelease).map((r) => r.edition_id)).size,
      lyrics: lyrics.has(id),
      playable: rows.some((r) => r.playable),
    };
  });
}

/**
 * Songs one of whose public recordings has lyrics: a lyrics tag (the file's own, or set on the edition's row), or an
 * .lrc named like its file beside it (lib/sidecar.ts) — what 正在播放 shows.
 */
async function songsWithLyrics(database: D1Database): Promise<Set<string>> {
  const [{ results: tagged }, { results: audio }, { results: lrc }] = await Promise.all([
    database
      .prepare(
        `SELECT DISTINCT t.song_id FROM edition_tracks et JOIN editions e ON e.id = et.edition_id JOIN releases r ON r.id = e.release_id
         JOIN tracks t ON t.id = et.track_id
         JOIN files f ON f.edition_id = et.edition_id AND f.track_id = et.track_id AND f.kind = 'audio'
         LEFT JOIN embedded em ON em.sha256 = f.sha256
         WHERE t.song_id IS NOT NULL AND ${PUBLIC_RELEASE} AND ${PUBLIC_EDITION} AND ${OPEN_FILE}
           AND (json_extract(et.tags, '$.lyrics') IS NOT NULL OR json_extract(em.tags, '$.lyrics') IS NOT NULL)`,
      )
      .all<{ song_id: string }>(),
    database
      .prepare(
        `SELECT f.edition_id, f.folder_id, f.name, f.download_name, f.ext, t.song_id FROM files f JOIN editions e ON e.id = f.edition_id
         JOIN releases r ON r.id = e.release_id JOIN tracks t ON t.id = f.track_id
         WHERE f.kind = 'audio' AND t.song_id IS NOT NULL AND ${PUBLIC_RELEASE} AND ${PUBLIC_EDITION} AND ${OPEN_FILE}
           AND EXISTS (SELECT 1 FROM files l WHERE l.edition_id = f.edition_id AND lower(l.ext) = 'lrc')`,
      )
      .all<Named & { song_id: string }>(),
    database
      .prepare(
        `SELECT f.edition_id, f.folder_id, f.name, f.download_name, f.ext FROM files f JOIN editions e ON e.id = f.edition_id JOIN releases r ON r.id = e.release_id
         WHERE lower(f.ext) = 'lrc' AND ${PUBLIC_RELEASE} AND ${PUBLIC_EDITION} AND ${OPEN_FILE}`,
      )
      .all<Named>(),
  ]);
  const out = new Set(tagged.map((r) => r.song_id));
  const lrcFiles = lrc.filter(isLyricsFile);
  for (const a of audio) if (!out.has(a.song_id) && lyricsFileFor(a, lrcFiles)) out.add(a.song_id);
  return out;
}

// ------------------------------------------------------------------ music games (音游收录)

export interface Game {
  id: string; // the edition
  name: string;
  tracks: TrackLine[];
  /** The song each of its tracks is a recording of (by track entry), for 「乐曲 X」 when the title differs. */
  songs: Map<string, { id: string; title: string }>;
}

/** The music games (editions of SITE.gamesRelease), each with its playable and listed tracks, in the catalogue's order. */
export async function publicGames(database: D1Database, ctx: Context): Promise<Game[]> {
  const [{ results: editions }, lines, { results: songOf }] = await Promise.all([
    database
      .prepare(`SELECT e.id, e.name FROM editions e JOIN releases r ON r.id = e.release_id WHERE r.id = ? AND ${PUBLIC_RELEASE} AND ${PUBLIC_EDITION} ORDER BY e.sort, e.name`)
      .bind(SITE.gamesRelease)
      .all<{ id: string; name: string }>(),
    trackLines(database, ctx, 'r.id = ?', [SITE.gamesRelease], 'ORDER BY e.sort, et.disc, et.position'),
    database
      .prepare('SELECT et.edition_id, et.track_id, s.id AS song_id, s.title FROM edition_tracks et JOIN editions e ON e.id = et.edition_id JOIN tracks t ON t.id = et.track_id JOIN songs s ON s.id = t.song_id WHERE e.release_id = ?')
      .bind(SITE.gamesRelease)
      .all<{ edition_id: string; track_id: string; song_id: string; title: string }>(),
  ]);
  return editions.map((e) => {
    const mine = lines.filter((l) => l.edition.id === e.id);
    const songs = new Map(songOf.filter((s) => s.edition_id === e.id).map((s) => [s.track_id, { id: s.song_id, title: s.title }]));
    return { id: e.id, name: e.name || e.id, tracks: mine, songs };
  });
}

/** The games one song is in: each game's name and the titles its recordings go by there. */
export async function gamesOfSong(database: D1Database, songId: string): Promise<{ name: string; titles: string[] }[]> {
  const { results } = await database
    .prepare(
      `SELECT e.name, coalesce(json_extract(et.tags, '$.title[0]'), t.title) AS title FROM edition_tracks et JOIN editions e ON e.id = et.edition_id
       JOIN releases r ON r.id = e.release_id JOIN tracks t ON t.id = et.track_id
       WHERE r.id = ? AND t.song_id = ? AND ${PUBLIC_RELEASE} AND ${PUBLIC_EDITION} ORDER BY e.sort, et.position`,
    )
    .bind(SITE.gamesRelease, songId)
    .all<{ name: string; title: string }>();
  const out = new Map<string, string[]>();
  for (const r of results) out.set(r.name, [...new Set([...(out.get(r.name) ?? []), r.title])]);
  return [...out.entries()].map(([name, titles]) => ({ name, titles }));
}
