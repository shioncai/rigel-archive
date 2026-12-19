// The public site's name and contacts, in one place: everything that shows them reads them from here. The
// site's addresses are in wrangler.jsonc (PUBLIC_HOST, ADMIN_HOST; https://rigeltheatre.fans).

export const SITE = {
  /** The site's name (a placeholder until the team decides). */
  name: 'Rigël Archive',
  /** Shown beside the name everywhere: the site is not the circle's own. */
  tagline: 'Unofficial Fan Archive',
  /** The circle whose works the site keeps, and its name as people type it: page titles and descriptions for search engines. */
  circle: 'Rigël Theatre',
  circlePlain: 'Rigel Theatre',
  /** The circle's official site, linked from the footer and the about page. */
  official: 'https://rigeltheatre.com/',
  /**
   * Where to ask for something to be taken down, or to reach the organizers (Cloudflare Email Routing on the
   * domain, forwarded to the organizers' own mailbox): the default until 公开站内容 → 站点信息 sets one
   * (lib/site-settings.ts).
   */
  contact: 'contact@rigeltheatre.fans' as string | null,
  /**
   * The circle's own accounts, as its official site links them (rigeltheatre.com, crawled 2026-11-28): the default
   * for the home page's 「官方账号」 and the about page until 公开站内容 → 站点信息 lists others (lib/site-settings.ts).
   */
  accounts: [
    { id: 'site', label: 'rigeltheatre.com', href: 'https://rigeltheatre.com/' },
    { id: 'x', label: 'X', href: 'https://x.com/15_RigelTheatre' },
    { id: 'facebook', label: 'Facebook', href: 'https://www.facebook.com/pages/Rigel-Theatre/603151249719852' },
    { id: 'youtube', label: 'YouTube', href: 'https://www.youtube.com/channel/UCzPjzp5ptYSTbwgaqaIuCgA' },
    { id: 'soundcloud', label: 'SoundCloud', href: 'https://soundcloud.com/rig-l' },
    { id: 'bandcamp', label: 'Bandcamp', href: 'https://rigeltheatre.bandcamp.com/' },
  ] as const,
  /**
   * The work whose editions are the music games that carry the circle's songs, one edition per game (音乐游戏收录):
   * the 音游收录 page lists them, song pages and the 乐曲 index count them.
   */
  gamesRelease: 'rt-rhythm-games',
  /** Keep search engines out (robots.txt, x-robots-tag and the pages' robots meta). */
  noindex: false,
};
