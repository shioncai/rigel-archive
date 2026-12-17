# 公开站检查脚本

2026-12 公开站改版收尾时写的浏览器检查，改了公开站之后可以重跑。都用 Playwright 驱动本机的 Chrome
（`channel='chrome'`），不需要装进任何环境：

```sh
cd tools/site-check
uv run --with httpx python crawl.py https://rigeltheatre.fans zh crawl-zh.json   # 爬一种语言的全部页面，查坏链接
BASE=http://localhost:4321 uv run --with playwright python layout.py pages.txt   # 各尺寸排版检查与截图（shots/）
BASE=http://localhost:4321 uv run --with playwright python interact.py           # 菜单、跳转、筛选、乱点
uv run --with playwright python player_test.py                                   # 播放器（只对本地开发站）
```

| 脚本 | 查什么 |
| --- | --- |
| `crawl.py` | 从首页按链接爬完一种语言（博物馆的页面只抽样），记下每个网址的状态码、出现在哪些页面、404 的响应头与内容 |
| `layout.py` | `pages.txt` 里的页面在 360–1920 px 八种宽度下：横向溢出、伸出屏幕的元素、被盖住的按钮、坏图、被截断的文字、控制台错误、失败的请求；每页每种宽度一张截图（`FULL` 列出的宽度另截整页）。环境变量 `VP=390,1440` 只跑这些宽度，`THEME=ink` / `dawn` 换配色，`OUT` 改截图目录 |
| `interact.py` | 配色菜单、手机菜单、语言切换、作品库筛选、作品页版本菜单、乐曲索引筛选与「显示更多」、弹层、连续乱点、坏掉的本机播放记录、快速连续换页。参数可只跑其中几组：`theme_menu phone_menu works_page works_phone work_page songs_page misc_pages abnormal` |
| `player_test.py` | 播放、暂停、连按下一首、换页不停、返回键、队列、版本菜单、随机与循环、刷新后接着播、拖动进度、关闭；正在播放（桌面与手机）；继续收听；全部曲目都加载失败时停下并提示。所有 `/media/` 请求换成一段假的 WAV（支持 Range），所以只适合本地开发站 |

注意：

- **线上有限流**：每个 IP 每 10 秒超过 200 次请求就 429、封 10 秒。`crawl.py` 是 4 路并发、每次间隔 0.5 秒，
  不要调快；`layout.py`、`interact.py` 对线上跑也要分开跑，不要同时开几个。
- 本地开发站里没有媒体文件，图片和声音会 404，`interact.py` 里「没有页面错误」「视频弹层」几项因此失败，属正常；
  开发站渲染慢，个别依赖时序的项偶尔失败，单独重跑一次即可。
- 跑的时候不要改代码：开发站热更新会刷新页面，打断检查。
- `pages.txt` 和脚本里用到的作品、乐曲 id 都是线上的数据（本地开发站的数据库是线上的副本）；作品下架或改 id 后要跟着改。
- 改了样式后想知道变了哪里：改前改后各跑一次 `layout.py`（不同的 `OUT`），再逐像素比对两组截图。
- 2026-12-17 爬线上时，约千分之一的请求得到**空白 404**（没有内容，也没有本站加的响应头；Worker 自己返回，日志里没有异常），
  单独重试都是 200，之后日文站 1,700 页的整轮爬取一次也没出现，原因未查明。再遇到时可用 Cloudflare GraphQL 的
  `httpRequestsAdaptiveGroups`（`edgeResponseStatus: 404`、`edgeResponseContentTypeName: "empty"`）按分钟统计，和部署时间对照。
