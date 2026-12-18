// The player (components/Player.astro): a queue of tracks offered by the page, played one after another,
// kept in this browser (localStorage rigel.player) so a reload or a later visit picks up where it stopped.
//
// Addresses on the public site run out after a while (lib/public/media.ts); a track whose address has run
// out, or that fails to load, gets a new one from /api/play and goes on from the same second.
// A track comes in versions (lib/playback.ts): 无损 (the stream FLAC), 原件 (the file as collected) and 省流
// (AAC), as far as the track's access allows; a track limited to a preview clip comes as the clip only.
// 无损 plays unless the browser cannot or the visitor picked another version in the menu (kept in this
// browser for every track). Where the connection cannot keep up with 无损 (playback keeps stopping to wait),
// the rest of the visit plays 省流, unless the visitor picks a version in the menu.

import { setUpNowPlaying } from './now-playing';

type Kind = 'lossless' | 'original' | 'lossy';
interface Source { src: string; type: string; label?: string; lossless?: boolean; kind?: Kind; size?: number | null; same?: boolean; locked?: boolean; span?: [number, number] }
interface Item {
  file: string | null;
  title: string;
  sub: string;
  album: string;
  cover: string | null;
  href: string | null;
  sources: Source[] | null;
  exp: number | null;
}
type Repeat = 'off' | 'all' | 'one';
/**
 * `length`: the current track's length when known (the home page's 继续收听 shows how far it got). `heard`: seconds
 * of this list listened to, across its tracks (a list goes to 继续收听 when it was really listened to).
 */
interface Saved { queue: Item[]; index: number; time: number; shuffle: boolean; repeat: Repeat; pref: Kind; volume: number; length: number | null; heard: number }

/** A version's kind (sources kept from before versions had one: lossless or not). */
const kindOf = (s: Source): Kind => s.kind ?? (s.lossless === false ? 'lossy' : 'lossless');
/** Which versions to try first for each preference. */
const ORDER: Record<Kind, Kind[]> = { lossless: ['lossless', 'original', 'lossy'], original: ['original', 'lossless', 'lossy'], lossy: ['lossy', 'lossless', 'original'] };

const KEY = 'rigel.player';
/**
 * 继续收听 on the home page: the lists played before the one in the player, newest first, each from the track and
 * second it had got to (a list left for another one goes here once it was listened to for a few seconds; when
 * its track was almost over, from the next track; a list played to its end does not).
 */
const RECENT = 'rigel.player.recent';
interface Recent { queue: Item[]; time: number; length: number | null }
function readRecent(): Recent[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT) ?? '[]') as Recent[];
    return Array.isArray(list) ? list.filter((r) => r && Array.isArray(r.queue) && r.queue.length && typeof r.queue[0]?.title === 'string') : [];
  } catch {
    return [];
  }
}
function writeRecent(list: Recent[]) {
  try {
    localStorage.setItem(RECENT, JSON.stringify(list.slice(0, 4)));
  } catch {
    // private mode or full
  }
}
const root = document.getElementById('player');
if (root && !root.dataset.ready) {
  root.dataset.ready = '1';
  setUp(root);
}

function setUp(root: HTMLElement) {
  const L = JSON.parse(root.dataset.labels ?? '{}') as Record<string, string>;
  const $ = <E extends Element>(sel: string) => root.querySelector<E>(sel)!;
  const audio = $<HTMLAudioElement>('audio');
  const seek = $<HTMLInputElement>('.pl-seek');
  const volume = $<HTMLInputElement>('.pl-volume');
  const queueBox = $<HTMLElement>('.pl-queue');
  const qmenu = $<HTMLElement>('.pl-qmenu');

  const state: Saved = restore();
  let order: number[] = [];
  /** The queue position loaded into the audio element (-1: none yet; a restored queue loads on play). */
  let loaded = -1;
  let source: Source | null = null;
  let pendingTime = 0;
  let retried = false;
  let seeking = false;
  /** Put the progress at `value` (0–1000); --p is how far the line is filled (components/Player.astro). */
  const drawSeek = (value = seek.value) => {
    seek.value = value;
    seek.style.setProperty('--p', String(Number(seek.value) / 1000));
  };
  let lastSave = 0;
  /** The loaded source's length and position are known (until then the element still reports the last one's). */
  let ready = false;
  /** Where playback was at the last timeupdate, to add up what was heard. */
  let lastTick = -1;
  /** Tracks that failed in a row: when the whole queue has, stop instead of going round it for ever. */
  let failures = 0;
  /** The connection could not keep up: this visit prefers 省流 (not kept; see «a slow connection» below). */
  let slow = false;
  /** The visitor picked a version in the menu during this visit: theirs stands, slow or not. */
  let picked = false;


  // ------------------------------------------------------------ keeping it
  function restore(): Saved {
    const fallback: Saved = { queue: [], index: 0, time: 0, shuffle: false, repeat: 'off', pref: 'lossless', volume: 1, length: null, heard: 0 };
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as (Partial<Saved> & { saver?: boolean }) | null;
      if (!raw || !Array.isArray(raw.queue)) return fallback;
      return {
        queue: raw.queue.filter((i) => i && typeof i.title === 'string').slice(0, 500),
        index: Number(raw.index) || 0,
        time: Number(raw.time) || 0,
        shuffle: !!raw.shuffle,
        repeat: raw.repeat === 'all' || raw.repeat === 'one' ? raw.repeat : 'off',
        // Before the menu there was only 省流 on or off.
        pref: raw.pref === 'original' || raw.pref === 'lossy' || raw.pref === 'lossless' ? raw.pref : raw.saver ? 'lossy' : 'lossless',
        volume: typeof raw.volume === 'number' && raw.volume >= 0 && raw.volume <= 1 ? raw.volume : 1,
        length: typeof raw.length === 'number' && raw.length > 0 ? raw.length : null,
        // Kept before there was a count: what the current track had got to.
        heard: typeof raw.heard === 'number' && raw.heard >= 0 ? raw.heard : Number(raw.time) || 0,
      };
    } catch {
      return fallback;
    }
  }

  /** The current track's position: where it is playing, where it is about to start, or where it was left. */
  function position(): number {
    if (loaded !== state.index) return state.time;
    return ready ? audio.currentTime : pendingTime;
  }
  /** The current track's length, once the loaded source has told it. */
  function trackLength(): number | null {
    if (loaded === state.index && ready && Number.isFinite(audio.duration) && audio.duration > 0) return audio.duration;
    return state.length;
  }

  function save(now = false) {
    if (!now && Date.now() - lastSave < 4000) return;
    lastSave = Date.now();
    try {
      state.length = trackLength();
      localStorage.setItem(KEY, JSON.stringify({ ...state, time: position() }));
    } catch {
      // private mode or full: the player still works, it is just not kept
    }
    // The home page's 继续收听 follows (it is drawn from what is kept here).
    if (now) document.dispatchEvent(new CustomEvent('player:kept'));
  }

  // ------------------------------------------------------------ order
  /** The play order: the queue as it is, or shuffled with the current track first. */
  function reorder(shuffle: boolean) {
    const all = state.queue.map((_, i) => i);
    if (!shuffle) {
      order = all;
      return;
    }
    const rest = all.filter((i) => i !== state.index);
    for (let i = rest.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    order = state.queue.length ? [state.index, ...rest] : [];
  }

  const current = () => state.queue[state.index] as Item | undefined;

  // ------------------------------------------------------------ playing
  /** The version to play: the preferred kind first, among those open here that this browser plays. */
  function pick(item: Item, prefer: Kind = slow ? 'lossy' : state.pref): Source | null {
    const open = (item.sources ?? []).filter((s) => s.src && !s.locked);
    const list = open.filter((s) => audio.canPlayType(s.type) !== '');
    if (list.length === 0) return open.at(-1) ?? null;
    for (const kind of ORDER[prefer]) {
      const found = list.find((s) => kindOf(s) === kind);
      if (found) return found;
    }
    return list[0];
  }

  async function refresh(item: Item): Promise<boolean> {
    if (!item.file) return false;
    try {
      const res = await fetch(`/api/play?f=${encodeURIComponent(item.file)}`, { headers: { accept: 'application/json' } });
      if (!res.ok) return false;
      const data = (await res.json()) as { sources: Source[]; exp: number | null };
      item.sources = data.sources;
      item.exp = data.exp;
      save(true);
      return true;
    } catch {
      return false;
    }
  }

  /** Load queue position `index` and, with `play`, start it (at `time` seconds). */
  async function load(index: number, opts: { play: boolean; time?: number }): Promise<void> {
    const item = state.queue[index];
    if (!item) return;
    if (index !== state.index) state.length = null;
    state.index = index;
    if (item.exp && item.exp * 1000 < Date.now() + 60_000) await refresh(item);
    const chosen = pick(item);
    if (!chosen) return failed();
    loaded = index;
    source = chosen;
    retried = false;
    ready = false;
    lastTick = -1;
    pendingTime = opts.time ?? 0;
    audio.src = chosen.src;
    if (opts.play) audio.play().catch(() => render());
    else audio.load();
    render();
    save(true);
  }

  /** Play another version of the loaded track from the same second. */
  function switchTo(next: Source) {
    const wasPlaying = !audio.paused;
    source = next;
    pendingTime = audio.currentTime;
    ready = false;
    lastTick = -1;
    audio.src = next.src;
    if (wasPlaying) audio.play().catch(() => render());
  }

  /** The current track cannot be played: say so and go on to the next, unless nothing in the queue plays. */
  function failed(): Promise<void> | void {
    toast(L.failed);
    failures += 1;
    if (failures >= state.queue.length) {
      failures = 0;
      audio.pause();
      return render();
    }
    return advance(true);
  }

  /** The next track in the play order; `auto` when the last one ended (repeat and the end of the queue apply). */
  function advance(auto: boolean): Promise<void> | void {
    if (!state.queue.length) return;
    if (auto && state.repeat === 'one') return load(state.index, { play: true });
    const at = order.indexOf(state.index);
    let next = at + 1;
    if (next >= order.length) {
      if (auto && state.repeat === 'off') {
        state.heard = 0;
        audio.pause();
        audio.currentTime = 0;
        return render();
      }
      next = 0;
    }
    return load(order[next], { play: true });
  }

  function back() {
    if (audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    const at = order.indexOf(state.index);
    load(order[Math.max(0, at - 1)], { play: true });
  }

  function toggle() {
    if (!current()) return;
    if (loaded !== state.index) return load(state.index, { play: true, time: state.time });
    if (audio.paused) audio.play().catch(() => render());
    else audio.pause();
  }

  /** Play these tracks from `start` (the page's list becomes the queue), from `time` seconds into it. */
  function playList(items: Item[], start: number, time = 0) {
    const playable = items.filter((i) => i.sources && i.sources.length);
    if (!playable.length) return toast(L.nothing);
    const first = Math.max(0, playable.indexOf(items[start]));
    const replaced = keepForLater(playable, playable[first]);
    state.queue = playable;
    state.index = first;
    // A list resumed from where it was left counts as heard up to there; the same list from another track goes on counting.
    if (replaced) state.heard = time;
    reorder(state.shuffle);
    load(first, { play: true, time });
  }

  /**
   * The list playing goes to 继续收听 when another one takes its place, once it was listened to for a few seconds: from
   * the second its track got to, or from the next track when that one was almost over. The same list again (another
   * track on the same page: the new one has this track and most of the others) does not replace it. Says whether the
   * new list replaces it.
   */
  function keepForLater(next: Item[], start: Item | undefined): boolean {
    const was = current();
    const key = (i: Item) => i.file ?? i.title;
    const ids = new Set(next.map(key));
    const shared = state.queue.filter((i) => ids.has(key(i))).length;
    const replaced = !was || !ids.has(key(was)) || shared * 2 < state.queue.length;
    let list = readRecent().filter((r) => !start?.file || r.queue[0].file !== start.file);
    if (was && replaced && state.heard > 5) {
      const at = position();
      const length = trackLength();
      let from = state.index;
      let time = at >= 5 ? at : 0;
      let len = length;
      if (length && at > length - 8) {
        from += 1;
        time = 0;
        len = null;
      }
      const rest = state.queue.slice(from, from + 50);
      if (rest.length) list = [{ queue: rest, time, length: len }, ...list.filter((r) => r.queue[0].file !== rest[0].file)];
    }
    writeRecent(list);
    return replaced;
  }

  // ------------------------------------------------------------ showing it
  const clock = (s: number) => {
    if (!Number.isFinite(s) || s < 0) return '0:00';
    const m = Math.floor(s / 60);
    return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}` : `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  };

  function render() {
    const item = current();
    root.hidden = !item;
    if (!item) {
      highlight();
      nowPlaying.update();
      return;
    }
    const playing = !audio.paused && loaded === state.index;
    root.classList.toggle('playing', playing);
    // The title links to where the track was played from.
    const title = $<HTMLElement>('.pl-title');
    if (item.href) {
      const a = document.createElement('a');
      a.href = item.href;
      a.textContent = item.title;
      title.replaceChildren(a);
    } else {
      title.textContent = item.title;
    }
    $('.pl-sub').textContent = [item.sub, item.album].filter(Boolean).join(' · ');
    const cover = $<HTMLImageElement>('.pl-cover');
    if (item.cover) cover.src = item.cover;
    else cover.removeAttribute('src');
    const toggleButton = $<HTMLButtonElement>('.pl-toggle');
    toggleButton.setAttribute('aria-label', playing ? L.pause : L.play);
    toggleButton.title = playing ? L.pause : L.play;
    const shuffle = $<HTMLButtonElement>('.pl-shuffle');
    shuffle.setAttribute('aria-pressed', String(state.shuffle));
    shuffle.title = state.shuffle ? L.shuffleOn : L.shuffleOff;
    shuffle.setAttribute('aria-label', shuffle.title);
    const repeat = $<HTMLButtonElement>('.pl-repeat');
    repeat.dataset.mode = state.repeat;
    repeat.title = state.repeat === 'one' ? L.repeatOne : state.repeat === 'all' ? L.repeatAll : L.repeatOff;
    repeat.setAttribute('aria-label', repeat.title);
    const quality = $<HTMLButtonElement>('.pl-quality');
    const shown = loaded === state.index && source ? source : pick(item);
    const kind = shown ? kindOf(shown) : state.pref;
    quality.classList.toggle('saver', kind === 'lossy');
    // A clip's range as the album page writes it (whole seconds, rounded).
    $('.pl-format').textContent = shown?.span ? `${clock(Math.round(shown.span[0]))}–${clock(Math.round(shown.span[1]))}` : shown?.label ?? '';
    $('.pl-mode').textContent = shown?.span ? L.clip : kind === 'original' ? L.original : kind === 'lossy' ? L.saver : L.lossless;
    if (!qmenu.hidden) drawVersions();
    if (loaded !== state.index) {
      $('.pl-cur').textContent = clock(state.time);
      $('.pl-dur').textContent = '';
      drawSeek('0');
    }
    if (!queueBox.hidden) drawQueue();
    highlight();
    session(item, playing);
    nowPlaying.update();
  }

  /** The queue, in the player's list (its button). */
  function drawQueue() {
    const list = queueBox.querySelector('ol')!;
    list.replaceChildren(...state.queue.map((item, i) => {
      const li = document.createElement('li');
      li.classList.toggle('on', i === state.index);
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.index = String(i);
      const n = document.createElement('span');
      n.className = 'q-n';
      n.textContent = String(i + 1).padStart(2, '0');
      const text = document.createElement('span');
      text.textContent = item.title;
      const sub = document.createElement('span');
      sub.className = 'q-sub';
      sub.textContent = [item.sub, item.album].filter(Boolean).join(' · ');
      text.appendChild(sub);
      button.appendChild(n); // (append with two nodes clashes with the Workers types' Element.append)
      button.appendChild(text);
      li.appendChild(button);
      return li;
    }));
    list.querySelector('li.on')?.scrollIntoView({ block: 'nearest' });
  }

  /** Mark the playing track wherever the page lists it. */
  function highlight() {
    const file = current()?.file ?? null;
    const on = !root.hidden && loaded === state.index;
    for (const row of Array.from(document.querySelectorAll<HTMLElement>('[data-file]'))) {
      const now = on && !!file && row.dataset.file === file;
      row.classList.toggle('now', now);
      row.classList.toggle('playing', now && !audio.paused);
    }
  }

  function session(item: Item, playing: boolean) {
    if (!('mediaSession' in navigator)) return;
    const cover = item.cover ? new URL(item.cover, location.href).href : null;
    const meta = navigator.mediaSession.metadata;
    if (!meta || meta.title !== item.title || meta.album !== item.album) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: item.title, artist: item.sub, album: item.album, artwork: cover ? [{ src: cover }] : [] });
    }
    navigator.mediaSession.playbackState = playing ? 'playing' : loaded === state.index ? 'paused' : 'none';
  }

  let toastTimer = 0;
  function toast(text: string, ms = 3500) {
    const box = $<HTMLElement>('.pl-toast');
    box.textContent = text;
    box.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => box.classList.remove('on'), ms);
  }

  // ------------------------------------------------------------ the audio element
  audio.addEventListener('loadedmetadata', () => {
    if (pendingTime > 0 && pendingTime < audio.duration - 1) audio.currentTime = pendingTime;
    pendingTime = 0;
    ready = true;
    $('.pl-dur').textContent = clock(audio.duration);
  });
  audio.addEventListener('timeupdate', () => {
    if (loaded !== state.index) return;
    $('.pl-cur').textContent = clock(audio.currentTime);
    if (!seeking && audio.duration) drawSeek(String(Math.round((audio.currentTime / audio.duration) * 1000)));
    state.time = audio.currentTime;
    // What was heard: playback moving on in small steps (a seek jumps).
    const step = audio.currentTime - lastTick;
    if (ready && !audio.paused && lastTick >= 0 && step > 0 && step < 1.5) state.heard += step;
    lastTick = audio.currentTime;
    save();
    if ('mediaSession' in navigator && audio.duration && Number.isFinite(audio.duration)) {
      try {
        navigator.mediaSession.setPositionState({ duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: audio.playbackRate });
      } catch {
        // some browsers reject position states while loading
      }
    }
  });
  audio.addEventListener('play', render);
  // One sound at a time: a video on the page (a PV, an attachment) pauses the player and the other videos,
  // and the player pauses the videos. «play» does not bubble, so the page's are caught on the way down.
  audio.addEventListener('play', () => {
    for (const v of Array.from(document.querySelectorAll('video'))) if (!v.paused) v.pause();
  });
  document.addEventListener('play', (e) => {
    if (!(e.target instanceof HTMLVideoElement)) return;
    if (!audio.paused) audio.pause();
    for (const v of Array.from(document.querySelectorAll('video'))) if (v !== e.target && !v.paused) v.pause();
  }, true);
  audio.addEventListener('pause', () => {
    render();
    save(true);
  });
  audio.addEventListener('ended', () => advance(true));
  audio.addEventListener('error', async () => {
    const item = current();
    if (!item || loaded !== state.index || !audio.getAttribute('src')) return;
    // An address that ran out (or a network hiccup): once with a new address, from the same second.
    if (!retried && item.file) {
      retried = true;
      const at = audio.currentTime || state.time;
      if (await refresh(item)) {
        const chosen = pick(item);
        if (chosen) {
          source = chosen;
          pendingTime = at;
          ready = false;
          lastTick = -1;
          audio.src = chosen.src;
          audio.play().catch(() => render());
          return;
        }
      }
    }
    failed();
  });
  audio.addEventListener('playing', () => {
    failures = 0;
  });

  // ------------------------------------------------------------ a slow connection
  // 无损 needs about 1 Mbit/s for as long as it plays. Far from Cloudflare's nearest data centre or on a busy
  // evening a connection may not keep up, and playback keeps stopping to wait. Every second while it should
  // be playing, the time that went by without the sound moving on is counted; once that adds up to STALL_MS
  // within a minute, the track goes on as 省流 from the same second, and so do the tracks after it during this
  // visit (the saved preference is not changed).
  const STALL_MS = 6000;
  let lost: { at: number; ms: number }[] = [];
  let last: { wall: number; media: number; src: string } | null = null;
  function goSlow() {
    if (slow || picked || !source || source.span || kindOf(source) === 'lossy') return;
    const item = current();
    if (!item || loaded !== state.index) return;
    const next = pick(item, 'lossy');
    if (!next || kindOf(next) !== 'lossy') return;
    slow = true;
    lost = [];
    last = null;
    switchTo(next);
    toast(L.slow, 8000);
    render();
  }
  window.setInterval(() => {
    if (audio.paused || audio.ended || audio.seeking || seeking || loaded !== state.index || !audio.currentSrc) {
      last = null;
      return;
    }
    const now = Date.now();
    const media = audio.currentTime;
    if (last && last.src === audio.currentSrc) {
      const wall = now - last.wall;
      const moved = ((media - last.media) * 1000) / (audio.playbackRate || 1);
      // A jump (a seek the events did not show) is no measure; otherwise what did not move on was waiting.
      if (moved >= 0 && moved <= wall * 2 && wall - moved > 250) lost.push({ at: now, ms: wall - moved });
      lost = lost.filter((l) => now - l.at < 60_000);
      if (lost.reduce((n, l) => n + l.ms, 0) >= STALL_MS) goSlow();
    }
    last = { wall: now, media, src: audio.currentSrc };
  }, 1000);

  // ------------------------------------------------------------ 正在播放 (scripts/now-playing.ts)
  const nowPlaying = setUpNowPlaying({
    current,
    // A preview clip starts where it was cut from the track.
    time: () => (loaded === state.index ? audio.currentTime + (source?.span?.[0] ?? 0) : state.time),
    canSeek: () => !(loaded === state.index ? source : current() && pick(current()!))?.span,
    seek: (seconds) => {
      if (loaded !== state.index) return void load(state.index, { play: true, time: seconds });
      audio.currentTime = seconds;
      if (audio.paused) audio.play().catch(() => render());
    },
  });
  const coverButton = $<HTMLButtonElement>('.pl-cover-btn');
  coverButton.addEventListener('click', () => nowPlaying.open());
  coverButton.addEventListener('pointerenter', () => nowPlaying.prefetch());
  coverButton.addEventListener('focus', () => nowPlaying.prefetch());

  // ------------------------------------------------------------ the player's own controls
  $('.pl-toggle').addEventListener('click', toggle);
  $('.pl-next').addEventListener('click', () => advance(false));
  $('.pl-prev').addEventListener('click', back);
  $('.pl-shuffle').addEventListener('click', () => {
    state.shuffle = !state.shuffle;
    reorder(state.shuffle);
    render();
    save(true);
  });
  $('.pl-repeat').addEventListener('click', () => {
    state.repeat = state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off';
    render();
    save(true);
  });
  // The versions menu: what this track offers, the one playing marked; picking one switches over at the
  // same second and becomes the preference for the tracks after it.
  function drawVersions() {
    const item = current();
    const list = item?.sources ?? [];
    const playing = loaded === state.index && source ? source : item ? pick(item) : null;
    const head = document.createElement('div');
    head.className = 'qm-head';
    head.textContent = L.versions;
    const rows = list.map((s) => {
      const kind = kindOf(s);
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitemradio');
      const on = !!playing && s.src === playing.src && !s.locked;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
      b.disabled = !!s.locked || !s.src;
      b.dataset.kind = kind;
      const dot = document.createElement('span');
      dot.className = 'qm-dot';
      const text = document.createElement('span');
      const name = document.createElement('span');
      name.className = 'qm-name';
      name.textContent = s.span ? `${L.clip} · ${kind === 'lossy' ? L.saver : L.lossless}` : kind === 'original' ? L.original : kind === 'lossy' ? L.saver : L.lossless;
      const spec = document.createElement('span');
      spec.className = 'qm-spec';
      spec.textContent = [s.label, s.size ? `${(s.size / 1048576).toFixed(1)} MB` : ''].filter(Boolean).join(' · ');
      text.appendChild(name);
      text.appendChild(spec);
      if (!s.locked && !s.span && kind === 'lossless') {
        const tag = document.createElement('span');
        tag.className = 'qm-tag';
        tag.textContent = L.defaultMark;
        text.appendChild(tag);
      }
      if (s.locked) {
        const hint = document.createElement('span');
        hint.className = 'qm-hint';
        hint.textContent = L.locked;
        text.appendChild(hint);
      }
      b.appendChild(dot);
      b.appendChild(text);
      return b;
    });
    qmenu.replaceChildren(head, ...rows);
  }
  function closeVersions() {
    qmenu.hidden = true;
    $('.pl-quality').setAttribute('aria-expanded', 'false');
  }
  $('.pl-quality').addEventListener('click', (e) => {
    e.stopPropagation();
    if (!qmenu.hidden) return closeVersions();
    closeQueue();
    drawVersions();
    qmenu.hidden = false;
    $('.pl-quality').setAttribute('aria-expanded', 'true');
  });
  qmenu.addEventListener('click', (e) => {
    e.stopPropagation();
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-kind]');
    if (!b || b.disabled) return;
    state.pref = b.dataset.kind as Kind;
    picked = true;
    slow = false;
    const item = current();
    // Switch the playing track over at the same second.
    if (item && loaded === state.index) {
      const next = pick(item);
      if (next && next.src !== source?.src) switchTo(next);
    }
    closeVersions();
    render();
    save(true);
  });
  document.addEventListener('pointerdown', (e) => {
    if (!qmenu.hidden && !(e.target as HTMLElement).closest('.pl-qmenu, .pl-quality')) closeVersions();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!qmenu.hidden) closeVersions();
    closeQueue();
  });
  // While the knob is held the progress stays with it. Dragged back to where it was, no `change` comes when it is
  // let go: the release itself then ends it, a moment later so that a `change` still reads the chosen position.
  let released = 0;
  const letGo = () => {
    window.clearTimeout(released);
    seeking = false;
    seek.classList.remove('held');
  };
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { if (seeking) released = window.setTimeout(letGo, 300); });
  seek.addEventListener('input', () => {
    window.clearTimeout(released);
    seeking = true;
    seek.classList.add('held');
    drawSeek();
    if (audio.duration) $('.pl-cur').textContent = clock((Number(seek.value) / 1000) * audio.duration);
  });
  seek.addEventListener('change', () => {
    letGo();
    if (loaded !== state.index) return load(state.index, { play: true, time: 0 });
    if (audio.duration) audio.currentTime = (Number(seek.value) / 1000) * audio.duration;
  });
  const drawVolume = () => volume.style.setProperty('--p', volume.value);
  volume.addEventListener('input', () => {
    drawVolume();
    audio.volume = Number(volume.value);
    state.volume = audio.volume;
    save();
  });
  function closeQueue() {
    queueBox.hidden = true;
    $('.pl-queue-btn').setAttribute('aria-expanded', 'false');
  }
  $('.pl-queue-btn').addEventListener('click', () => {
    queueBox.hidden = !queueBox.hidden;
    $('.pl-queue-btn').setAttribute('aria-expanded', String(!queueBox.hidden));
    if (!queueBox.hidden) drawQueue();
  });
  // A touch or click anywhere outside the queue (and its button) closes it: pointerdown, as a phone sends no click
  // for a tap on nothing (iOS).
  document.addEventListener('pointerdown', (e) => {
    if (queueBox.hidden) return;
    const path = e.composedPath();
    if (!path.includes(queueBox) && !path.includes($('.pl-queue-btn'))) closeQueue();
  });
  queueBox.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-index]');
    if (b) load(Number(b.dataset.index), { play: true });
  });
  const clear = () => {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    state.queue = [];
    state.index = 0;
    state.time = 0;
    state.heard = 0;
    loaded = -1;
    source = null;
    queueBox.hidden = true;
    render();
    save(true);
  };
  $('.pl-clear').addEventListener('click', clear);
  $('.pl-close').addEventListener('click', clear);

  if ('mediaSession' in navigator) {
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', () => toggle()],
      ['pause', () => audio.pause()],
      ['previoustrack', () => back()],
      ['nexttrack', () => advance(false)],
      ['seekto', (d) => { if (d.seekTime !== undefined) audio.currentTime = d.seekTime; }],
      ['seekbackward', (d) => { audio.currentTime = Math.max(0, audio.currentTime - (d.seekOffset ?? 10)); }],
      ['seekforward', (d) => { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + (d.seekOffset ?? 10)); }],
    ];
    for (const [action, handler] of handlers) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        // not supported here
      }
    }
  }

  // ------------------------------------------------------------ the page's tracks
  const itemOf = (el: Element): Item | null => {
    try {
      return JSON.parse((el as HTMLElement).dataset.track ?? 'null') as Item | null;
    } catch {
      return null;
    }
  };
  const itemsIn = (list: Element | null) => (list ? Array.from(list.querySelectorAll('[data-track]')) : []);

  document.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const play = target.closest<HTMLElement>('[data-play]');
    if (play) {
      const row = play.closest('[data-track]');
      const item = row && itemOf(row);
      if (!row || !item) return;
      // The playing track's own button pauses and resumes it.
      if (item.file && item.file === current()?.file && loaded === state.index) return toggle();
      const rows = itemsIn(row.closest('[data-queue]') ?? row.parentElement);
      const items = rows.map(itemOf);
      playList(items.filter((i): i is Item => !!i), Math.max(0, rows.indexOf(row)));
      return;
    }
    const all = target.closest<HTMLElement>('[data-play-all]');
    if (all) {
      const items = itemsIn(document.querySelector(all.dataset.playAll ?? '')).map(itemOf).filter((i): i is Item => !!i);
      if (all.dataset.order) state.shuffle = all.dataset.order === 'shuffle';
      playList(items, state.shuffle && all.dataset.order === 'shuffle' ? Math.floor(Math.random() * items.length) : 0);
      return;
    }
    // A list the page does not carry itself (a whole era, a series): asked for from /api/queue.
    const remote = target.closest<HTMLElement>('[data-play-url]');
    if (remote) {
      const order = remote.dataset.order;
      return void playFrom(remote, remote.dataset.playUrl!, () => {
        if (order) state.shuffle = order === 'shuffle';
        return state.shuffle;
      });
    }
    // 继续收听 (the home page): what this browser was playing (0), or a list played before it (1, 2 …), from
    // where it stopped.
    const resume = target.closest<HTMLElement>('[data-resume]');
    if (resume) {
      const n = Number(resume.dataset.resume) || 0;
      if (!n) {
        if (current()) toggle();
        return;
      }
      const list = readRecent();
      const entry = list[n - 1];
      if (!entry) return;
      writeRecent(list.filter((_, i) => i !== n - 1));
      playList(entry.queue, 0, entry.time);
      return;
    }
    // A queue of random tracks, played from its first.
    const random = target.closest<HTMLElement>('[data-play-random]');
    if (random) void playFrom(random, '/api/random', () => false);
  });

  /**
   * Ask for a list (/api/queue, /api/random) and play it, from a random track when `shuffled()` says so. The button
   * is busy meanwhile, and a second click on it is ignored; a failed request is said in the toast.
   */
  async function playFrom(button: HTMLElement, url: string, shuffled: () => boolean) {
    if (button.getAttribute('aria-busy') === 'true') return;
    button.setAttribute('aria-busy', 'true');
    try {
      const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}lang=${encodeURIComponent(document.documentElement.lang)}`, { headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(String(res.status));
      const items = (await res.json()) as Item[];
      if (!items.length) return toast(L.nothing);
      playList(items, shuffled() ? Math.floor(Math.random() * items.length) : 0);
    } catch {
      toast(L.offline);
    } finally {
      button.removeAttribute('aria-busy');
    }
  }

  // The public site swaps pages in place: mark the playing track on each new page.
  document.addEventListener('astro:page-load', highlight);
  window.addEventListener('pagehide', () => save(true));
  // Moving to another page: keep where it is now, so the next page (the home page's 继续收听) reads it.
  document.addEventListener('astro:before-swap', () => save(true));

  // What this browser was playing last time, ready to go on where it stopped.
  audio.volume = state.volume;
  volume.value = String(state.volume);
  drawVolume();
  reorder(state.shuffle);
  render();
}
