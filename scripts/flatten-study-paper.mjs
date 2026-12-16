// Display-only paper correction. Do not modify the private approved version.
import sharp from 'sharp';
import { readFile, writeFile } from 'node:fs/promises';

const source = await readFile(new URL('../public/artwork/study-pug-example.webp', import.meta.url));
const { data, info } = await sharp(source).removeAlpha().raw().toBuffer({ resolveWithObject: true });
for (let offset = 0; offset < data.length; offset += info.channels) {
  const lightness = Math.min(data[offset], data[offset + 1], data[offset + 2]);
  const ink = Math.max(0, Math.min(1, (224 - lightness) / 32));
  for (let channel = 0; channel < 3; channel++) {
    data[offset + channel] = Math.round(247 + (data[offset + channel] - 247) * ink);
  }
}
await writeFile(new URL('../public/artwork/study-pug-example-v2.png', import.meta.url),
  await sharp(data, { raw: info }).png().toBuffer());
console.log(`Study example paper set to uniform #F7F7F7; dimensions unchanged (${info.width} × ${info.height}).`);
