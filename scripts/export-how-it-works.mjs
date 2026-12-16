import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));

// Display-only illustrations: keep the complete artwork visible inside the
// existing landscape image slots. No room scene, extra pets, or added labels.
export async function exportHowItWorks() {
  const source = path.join(root, 'public/artwork/dashschund-portrait.png');
  const artwork = await sharp(source).resize(420, 560, { fit: 'contain' }).png().toBuffer();
  const background = '#f3f0eb';
  const canvas = () => sharp({ create: { width: 960, height: 720, channels: 3, background } });
  const plain = path.join(root, 'public/artwork/how-choose-artwork-v1.webp');
  const framed = path.join(root, 'public/artwork/how-framed-artwork-v1.webp');

  await canvas().composite([{ input: artwork, left: 270, top: 80 }])
    .webp({ quality: 90 }).toFile(plain);
  const frame = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="720">
    <defs>
      <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
        <feDropShadow dx="2" dy="7" stdDeviation="7" flood-color="#342719" flood-opacity=".18"/>
      </filter>
      <linearGradient id="oak" x2="1" y2="1">
        <stop stop-color="#b1875f"/><stop offset=".45" stop-color="#d1ad82"/><stop offset="1" stop-color="#aa805a"/>
      </linearGradient>
    </defs>
    <rect x="252" y="62" width="456" height="596" fill="url(#oak)" filter="url(#shadow)"/>
    <rect x="266" y="76" width="428" height="568" fill="#71583f"/>
  </svg>`);
  await canvas().composite([{ input: frame, left: 0, top: 0 }, { input: artwork, left: 270, top: 80 }])
    .webp({ quality: 90 }).toFile(framed);
  return [plain, framed];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log((await exportHowItWorks()).map(file => path.relative(root, file)).join('\n'));
}