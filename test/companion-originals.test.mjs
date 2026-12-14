import assert from 'node:assert/strict';
import test from 'node:test';
import { collectOriginals, fetchOriginal } from '../entrypoints/sidepanel/lib/originals.js';

const tap = 'https://app.tapnow.media/canvas/example';
const work = 'https://workrally.qq.com/toolbox/canvas/example';
const small = 'https://files.tapnow.media/api/conversation/storage/uploads/photo?variant_name=small';
const resized = 'https://zenvideo-pro.gtimg.com/animation_aigc/u/short_series/assets/upload/example/20261214/photo.png?imageMogr2/thumbnail/360x/format/avif/ignore-error/1';

test('original links are scoped to their canvas, deduplicated and selected first', () => {
  const other = { url: small.replace('photo', 'other'), selected: false };
  const selected = { url: small, selected: true };
  const previews = [other, { url: small, selected: false }, selected, { url: resized },
    { url: small + '&extra=1' }, { url: small.replace('small', 'thumbnail') }];
  assert.deepEqual(collectOriginals(tap, previews), [selected, other]);
  assert.deepEqual(collectOriginals(work, previews), [{ url: resized }]);
  assert.deepEqual(collectOriginals('https://example.org/', previews), []);
});

test('the original download rejects thumbnail dimensions and preserves larger files byte for byte', async t => {
  const payload = new Uint8Array([1, 2, 3]);
  const bitmap = { width: 360, height: 202, close() {} };
  const previous = globalThis.createImageBitmap;
  t.after(() => { globalThis.createImageBitmap = previous; });
  globalThis.createImageBitmap = async () => bitmap;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, resized.split('?')[0]);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    return new Response(payload, { headers: { 'Content-Type': 'image/png' } });
  });
  const image = { url: resized, width: 360, height: 202 };
  await assert.rejects(fetchOriginal(work, image), /分辨率/);
  bitmap.width = 2736;
  bitmap.height = 1536;
  const result = await fetchOriginal(work, image);
  assert.equal(result.extension, 'png');
  assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()), payload);
});
