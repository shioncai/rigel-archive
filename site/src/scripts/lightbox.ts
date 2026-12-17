// Pictures, text files and videos opened over the page (the album page's attachments, components/site/AttachedFiles.astro;
// the 资料库's previews): a link marked data-view="image" | "text" | "video" (a video's sources in data-sources, its
// poster in data-poster). A click outside the picture or text, the picture itself, or Esc closes it, and the
// view lets go of what it showed, so a video stops. Ctrl / Shift / ⌘-clicks still open the file in a new tab.
//
// Set up once per visit (pages are swapped in place by the public site's router); the dialog is made when first
// needed and goes with the page. It listens in the capture phase: the router also listens for clicks on the
// document and would take a file's link for a page, go there and stop the player.

function dialog(): HTMLDialogElement {
  let box = document.querySelector<HTMLDialogElement>('dialog.lightbox');
  if (!box) {
    box = document.createElement('dialog');
    box.className = 'lightbox';
    document.body.appendChild(box);
  }
  return box;
}

/** A text file as it was written: UTF-8, else UTF-16 or Shift_JIS (older Japanese notes). */
function decode(bytes: Uint8Array): string {
  const text = new TextDecoder('utf-8').decode(bytes);
  if (!text.includes('\uFFFD')) return text;
  for (const enc of ['utf-16le', 'shift_jis']) {
    try {
      return new TextDecoder(enc, { fatal: true }).decode(bytes);
    } catch {
      // the next one
    }
  }
  return text;
}

async function showText(box: HTMLDialogElement, href: string) {
  const pre = document.createElement('pre');
  pre.textContent = '…';
  box.appendChild(pre);
  if (!box.open) box.showModal();
  try {
    const res = await fetch(href);
    if (!res.ok) throw new Error(String(res.status));
    pre.textContent = decode(new Uint8Array(await res.arrayBuffer()));
  } catch {
    // Not read: the file's own address instead, to open it in a tab.
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = href;
    pre.replaceChildren('⚠ ', a);
  }
}

document.addEventListener('click', (e) => {
  const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-view]');
  if (!a || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  const box = dialog();
  box.replaceChildren();
  if (a.dataset.view === 'image') {
    const img = document.createElement('img');
    img.src = a.href;
    img.alt = '';
    box.appendChild(img);
    if (!box.open) box.showModal();
  } else if (a.dataset.view === 'video') {
    const video = document.createElement('video');
    video.controls = true;
    video.playsInline = true;
    if (a.dataset.poster) video.poster = a.dataset.poster;
    for (const s of JSON.parse(a.dataset.sources ?? '[]') as { src: string; type: string }[]) {
      const source = document.createElement('source');
      source.src = s.src;
      source.type = s.type;
      video.appendChild(source);
    }
    box.appendChild(video);
    if (!box.open) box.showModal();
    video.play().catch(() => {});
  } else {
    void showText(box, a.href);
  }
}, true);

document.addEventListener('click', (e) => {
  const box = (e.target as HTMLElement).closest<HTMLDialogElement>('dialog.lightbox');
  if (box && (e.target === box || (e.target as HTMLElement).tagName === 'IMG')) box.close();
});
// «close» does not bubble: caught on the way down.
document.addEventListener('close', (e) => {
  if ((e.target as HTMLElement).matches?.('dialog.lightbox')) (e.target as HTMLElement).replaceChildren();
}, true);
