// What search engines are told about public pages (lib/public/seo.ts): npm test.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { beginning, canonicalPath, isoDuration, jsonLd, sentences, titleList } from '../src/lib/public/seo.ts';

const at = (address: string) => canonicalPath(new URL(address, 'https://rigeltheatre.fans'));

test('a choice made on a page does not make it a page of its own', () => {
  assert.equal(at('/zh/works/rtcd-006/?edition=e_1'), '/zh/works/rtcd-006/');
  assert.equal(at('/ja/works/?era=rigel-theatre&form=album&view=list'), '/ja/works/');
  assert.equal(at('/en/songs/?filter=multi&sort=title'), '/en/songs/');
  assert.equal(at('/zh/timeline/?kind=event'), '/zh/timeline/');
});

test('pages that show something else keep their address', () => {
  for (const address of [
    '/zh/', '/zh/works/rtcd-006/', '/zh/works/rtcd-006/editions/', '/zh/songs/s_1/', '/zh/eras/rigel-theatre/',
    '/zh/archive/?kind=video&page=2', '/zh/archive/web/e_1/?p=solros%2Findex.html', '/zh/search?q=aventyr',
  ]) assert.equal(at(address), address);
});

test('titles in a row: each once, as many as fit', () => {
  assert.equal(titleList(['A', ' B ', 'A', '', 'C'], 'zh'), 'A、B、C');
  assert.equal(titleList(['A', 'B'], 'en'), 'A, B');
  assert.equal(titleList(['aaaa', 'bbbb', 'cccc'], 'en', 10), 'aaaa, bbbb…');
  assert.equal(titleList(['a title longer than the room'], 'ja', 5), 'a title longer than the room');
  assert.equal(titleList([], 'zh'), '');
});

test('sentences one after another', () => {
  assert.equal(sentences(['甲', null, '乙。', ''], 'zh'), '甲。乙。');
  assert.equal(sentences(['One', 'Two!', 'Three'], 'en'), 'One. Two! Three.');
  assert.equal(beginning('a\n b  c'), 'a b c');
  assert.equal(beginning('abcdef', 4), 'abc…');
});

test('lengths as schema.org writes them', () => {
  assert.deepEqual([155, 60, 3600, 2465.4, 0].map(isoDuration), ['PT2M35S', 'PT1M', 'PT1H', 'PT41M5S', 'PT0S']);
});

test('structured data cannot end its script', () => {
  const text = jsonLd({ '@type': 'MusicAlbum', name: '</script><b>', skipped: undefined });
  assert.ok(!text.includes('<'));
  assert.deepEqual(JSON.parse(text), { '@context': 'https://schema.org', '@type': 'MusicAlbum', name: '</script><b>' });
});
