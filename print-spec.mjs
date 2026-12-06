import './product-catalog.js';

export const sizes = globalThis.goodcompanyPrintSizes;
export const PRINT_SPEC = Object.freeze({
  version: 'artelo-rgb-2026-02-v1',
  processingVersion: 'goodcompany-pdf-v1',
  aspectRatio: '3:4',
  orientation: 'portrait',
  targetPpi: 300,
  supplierMinPpi: 150,
  bleed: 0.125,
  safeMargin: 0.25,
  maxBytes: 750_000_000,
  mimeType: 'application/pdf',
  formats: Object.freeze(['image/jpeg', 'image/png', 'image/tiff', 'application/pdf']),
  profile: 'Adobe RGB (1998)',
});

export function printGeometry(size) {
  const trim = sizes[size];
  if (!Object.hasOwn(sizes, size)) throw new Error('Unsupported print size.');
  const { width, height } = trim;
  const { targetPpi, bleed, safeMargin } = PRINT_SPEC;
  const pixels = inches => Math.round(inches * targetPpi);
  const trimWidth = pixels(width);
  const trimHeight = pixels(height);
  const canvasWidth = pixels(width + 2 * bleed);
  const canvasHeight = pixels(height + 2 * bleed);
  const left = Math.floor((canvasWidth - trimWidth) / 2);
  const top = Math.floor((canvasHeight - trimHeight) / 2);
  return { width, height, trimWidth, trimHeight, canvasWidth, canvasHeight,
    left, top, right: canvasWidth - trimWidth - left, bottom: canvasHeight - trimHeight - top,
    bleed, safeMargin, targetPpi };
}

export function visibleArea(geometry, physical = {}) {
  const matWidth = physical.mat_opening_width_inches;
  const matHeight = physical.mat_opening_height_inches;
  const lip = Number(physical.frame_lip_inches || 0);
  const width = Math.min(geometry.width - 2 * lip, Number(matWidth ?? geometry.width));
  const height = Math.min(geometry.height - 2 * lip, Number(matHeight ?? geometry.height));
  return { width, height, safeWidth: Math.min(width, geometry.width - 2 * geometry.safeMargin),
    safeHeight: Math.min(height, geometry.height - 2 * geometry.safeMargin) };
}
