// The part of the page in view, marked in its contents (nav[data-spy]: the 年表's years, the about page's
// sections) with the class «on». A contents list that scrolls sideways (the 年表's years on a phone) keeps the
// marked one in sight. Set up on every page the router shows; undone before it shows the next.

function watch() {
  for (const nav of Array.from(document.querySelectorAll<HTMLElement>('nav[data-spy]'))) {
    const links = new Map(Array.from(nav.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')).map((a) => [a.getAttribute('href')!.slice(1), a]));
    const seen = new IntersectionObserver((list) => {
      for (const e of list) {
        if (!e.isIntersecting) continue;
        for (const [id, a] of links) a.classList.toggle('on', id === e.target.id);
        const on = links.get(e.target.id);
        if (on && nav.scrollWidth > nav.clientWidth) nav.scrollTo({ left: on.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2, behavior: 'smooth' });
      }
    }, { rootMargin: '0px 0px -70% 0px' });
    for (const id of links.keys()) {
      const el = document.getElementById(id);
      if (el) seen.observe(el);
    }
    document.addEventListener('astro:before-swap', () => seen.disconnect(), { once: true });
  }
}

document.addEventListener('astro:page-load', watch);
