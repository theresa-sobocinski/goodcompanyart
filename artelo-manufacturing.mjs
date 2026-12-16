import { sizes } from './print-spec.mjs';

// Standard is encoded by the non-Premium finish enums, not a frameType field.
// These are selected manufacturing options, NOT evidence of supplier approval.
export const ARTELO_FRAME_COLORS = Object.freeze({
  oak: 'NaturalOak', black: 'BlackOak', white: 'WhiteOak', dark: 'WalnutOak',
  'metal-white': 'WhiteMetal', 'metal-black': 'BlackMetal',
  'metal-silver': 'SilverMetal', 'metal-gold': 'GoldMetal',
});
export const ARTELO_MVP_OPTIONS = Object.freeze({
  catalogProductId: 'IndividualArtPrint', orientation: 'Vertical',
  paperType: 'ArchivalMatteFineArt', includeMats: false,
  includeFramingService: true, includeHangingPins: true, packagingType: 'Standard',
});

export function arteloProductInfo(size, frame, designs) {
  if (!Object.hasOwn(sizes, size) || !Object.hasOwn(ARTELO_FRAME_COLORS, frame)) {
    throw new Error('unsupported_artelo_configuration');
  }
  const { width, height } = sizes[size];
  return { ...ARTELO_MVP_OPTIONS, size: `x${width}x${height}`, frameColor: ARTELO_FRAME_COLORS[frame],
    ...(designs === undefined ? {} : { designs }) };
}

export function arteloMappingMatches(mapping, size, frame) {
  const expected = arteloProductInfo(size, frame);
  return Boolean(mapping?.product_info && Object.entries(expected).every(([key, value]) =>
    mapping.product_info[key] === value) && mapping.mat_opening_width_inches == null &&
    mapping.mat_opening_height_inches == null);
}