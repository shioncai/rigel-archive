import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { fail, json } from '../../lib/api';
import { publicDb } from '../../lib/db';
import { apiLang, translator } from '../../lib/i18n';
import { publicUrls } from '../../lib/public/media';
import { OPEN_FILE, PUBLIC_EDITION, PUBLIC_RELEASE } from '../../lib/public/rules';
import { trackInfo, type InfoFile } from '../../lib/track-info';

/** What 正在播放 shows of a public track (lib/track-info.ts): /api/track?f=<file id>&lang=<the page's html lang>. */
export const GET: APIRoute = async ({ url, request }) => {
  const urls = await publicUrls();
  const fileId = url.searchParams.get('f') ?? '';
  const lang = apiLang(url, request);
  const database = publicDb();
  const file = urls && /^[\w-]{1,80}$/.test(fileId)
    ? await database
      .prepare(
        `SELECT f.id, f.edition_id, f.folder_id, f.track_id, f.sha256, f.name, f.download_name, f.ext
         FROM files f JOIN editions e ON e.id = f.edition_id JOIN releases r ON r.id = e.release_id
         WHERE f.id = ? AND f.kind = 'audio' AND ${OPEN_FILE} AND ${PUBLIC_EDITION} AND ${PUBLIC_RELEASE}`,
      )
      .bind(fileId)
      .first<InfoFile>()
    : null;
  if (!urls || !file) return fail('not found', 404);
  const response = json(await trackInfo(database, env.MEDIA, file, { t: translator(lang), urls, fileOk: OPEN_FILE }));
  response.headers.set('cache-control', 'private, max-age=300');
  return response;
};
