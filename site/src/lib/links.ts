// A work's 链接: its pages elsewhere (the circle's special page, Bandcamp, the official XFD), in the order the
// organizers wrote them. Kept in releases.links as a JSON list; the admin edits them as lines of text:
//
//   official https://rigeltheatre.com/lengsel/lengsel_index.html
//   soundcloud https://soundcloud.com/rig-l/… 第 2 版试听 | 第2版 試聴 | 2nd edition demo
//
// the name (a platform the site knows, or any word), the address, and optionally what tells it from another link
// of the same platform, in Chinese and, after «|», in Japanese and English.
// Until 2026-12 they were an object name → address (one per name, no order); rows and revisions written then are
// still read (an undo may bring one back), the well-known platforms first.

import { UserError } from './i18n';

export interface ReleaseLink {
  name: string;
  url: string;
  /** What tells it from another link of the same platform: Chinese, Japanese, English (later ones may be left out). */
  label?: string[];
}

const isUrl = (v: unknown): v is string => typeof v === 'string' && /^https?:\/\//.test(v);
/** The order an old object's links are read in; names not here come after, as they were. */
const OLD_ORDER = ['official', 'bandcamp', 'youtube', 'soundcloud'];

/** The links as stored (either form); nothing when it does not read. */
export function readLinks(raw: string | null | undefined): ReleaseLink[] {
  let data: unknown;
  try {
    data = JSON.parse(raw || '[]');
  } catch {
    return [];
  }
  if (Array.isArray(data)) {
    return (data as Partial<ReleaseLink>[])
      .filter((l) => l && typeof l.name === 'string' && isUrl(l.url))
      .map((l) => ({ name: l.name!, url: l.url!, ...(Array.isArray(l.label) && l.label.length ? { label: l.label.map(String) } : {}) }));
  }
  if (!data || typeof data !== 'object') return [];
  const place = (name: string) => (OLD_ORDER.includes(name) ? OLD_ORDER.indexOf(name) : OLD_ORDER.length);
  return Object.entries(data)
    .filter((e): e is [string, string] => isUrl(e[1]))
    .map(([name, url]) => ({ name, url }))
    .sort((a, b) => place(a.name) - place(b.name));
}

/** Lines of «name address label» → the list. The same address twice is a mistake, not a second link. */
export function parseLinks(raw: string | null): ReleaseLink[] {
  const links: ReleaseLink[] = [];
  for (const line of (raw ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = /^(\S+)\s+(https?:\/\/\S+)(?:\s+(.+))?$/.exec(trimmed);
    if (!m) throw new UserError('链接格式应为「名称 网址」，网址后面可以加说明：{line}', { line: trimmed });
    if (links.some((l) => sameUrl(l.url, m[2]))) throw new UserError('同一个网址写了两次：{url}', { url: m[2] });
    const label = m[3]?.split('|').map((s) => s.trim()) ?? [];
    while (label.length && !label.at(-1)) label.pop();
    if (label.length && !label[0]) throw new UserError('链接的说明要先写中文：{line}', { line: trimmed });
    links.push({ name: m[1], url: m[2], ...(label.length ? { label } : {}) });
  }
  return links;
}

export function linksToText(raw: string | null | undefined): string {
  return readLinks(raw).map((l) => [l.name, l.url, l.label?.join(' | ')].filter(Boolean).join(' ')).join('\n');
}

/** The form's links as they are stored; links that were not changed keep what is stored (the old form included). */
export function linksPatch(raw: string | null, stored: string | null | undefined): string {
  const next = JSON.stringify(parseLinks(raw));
  return stored && JSON.stringify(readLinks(stored)) === next ? stored : next;
}

const plain = (url: string) => url.trim().replace(/^https?:\/\/(www\.)?/i, '').replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
/** Two addresses of one page («http», «www.», a closing slash aside); a YouTube video is told by its query. */
export function sameUrl(a: string, b: string): boolean {
  if (/[?&]v=/.test(a) || /[?&]v=/.test(b)) return a.trim() === b.trim();
  return plain(a) === plain(b);
}
