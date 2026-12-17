// The query parameters each public page reads (设计文档「公开站方案 · 页面与网址」), and what a value must look like.
//
// Public pages are kept at the edge under their address (lib/public/cache.ts). An address with anything else in its
// query (?x=<random>, utm_… or fbclid from a shared link, a parameter twice, an empty one) is sent on to the same
// address without it, before anything is read from the database: otherwise every such address would be rendered
// anew, and the page kept for it would carry the stray parameters in its own links (the canonical link and the
// language links repeat the address's query).
//
// A value that is well-formed but names nothing (?form=<random>) still renders a page of its own; the values are
// checked only for their shape here, without the database.

const NAME = (value: string) => value.trim() !== '' && value.length <= 100;

const PAGES: [RegExp, Record<string, (value: string) => boolean>][] = [
  // 作品库: filtered by 名义 (era id), 形式 (form id), series, year and playable; sorted; as a grid or a list.
  [/^\/[a-z]{2}\/works\/?$/, {
    view: (v) => v === 'list', era: NAME, form: NAME, series: NAME, year: (v) => /^\d{4}$/.test(v), playable: (v) => v === '1', sort: (v) => ['old', 'title'].includes(v),
  }],
  // A work: one of its editions.
  [/^\/[a-z]{2}\/works\/[^/]+\/?$/, { edition: NAME }],
  // 乐曲索引: one of its filters, its order.
  [/^\/[a-z]{2}\/songs\/?$/, { filter: (v) => ['multi', 'games', 'lyrics'].includes(v), sort: (v) => ['new', 'old', 'title'].includes(v) }],
  // 年表: one kind of entry, or only the 重点 ones.
  [/^\/[a-z]{2}\/timeline\/?$/, { kind: (v) => ['release', 'event', 'era', 'game', 'other'].includes(v), featured: (v) => v === '1' }],
  // 资料库: one kind of file, a page of them.
  [/^\/[a-z]{2}\/archive\/?$/, { kind: (v) => ['web', 'video', 'midi', 'chart', 'score'].includes(v), page: (v) => /^[1-9]\d{0,3}$/.test(v) }],
  // 官网博物馆: a page of one copy of a site.
  [/^\/[a-z]{2}\/archive\/web\/[^/]+\/?$/, { p: (v) => v.length <= 400 }],
  // 搜索: the words, one kind of result.
  [/^\/[a-z]{2}\/search\/?$/, { q: (v) => v.length <= 100, type: (v) => ['songs', 'recordings', 'works', 'files'].includes(v) }],
];

/** Addresses of the site before the 2026-12 redesign that live elsewhere now: where they went, or null. */
export function moved(url: URL): string | null {
  const work = /^\/([a-z]{2})\/works\/([^/]+)\/?$/.exec(url.pathname);
  if (work && url.searchParams.get('view') === 'compare') return `/${work[1]}/works/${work[2]}/editions/`;
  const list = /^\/([a-z]{2})\/works\/?$/.exec(url.pathname);
  if (list && url.searchParams.get('view') === 'timeline') return `/${list[1]}/timeline/`;
  return null;
}

/** Where to send a public page's address that has query parameters the page does not read; null when it has none. */
export function withoutStrayParams(url: URL): string | null {
  if (!url.search) return null;
  const allowed = PAGES.find(([path]) => path.test(url.pathname))?.[1] ?? {};
  // An empty piece (?&, a trailing &) is not a parameter, but it would still be repeated in the page's links.
  let stray = url.search.slice(1).split('&').some((piece) => piece === '');
  const kept = new URLSearchParams();
  for (const [key, value] of url.searchParams) {
    if (Object.hasOwn(allowed, key) && !kept.has(key) && allowed[key](value)) kept.append(key, value);
    else stray = true;
  }
  if (!stray) return null;
  // Built from the kept parameters alone, so the address sent to is never sent on again.
  const query = kept.toString();
  return `${url.pathname}${query ? `?${query}` : ''}`;
}
