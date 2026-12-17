import type { APIRoute } from 'astro';
import { json } from '../../lib/api';
import { publicDb } from '../../lib/db';
import { siteLangFromHeader, translator, type SiteLang } from '../../lib/i18n';
import { editionLines, filterWorks, playItem, publicWorks, songPage, type Context, type Work } from '../../lib/public/catalog';
import { publicUrls } from '../../lib/public/media';
import { seriesSlug } from '../../lib/public/paths';

/** At most this many tracks in one queue (a whole era is several hundred). */
const MOST = 400;

/**
 * The tracks a page's 播放全部 or 随机 button plays (components/Player.astro [data-play-url]), so long lists stay out
 * of the page: /api/queue?<what>=<id>&lang=<the page's html lang>, what being
 *   work    a work's main edition, in track order
 *   era     every work of a name (名义), oldest first, each by its main edition
 *   series  the same for a series (its address name, lib/public/paths.ts seriesSlug)
 *   works   the works of the 作品库's current view: ?works=1 with its filters (era, form, series, year, playable)
 *   song    every recording of a song, oldest first
 * Only what can be played; the player shuffles if asked to.
 */
export const GET: APIRoute = async ({ url, request }) => {
  const asked = (url.searchParams.get('lang') ?? '').toLowerCase();
  const lang: SiteLang = asked.startsWith('ja') ? 'ja' : asked.startsWith('en') ? 'en' : asked.startsWith('zh') ? 'zh' : siteLangFromHeader(request.headers.get('accept-language'));
  const urls = await publicUrls();
  const nothing = () => {
    const r = json([]);
    r.headers.set('cache-control', 'no-store');
    return r;
  };
  if (!urls) return nothing();
  const database = publicDb();
  const ctx: Context = { t: translator(lang), lang, urls };
  const p = url.searchParams;
  const valid = (v: string | null) => (v && /^[\w.~-]{1,100}$/.test(v) ? v : null);

  let lines;
  const song = valid(p.get('song'));
  if (song) {
    lines = (await songPage(database, song, ctx))?.rows.map((r) => r.line) ?? [];
  } else {
    const all = await publicWorks(database, ctx);
    const oldestFirst = (list: Work[]) => [...list].sort((a, b) => (a.date ?? '~').localeCompare(b.date ?? '~') || (a.catalog ?? '~').localeCompare(b.catalog ?? '~'));
    let works: Work[] = [];
    const work = valid(p.get('work'));
    const era = valid(p.get('era'));
    const series = valid(p.get('series'));
    if (work) works = all.filter((w) => w.id === work);
    else if (p.get('works') === '1') works = filterWorks(all, { era, form: p.get('form'), series: p.get('series'), year: p.get('year'), playable: p.get('playable') === '1' });
    else if (era) works = oldestFirst(all.filter((w) => w.eraId === era));
    else if (series) works = oldestFirst(all.filter((w) => w.series && seriesSlug(w.series) === series));
    lines = await editionLines(database, ctx, works.filter((w) => w.playable && w.mainEdition).map((w) => w.mainEdition!));
  }
  const response = json(lines.filter((l) => l.sources).slice(0, MOST).map(playItem));
  response.headers.set('cache-control', 'no-store');
  return response;
};
