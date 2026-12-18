import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { fileTypeFromBuffer } from 'file-type';
import heicConvert from 'heic-convert';
import heicDecode from 'heic-decode';
import { sizes, printGeometry } from './print-spec.mjs';

const configuredPhotoBytes = Number(process.env.PHOTO_MAX_BYTES || 20 * 1024 * 1024);
export const MAX_PHOTO_BYTES = Number.isSafeInteger(configuredPhotoBytes) && configuredPhotoBytes > 0
  && configuredPhotoBytes <= 20 * 1024 * 1024 ? configuredPhotoBytes : 20 * 1024 * 1024;
export const MAX_PHOTO_PIXELS = 64_000_000;
export const PRINT_DIMENSIONS = Object.fromEntries(Object.keys(sizes).map(size => {
  const { trimWidth, trimHeight } = printGeometry(size);
  return [size, [trimWidth, trimHeight]];
}));

export class PhotoError extends Error {
  constructor(message, statusCode = 400, code = 'photo_quality_issue') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export async function processPhoto(bytes) {
  if (!bytes.length || bytes.length > MAX_PHOTO_BYTES) {
    throw new PhotoError('Choose a photo under 20 MB.', 413, 'upload_failed');
  }
  const type = await fileTypeFromBuffer(bytes);
  const accepted = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
  if (!type || !accepted.includes(type.mime)) {
    throw new PhotoError('Choose a JPG, PNG, WebP, HEIC or HEIF photo.', 415, 'unsupported_format');
  }
  try {
    let decoded = bytes;
    if (['image/heic', 'image/heif'].includes(type.mime)) {
      const images = await heicDecode.all({ buffer: bytes });
      try {
        if (!images[0] || images[0].width * images[0].height > MAX_PHOTO_PIXELS) throw new PhotoError('This photo exceeds the supported 64 megapixel limit.');
      } finally { images.dispose(); }
      decoded = Buffer.from(await heicConvert({ buffer: bytes, format: 'JPEG', quality: 1 }));
    }
    const image = sharp(decoded, { failOn: 'warning', limitInputPixels: MAX_PHOTO_PIXELS }).autoOrient();
    const original = await image.clone().jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toBuffer({ resolveWithObject: true });
    const [processed, thumbnail] = await Promise.all([
      sharp(original.data).resize(1536, 1536, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer({ resolveWithObject: true }),
      sharp(original.data).resize(240, 240, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 75 }).toBuffer(),
    ]);
    if (Math.min(original.info.width, original.info.height) < 128) {
      throw new PhotoError('This photo is too small. Try a higher-resolution photo.');
    }
    return {
      original: original.data, originalUpload: bytes, processed: processed.data, thumbnail,
      width: original.info.width, height: original.info.height,
      processedWidth: processed.info.width, processedHeight: processed.info.height,
      mimeType: type.mime, fileSize: bytes.length,
      hash: createHash('sha256').update(bytes).digest('hex'),
      warnings: Math.min(original.info.width, original.info.height) < 600 ? ['A higher-resolution photo may capture more detail.'] : [],
    };
  } catch (error) {
    if (error instanceof PhotoError) throw error;
    throw new PhotoError('This photo could not be opened. Try another photo.', 415, 'unsupported_format');
  }
}

export async function prepareArtwork(bytes, { background } = {}) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 50 * 1024 * 1024 ||
    (background != null && !/^#[a-fA-F0-9]{6}$/.test(background))) throw new Error('Invalid generated artwork.');
  const metadata = await sharp(bytes, { failOn: 'warning', limitInputPixels: MAX_PHOTO_PIXELS }).metadata();
  if (!['png', 'jpeg', 'webp'].includes(metadata.format) || (metadata.pages ?? 1) !== 1) {
    throw new Error('Unsupported generated artwork.');
  }
  const { width: sourceWidth, height: sourceHeight } = metadata.autoOrient;
  const scale = Math.ceil(Math.max(sourceWidth / 3, sourceHeight / 4));
  const width = 3 * scale;
  const height = 4 * scale;
  const left = Math.floor((width - sourceWidth) / 2);
  const top = Math.floor((height - sourceHeight) / 2);
  const edges = { left, top, right: width - sourceWidth - left, bottom: height - sourceHeight - top };
  const image = sharp(bytes, { failOn: 'warning', limitInputPixels: MAX_PHOTO_PIXELS }).autoOrient().withIccProfile('srgb');
  if (background) image.flatten({ background });
  if (Object.values(edges).some(Boolean)) image.extend(background ? { ...edges, background } : { ...edges, extendWith: 'copy' });
  const master = await image.png().toBuffer();
  const browser = (w, h, quality) => sharp(master).resize(w, h, { fit: 'inside', withoutEnlargement: true })
    .withIccProfile('srgb').webp({ quality }).toBuffer();
  const [preview, thumbnail, actual] = await Promise.all([browser(750, 1000, 85), browser(240, 320, 76), sharp(master).metadata()]);
  return { master, preview, thumbnail, width: actual.width, height: actual.height,
    mime: `image/${metadata.format}`, hash: createHash('sha256').update(master).digest('hex'),
    normalizationMethod: Object.values(edges).some(Boolean) ? (background ? 'canvas-background-extension' : 'canvas-edge-extension') : 'identity',
    cropConfiguration: { x: 0, y: 0, width: sourceWidth, height: sourceHeight, ...edges } };
}
