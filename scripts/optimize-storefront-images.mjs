import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

// Display-only derivatives. Source artwork and production print files are never modified.
const sources = ['desktop-dog-no-mat-v1.webp',
  'ink-example-portrait-v3.png', 'study-pug-example-v2.png', 'rouge-example-v1.png',
  'boop-example-v1.png', 'belly-example-v1.png', 'character-portrait-example-v1.png',
  'martini-example-v1.png', 'bath-example-v1.png', 'martini-dachshund-example-v2.png',
  'dashschund-portrait.png', 'dachschund-after.png', 'belly-up-black-and-tan-dachshund.png',
  'dashschund-after-charc.png', 'dachshund-bubble-bath-portrait-v1.png'];
const root = path.join(process.cwd(), 'public/artwork');
await mkdir(path.join(root, 'display'), { recursive: true });
let sourceBytes = 0, displayBytes = 0;
for (const source of sources) {
  const input = await readFile(path.join(root, source));
  sourceBytes += input.length;
  for (const width of source.startsWith('desktop-dog') ? [480, 960, 1600, 2400] : [480, 960]) {
    const output = path.join(root, 'display', `${source.replace(/\.(png|webp)$/, '')}-${width}-v1.webp`);
    await sharp(input).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 82, effort: 6 }).toFile(output);
    if (width === 960) displayBytes += (await stat(output)).size;
  }
}
console.log(JSON.stringify({ images: sources.length, sourceBytes, display960Bytes: displayBytes }));