import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { serveObject } from '../../../lib/api';
import { mimeFor } from '../../../lib/constants';
import { publicDb } from '../../../lib/db';
import { editionTree, findInTree } from '../../../lib/public/archive';
import { catalogueVersion } from '../../../lib/public/cache';

/**
 * 官网博物馆 (设计文档「公开站方案 · 2026-12 改版」): the files of one archived copy of a site (an edition of the
 * 资料库 with web pages) by their paths on that site, so a page and its pictures, styles and frames load as they
 * did, under /museum/<edition>/<path>. Shown in pages/[lang]/archive/web/[edition].astro.
 *
 * Nothing in them runs: every answer carries a sandbox policy (no scripts, no forms, its own opaque origin, so
 * nothing of this site — cookies, storage — is in reach), and the viewer's frame is sandboxed too. Links in a
 * page to the site itself (absolute, through the Wayback Machine, or from the site's root) are pointed at the
 * same copy; links elsewhere stay as they were. Pages keep their own encodings (Shift_JIS mostly): the bytes are
 * changed only where the links are, read one byte to a character.
 */
const SANDBOX = "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'self' data:; script-src 'none'; object-src 'none'; style-src 'self' 'unsafe-inline' data:; img-src 'self' data:; media-src 'self'; font-src 'self' data:; frame-src 'self'; form-action 'none'; base-uri 'none'";
const REWRITE_LIMIT = 3 * 1048576;
/** What the old sites' files are, for browsers that take nothing on trust (nosniff); the rest as lib/constants.ts says. */
const WEB_TYPES: Record<string, string> = {
  html: 'text/html', htm: 'text/html', shtml: 'text/html', css: 'text/css', js: 'text/javascript', txt: 'text/plain', xml: 'text/xml',
  gif: 'image/gif', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml', webp: 'image/webp',
  mid: 'audio/midi', midi: 'audio/midi', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', mp4: 'video/mp4',
};
/** The circle's own sites (their home pages are the copy's); links to other sites are kept unless the copy has the file. */
const OWN_HOSTS = /(^|\.)(rigeltheatre\.com|inouedelta[\w.-]*|deltacity[\w.-]*|altewelt[\w.-]*)$/i;
const TEXT = /^(html?|css|xml|txt)$/i;

function bytesToLatin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return out;
}
function latin1ToBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

/** Kept at the edge per catalogue version, like the public pages (lib/public/cache.ts). */
const EDGE_LIMIT = 25 * 1048576;

export const GET: APIRoute = async (context) => {
  const { request, url, locals } = context;
  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  const waitUntil = locals.cfContext?.waitUntil.bind(locals.cfContext);
  if (import.meta.env.DEV || request.method !== 'GET' || request.headers.has('range') || !cache || !waitUntil) return answer(context);
  const key = new Request(`${url.origin}${url.pathname}?_v=${await catalogueVersion()}&_b=${__BUILD_ID__}`);
  const hit = await cache.match(key);
  if (hit) return hit;
  const response = await answer(context);
  if (response.status === 200 && Number(response.headers.get('content-length') ?? EDGE_LIMIT) < EDGE_LIMIT) waitUntil(cache.put(key, response.clone()));
  return response;
};

async function answer({ params, request }: Parameters<APIRoute>[0]): Promise<Response> {
  const edition = params.edition ?? '';
  let path = params.path ?? '';
  try {
    path = decodeURIComponent(path);
  } catch {
    // already decoded
  }
  const notFound = () => new Response('Not found', { status: 404, headers: { 'cache-control': 'public, max-age=300', 'content-security-policy': SANDBOX } });
  if (!/^[\w-]{1,64}$/.test(edition)) return notFound();
  const tree = await editionTree(publicDb(), edition);
  if (!tree.files.size) return notFound();
  const found = findInTree(tree, path);
  if (!found || !found.file.blob_key) return notFound();
  // A folder asked for without its slash: sent to it, so its page's relative links work.
  if (found.path !== path && found.path.startsWith(`${path}/`)) {
    return new Response(null, { status: 301, headers: { location: `/museum/${edition}/${encodeURI(found.path.slice(0, found.path.lastIndexOf('/') + 1))}`, 'cache-control': 'public, max-age=3600' } });
  }
  const ext = found.path.split('.').pop() ?? '';
  const type = WEB_TYPES[ext.toLowerCase()] ?? mimeFor(ext);
  const object = TEXT.test(ext) && found.file.size <= REWRITE_LIMIT ? await env.MEDIA.get(found.file.blob_key) : null;
  let response: Response;
  if (TEXT.test(ext) && found.file.size <= REWRITE_LIMIT && !object) {
    response = new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  } else if (object) {
    const base = `/museum/${edition}/`;
    // https://web.archive.org/web/2012…id_/http://site/x → http://site/x; then a link to a file this copy has → its
    // place in the copy; a link from the site's root (href="/x") → the copy's root.
    let text = bytesToLatin1(new Uint8Array(await object.arrayBuffer()));
    text = text.replace(/(?:https?:)?\/\/web\.archive\.org\/web\/\d+[a-z_]*\/(?=(?:https?:)?\/\/)/gi, '');
    text = text.replace(/(?:https?:)?\/\/([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?(\/[^\s"'<>)#?]*)?/gi, (all, host: string, rest: string | undefined) => {
      const path = rest ? rest.slice(1) : '';
      // Another site's home page is not this copy's.
      if (!path && !OWN_HOSTS.test(host)) return all;
      const hit = findInTree(tree, path);
      return hit ? base + hit.path : all;
    });
    text = text.replace(/((?:href|src|background|action)\s*=\s*["']?|url\(\s*["']?)\/(?!\/|museum\/)/gi, `$1${base}`);
    const bytes = latin1ToBytes(text);
    response = new Response(bytes as unknown as BodyInit, { headers: { 'content-type': type, 'content-length': String(bytes.length), 'cache-control': 'public, max-age=3600' } });
  } else {
    response = await serveObject(env.MEDIA, found.file.blob_key, request, undefined, type);
    response = new Response(response.body, response);
    if (response.status >= 400) {
      response.headers.set('cache-control', 'no-store');
    } else {
      response.headers.set('content-type', type);
      response.headers.set('cache-control', 'public, max-age=86400');
      response.headers.delete('content-disposition');
    }
  }
  response.headers.set('content-security-policy', SANDBOX);
  response.headers.set('x-content-type-options', 'nosniff');
  response.headers.set('x-robots-tag', 'noindex');
  return response;
}

export const HEAD: APIRoute = (context) => answer(context);
