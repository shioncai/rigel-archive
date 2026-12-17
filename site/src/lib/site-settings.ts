// What the public site says about itself, editable on the admin's 公开站内容 (migration 0022): the circle's
// accounts (home page 「官方账号」, about page), the contact address, the about page's paragraphs and its 更新记录.
// A setting that was never saved keeps the default written here, so the site reads the same until someone edits it.

import { ChangeSet } from './changes';
import { db } from './db';
import { summary, UserError, type SiteLang } from './i18n';
import { SITE } from './site';

export const SETTING_LANGS = ['zh', 'ja', 'en'] as const satisfies readonly SiteLang[];

// ------------------------------------------------------------------ accounts and contact

export type AccountKind = 'site' | 'globe' | 'x' | 'facebook' | 'youtube' | 'soundcloud' | 'bandcamp';
export interface Account { id: AccountKind; label: string; href: string }

/** An account's icon (components/site/Icon.astro) by its address; the circle's own site is 'site'. */
function accountId(href: string): AccountKind {
  try {
    const host = new URL(href).hostname.replace(/^www\./, '');
    if (host === new URL(SITE.official).hostname.replace(/^www\./, '')) return 'site';
    for (const [id, re] of [['x', /(^|\.)(x|twitter)\.com$/], ['facebook', /(^|\.)(facebook|fb)\.com$/], ['youtube', /(^|\.)(youtube\.com|youtu\.be)$/], ['soundcloud', /(^|\.)soundcloud\.com$/], ['bandcamp', /(^|\.)bandcamp\.com$/]] as const) {
      if (re.test(host)) return id;
    }
  } catch {
    // not an address
  }
  return 'globe';
}

const DEFAULT_ACCOUNTS = SITE.accounts.map((a) => `${a.label} ${a.href}`).join('\n');

/** Lines of «名称 网址» → accounts. */
function parseAccounts(text: string): Account[] {
  const out: Account[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = /^(.+?)\s+(https?:\/\/\S+)$/.exec(trimmed);
    if (!m) throw new UserError('每行写「名称 网址」：{line}', { line: trimmed });
    out.push({ id: accountId(m[2]), label: m[1].trim(), href: m[2] });
  }
  return out;
}

// ------------------------------------------------------------------ the about page's paragraphs

export const ABOUT_KEYS = ['site', 'unofficial', 'buy', 'takedown', 'after'] as const;
export type AboutKey = (typeof ABOUT_KEYS)[number];

export const ABOUT_DEFAULTS: Record<SiteLang, Record<AboutKey, string>> = {
  zh: {
    site: `${SITE.name} 与 Rigël Theatre 官方无关，各作品的著作权归 Rigël Theatre 及各权利人所有。`,
    unofficial: '新作情报与贩售请以官方网站为准。',
    buy: '喜欢的作品，请到 Bandcamp、BOOTH 或委托书店购买，支持社团继续创作。',
    takedown: '如果你是权利人，希望本站修改或撤下某项内容，或者发现资料有误，请写信到下面的地址。',
    after: '收到申请后，我们会在 48 小时内先将相关文件下线，再与你协商。',
  },
  ja: {
    site: `${SITE.name} は Rigël Theatre 公式とは関係ありません。各作品の著作権は Rigël Theatre および各権利者に帰属します。`,
    unofficial: '新作情報や頒布については公式サイトをご確認ください。',
    buy: '気に入った作品は、Bandcamp、BOOTH、委託書店でお買い求めいただき、サークルの活動を応援してください。',
    takedown: '権利者の方で掲載内容の修正・取り下げを希望される場合や、情報の誤りを見つけた場合は、下記までご連絡ください。',
    after: 'ご連絡をいただいてから 48 時間以内に該当ファイルを非公開にし、その後ご相談いたします。',
  },
  en: {
    site: `${SITE.name} is not affiliated with Rigël Theatre. All works are copyright Rigël Theatre and their respective rights holders.`,
    unofficial: 'For new releases and where to buy, please see the official website.',
    buy: 'If you enjoy a work, please buy it on Bandcamp, BOOTH or from the circle’s shops to support their music.',
    takedown: 'If you hold rights to something on this site and want it changed or removed, or you found a mistake, please write to the address below.',
    after: 'We take the files concerned offline within 48 hours of a request, then talk it through with you.',
  },
};

// ------------------------------------------------------------------ reading

export interface SiteSettings {
  accounts: Account[];
  /** The text the admin edits: lines of «名称 网址». */
  accountsText: string;
  contact: string | null;
  about: Record<SiteLang, Record<AboutKey, string>>;
}

export async function loadSettings(database: D1Database = db()): Promise<SiteSettings> {
  const { results } = await database.prepare('SELECT key, value FROM site_settings').all<{ key: string; value: string }>();
  const got = new Map(results.map((r) => [r.key, r.value]));
  const accountsText = got.get('accounts') ?? DEFAULT_ACCOUNTS;
  let accounts: Account[];
  try {
    accounts = parseAccounts(accountsText);
  } catch {
    accounts = parseAccounts(DEFAULT_ACCOUNTS);
  }
  const contact = got.has('contact') ? got.get('contact') || null : SITE.contact;
  const about = Object.fromEntries(SETTING_LANGS.map((lang) => [
    lang,
    Object.fromEntries(ABOUT_KEYS.map((k) => [k, got.get(`about.${k}.${lang}`) ?? ABOUT_DEFAULTS[lang][k]])),
  ])) as SiteSettings['about'];
  return { accounts, accountsText, contact, about };
}

// ------------------------------------------------------------------ saving

const text = (form: FormData, name: string) => String(form.get(name) ?? '').trim();

/** The accounts, the contact address and the about page's paragraphs, from the form; unchanged ones are left alone. */
export async function saveSettings(actor: string, form: FormData): Promise<number> {
  const database = db();
  const { results } = await database.prepare('SELECT key, value FROM site_settings').all<{ key: string; value: string }>();
  const stored = new Map(results.map((r) => [r.key, r.value]));
  const cs = new ChangeSet(database, actor, summary('公开站：修改站点信息'));
  /** A value equal to its default is not kept: the default may still improve in the code. */
  const put = async (key: string, value: string, fallback: string) => {
    const had = stored.get(key);
    if (value === fallback) {
      if (had !== undefined) await cs.delete('site_setting', { key });
    } else if (had === undefined) cs.create('site_setting', { key, value });
    else if (had !== value) cs.updateKnown('site_setting', { key }, { value: had }, { value });
  };
  if (form.has('accounts')) {
    const accounts = text(form, 'accounts');
    parseAccounts(accounts); // rejects a malformed line
    await put('accounts', accounts.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join('\n'), DEFAULT_ACCOUNTS);
  }
  if (form.has('contact')) {
    const contact = text(form, 'contact');
    if (contact && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact) && !/^https?:\/\//.test(contact)) throw new UserError('联系方式请填邮箱或网址');
    await put('contact', contact, SITE.contact ?? '');
  }
  for (const lang of SETTING_LANGS) {
    for (const k of ABOUT_KEYS) {
      const name = `about_${k}_${lang}`;
      if (!form.has(name)) continue;
      await put(`about.${k}.${lang}`, text(form, name) || ABOUT_DEFAULTS[lang][k], ABOUT_DEFAULTS[lang][k]);
    }
  }
  return cs.commit();
}

// ------------------------------------------------------------------ 更新记录

export interface LogRow { id: string; date: string; body_zh: string; body_ja: string | null; body_en: string | null; created_at: string }

export async function loadChangelog(database: D1Database = db()): Promise<LogRow[]> {
  return (await database.prepare('SELECT * FROM changelog ORDER BY date DESC, created_at DESC').all<LogRow>()).results;
}

/** The about page's 更新记录 in a language (Chinese where a line has no translation), newest first. */
export async function publicChangelog(database: D1Database, lang: SiteLang): Promise<[string, string][]> {
  return (await loadChangelog(database)).map((r) => [r.date, (lang === 'ja' ? r.body_ja : lang === 'en' ? r.body_en : null) || r.body_zh]);
}

export async function saveLog(actor: string, id: string | null, form: FormData): Promise<number> {
  const date = text(form, 'date');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new UserError('日期请写成 2026-12-01 这样');
  const row = { date, body_zh: text(form, 'body_zh'), body_ja: text(form, 'body_ja') || null, body_en: text(form, 'body_en') || null };
  if (!row.body_zh) throw new UserError('请填写中文内容');
  const cs = new ChangeSet(db(), actor, summary(id ? '公开站：修改更新记录 {date}' : '公开站：新增更新记录 {date}', { date }));
  if (id) {
    if (!(await cs.update('changelog', { id }, row))) throw new UserError('找不到这条记录');
  } else {
    cs.create('changelog', { id: `log_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`, ...row });
  }
  return cs.commit();
}

export async function deleteLog(actor: string, id: string): Promise<number> {
  const cs = new ChangeSet(db(), actor, summary('公开站：删除更新记录'));
  if (!(await cs.delete('changelog', { id }))) throw new UserError('找不到这条记录');
  return cs.commit();
}
