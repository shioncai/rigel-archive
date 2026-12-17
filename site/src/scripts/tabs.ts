// Tabs on a page (作品页, 版本页, 公开站内容): buttons `[data-tab="x"]` in a `.tabbar`, panels `[data-tab-panel="x"]`.
// The address's #anchor picks the tab: the tab's own name, or any element inside its panel (a form redirects
// back to `#public`, `#files` …, so the page opens where the organizer was). Switching tabs writes the tab's
// name into the address without adding a history entry. A panel stays in the page while hidden, so scripts
// that fill it work the same.

export function initTabs(root: ParentNode = document, fallback?: string): void {
  const buttons = [...root.querySelectorAll<HTMLElement>('.tabbar [data-tab]')];
  const panels = [...root.querySelectorAll<HTMLElement>('[data-tab-panel]')];
  if (!buttons.length || !panels.length) return;
  const names = buttons.map((b) => b.dataset.tab!);

  const show = (name: string, write: boolean) => {
    for (const b of buttons) b.setAttribute('aria-selected', String(b.dataset.tab === name));
    for (const p of panels) p.hidden = p.dataset.tabPanel !== name;
    if (write) history.replaceState(history.state, '', `${location.pathname}${location.search}#${name}`);
    document.dispatchEvent(new CustomEvent('tab:shown', { detail: name }));
  };

  /** The tab an anchor points into, if any. */
  const fromHash = (): string | null => {
    const id = decodeURIComponent(location.hash.slice(1));
    if (!id) return null;
    if (names.includes(id)) return id;
    const target = document.getElementById(id);
    const panel = target?.closest<HTMLElement>('[data-tab-panel]');
    return panel?.dataset.tabPanel ?? null;
  };

  for (const b of buttons) {
    b.setAttribute('role', 'tab');
    b.addEventListener('click', (e) => {
      e.preventDefault();
      show(b.dataset.tab!, true);
    });
  }
  const first = fromHash() ?? (fallback && names.includes(fallback) ? fallback : names[0]);
  show(first, false);
  const target = location.hash && !names.includes(location.hash.slice(1)) ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null;
  // An element further down its tab is scrolled to (a row just saved); the tab's first element needs no scrolling.
  if (target && target !== target.closest('[data-tab-panel]')?.firstElementChild) requestAnimationFrame(() => target.scrollIntoView({ block: 'center' }));
  else if (target) requestAnimationFrame(() => window.scrollTo({ top: 0 }));
  window.addEventListener('hashchange', () => {
    const name = fromHash();
    if (name) show(name, false);
  });
}
