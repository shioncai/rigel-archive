import type { APIRoute } from 'astro';
import { json } from '../../lib/api';
import { publicDb } from '../../lib/db';
import { apiLang, translator, type SiteLang } from '../../lib/i18n';
import { cachedPage } from '../../lib/public/cache';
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
export const GET: APIRoute = async ({ url, request, locals }) => {
  const lang = apiLang(url, request);
  // Kept at the edge like the pages (cache.ts), under the parameters read here alone: a whole catalogue's queue reads
  // tens of thousands of rows, and any other parameter would make an answer of its own.
  const address = new URL('/api/queue', url);
  address.searchParams.set('lang', lang);
  for (const key of ['song', 'work', 'era', 'series', 'works', 'form', 'year', 'playable']) {
    const value = url.searchParams.get(key);
    if (value && value.length <= 100) address.searchParams.set(key, value);
  }
  return cachedPage(request, address, locals.cfContext?.waitUntil.bind(locals.cfContext), () => answer(address, lang));
};

async function answer(url: URL, lang: SiteLang): Promise<Response> {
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
  return json(lines.filter((l) => l.sources).slice(0, MOST).map(playItem));
}
