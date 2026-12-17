"""BFS crawl of the public site (one language), checking every internal link's status."""
import asyncio, re, sys, json, time
from urllib.parse import urljoin, urlparse
import httpx

BASE = sys.argv[1] if len(sys.argv) > 1 else 'https://rigeltheatre.fans'
LANG = sys.argv[2] if len(sys.argv) > 2 else 'zh'
OUT = sys.argv[3] if len(sys.argv) > 3 else 'crawl.json'
HREF = re.compile(r'''(?:href|src)=["']([^"'#]+)''')
seen, pages, statuses, links_from = set(), {}, {}, {}
sampled = {}
bad404 = []
queue = asyncio.Queue()
UA = {'user-agent': 'rigel-site-check/1.0'}

def internal(u):
    p = urlparse(u)
    return p.netloc in ('', urlparse(BASE).netloc)

async def worker(client, sem):
    while True:
        url = await queue.get()
        try:
            async with sem:
                await asyncio.sleep(0.5)
                path = urlparse(url).path
                is_page = path.startswith(f'/{LANG}/') and not re.search(r'\.\w{2,5}$', path)
                if is_page:
                    r = await client.get(url, follow_redirects=False)
                else:
                    r = await client.get(url, headers={'range': 'bytes=0-0'}, follow_redirects=False)
                statuses[url] = r.status_code
                if r.status_code == 404:
                    bad404.append({'url': url, 'headers': dict(r.headers), 'body': r.text[:1500], 'http': r.http_version})
                if r.status_code in (301, 302) :
                    loc = urljoin(url, r.headers['location'])
                    statuses[url] = f"{r.status_code}->{loc}"
                    if loc not in seen and internal(loc):
                        seen.add(loc); links_from.setdefault(loc, url); queue.put_nowait(loc)
                if is_page and r.status_code == 200 and 'text/html' in r.headers.get('content-type', ''):
                    html = r.text
                    pages[url] = len(html)
                    for m in HREF.finditer(html):
                        u = urljoin(url, m.group(1).replace('&amp;', '&'))
                        if not internal(u): continue
                        p = urlparse(u)
                        # stay in one language for pages; other languages' pages checked by status only once
                        if p.path.startswith('/media/') or p.path.startswith('/museum/'):
                            key = u
                            if any(k.startswith(f'{p.scheme}://{p.netloc}{p.path[:20]}') for k in []):
                                pass
                        if u not in seen:
                            seen.add(u); links_from[u] = url
                            other_lang = re.match(r'^/(ja|en|zh)/', p.path) and not p.path.startswith(f'/{LANG}/')
                            if other_lang:
                                statuses[u] = 'skip-lang'
                                continue
                            if p.path.startswith('/media/'):
                                statuses[u] = 'media'
                                continue
                            # archived sites: a few of their pages and files only
                            if p.path.startswith('/museum/') or (re.match(rf'^/{LANG}/archive/web/[^/]+/$', p.path) and p.query):
                                bucket = 'museum' if p.path.startswith('/museum/') else 'viewer'
                                sampled[bucket] = sampled.get(bucket, 0) + 1
                                if sampled[bucket] > 25:
                                    statuses[u] = 'sampled-out'
                                    continue
                            queue.put_nowait(u)
        except Exception as e:
            statuses[url] = f'ERR {e!r}'
        finally:
            queue.task_done()

async def main():
    start = f'{BASE}/{LANG}/'
    seen.add(start); queue.put_nowait(start)
    sem = asyncio.Semaphore(4)
    async with httpx.AsyncClient(headers=UA, timeout=30, http2=False) as client:
        ws = [asyncio.create_task(worker(client, sem)) for _ in range(4)]
        await queue.join()
        for w in ws: w.cancel()
    json.dump({'statuses': statuses, 'pages': pages, 'from': links_from, 'bad404': bad404}, open(OUT, 'w'), ensure_ascii=False, indent=0)
    bad = {u: s for u, s in statuses.items() if s not in (200, 206, 'skip-lang', 'media', 'sampled-out') and not str(s).startswith('301') and not str(s).startswith('302')}
    print('pages', len(pages), 'urls', len(statuses))
    for u, s in sorted(bad.items()): print(s, u, '<-', links_from.get(u))
    redirects = {u: s for u, s in statuses.items() if str(s).startswith('30')}
    for u, s in sorted(redirects.items())[:40]: print('R', s, u, '<-', links_from.get(u))

asyncio.run(main())
