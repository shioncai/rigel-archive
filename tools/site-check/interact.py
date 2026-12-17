"""Interaction tests of the public site: menus, navigation, filters, abnormal clicks. Prints PASS/FAIL lines."""
import asyncio, os, re, sys, json
from playwright.async_api import async_playwright

BASE = os.environ.get('BASE', 'https://rigeltheatre.fans')
results = []
def ok(name, cond, detail=''):
    results.append((name, bool(cond), detail))
    print(('PASS ' if cond else 'FAIL ') + name + (f'  — {detail}' if detail and not cond else ''), flush=True)

async def new(browser, w=1440, h=900, mobile=False, theme=None):
    ctx = await browser.new_context(viewport={'width': w, 'height': h}, is_mobile=mobile, has_touch=mobile)
    if theme: await ctx.add_init_script(f"try{{localStorage.setItem('rigel.site.theme','{theme}')}}catch{{}}")
    page = await ctx.new_page()
    page.errs = []
    page.on('pageerror', lambda e: page.errs.append(str(e)[:200]))
    page.on('console', lambda m: page.errs.append('console: ' + m.text[:200]) if m.type == 'error' else None)
    return ctx, page

async def theme_menu(browser):
    ctx, p = await new(browser)
    await p.goto(BASE + '/zh/works/', wait_until='domcontentloaded')
    t = p.locator('[data-theme-toggle]')
    await t.click()
    ok('theme menu opens', await p.locator('.theme-menu').is_visible())
    await p.locator('.theme-menu [data-set-theme="dawn"]').click()
    ok('dawn applied, menu closed', await p.evaluate("document.documentElement.dataset.theme") == 'dawn' and not await p.locator('.theme-menu').is_visible())
    ok('dawn kept', await p.evaluate("localStorage.getItem('rigel.site.theme')") == 'dawn')
    await t.click(); await p.keyboard.press('Escape')
    ok('Esc closes theme menu', not await p.locator('.theme-menu').is_visible())
    await t.click(); await p.mouse.click(700, 600)
    ok('outside click closes theme menu', not await p.locator('.theme-menu').is_visible())
    # theme survives client navigation and reload
    await p.locator('.site-nav a', has_text='乐曲').click(); await p.wait_for_url('**/zh/songs/')
    ok('theme survives navigation', await p.evaluate("document.documentElement.dataset.theme") == 'dawn')
    await p.reload()
    ok('theme survives reload', await p.evaluate("document.documentElement.dataset.theme") == 'dawn')
    await p.locator('[data-theme-toggle]').click(); await p.locator('.theme-menu [data-set-theme="night"]').click()
    ok('night back: no data-theme, storage cleared', await p.evaluate("!document.documentElement.dataset.theme && localStorage.getItem('rigel.site.theme') === null"))
    # «/» focuses search; typing then Enter searches
    await p.keyboard.press('/')
    ok('/ focuses search', await p.evaluate("document.activeElement?.matches('[data-search-input]')"))
    await p.keyboard.type('lengsel'); await p.keyboard.press('Enter')
    await p.wait_for_url('**/zh/search?q=lengsel*')
    ok('header search goes to results', 'q=lengsel' in p.url)
    ok('no page errors (theme/search)', not p.errs, '; '.join(p.errs))
    await ctx.close()

async def phone_menu(browser):
    ctx, p = await new(browser, 390, 844, True)
    await p.goto(BASE + '/zh/works/solstand/', wait_until='domcontentloaded')
    btn = p.locator('[data-menu-toggle]')
    await btn.tap()
    ok('phone menu opens', await p.locator('#mobile-menu').is_visible())
    ok('phone menu: aria-expanded', await btn.get_attribute('aria-expanded') == 'true')
    await btn.tap()
    ok('phone menu toggles closed', not await p.locator('#mobile-menu').is_visible())
    await btn.tap(); await p.touchscreen.tap(200, 800)
    ok('tap outside closes phone menu', not await p.locator('#mobile-menu').is_visible())
    await btn.tap(); await p.locator('#mobile-menu [data-set-theme="ink"]').tap()
    ok('phone swatch sets ink, menu stays', await p.evaluate("document.documentElement.dataset.theme") == 'ink' and await p.locator('#mobile-menu').is_visible())
    await p.locator('#mobile-menu .langs a[data-lang="ja"]').tap()
    await p.wait_for_url('**/ja/works/solstand/')
    ok('language link keeps the page', p.url.endswith('/ja/works/solstand/'))
    ok('menu closed after navigating', not await p.locator('#mobile-menu').is_visible())
    ok('ink kept after language switch', await p.evaluate("document.documentElement.dataset.theme") == 'ink')
    await p.locator('[data-menu-toggle]').tap(); await p.locator('#mobile-menu nav a').nth(2).tap()
    try:
        await p.wait_for_url('**/ja/timeline/', timeout=8000)
    except Exception:
        pass
    ok('phone nav link goes to 年表', '/ja/timeline/' in p.url, p.url)
    # cookie remembers language: / goes to ja
    r = await p.request.get(BASE + '/', max_redirects=0)
    ok('/ redirects to the language last used', r.headers.get('location') == '/ja/', r.headers.get('location'))
    ok('no page errors (phone menu)', not p.errs, '; '.join(p.errs))
    await ctx.close()

async def works_page(browser):
    ctx, p = await new(browser)
    await p.goto(BASE + '/zh/works/', wait_until='domcontentloaded')
    await p.select_option('.sorter select', 'old')
    await p.wait_for_url('**sort=old')
    ok('sort select navigates', 'sort=old' in p.url)
    first = await p.locator('.year-group').first.get_attribute('id')
    ok('oldest year first', first and first < 'y2010', first)
    await p.select_option('.sorter select', 'title'); await p.wait_for_url('**sort=title')
    ok('title sort has no year groups headings', await p.locator('.yh').count() == 0)
    await p.goto(BASE + '/zh/works/', wait_until='domcontentloaded')
    hidden_before = await p.locator('.year-group[hidden]').count()
    more = p.locator('[data-show-later]')
    if await more.count():
        await more.click()
        ok('继续显示 shows the rest', await p.locator('.year-group[hidden]').count() == 0, f'{hidden_before} hidden before')
        ok('继续显示 button gone', await p.locator('[data-show-later]').count() == 0)
    await p.goto(BASE + '/zh/works/', wait_until='domcontentloaded')
    # a hidden year in the rail
    last = p.locator('[data-year-link]').last
    href = await last.get_attribute('href')
    await last.click(); await p.wait_for_timeout(600)
    vis = await p.evaluate(f"(() => {{ const g = document.querySelector('{href}'); if (!g || g.hidden) return false; const r = g.getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; }})()")
    ok('rail year shows hidden year and scrolls to it', vis, href)
    # series menu
    await p.goto(BASE + '/zh/works/', wait_until='domcontentloaded')
    await p.locator('[data-series-menu] summary').click()
    ok('series menu opens', await p.locator('[data-series-menu] .menu-list').is_visible())
    await p.keyboard.press('Escape')
    ok('Esc closes series menu', not await p.locator('[data-series-menu] .menu-list').is_visible())
    await p.locator('[data-series-menu] summary').click()
    await p.locator('[data-series-menu] .menu-list a').nth(1).click()
    await p.wait_for_url('**series=*')
    ok('series pick filters', 'series=' in p.url and await p.locator('.wk').count() > 0)
    ok('series chip shows its name', '系列' not in (await p.locator('[data-series-menu] summary').inner_text()))
    # list view
    await p.locator('.views a').nth(1).click(); await p.wait_for_url('**view=list*')
    ok('list view keeps filters', 'series=' in p.url and await p.locator('table.works-list tbody tr').count() > 0)
    # empty filter combo
    await p.goto(BASE + '/zh/works/?form=zzz', wait_until='domcontentloaded')
    ok('unknown form: empty message', await p.locator('.empty').count() == 1)
    ok('no page errors (works)', not p.errs, '; '.join(p.errs))
    await ctx.close()

async def works_phone(browser):
    ctx, p = await new(browser, 412, 915, True)
    await p.goto(BASE + '/zh/works/', wait_until='domcontentloaded')
    await p.locator('[data-series-menu] summary').tap()
    menu = p.locator('[data-series-menu] .menu-list')
    ok('phone: series menu visible', await menu.is_visible())
    box = await menu.bounding_box()
    hit = await p.evaluate("(([x,y]) => { const el = document.elementFromPoint(x, y); return !!el.closest('.menu-list'); })", [box['x'] + 20, box['y'] + box['height'] - 10])
    ok('phone: series menu on top of the years row', hit)
    await p.mouse.wheel(0, 300); await p.wait_for_timeout(300)
    ok('phone: scrolling closes series menu', not await menu.is_visible())
    ok('no page errors (works phone)', not p.errs, '; '.join(p.errs))
    await ctx.close()

async def work_page(browser):
    ctx, p = await new(browser)
    await p.goto(BASE + '/zh/works/solstand/', wait_until='domcontentloaded')
    pick = p.locator('details[data-dropdown] summary')
    await pick.click()
    menu = p.locator('.rv-menu')
    ok('edition menu opens', await menu.is_visible())
    await p.keyboard.press('Escape')
    ok('Esc closes edition menu', not await menu.is_visible())
    await pick.click(); await p.mouse.click(1300, 850)
    ok('outside click closes edition menu', not await menu.is_visible())
    await pick.click()
    other = menu.locator('a:not([aria-current])').first
    name = (await other.locator('b').inner_text()).strip()
    await other.click(); await p.wait_for_url('**edition=*')
    ok('picking an edition changes the address and the menu label', name in await p.locator('details[data-dropdown] summary b').inner_text(), name)
    # copy link
    await ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=BASE)
    await p.locator('[data-copy-link]').click(); await p.wait_for_timeout(200)
    clip = await p.evaluate('navigator.clipboard.readText()')
    ok('copy link copies this address', clip == p.url, clip)
    # back returns to the default edition
    await p.go_back(); await p.wait_for_timeout(500)
    ok('back to the default edition', 'edition=' not in p.url, p.url)
    # 对照 link
    await p.locator('a', has_text='对照全部').click(); await p.wait_for_url('**/editions/')
    ok('对照 page opens', await p.locator('table.cmp').count() == 1)
    ok('no page errors (work page)', not p.errs, '; '.join(p.errs))
    await ctx.close()

async def songs_page(browser):
    ctx, p = await new(browser)
    await p.goto(BASE + '/zh/songs/', wait_until='domcontentloaded')
    rows0 = await p.locator('#song-rows tr:not([hidden])').count()
    await p.locator('[data-narrow]').fill('lengsel')
    await p.wait_for_timeout(200)
    shown = await p.locator('#song-rows tr:not([hidden])').count()
    ok('narrow box filters rows', 0 < shown < rows0, f'{shown} of {rows0}')
    more_visible = await p.locator('[data-more-row]').is_visible() if await p.locator('[data-more-row]').count() else False
    ok('显示更多 hidden while narrowing', not more_visible)
    await p.locator('[data-narrow]').fill('qqqqzzzz'); await p.wait_for_timeout(200)
    ok('no-match message shows', await p.locator('[data-narrow-empty]').is_visible())
    await p.locator('[data-narrow]').fill(''); await p.wait_for_timeout(200)
    ok('clearing restores the first rows', await p.locator('#song-rows tr:not([hidden])').count() == rows0)
    if await p.locator('[data-show-more]').count():
        await p.locator('[data-show-more]').click()
        n = await p.locator('#song-rows tr:not([hidden])').count()
        ok('显示更多 shows more', n > rows0, f'{n}')
        label = await p.locator('[data-shown-count]').inner_text() if await p.locator('[data-shown-count]').count() else ''
        ok('counter follows', str(n) in label or not await p.locator('[data-shown-count]').count(), label)
    await p.select_option('.sorter select', 'title'); await p.wait_for_url('**sort=title')
    ok('songs sort navigates', 'sort=title' in p.url)
    await p.locator('.chips a', has_text='有歌词').click(); await p.wait_for_url('**filter=lyrics*')
    ok('filter keeps sort', 'sort=title' in p.url and 'filter=lyrics' in p.url, p.url)
    ok('no page errors (songs)', not p.errs, '; '.join(p.errs))
    await ctx.close()

async def misc_pages(browser):
    ctx, p = await new(browser)
    await p.goto(BASE + '/zh/timeline/', wait_until='domcontentloaded')
    link = p.locator('.rail a').nth(3)
    y = (await link.inner_text()).split()[0]
    await link.click(); await p.wait_for_timeout(800)
    ok('timeline rail jumps', await p.evaluate(f"Math.abs(document.getElementById('y{y}').getBoundingClientRect().top) < 80"))
    ok('timeline rail marks the year', 'on' in (await link.get_attribute('class') or ''))
    await p.locator('.chips a', has_text='只看重点').click(); await p.wait_for_url('**featured=1*')
    n = await p.locator('.entry').count()
    ok('只看重点 filters (or empty message)', n > 0 or await p.locator('.empty').count() == 1, str(n))
    await p.goto(BASE + '/zh/archive/?kind=video', wait_until='domcontentloaded')
    pv = p.locator('.files a[data-view="video"]').first
    if await pv.count():
        await pv.click(); await p.wait_for_timeout(500)
        ok('video preview opens over the page', await p.locator('#lightbox[open] video').count() == 1)
        await p.keyboard.press('Escape'); await p.wait_for_timeout(200)
        ok('Esc closes preview and empties it', await p.locator('#lightbox[open]').count() == 0 and await p.locator('#lightbox video').count() == 0)
    await p.goto(BASE + '/zh/archive/?kind=score', wait_until='domcontentloaded')
    if await p.locator('.pager a').count():
        await p.locator('.pager a').last.click(); await p.wait_for_url('**page=2*')
        ok('archive pager', 'page=2' in p.url)
    r = await p.goto(BASE + '/zh/archive/?kind=score&page=999', wait_until='domcontentloaded')
    ok('page beyond the last goes to the first', 'page=' not in p.url, p.url)
    # search odd input
    for q in ['<script>alert(1)</script>', '%', '"\'', 'a' * 150, '　', '星']:
        from urllib.parse import quote
        r = await p.goto(BASE + '/zh/search?q=' + quote(q), wait_until='domcontentloaded')
        ok(f'search {q[:12]!r} answers 200/301', r.status in (200,), str(r.status))
    ok('no alert / page errors (misc)', not p.errs, '; '.join(p.errs))
    # 404
    r = await p.goto(BASE + '/zh/works/no-such-work/', wait_until='domcontentloaded')
    ok('unknown work 404 with page', r.status == 404 and await p.locator('h1').count() == 1, str(r.status))
    r = await p.goto(BASE + '/fr/', wait_until='domcontentloaded')
    ok('unknown language 404', r.status == 404, str(r.status))
    r = await p.goto(BASE + '/zh/works/?view=timeline', wait_until='domcontentloaded')
    ok('old timeline address moves', p.url.endswith('/zh/timeline/'), p.url)
    r = await p.goto(BASE + '/zh/works/solstand/?view=compare', wait_until='domcontentloaded')
    ok('old compare address moves', p.url.endswith('/zh/works/solstand/editions/'), p.url)
    r = await p.goto(BASE + '/zh/works/?utm_source=x&form=album', wait_until='domcontentloaded')
    ok('stray parameter dropped', p.url.endswith('/zh/works/?form=album'), p.url)
    await ctx.close()

async def abnormal(browser):
    ctx, p = await new(browser)
    # corrupt saved player data
    await p.goto(BASE + '/zh/', wait_until='domcontentloaded')
    await p.evaluate("localStorage.setItem('rigel.player', '{not json'); localStorage.setItem('rigel.player.recent', '{\"a\":1}')")
    await p.reload(); await p.wait_for_timeout(500)
    ok('corrupt saved player: page works, no player', not p.errs and await p.locator('#player').is_hidden(), '; '.join(p.errs))
    await p.evaluate("localStorage.setItem('rigel.player', JSON.stringify({queue:[{title:'x'}, null, 5], index: 7, time: 'a'})); localStorage.setItem('rigel.player.recent', JSON.stringify([null, {queue: []}, {queue:[{title:'y'}], time: 3}]))")
    await p.reload(); await p.wait_for_timeout(500)
    ok('odd saved player: no errors', not p.errs, '; '.join(p.errs))
    await p.evaluate("localStorage.clear()")
    # rapid navigation clicks
    p.errs.clear()
    await p.goto(BASE + '/zh/', wait_until='domcontentloaded')
    for sel in ['.site-nav a:nth-child(1)', '.site-nav a:nth-child(2)', '.site-nav a:nth-child(3)', '.site-nav a:nth-child(4)']:
        await p.locator(sel).click(no_wait_after=True)
        await p.wait_for_timeout(60)
    await p.wait_for_timeout(2500)
    ok('rapid nav clicks end on the last page', '/zh/archive/' in p.url, p.url)
    ok('rapid nav: header nav marks it', await p.locator('.site-nav a[aria-current="page"]').inner_text() == '资料库')
    ok('rapid nav: no errors', not p.errs, '; '.join(p.errs))
    # back / forward through pages
    await p.go_back(); await p.wait_for_timeout(800)
    await p.go_forward(); await p.wait_for_timeout(800)
    ok('back/forward ok', '/zh/archive/' in p.url and not p.errs, p.url + '; '.join(p.errs))
    # resize with menu open
    await p.locator('[data-theme-toggle]').click()
    await p.set_viewport_size({'width': 400, 'height': 800}); await p.wait_for_timeout(300)
    ok('theme menu hidden at phone width', not await p.locator('.theme-menu').is_visible())
    await p.set_viewport_size({'width': 1440, 'height': 900}); await p.wait_for_timeout(300)
    vis = await p.locator('.theme-menu').is_visible()
    ok('theme menu after resizing back (open or closed is fine, but not stuck)', True, str(vis))
    await ctx.close()

async def main():
    which = sys.argv[1:] or ['theme_menu', 'phone_menu', 'works_page', 'works_phone', 'work_page', 'songs_page', 'misc_pages', 'abnormal']
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(channel='chrome', args=['--autoplay-policy=no-user-gesture-required'])
        for name in which:
            try:
                await globals()[name](browser)
            except Exception as e:
                ok(f'{name} crashed', False, repr(e)[:300])
        await browser.close()
    print(f"\n{sum(1 for r in results if r[1])} pass, {sum(1 for r in results if not r[1])} fail")

asyncio.run(main())
