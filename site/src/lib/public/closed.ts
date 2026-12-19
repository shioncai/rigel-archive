// What visitors get when the day's quota is used up (lib/quota): pages kept at the edge and songs already playing go
// on; a page that would have to read the database says so (pages/closed.astro), anything else answers 503.

import type { QuotaError } from '../quota';

/** A refusal's headers: never kept, and when to try again. */
export function closedHeaders(e: QuotaError): Record<string, string> {
  return { 'cache-control': 'no-store', 'retry-after': String(Math.max(5, Math.ceil((e.until - Date.now()) / 1000))) };
}

/** For the player's requests, files, the sitemap: no page to show. */
export function closedAnswer(e: QuotaError, asJson: boolean): Response {
  const [body, type] = asJson ? [JSON.stringify({ error: 'quota' }), 'application/json; charset=utf-8'] : ['Service Unavailable', 'text/plain; charset=utf-8'];
  return new Response(body, { status: 503, headers: { ...closedHeaders(e), 'content-type': type } });
}
