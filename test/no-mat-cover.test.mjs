import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { coverOpenings } from '../scripts/export-no-mat-cover.mjs';

test('no-mat cover preserves every original pixel outside the two artwork openings', async () => {
  const original = await sharp(new URL('../desktop-dog.webp', import.meta.url).pathname).raw().toBuffer({ resolveWithObject: true });
  const updated = await sharp(new URL('../public/artwork/desktop-dog-no-mat-v1.webp', import.meta.url).pathname).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual(updated.info, original.info);
  const { width, height, channels } = original.info;
  let changed = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inside = coverOpenings.some(({ opening: r }) => x >= r.left && x < r.left + r.width && y >= r.top && y < r.top + r.height);
      const offset = (y * width + x) * channels;
      if (inside) {
        if (!original.data.subarray(offset, offset + channels).equals(updated.data.subarray(offset, offset + channels))) changed++;
      } else {
        assert.ok(original.data.subarray(offset, offset + channels).equals(updated.data.subarray(offset, offset + channels)), `Scene pixel changed at ${x},${y}`);
      }
    }
  }
  assert.ok(changed > 100000, 'Both matted openings must be updated');
});

test('photographed artwork is fitted proportionally, without cropping or replacement backgrounds', async () => {
  for (const { opening, artwork } of coverOpenings) {
    const scale = Math.min(opening.width / artwork.width, opening.height / artwork.height);
    const width = Math.round(artwork.width * scale);
    const height = Math.round(artwork.height * scale);
    assert.ok(Math.abs(width / height - artwork.width / artwork.height) < 0.002);
    const left = opening.left + Math.floor((opening.width - width) / 2);
    const top = opening.top + Math.floor((opening.height - height) / 2);
    const expected = await sharp(new URL('../desktop-dog.webp', import.meta.url).pathname).extract(artwork).resize(width, height, { fit: 'fill' }).raw().toBuffer();
    const actual = await sharp(new URL('../public/artwork/desktop-dog-no-mat-v1.webp', import.meta.url).pathname).extract({ left, top, width, height }).raw().toBuffer();
    assert.ok(actual.equals(expected), 'The entire original artwork, including its paper background, must be retained');
  }
});