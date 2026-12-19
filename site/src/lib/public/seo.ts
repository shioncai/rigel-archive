// What search engines and link previews are told about a public page (layouts/Site.astro puts it in the page's head).

import type { SiteLang } from '../i18n';

/**
 * The address a page is known by to search engines. The same page with another choice made on it (a work's edition;
 * the works, songs or timeline filtered or sorted) is known by its plain address, so that search engines do not take
 * every choice for a page of its own. The 资料库's kinds and pages and the 官网博物馆's pages differ in what they show
 * and keep theirs.
 */
export function canonicalPath(url: URL): string {
  return /^\/[a-z]{2}\/(works(\/[^/]+)?|songs|timeline)\/?$/.test(url.pathname) ? url.pathname : url.pathname + url.search;
}

const LIST_COMMA: Record<SiteLang, string> = { zh: '、', ja: '、', en: ', ' };

/** Titles in a row for a description, each once, as many as fit in `room` characters; «…» when some are left out. */
export function titleList(titles: string[], lang: SiteLang, room = 200): string {
  const all = [...new Set(titles.map((title) => title.trim()).filter(Boolean))];
  let text = '';
  for (const [i, title] of all.entries()) {
    const next = i ? `${text}${LIST_COMMA[lang]}${title}` : title;
    if (i && next.length > room) return `${text}…`;
    text = next;
  }
  return text;
}

/** The beginning of a longer text, its line breaks gone; «…» when it is cut. */
export function beginning(text: string, room = 160): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > room ? `${line.slice(0, room - 1).trimEnd()}…` : line;
}

/** Sentences one after another, as the language writes them. */
export const sentences = (parts: (string | null | undefined)[], lang: SiteLang): string =>
  parts.map((p) => p?.trim()).filter((p): p is string => !!p).map((p) => (/[。．.!！?？…]$/.test(p) ? p : `${p}${lang === 'en' ? '.' : '。'}`)).join(lang === 'en' ? ' ' : '');

/** A length as schema.org writes it: 2465 → PT41M5S. */
export function isoDuration(seconds: number): string {
  const s = Math.round(seconds);
  const [h, m, rest] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  return `PT${h ? `${h}H` : ''}${m ? `${m}M` : ''}${rest || s === 0 ? `${rest}S` : ''}`;
}

/** Structured data as the text of a <script type="application/ld+json">: nothing in it can end the script. */
export const jsonLd = (data: object): string => JSON.stringify({ '@context': 'https://schema.org', ...data }).replace(/</g, '\\u003c');
