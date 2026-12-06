import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { processPhoto, prepareArtwork, MAX_PHOTO_BYTES, PRINT_DIMENSIONS } from '../photo-processing.mjs';

for (const [width, height] of [[800, 1200], [1200, 800], [800, 800]]) {
  test(`accepts ${width}x${height}, preserves resolution and strips metadata`, async () => {
    const bytes = await sharp({ create: { width, height, channels: 3, background: '#b0d4ab' } }).jpeg().withMetadata().toBuffer();
    const result = await processPhoto(bytes);
    assert.deepEqual(result.originalUpload, bytes);
    assert.equal(result.width, width);
    assert.equal(result.height, height);
    assert.equal((await sharp(result.original).metadata()).exif, undefined);
    assert.equal((await processPhoto(bytes)).hash, result.hash);
    assert.ok(result.thumbnail.length < result.original.length);
  });
}

test('corrects EXIF orientation', async () => {
  const bytes = await sharp({ create: { width: 800, height: 1200, channels: 3, background: 'red' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const result = await processPhoto(bytes);
  assert.equal(result.width, 1200);
  assert.equal(result.height, 800);
});

test('rejects spoofed, corrupt and oversized files before generation', async () => {
  await assert.rejects(processPhoto(Buffer.from('not a jpeg')), { code: 'unsupported_format' });
  await assert.rejects(processPhoto(Buffer.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70])), { code: 'unsupported_format' });
  await assert.rejects(processPhoto(Buffer.alloc(MAX_PHOTO_BYTES + 1)), { statusCode: 413 });
});

test('contains the entire generated image in a 3:4 master, separate from preview', async () => {
  const bytes = await sharp({ create: { width: 1024, height: 1536, channels: 3, background: 'red' } }).png().toBuffer();
  const result = await prepareArtwork(bytes);
  assert.equal(result.width / result.height, 3 / 4);
  assert.deepEqual([(await sharp(result.preview).metadata()).width, (await sharp(result.preview).metadata()).height], [750, 1000]);
  for (const dimensions of Object.values(PRINT_DIMENSIONS)) assert.equal(dimensions[0] / dimensions[1], 3 / 4);
});
test('normalization preserves the oriented source within the master and never enlarges a small preview', async () => {
  const input = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#f6ad5e' } })
    .jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const { master, preview, cropConfiguration: crop } = await prepareArtwork(input);
  assert.deepEqual([crop.x, crop.y, crop.width, crop.height], [0, 0, 40, 60]);
  assert.deepEqual([crop.left, crop.right, crop.top, crop.bottom], [2, 3, 0, 0]);
  const oriented = await sharp(input).autoOrient().raw().toBuffer();
  const center = await sharp(master).extract({ left: crop.left, top: crop.top, width: crop.width, height: crop.height }).raw().toBuffer();
  assert.deepEqual(center, oriented);
  const metadata = await sharp(preview).metadata();
  assert.deepEqual([metadata.width, metadata.height], [45, 60]);
});
