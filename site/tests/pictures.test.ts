// Pictures audio files carry (lib/tagging/read.ts): only real pictures count. npm test.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { concat, isImage, u32be, utf8 } from '../src/lib/tagging/bytes.ts';

// The reader's modules import each other without the .ts the bundler adds; of i18n (TypeScript that Node
// cannot strip) the tag names only use N_, which marks a text and returns it.
registerHooks({
  resolve: (specifier, context, next) => {
    if (specifier === '../i18n') return { url: 'data:text/javascript,export const N_ = (text) => text;', shortCircuit: true };
    return next(/^\.\.?\/[^.]*$/.test(specifier) ? `${specifier}.ts` : specifier, context);
  },
});
const { readEmbedded } = await import('../src/lib/tagging/read.ts');

const atom = (type: string, ...body: Uint8Array[]) => {
  const inner = concat(body);
  return concat([u32be(8 + inner.length), Uint8Array.from(type, (c) => c.charCodeAt(0)), inner]); // ©nam: one Latin-1 byte
};

/** An m4a holding only tags: a title and a «covr» item with these bytes. */
function m4a(cover: Uint8Array, kind = 13): Uint8Array {
  const data = (k: number, b: Uint8Array) => atom('data', u32be(k), u32be(0), b);
  const ilst = atom('ilst', atom('©nam', data(1, utf8('Song'))), atom('covr', data(kind, cover)));
  const meta = atom('meta', new Uint8Array(4), atom('hdlr', new Uint8Array(25)), ilst);
  return concat([atom('ftyp', utf8('M4A '), u32be(0)), atom('moov', atom('udta', meta))]);
}

const read = (file: Uint8Array) => async (offset: number, length: number) => file.slice(offset, offset + length);

const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

test('a cover that is a picture is kept', async () => {
  const file = m4a(PNG, 14);
  const e = await readEmbedded(read(file), file.length, 'm4a');
  assert.equal(e.pictures.length, 1);
  assert.equal(e.pictures[0].mime, 'image/png');
  assert.deepEqual(e.native.find(([k]) => k === 'covr'), ['covr', '<picture>']);
});

test('what a server answered in place of the artwork is not a cover', async () => {
  const file = m4a(utf8('not found: 403 Forbidden\n'));
  const e = await readEmbedded(read(file), file.length, 'm4a');
  assert.equal(e.pictures.length, 0);
  assert.deepEqual(e.native.find(([k]) => k === 'covr'), ['covr', '<not a picture>']);
  assert.deepEqual(e.tags.title, ['Song']);
});

test('formats browsers show', () => {
  assert.ok(isImage(PNG));
  assert.ok(isImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])));
  assert.ok(isImage(utf8('GIF89a\x01\x00\x01\x00')));
  assert.ok(isImage(concat([utf8('RIFF'), u32be(20), utf8('WEBPVP8 ')])));
  assert.ok(!isImage(utf8('<html>Forbidden</html>')));
  assert.ok(!isImage(new Uint8Array(0)));
});
