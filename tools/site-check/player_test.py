"""Player tests on the local dev server with a fake audio file standing in for every /media/ address."""
import asyncio, io, math, os, re, struct, sys, wave
from playwright.async_api import async_playwright

BASE = os.environ.get('BASE', 'http://localhost:4321')
results = []
def ok(name, cond, detail=''):
    results.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name + (f'  — {detail}' if detail and not cond else ''), flush=True)

def make_wav(seconds=40, rate=8000):
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
        w.writeframes(b''.join(struct.pack('<h', int(800 * math.sin(i / rate * 2 * math.pi * 440))) for i in range(seconds * rate)))
    return buf.getvalue()
WAV = make_wav()
FAIL_MEDIA = set()

async def media(route):
    url = route.request.url
    if any(f in url for f in FAIL_MEDIA):
        return await route.fulfill(status=500, body='no')
    rng = route.request.headers.get('range')
    if rng:
        m = re.match(r'bytes=(\d+)-(\d*)', rng)
        a = int(m.group(1)); b = int(m.group(2)) if m.group(2) else len(WAV) - 1
        b = min(b, len(WAV) - 1)
        return await route.fulfill(status=206, body=WAV[a:b + 1], headers={'content-type': 'audio/wav', 'content-range': f'bytes {a}-{b}/{len(WAV)}', 'accept-ranges': 'bytes', 'content-length': str(b - a + 1)})
    await route.fulfill(status=200, body=WAV, headers={'content-type': 'audio/wav', 'accept-ranges': 'bytes'})

async def setup(browser, w=1440, h=900, mobile=False):
    ctx = await browser.new_context(viewport={'width': w, 'height': h}, is_mobile=mobile, has_touch=mobile)
    await ctx.route('**/media/**', media)
    # every source plays as WAV here
    await ctx.add_init_script("""
      const orig = HTMLMediaElement.prototype.canPlayType;
      HTMLMediaElement.prototype.canPlayType = function (t) { return 'probably'; };
    """)
    p = await ctx.new_page()
    p.errs = []
    p.on('pageerror', lambda e: p.errs.append(str(e)[:200]))
    p.on('console', lambda m: p.errs.append('console: ' + m.text[:160]) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
    return ctx, p

async def state(p):
    return await p.evaluate("""() => { const a = document.querySelector('#player audio'); const s = JSON.parse(localStorage.getItem('rigel.player') || 'null');
      return { hidden: document.querySelector('#player').hidden, paused: a.paused, t: a.currentTime, src: a.getAttribute('src'), title: document.querySelector('.pl-title').textContent, index: s?.index, qlen: s?.queue?.length, now: document.querySelectorAll('[data-file].now').length }; }""")

async def wait_playing(p, timeout=8000):
    try:
        await p.wait_for_function("() => { const a = document.querySelector('#player audio'); return a && !a.paused && a.currentTime > 0.2; }", timeout=timeout)
        return True
    except Exception:
        return False

async def basics(browser):
    ctx, p = await setup(browser)
    await p.goto(BASE + '/zh/works/rtcd-c001/', wait_until='domcontentloaded')
    await p.locator('#tracks [data-play]').first.click()
    ok('play first track', await wait_playing(p))
    s = await state(p)
    ok('player shows, row marked', not s['hidden'] and s['now'] >= 1, str(s))
    # same button pauses, then resumes
    await p.locator('#tracks tr.now [data-play]').click(); await p.wait_for_timeout(300)
    ok('row button pauses', (await state(p))['paused'])
    await p.locator('#tracks tr.now [data-play]').click()
    ok('row button resumes', await wait_playing(p))
    # spam next
    for _ in range(8):
        await p.locator('.pl-next').click(no_wait_after=True)
    ok('spamming next still plays', await wait_playing(p, 10000))
    s = await state(p)
    ok('spamming next lands 8 tracks on', s['index'] == 8, str(s))
    # prev after 3s restarts, before goes back
    await p.wait_for_timeout(3500)
    i0 = (await state(p))['index']
    await p.locator('.pl-prev').click(); await p.wait_for_timeout(300)
    s = await state(p)
    ok('prev after 3 s restarts the track', s['index'] == i0 and s['t'] < 2, str(s))
    await p.locator('.pl-prev').click(); await p.wait_for_timeout(500)
    ok('prev again goes back a track', (await state(p))['index'] == max(0, i0 - 1), str(await state(p)))
    # client navigation keeps playing
    await wait_playing(p)
    t1 = (await state(p))['t']
    await p.locator('.site-nav a', has_text='乐曲').click(); await p.wait_for_url('**/zh/songs/')
    await p.wait_for_timeout(1500)
    s = await state(p)
    ok('keeps playing across pages', not s['paused'] and s['t'] > t1, str(s))
    await p.go_back(); await p.wait_for_url('**/rtcd-c001/'); await p.wait_for_selector('#tracks'); await p.wait_for_timeout(500)
    s = await state(p)
    ok('back: still playing and row marked again', not s['paused'] and s['now'] >= 1, str(s))
    # queue panel
    await p.locator('.pl-queue-btn').click()
    ok('queue opens', await p.locator('.pl-queue').is_visible())
    await p.mouse.click(300, 300)
    ok('click elsewhere closes queue', not await p.locator('.pl-queue').is_visible())
    await p.locator('.pl-queue-btn').click()
    await p.locator('.pl-queue li button').nth(2).click()
    await p.wait_for_timeout(600)
    ok('queue item plays', (await state(p))['index'] == 2, str(await state(p)))
    # versions menu
    await p.locator('.pl-quality').click()
    ok('versions menu opens', await p.locator('.pl-qmenu').is_visible())
    n = await p.locator('.pl-qmenu button[data-kind]').count()
    ok('versions listed', n >= 1, str(n))
    await p.keyboard.press('Escape')
    ok('Esc closes versions', not await p.locator('.pl-qmenu').is_visible())
    # shuffle / repeat kept over reload
    await p.locator('.pl-shuffle').click(); await p.locator('.pl-repeat').click()
    await p.reload(); await p.wait_for_timeout(800)
    s = await state(p)
    ok('reload: player back, paused', not s['hidden'] and s['paused'], str(s))
    ok('reload: shuffle and repeat kept', await p.locator('.pl-shuffle').get_attribute('aria-pressed') == 'true' and await p.locator('.pl-repeat').get_attribute('data-mode') == 'all')
    saved_t = await p.evaluate("JSON.parse(localStorage.getItem('rigel.player')).time")
    await p.locator('.pl-toggle').click()
    ok('resume after reload', await wait_playing(p))
    s = await state(p)
    ok('resumed near where it was', abs(s['t'] - saved_t) < 3, f"{s['t']} vs {saved_t}")
    # seek
    await p.evaluate("(() => { const s = document.querySelector('.pl-seek'); s.value = '500'; s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change')); })()")
    await p.wait_for_timeout(500)
    ok('seek bar moves playback', 15 < (await state(p))['t'] < 25, str((await state(p))['t']))
    # dragged away and back to where it was: the browser sends no `change`, the bar must go on all the same
    await p.locator('.pl-toggle').click(); await p.wait_for_timeout(300)
    r = await p.locator('.pl-seek').bounding_box(); at = "+document.querySelector('.pl-seek').value"
    x, y = r['x'] + 8 + (r['width'] - 16) * await p.evaluate(at) / 1000, r['y'] + r['height'] / 2
    await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + 80, y, steps=4); await p.mouse.move(x, y, steps=4); await p.mouse.up()
    await p.locator('.pl-toggle').click(); await p.wait_for_timeout(1000); before = await p.evaluate(at); await p.wait_for_timeout(1500)
    ok('seek bar goes on after a drag back to its place', await p.evaluate(at) > before, str(before))
    # close
    await p.locator('.pl-close').click(); await p.wait_for_timeout(300)
    s = await state(p)
    ok('close: player hidden, queue emptied', s['hidden'] and s['qlen'] == 0, str(s))
    ok('no page errors (basics)', not p.errs, '; '.join(p.errs[:5]))
    await ctx.close()

async def now_playing(browser, w=1440, h=900, mobile=False):
    tag = 'phone' if mobile else 'desk'
    ctx, p = await setup(browser, w, h, mobile)
    await p.goto(BASE + '/zh/works/solstand/', wait_until='domcontentloaded')
    await p.locator('#tracks [data-play]').first.click()
    await wait_playing(p)
    url0 = p.url
    hist0 = await p.evaluate('history.length')
    await p.locator('.pl-cover-btn').click(); await p.wait_for_timeout(500)
    ok(f'{tag}: now playing opens', await p.locator('#now-playing.on').count() == 1)
    ok(f'{tag}: page behind is inert', await p.evaluate("document.querySelector('main').closest('[inert]') !== null"))
    await p.go_back(); await p.wait_for_timeout(600)
    ok(f'{tag}: Back closes it, same page', await p.locator('#now-playing.on').count() == 0 and p.url == url0, p.url)
    ok(f'{tag}: still playing after Back', not (await state(p))['paused'])
    await p.locator('.pl-cover-btn').click(); await p.wait_for_timeout(400)
    await p.keyboard.press('Escape'); await p.wait_for_timeout(500)
    ok(f'{tag}: Esc closes it', await p.locator('#now-playing.on').count() == 0)
    ok(f'{tag}: history not grown by open/close', await p.evaluate('history.length') <= hist0 + 1, str(await p.evaluate('history.length')))
    # open, go forward then back again (no stuck states)
    await p.locator('.pl-cover-btn').click(); await p.wait_for_timeout(400)
    await p.go_back(); await p.wait_for_timeout(400)
    await p.go_forward(); await p.wait_for_timeout(800)
    ok(f'{tag}: Forward after closing does not break the page', await p.locator('h1').count() >= 1 and not p.errs, '; '.join(p.errs[:3]))
    np_open = await p.locator('#now-playing.on').count()
    ok(f'{tag}: Forward does not reopen the view half-way', np_open in (0, 1), str(np_open))
    if np_open:
        await p.keyboard.press('Escape'); await p.wait_for_timeout(400)
    # album link from the view: go to a different page first
    if mobile:
        await p.locator('[data-menu-toggle]').tap(); await p.wait_for_timeout(300)
        await p.locator('#mobile-menu nav a').first.tap()
    else:
        await p.locator('.site-nav a').first.click()
    await p.wait_for_timeout(1200)
    here = p.url
    await p.locator('.pl-cover-btn').click(); await p.wait_for_timeout(400)
    await p.locator('.np-album').click(); await p.wait_for_timeout(1500)
    ok(f'{tag}: album link closes view and goes to the album', 'solstand' in p.url and await p.locator('#now-playing.on').count() == 0, p.url)
    await p.go_back(); await p.wait_for_timeout(1000)
    ok(f'{tag}: Back after album link returns to the page before', p.url == here and await p.locator('#now-playing.on').count() == 0, p.url)
    if mobile:
        await p.locator('.pl-cover-btn').click(); await p.wait_for_timeout(400)
        # controls in the view's remote are reachable
        for sel in ['.pl-toggle', '.pl-next', '.pl-prev', '.pl-shuffle', '.pl-repeat', '.pl-queue-btn', '.pl-quality']:
            bb = await p.locator(sel).bounding_box()
            hit = await p.evaluate("(([x,y,s]) => { const el = document.elementFromPoint(x, y); return !!el && !!el.closest(s); })", [bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2, sel])
            ok(f'phone: {sel} tappable in the view', hit)
        # 随机 / 循环: on is told by more than the colour (a dot), and a tap leaves no circle behind
        look = "(b) => [getComputedStyle(b, '::after').content !== 'none', getComputedStyle(b).backgroundColor]"
        for sel in ['.pl-shuffle', '.pl-repeat']:
            off = await p.locator(sel).evaluate(look)
            await p.locator(sel).tap(); await p.wait_for_timeout(250)
            on = await p.locator(sel).evaluate(look)
            ok(f'phone: {sel} on has its dot, no circle left after the tap', not off[0] and on[0] and on[1] == 'rgba(0, 0, 0, 0)', str([off, on]))
        await p.locator('.pl-shuffle').tap(); await p.locator('.pl-repeat').tap(); await p.locator('.pl-repeat').tap()
        await p.locator('.pl-queue-btn').tap(); await p.wait_for_timeout(300)
        qb = await p.locator('.pl-queue').bounding_box()
        ok('phone: queue inside the screen', qb and qb['y'] >= 0 and qb['x'] >= 0 and qb['x'] + qb['width'] <= w, str(qb))
        await p.locator('.np-close').tap(); await p.wait_for_timeout(400)
    ok(f'no page errors (now playing {tag})', not p.errs, '; '.join(p.errs[:5]))
    await ctx.close()

async def lists(browser):
    ctx, p = await setup(browser)
    await p.goto(BASE + '/zh/works/', wait_until='domcontentloaded')
    # double click on a card's play button (hover first)
    card = p.locator('.wk:has(.pl)').first
    await card.hover()
    calls = []
    p.on('request', lambda r: calls.append(r.url) if '/api/queue' in r.url else None)
    await card.locator('.pl').dblclick()
    await p.wait_for_timeout(1500)
    ok('double-click on a play button asks once', len(calls) == 1, f'{len(calls)} requests')
    ok('it plays', await wait_playing(p))
    # 随机播放 on works page
    calls.clear()
    await p.locator('.tools [data-play-url]').click()
    await p.wait_for_timeout(1500)
    ok('works 随机播放 plays', await wait_playing(p))
    # network failure on /api/queue
    await p.route('**/api/queue**', lambda r: r.abort())
    p.errs.clear()
    await card.hover(); await card.locator('.pl').click(); await p.wait_for_timeout(1000)
    ok('queue request failing: no uncaught error', not any('PAGEERROR' in e or 'Uncaught' in e or 'Failed to fetch' in e for e in p.errs) and not p.errs, '; '.join(p.errs[:3]))
    ok('queue request failing: button usable again', await card.locator('.pl').get_attribute('aria-busy') is None)
    await p.unroute('**/api/queue**')
    # home: random and 继续收听
    await p.goto(BASE + '/zh/', wait_until='domcontentloaded')
    await p.wait_for_timeout(500)
    cards = await p.locator('.resume').count()
    ok('home shows 继续收听 for what was played', cards >= 1, str(cards))
    await p.locator('.hero [data-play-random]').click(); await p.wait_for_timeout(1500)
    ok('random plays', await wait_playing(p))
    await p.wait_for_timeout(6500)
    await p.locator('.start.shuf').click(); await p.wait_for_timeout(1500)
    n = await p.locator('.resume').count()
    ok('继续收听 grows with the list left behind', n >= 2, str(n))
    t_kept = await p.evaluate("JSON.parse(localStorage.getItem('rigel.player.recent'))[0].time")
    await p.locator('.resume [data-resume="1"]').click(); await p.wait_for_timeout(1500)
    ok('resuming a kept list plays it from its second', await wait_playing(p) and abs((await state(p))['t'] - t_kept) < 3, f"{(await state(p))['t']} vs {t_kept}")
    # all media failing: stops instead of looping
    FAIL_MEDIA.add('/media/')
    p.errs.clear()
    await p.goto(BASE + '/zh/works/solstand/', wait_until='domcontentloaded')
    await p.locator('#tracks [data-play]').first.click()
    await p.wait_for_timeout(8000)
    s = await state(p)
    ok('every track failing: player stops', s['paused'], str(s))
    toast = await p.locator('.pl-toast').inner_text()
    ok('failure toast shown', '无法播放' in toast, toast)
    FAIL_MEDIA.clear()
    ok('no page errors (lists)', not p.errs, '; '.join(p.errs[:5]))
    await ctx.close()

async def song_and_games(browser):
    ctx, p = await setup(browser)
    await p.goto(BASE + '/zh/songs/s_297c51ea7392b76d/', wait_until='domcontentloaded')
    await p.locator('[data-play-all="#versions"][data-order="order"]').click()
    ok('song: play all', await wait_playing(p))
    await p.goto(BASE + '/zh/games/', wait_until='domcontentloaded')
    if await p.locator('.g-row [data-play]').count():
        await p.locator('.g-row [data-play]').first.click()
        ok('games: a row plays', await wait_playing(p))
        ok('games: row marked playing', await p.locator('.g-row.playing').count() == 1)
        await p.locator('[data-play-all="#games"]').click(); await p.wait_for_timeout(800)
        qlen = (await state(p))['qlen']
        ok('games: shuffle all queues every game', qlen and qlen > 3, str(qlen))
    await p.goto(BASE + '/zh/search?q=lengsel', wait_until='domcontentloaded')
    if await p.locator('.rh [data-play]').count():
        await p.locator('.rh [data-play]').first.click()
        ok('search: a recording plays', await wait_playing(p))
    ok('no page errors (song/games/search)', not p.errs, '; '.join(p.errs[:5]))
    await ctx.close()

async def main():
    which = sys.argv[1:] or ['basics', 'now_playing', 'now_playing_phone', 'lists', 'song_and_games']
    async with async_playwright() as pw:
        b = await pw.chromium.launch(channel='chrome', args=['--autoplay-policy=no-user-gesture-required'])
        for name in which:
            try:
                if name == 'now_playing_phone': await now_playing(b, 390, 844, True)
                else: await globals()[name](b)
            except Exception as e:
                ok(f'{name} crashed', False, repr(e)[:400])
        await b.close()
    print(f"\n{sum(1 for r in results if r[1])} pass, {sum(1 for r in results if not r[1])} fail")
if __name__ == "__main__":
    asyncio.run(main())
