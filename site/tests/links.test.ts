// 作品「链接」: the lines the admin types, the stored list, and the object form used until 2026-12.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

// lib/links.ts imports './i18n' without an extension, as the bundler resolves it.
registerHooks({
  resolve: (specifier, context, next) => next(/^\.{1,2}\//.test(specifier) && !/\.\w+$/.test(specifier) ? `${specifier}.ts` : specifier, context),
});
const { linksPatch, linksToText, parseLinks, readLinks, sameUrl } = await import('../src/lib/links.ts');
const { reissuesOf } = await import('../src/lib/public/reissues.ts');

const OFFICIAL = 'https://rigeltheatre.com/lengsel/lengsel_index.html';
const SC = 'https://soundcloud.com/rig-l/lengsel-demo';

test('lines keep their order, a platform may have several, with a label in up to three languages', () => {
  const text = `official ${OFFICIAL}\nsoundcloud ${SC}\nsoundcloud ${SC}-2 第 2 版试听 | 第2版 試聴 | 2nd edition demo`;
  const links = parseLinks(text);
  assert.deepEqual(links.map((l) => l.name), ['official', 'soundcloud', 'soundcloud']);
  assert.deepEqual(links[2].label, ['第 2 版试听', '第2版 試聴', '2nd edition demo']);
  assert.equal(linksToText(JSON.stringify(links)), text);
});

test('blank lines, CRLF and empty trailing translations are left out', () => {
  assert.deepEqual(parseLinks(`\r\n official ${OFFICIAL} \r\n\r\nx https://x.com/a 说明 | | \r\n`), [
    { name: 'official', url: OFFICIAL }, { name: 'x', url: 'https://x.com/a', label: ['说明'] },
  ]);
  assert.deepEqual(parseLinks(null), []);
  assert.deepEqual(parseLinks('x https://x.com/a 说明 | | en')[0].label, ['说明', '', 'en']);
});

test('what is not «name address», a repeated address and a label without Chinese are refused', () => {
  assert.throws(() => parseLinks(OFFICIAL));
  assert.throws(() => parseLinks('official rigeltheatre.com'));
  assert.throws(() => parseLinks(`official ${OFFICIAL}\nsite http://www.${OFFICIAL.slice(8)}/`));
  assert.throws(() => parseLinks(`official ${OFFICIAL} | 日本語`));
});

test('the old object form is read, the official page first', () => {
  const old = JSON.stringify({ bandcamp: 'https://a.bandcamp.com/album/b', BOOTH: 'https://booth.pm/1', official: OFFICIAL, soundcloud: SC, youtube: 'https://www.youtube.com/watch?v=abc' });
  assert.deepEqual(readLinks(old).map((l) => l.name), ['official', 'bandcamp', 'youtube', 'soundcloud', 'BOOTH']);
  assert.deepEqual(readLinks('{}'), []);
  assert.deepEqual(readLinks(null), []);
  assert.deepEqual(readLinks('not json'), []);
  assert.deepEqual(readLinks('[{"name":"x","url":"javascript:alert(1)"},null,{"url":"https://a"}]'), []);
});

test('saving links nobody changed keeps what is stored, in either form', () => {
  const old = JSON.stringify({ bandcamp: 'https://a.bandcamp.com/album/b', official: OFFICIAL });
  assert.equal(linksPatch(linksToText(old), old), old);
  assert.equal(linksPatch('', '{}'), '{}');
  assert.equal(linksPatch(null, undefined), '[]');
  const now = linksPatch(`bandcamp https://a.bandcamp.com/album/b\nofficial ${OFFICIAL}`, old);
  assert.deepEqual(JSON.parse(now).map((l: { name: string }) => l.name), ['bandcamp', 'official']);
  assert.equal(linksPatch(linksToText(now), now), now);
});

test('one page under two spellings of its address', () => {
  assert.ok(sameUrl('https://a.bandcamp.com/album/b', 'http://www.a.bandcamp.com/album/b/?from=x'));
  assert.ok(!sameUrl('https://a.bandcamp.com/album/b', 'https://a.bandcamp.com/album/c'));
  assert.ok(!sameUrl('https://www.youtube.com/watch?v=abc', 'https://www.youtube.com/watch?v=abd'));
});

test('later presses: one per event and name, without the format, on the earliest day', () => {
  const e = (id: string, name: string, event: string | null, release_date: string | null, slot = 'cd_rip') => ({ id, name, event, release_date, slot });
  const type = (x: { slot: string }) => `<${x.slot}>`;
  assert.deepEqual(
    reissuesOf('M3-2017春', [e('b', '第 2 版 - wav', 'M3-2020春', '2020-03-01'), e('a', '第 2 版 - flac', ' M3-2020春 ', '2020-03-01'), e('c', '初版', null, '2017-04-30')], type),
    [{ edition: 'b', event: 'M3-2020春', date: '2020-03-01', name: '第 2 版' }],
  );
  assert.deepEqual(reissuesOf('C88', [e('a', '第 2 版', 'C88', '2016-01-01'), e('b', '第 3 版', 'C90', null)], type), []);
  assert.deepEqual(reissuesOf(null, [e('a', '', 'C90', '2016-08-14', 'cd')], type).map((x) => x.name), ['<cd>']);
  assert.deepEqual(reissuesOf(null, [e('a', 'Bandcamp 24bit', 'C90', '2016-08-14')], type).map((x) => x.name), ['Bandcamp 24bit']);
  assert.deepEqual(reissuesOf(null, [e('a', '第 2 版 - 24bit flac', 'C90', '2016-08-14')], type).map((x) => x.name), ['第 2 版']);
});
