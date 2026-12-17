// Text as the site's searches compare it (lib/public/search.ts, and the pages that narrow a list in the browser):
// full-width as half-width, accents off, lower case. No server imports: pages' scripts use it too.

/** Letters with no decomposition that still read as a plain one. */
const FOLD: Record<string, string> = { ø: 'o', Ø: 'o', æ: 'ae', Æ: 'ae', œ: 'oe', Œ: 'oe', ß: 'ss', đ: 'd', ð: 'd', þ: 'th', ł: 'l', ı: 'i' };

/** One character as searches compare it: full-width as half-width, accents off, lower case. */
export function foldChar(c: string): string {
  const k = c.normalize('NFKC');
  if (FOLD[k]) return FOLD[k];
  return k.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase();
}

export function fold(text: string): string {
  let out = '';
  for (const c of text) out += foldChar(c);
  return out;
}

/** A text cut into the parts that match `query` and the parts that do not, for marking the matches. */
export function marked(text: string, query: string): { text: string; hit: boolean }[] {
  const q = fold(query.trim());
  if (!q) return [{ text, hit: false }];
  const chars = [...text];
  const folded: string[] = chars.map(foldChar);
  // Where each original character's folded form starts in the folded text.
  const starts: number[] = [];
  let all = '';
  for (const f of folded) {
    starts.push(all.length);
    all += f;
  }
  const hit = new Array<boolean>(chars.length).fill(false);
  for (let at = all.indexOf(q); at >= 0; at = all.indexOf(q, at + Math.max(1, q.length))) {
    for (let i = 0; i < chars.length; i += 1) if (starts[i] < at + q.length && starts[i] + Math.max(1, folded[i].length) > at) hit[i] = true;
  }
  const parts: { text: string; hit: boolean }[] = [];
  chars.forEach((c, i) => {
    const last = parts.at(-1);
    if (last && last.hit === hit[i]) last.text += c;
    else parts.push({ text: c, hit: hit[i] });
  });
  return parts;
}
