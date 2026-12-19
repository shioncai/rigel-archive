// What many public pages read the same way (every work, the titles the search looks through), worked out once and kept:
// in this Worker instance, and at the edge for the others. A page kept at the edge (cache.ts) reads nothing, but every
// search and every choice of filters is a page of its own: those read this instead of the whole catalogue again, so
// visits made to run up the usage (lib/quota) get little out of it.
//
// Like the pages, it is kept under the catalogue's version, which every saved change counts up, the media epoch (the
// pictures' addresses carry it) and the build; and for ten minutes, for what the processing program adds without a
// change being saved. Only plain data (JSON) without addresses that run out.

import { waitUntil } from 'cloudflare:workers';
import { catalogueVersion } from './cache';
import { mediaEpoch } from './media';

const FRESH = 600;
const memory = new Map<string, { value: unknown; until: number }>();

export async function kept<V>(name: string, make: () => Promise<V>): Promise<V> {
  if (import.meta.env.DEV) return make();
  const key = `${name}/${await catalogueVersion()}/${await mediaEpoch()}`;
  const now = Date.now();
  const mine = memory.get(key);
  if (mine && mine.until > now) return mine.value as V;
  const remember = (value: V, until: number): V => {
    for (const [k, v] of memory) if (v.until <= now || (k !== key && k.startsWith(`${name}/`))) memory.delete(k);
    memory.set(key, { value, until });
    return value;
  };

  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  const address = new Request(`https://rigeltheatre.fans/kept/${key}/${__BUILD_ID__}`);
  const hit = await cache?.match(address);
  const until = Number(hit?.headers.get('x-until') ?? 0);
  if (hit && until > now) return remember((await hit.json()) as V, until);
  await hit?.body?.cancel();

  const value = await make();
  const fresh = now + FRESH * 1000;
  if (cache) {
    const copy = new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=0, s-maxage=${FRESH}`, 'x-until': String(fresh) } });
    waitUntil(cache.put(address, copy).catch(() => {}));
  }
  return remember(value, fresh);
}
