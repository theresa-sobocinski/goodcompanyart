// Display-only crop. The exact fixed generation reference remains unchanged.
import sharp from 'sharp';
import { readFile, writeFile } from 'node:fs/promises';

export async function inkDisplaySample(bytes) {
  const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 64_000_000 });
  const { width, height } = await image.metadata();
  const unit = Math.floor(Math.min(width / 3, height / 4));
  if (!unit) throw new Error('Invalid Ink reference dimensions.');
  // The head sits right of center. Remove empty side paper, not the ear or muzzle.
  const portraitWidth = 3 * unit, portraitHeight = 4 * unit;
  const scaledWidth = Math.round(portraitWidth * 0.85), scaledHeight = Math.round(portraitHeight * 0.85);
  const { data, info } = await image.clone().extract({ left: Math.round((width - portraitWidth) * 0.74),
    top: Math.floor((height - portraitHeight) / 2), width: portraitWidth, height: portraitHeight })
    .resize(scaledWidth, scaledHeight).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  // Remove the source paper's light texture before compositing. A soft matte
  // retains black ink and cool-gray washes without a rectangular paper edge.
  // The portrait itself remains uniformly scaled to 85%.
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    const offset = (y * info.width + x) * 4;
    const lightness = Math.min(data[offset], data[offset + 1], data[offset + 2]);
    const edge = Math.min(x, y, info.width - x - 1, info.height - y - 1);
    const ink = Math.max(0, Math.min(1, (224 - lightness) / 32));
    data[offset + 3] = Math.round(255 * ink * Math.min(1, edge / 16));
  }
  const foreground = await sharp(data, { raw: info }).png().toBuffer();
  return sharp({ create: { width: portraitWidth, height: portraitHeight, channels: 3, background: '#F7F7F7' } })
    .composite([{ input: foreground, left: Math.floor((portraitWidth - scaledWidth) / 2),
    top: Math.floor((portraitHeight - scaledHeight) / 2) }]).png().toBuffer();
}

if (process.argv[1] && import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) {
  const bytes = await inkDisplaySample(await readFile(new URL('../the-ink-refernece.png', import.meta.url)));
  await writeFile(new URL('../public/artwork/ink-example-portrait-v3.png', import.meta.url), bytes);
  console.log('Published display-only Ink portrait crop; fixed generation reference unchanged.');
}
