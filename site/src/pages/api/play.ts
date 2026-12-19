import type { APIRoute } from 'astro';
import { fail, json } from '../../lib/api';
import { lookupDb } from '../../lib/db';
import { playSources } from '../../lib/public/catalog';
import { publicUrls } from '../../lib/public/media';

/**
 * New addresses for a public track whose old ones ran out (scripts/player.ts): /api/play?f=<file id>. A few rows by
 * their keys, so a song goes on playing after the day's quota is used up (lookupDb).
 */
export const GET: APIRoute = async ({ url }) => {
  const urls = await publicUrls();
  const fileId = url.searchParams.get('f') ?? '';
  const found = urls && /^[\w-]{1,80}$/.test(fileId) ? await playSources(lookupDb(), fileId, urls) : null;
  if (!found) return fail('not found', 404);
  const response = json(found);
  response.headers.set('cache-control', 'private, max-age=300');
  return response;
};
