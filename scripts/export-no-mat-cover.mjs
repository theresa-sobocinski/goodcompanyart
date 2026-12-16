import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
// Pixel coordinates in the original 3000 × 1000 marketing photograph.
// Only the openings are replaced: wood, mitres, shadows, wall, dog and sofa
// remain original pixels. These are display assets, never print inputs.
export const coverOpenings = [
  { opening: { left: 994, top: 79, width: 470, height: 582 }, artwork: { left: 1014, top: 101, width: 427, height: 536 } },
  { opening: { left: 1541, top: 79, width: 470, height: 582 }, artwork: { left: 1561, top: 101, width: 427, height: 536 } },
];

export async function exportNoMatCover(output = path.join(root, 'public/artwork/desktop-dog-no-mat-v1.webp')) {
  const source = path.join(root, 'desktop-dog.webp');
  const layers = await Promise.all(coverOpenings.map(async ({ opening, artwork }) => {
    const scale = Math.min(opening.width / artwork.width, opening.height / artwork.height);
    const width = Math.round(artwork.width * scale);
    const height = Math.round(artwork.height * scale);
    // Fit the complete photographed artwork without stretching or cropping.
    // Extend its edge pixels over the few remaining pixels, not cream matboard.
    const left = Math.floor((opening.width - width) / 2);
    const top = Math.floor((opening.height - height) / 2);
    const input = await sharp(source).extract(artwork).resize(width, height, { fit: 'fill' })
      .extend({ left, right: opening.width - width - left, top, bottom: opening.height - height - top, extendWith: 'copy' })
      .png().toBuffer();
    return { input, left: opening.left, top: opening.top };
  }));
  // Lossless output guarantees unchanged scene/frame pixels outside openings.
  await sharp(source).composite(layers).webp({ lossless: true }).toFile(output);
  return output;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(await exportNoMatCover());
}