// Addresses of the public site's pages (设计文档「公开站方案 · 2026-12 改版」): every page exists once per
// language, /zh/…, /ja/…, /en/…; `/` sends visitors to theirs.

import { isSiteLang, type SiteLang } from '../i18n';

export const siteLangOf = (lang: string): SiteLang => (isSiteLang(lang) ? lang : 'zh');

/** The language an address is in (its first segment), or null. */
export function langOfPath(pathname: string): SiteLang | null {
  const first = pathname.split('/')[1];
  return isSiteLang(first) ? first : null;
}

type Params = Record<string, string | null | undefined>;

export function query(params: Params): string {
  const s = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1])).toString();
  return s ? `?${s}` : '';
}

/** A series' address: its name in lower case, words joined by hyphens («SOLROS/Lengsel» → solros-lengsel). */
export function seriesSlug(name: string): string {
  return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'series';
}

export function pagesFor(lang: SiteLang) {
  const e = encodeURIComponent;
  return {
    home: `/${lang}/`,
    works: (params: Params = {}) => `/${lang}/works/${query(params)}`,
    work: (id: string, edition?: string | null) => `/${lang}/works/${e(id)}/${query({ edition })}`,
    editions: (id: string) => `/${lang}/works/${e(id)}/editions/`,
    songs: (params: Params = {}) => `/${lang}/songs/${query(params)}`,
    song: (id: string) => `/${lang}/songs/${e(id)}/`,
    timeline: (params: Params = {}) => `/${lang}/timeline/${query(params)}`,
    era: (id: string) => `/${lang}/eras/${e(id)}/`,
    series: (name: string) => `/${lang}/series/${seriesSlug(name)}/`,
    games: `/${lang}/games/`,
    archive: (params: Params = {}) => `/${lang}/archive/${query(params)}`,
    museum: `/${lang}/archive/web/`,
    search: (q?: string | null, params: Params = {}) => `/${lang}/search${query({ q, ...params })}`,
    about: `/${lang}/about/`,
  };
}

export type Pages = ReturnType<typeof pagesFor>;

/** This page in another language. */
export function inLang(url: URL, lang: SiteLang): string {
  const rest = langOfPath(url.pathname) ? url.pathname.replace(/^\/[a-z]{2}(?=\/|$)/, '') : url.pathname;
  return `/${lang}${rest || '/'}${url.search}`;
}
