import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { fileTypeFromBuffer } from 'file-type';
import heicConvert from 'heic-convert';
import heicDecode from 'heic-decode';

export const MAX_PHOTO_BYTES = 20 * 1024 * 1024;
export const MAX_PHOTO_PIXELS = 64_000_000;
export const PRINT_DIMENSIONS = {
  '9 × 12': [2700, 3600],
  '12 × 16': [3600, 4800],
  '18 × 24': [5400, 7200],
};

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
    const processed = await sharp(original.data).resize(1536, 1536, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer({ resolveWithObject: true });
    const thumbnail = await sharp(original.data).resize(240, 240, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 75 }).toBuffer();
    if (Math.min(original.info.width, original.info.height) < 128) {
      throw new PhotoError('This photo is too small. Try a higher-resolution photo.');
    }
    return {
      original: original.data, processed: processed.data, thumbnail,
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

export async function prepareArtwork(bytes) {
  const metadata = await sharp(bytes).metadata();
  const width = Math.ceil(Math.max(metadata.width, metadata.height * 3 / 4) / 3) * 3;
  const height = width * 4 / 3;
  const master = await sharp(bytes).autoOrient().resize(width, height, {
    fit: 'contain', background: '#ffffff',
  }).png().toBuffer();
  const preview = await sharp(master).resize(600, 800).webp({ quality: 85 }).toBuffer();
  return { master, preview, width, height };
}