import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { processPhoto } from '../photo-processing.mjs';

test('real HEIC/HEIF converts without losing resolution or metadata privacy', async () => {
  const bytes = process.env.HEIC_TEST_FILE
    ? await readFile(process.env.HEIC_TEST_FILE)
    : await readFile(new URL('fixtures/valid.heic', import.meta.url));
  const result = await processPhoto(bytes);
  assert.ok(['image/heic','image/heif'].includes(result.mimeType));
  const metadata = await sharp(result.original).metadata();
  assert.equal(metadata.width, result.width);
  assert.equal(metadata.height, result.height);
  assert.equal(metadata.format, 'jpeg');
  assert.equal(metadata.exif, undefined);
});