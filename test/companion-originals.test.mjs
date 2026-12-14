import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js/lib/zip-core-custom.js';
import { collectOriginals, fetchOriginal, originalArchive } from '../entrypoints/sidepanel/lib/originals.js';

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

test('WorkRally batches deduplicate across zooms and preserve good files after a failed node', async t => {
  const previous = globalThis.createImageBitmap;
  t.after(() => { globalThis.createImageBitmap = previous; });
  globalThis.createImageBitmap = async () => ({ width: 1600, height: 900, close() {} });
  const previews = [resized, resized.replace('360x', '1080x'), resized.replace('photo', 'missing'),
    resized.replace('photo', 'other'), resized + '&extra=1'].map((url, index) => ({ url, node: index + 1, width: 360, height: 202 }));
  const matched = new Set();
  const originals = collectOriginals(work, previews, matched);
  assert.equal(matched.size, 4);
  assert.equal(originals.length, 3);
  const requests = t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('missing.png')) return new Response(null, { status: 404 });
    return new Response(new Uint8Array([url.endsWith('other.png') ? 4 : 1]), { headers: { 'Content-Type': 'image/png' } });
  });
  const progress = [];
  const result = await originalArchive({ url: work, media: { originals } }, index => progress.push(index));
  assert.deepEqual(progress, [1, 2, 3]);
  assert.equal(requests.mock.callCount(), 3);
  assert.deepEqual(result.failures, [3]);
  assert.equal(result.completed, 2);
  const reader = new ZipReader(new BlobReader(result.archive), { useWebWorkers: false });
  const entries = await reader.getEntries();
  assert.deepEqual(entries.map(entry => entry.filename), ['0001-node1-1600x900.png', '0003-node4-1600x900.png']);
  for (const [index, entry] of entries.entries()) {
    const data = await entry.getData(new Uint8ArrayWriter(), { checkSignature: true });
    assert.deepEqual([...data], [index ? 4 : 1]);
  }
  await reader.close();
});
