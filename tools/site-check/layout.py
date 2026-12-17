"""Layout checks of public pages at many screen sizes: sideways overflow, things sticking out of the screen,
controls covered by something else, broken pictures, console errors and failed requests; screenshots."""
import asyncio, json, os, sys
from playwright.async_api import async_playwright

BASE = os.environ.get('BASE', 'https://rigeltheatre.fans')
OUT = os.environ.get('OUT', 'shots')
THEME = os.environ.get('THEME', '')  # '', 'ink', 'dawn'
VIEWPORTS = [(360, 780, True), (390, 844, True), (412, 915, True), (768, 1024, True), (1024, 768, False), (1280, 800, False), (1440, 900, False), (1920, 1080, False)]
if os.environ.get('VP'):
    VIEWPORTS = [v for v in VIEWPORTS if str(v[0]) in os.environ['VP'].split(',')]
PAGES = [l.strip() for l in open(sys.argv[1]) if l.strip() and not l.startswith('#')]
FULL = os.environ.get('FULL', '390,1440').split(',')

CHECK = r"""
() => {
  const W = innerWidth, H = innerHeight;
  const out = { scrollW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth, W, sticking: [], covered: [], broken: [], tiny: [], clipped: [] };
  const name = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    if (el.classList.length) s += '.' + Array.from(el.classList).slice(0, 3).join('.');
    const t = (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 30);
    return t ? `${s} «${t}»` : s;
  };
  // The nearest ancestor that clips or scrolls sideways and itself lies on the screen (a row that scrolls, a table's own clip aside).
  const clipsX = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (!['auto', 'scroll', 'hidden', 'clip'].includes(cs.overflowX)) continue;
      const cr = p.getBoundingClientRect();
      if (cr.right <= W + 1 && cr.left >= -1) return p;
    }
    return null;
  };
  // Inside a closed <details> (not its summary): not drawn, whatever its box says.
  const folded = (el) => {
    for (let d = el.closest('details'); d; d = d.parentElement?.closest('details')) {
      if (d.open) continue;
      const own = Array.from(d.children).find((c) => c.tagName === 'SUMMARY');
      if (!own || !own.contains(el)) return true;
    }
    return false;
  };
  const visible = (el) => {
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  // Things sticking out of the screen sideways (decorations and scrolling rows aside).
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('[aria-hidden="true"], .sky-band, .glow, script, style, template, svg, .sr, #player, #now-playing') || folded(el)) continue;
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > W + 1 || r.left < -1) {
      if (clipsX(el)) continue;
      out.sticking.push(`${name(el)} [${Math.round(r.left)},${Math.round(r.right)}]`);
    }
  }
  // Controls covered by something else (their middle is not theirs).
  for (const el of document.querySelectorAll('a[href], button, summary, input, select')) {
    if (el.closest('[hidden], [inert], .sr') || folded(el) || !visible(el)) continue;
    if (el.closest('#player, #now-playing')) continue;
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || x > W || y < 0 || y > H) continue;
    // inside a scrolled row: only where the row shows it
    const c = clipsX(el);
    if (c) { const cr = c.getBoundingClientRect(); if (x < cr.left || x > cr.right) continue; }
    // under a sticky bar the page has scrolled beneath: not at load

    const hit = document.elementFromPoint(x, y);
    if (!hit || el.contains(hit) || hit.contains(el)) continue;
    if (el.tagName === 'INPUT' && hit.closest('label') && hit.closest('label').contains(el)) continue;
    out.covered.push(`${name(el)} under ${name(hit)}`);
    if (r.width < 24 || r.height < 24) {}
  }
  for (const img of document.querySelectorAll('img')) {
    if (img.complete && img.getAttribute('src') && img.naturalWidth === 0 && img.loading !== 'lazy') out.broken.push(img.getAttribute('src').slice(0, 80));
  }
  // Text cut off without an ellipsis (an element narrower than its text, clipping it).
  for (const el of document.querySelectorAll('h1, h2, h3, b, .title, .serif, a, button, span')) {
    if (!visible(el) || el.closest('[aria-hidden="true"], .sky-band, .sr') || folded(el)) continue;
    const cs = getComputedStyle(el);
    if (cs.overflowX === 'visible' || cs.textOverflow === 'ellipsis') continue;
    if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && el.children.length === 0) out.clipped.push(`${name(el)} ${el.scrollWidth}>${el.clientWidth}`);
  }
  return out;
}
"""

async def run():
    os.makedirs(OUT, exist_ok=True)
    report = {}
    async with async_playwright() as p:
        browser = await p.chromium.launch(channel='chrome')
        for (w, h, mobile) in VIEWPORTS:
            ctx = await browser.new_context(viewport={'width': w, 'height': h}, is_mobile=mobile, has_touch=mobile, device_scale_factor=1)
            if THEME:
                await ctx.add_init_script(f"try {{ localStorage.setItem('rigel.site.theme', '{THEME}') }} catch {{}}")
            page = await ctx.new_page()
            errors, failed = [], []
            page.on('console', lambda m: errors.append(m.text[:200]) if m.type == 'error' else None)
            page.on('pageerror', lambda e: errors.append('PAGEERROR ' + str(e)[:200]))
            page.on('response', lambda r: failed.append(f'{r.status} {r.url[:120]}') if r.status >= 400 else None)
            for path in PAGES:
                errors.clear(); failed.clear()
                url = BASE + path
                try:
                    resp = await page.goto(url, wait_until='networkidle', timeout=45000)
                except Exception as e:
                    report[f'{w} {path}'] = {'error': str(e)[:200]}
                    continue
                await page.wait_for_timeout(300)
                try:
                    res = await page.evaluate(CHECK)
                except Exception:
                    await page.wait_for_timeout(1500)
                    res = await page.evaluate(CHECK)
                res['status'] = resp.status if resp else None
                res['errors'] = list(errors); res['failed'] = list(failed)
                slug = path.strip('/').replace('/', '_').replace('?', '_').replace('=', '-').replace('&', '_')[:80] or 'root'
                await page.screenshot(path=f'{OUT}/{slug}__{w}.png')
                if str(w) in FULL:
                    await page.screenshot(path=f'{OUT}/{slug}__{w}_full.png', full_page=True)
                report[f'{w} {path}'] = res
            await ctx.close()
        await browser.close()
    json.dump(report, open(f'{OUT}/report.json', 'w'), ensure_ascii=False, indent=1)
    for k, r in report.items():
        issues = []
        if 'error' in r: issues.append(r['error'])
        else:
            if r['scrollW'] > r['W']: issues.append(f"SCROLLW {r['scrollW']}>{r['W']}")
            for key in ('sticking', 'covered', 'broken', 'clipped', 'errors', 'failed'):
                if r[key]: issues.append(f"{key}: " + ' | '.join(r[key][:6]) + (f' (+{len(r[key])-6})' if len(r[key]) > 6 else ''))
            if r['status'] != 200: issues.append(f"status {r['status']}")
        if issues: print(k, '\n   ' + '\n   '.join(issues))

asyncio.run(run())
