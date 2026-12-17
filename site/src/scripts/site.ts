// The public site's own bits of behaviour (layouts/Site.astro), set up once per visit: the page is swapped
// in place by Astro's router, so everything listens on the document.
//
//   palette   夜蓝 by default; 墨黑 or 晨曦 is kept in localStorage rigel.site.theme (the header's menu, the
//             phone menu's swatches)
//   menus     the palette menu and the phone menu open and close; Esc or a click elsewhere closes them
//   search    «/» puts the cursor in the header's search box
//   language  the language last used is kept in a cookie, so `/` sends the visitor back to it
//   filters   a GET form marked data-auto-submit goes to its results as soon as a choice changes

import { navigate } from 'astro:transitions/client';

const THEME = 'rigel.site.theme';
type Theme = 'night' | 'ink' | 'dawn';
const BG: Record<Theme, string> = { night: '#0b1022', ink: '#0f0f11', dawn: '#f7f0ed' };

function savedTheme(): Theme {
  try {
    const v = localStorage.getItem(THEME);
    if (v === 'ink' || v === 'dawn') return v;
    if (v === 'light') return 'dawn';
  } catch {
    // no storage: the default
  }
  return 'night';
}

function applyTheme(theme: Theme, doc: Document = document) {
  if (theme === 'night') delete doc.documentElement.dataset.theme;
  else doc.documentElement.dataset.theme = theme;
  doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', BG[theme]);
  for (const b of Array.from(doc.querySelectorAll<HTMLElement>('[data-set-theme]'))) {
    b.setAttribute(b.getAttribute('role') === 'menuitemradio' ? 'aria-checked' : 'aria-pressed', String(b.dataset.setTheme === theme));
  }
}

function chooseTheme(theme: Theme) {
  try {
    if (theme === 'night') localStorage.removeItem(THEME);
    else localStorage.setItem(THEME, theme);
  } catch {
    // not kept, but still switched for this page
  }
  applyTheme(theme);
}

function closeMenus(except?: Element | null) {
  for (const menu of Array.from(document.querySelectorAll<HTMLElement>('.theme-menu, .mobile-menu'))) {
    if (menu === except || menu.hidden) continue;
    menu.hidden = true;
    const opener = menu.classList.contains('theme-menu') ? document.querySelector('[data-theme-toggle]') : document.querySelector('[data-menu-toggle]');
    opener?.setAttribute('aria-expanded', 'false');
  }
}

function rememberLanguage() {
  const lang = location.pathname.split('/')[1];
  if (['zh', 'ja', 'en'].includes(lang)) document.cookie = `site_lang=${lang}; path=/; max-age=31536000; samesite=lax`;
}

document.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  const pick = target.closest<HTMLElement>('[data-set-theme]');
  if (pick) {
    chooseTheme(pick.dataset.setTheme as Theme);
    if (pick.closest('.theme-menu')) closeMenus();
    return;
  }
  const toggle = target.closest('[data-theme-toggle], [data-menu-toggle]');
  if (toggle) {
    const menu = toggle.hasAttribute('data-theme-toggle') ? document.querySelector<HTMLElement>('.theme-menu') : document.getElementById('mobile-menu');
    if (!menu) return;
    closeMenus(menu);
    menu.hidden = !menu.hidden;
    toggle.setAttribute('aria-expanded', String(!menu.hidden));
    // Focus goes into the menu, but not to its search box: on a phone that would bring up the keyboard.
    if (!menu.hidden) menu.querySelector<HTMLElement>('[aria-checked="true"], nav a, a')?.focus({ preventScroll: true });
    return;
  }
  if (!target.closest('.theme-menu, .mobile-menu')) closeMenus();
  // Copy this page's address (a work's, a song's).
  const copy = target.closest<HTMLButtonElement>('[data-copy-link]');
  if (copy) void copyLink(copy);
});

async function copyLink(button: HTMLButtonElement) {
  try {
    await navigator.clipboard.writeText(location.href);
  } catch {
    return; // no clipboard here
  }
  const was = button.title;
  button.classList.add('done');
  button.title = button.dataset.done ?? was;
  button.setAttribute('aria-label', button.title);
  setTimeout(() => {
    button.classList.remove('done');
    button.title = was;
    button.setAttribute('aria-label', was);
  }, 2000);
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeMenus();
    return;
  }
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
  const active = document.activeElement as HTMLElement | null;
  if (active && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) return;
  const box = document.querySelector<HTMLInputElement>('[data-search-input]');
  if (!box || box.offsetParent === null) return;
  e.preventDefault();
  box.focus();
  box.select();
});

document.addEventListener('change', (e) => {
  const field = (e.target as HTMLElement).closest('form[data-auto-submit] select, form[data-auto-submit] input');
  const form = field?.closest('form');
  if (!form) return;
  // Only the choices made (no empty ?form=&series=), so each view keeps a short address.
  const params = new URLSearchParams();
  for (const [k, v] of new FormData(form)) if (typeof v === 'string' && v) params.set(k, v);
  const query = params.toString();
  navigate(`${form.getAttribute('action') || location.pathname}${query ? `?${query}` : ''}`);
});

// The router replaces <html>'s attributes with the new page's: set the palette on the incoming page first.
document.addEventListener('astro:before-swap', (e) => applyTheme(savedTheme(), (e as unknown as { newDocument: Document }).newDocument));
document.addEventListener('astro:page-load', () => {
  rememberLanguage();
  applyTheme(savedTheme());
});
