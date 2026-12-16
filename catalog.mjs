import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

// Execute the shared definitions rather than maintaining a second price table.
const definitionPath = new URL('./product-catalog.js', import.meta.url);
async function definitions() {
  const source = await readFile(definitionPath, 'utf8');
  const context = {};
  runInNewContext(source, context, { timeout: 1000 });
  return { source, catalog: context.goodcompanyCatalog };
}

export function resolveVariant(catalog, size, frame = catalog.defaultFrame) {
  if (typeof size !== 'string' || !Object.hasOwn(catalog.frameOptions, frame)) return null;
  return catalog.variants.find(variant => (variant.size === size || variant.sizeKey === size)
    && variant.frame === frame) ?? null;
}

export function pixelDimensions(size) {
  const { width, height, targetPpi, bleed, safeMargin } = size;
  if (![width, height, targetPpi, bleed, safeMargin].every(Number.isFinite)
    || width <= 0 || height <= 0 || targetPpi <= 0 || bleed < 0 || safeMargin < 0
    || safeMargin * 2 >= Math.min(width, height)) throw new Error('Invalid print dimensions.');
  const pixels = inches => Math.round(inches * targetPpi);
  return { trimWidth: pixels(width), trimHeight: pixels(height),
    canvasWidth: pixels(width + bleed * 2), canvasHeight: pixels(height + bleed * 2),
    safeWidth: pixels(width - safeMargin * 2), safeHeight: pixels(height - safeMargin * 2) };
}

const variantFields = 'id,supplier_product_id,frame_tier,paper_type,mat_configuration,frame_material,frame_finish,size,frame,price_cents,currency,available,print_width_inches,print_height_inches,aspect_ratio,orientation,target_ppi,bleed_inches,safe_margin_inches';
const settingFields = 'gallery_three_price_cents,duo_two_price_cents,digital_addon_price_cents,standard_shipping_cents,free_shipping_threshold_cents';
const cents = (value, minimum = 1) => Number.isSafeInteger(value) && value >= minimum ? value : null;

async function project(client, fallback) {
  if (!client) return fallback;
  try {
    const [variantResult, settingResult, mappingResult, bundleResult, commerceResult] = await Promise.all([
      client.from('product_variants').select(variantFields),
      client.from('cart_settings').select(settingFields).maybeSingle(),
      client.from('artelo_variant_mappings').select('product_variant_id,supplier_product_id,verification_status,last_verified_at,verified_until,product_info,frame_outer_width_inches,frame_outer_height_inches'),
      client.from('commerce_bundle_prices').select('size,frame_tier,quantity,price_cents,enabled,approved_at'),
      client.from('commerce_settings').select('shipping_approved_at,shipping_approved_by').maybeSingle(),
    ]);
    if (variantResult.error || settingResult.error || !Array.isArray(variantResult.data)
      || !settingResult.data) return fallback;
    const variants = [];
    const seen = new Set();
    for (const row of variantResult.data) {
      const spec = Object.hasOwn(fallback.sizes, row.size) ? fallback.sizes[row.size] : null;
      if (!spec || !Object.hasOwn(fallback.frameOptions, row.frame) || row.currency !== 'usd'
        || cents(row.price_cents) === null || typeof row.available !== 'boolean'
        || Number(row.print_width_inches) !== spec.width || Number(row.print_height_inches) !== spec.height
        || row.aspect_ratio !== spec.aspectRatio || row.orientation !== spec.orientation
        || Number(row.target_ppi) !== spec.targetPpi || Number(row.bleed_inches) !== spec.bleed
        || Number(row.safe_margin_inches) !== spec.safeMargin) continue;
      const combination = `${row.size}/${row.frame}`;
      // A duplicate means the source cannot be resolved unambiguously; fail closed.
      if (seen.has(combination)) return fallback;
      seen.add(combination);
      const mapping = !mappingResult.error && mappingResult.data?.find(mapping => mapping.product_variant_id === row.id
        && mapping.supplier_product_id === row.supplier_product_id && mapping.verification_status === 'verified'
        && new Date(mapping.last_verified_at).getTime() <= Date.now() && new Date(mapping.verified_until).getTime() > Date.now());
      const info = mapping?.product_info || {};
      const verified = Boolean(mapping && row.available);
      const productSpecifications = mapping ? { paperType: typeof info.paperType === 'string' && info.paperType.trim() ? info.paperType : null,
        printWidthInches: Number(row.print_width_inches), printHeightInches: Number(row.print_height_inches),
        frameMaterial: row.frame_material, frameFinish: row.frame_finish, physicalMatIncluded: typeof info.includeMats === 'boolean' ? info.includeMats : null,
        matSpecifications: typeof info.matSpecifications === 'string' ? info.matSpecifications : null,
        frameWidthInches: typeof info.frameWidthInches === 'number' && Number.isFinite(info.frameWidthInches) && info.frameWidthInches > 0 ? info.frameWidthInches : null,
        frameDepthInches: typeof info.frameDepthInches === 'number' && Number.isFinite(info.frameDepthInches) && info.frameDepthInches > 0 ? info.frameDepthInches : null,
        frameOuterWidthInches: mapping.frame_outer_width_inches == null ? null : Number(mapping.frame_outer_width_inches),
        frameOuterHeightInches: mapping.frame_outer_height_inches == null ? null : Number(mapping.frame_outer_height_inches),
        printingMethod: typeof info.printingMethod === 'string' ? info.printingMethod : null,
        glazingMaterial: typeof info.glazingMaterial === 'string' ? info.glazingMaterial : null,
        hangingHardware: typeof info.hangingHardware === 'string' ? info.hangingHardware : null,
        framedReadyToHang: typeof info.framedReadyToHang === 'boolean' ? info.framedReadyToHang : null,
        wallFixingsIncluded: typeof info.wallFixingsIncluded === 'boolean' ? info.wallFixingsIncluded : null,
        productionEstimate: typeof info.productionEstimate === 'string' ? info.productionEstimate : null,
        shippingInformation: typeof info.shippingInformation === 'string' ? info.shippingInformation : null,
        returnInformation: typeof info.returnInformation === 'string' ? info.returnInformation : null } : null;
      variants.push({ id: row.id, size: row.size, sizeKey: spec.key, frame: row.frame, frameTier: row.frame_tier, priceCents: row.price_cents,
        currency: row.currency, available: row.available, priceVerified: true,
        retailAvailable: row.available, purchasingVerified: verified, supplierMappingVerified: verified, productSpecifications });
    }
    const row = settingResult.data;
    const settings = { galleryThreePriceCents: cents(row.gallery_three_price_cents),
      duoTwoPriceCents: cents(row.duo_two_price_cents), digitalAddonPriceCents: cents(row.digital_addon_price_cents),
      standardShippingCents: cents(row.standard_shipping_cents, 0),
      freeShippingThresholdCents: cents(row.free_shipping_threshold_cents, 0) };
    settings.bundlePrices = bundleResult.error ? [] : (bundleResult.data || []).filter(rule => rule.enabled
      && new Date(rule.approved_at).getTime() <= Date.now() && cents(rule.price_cents) !== null)
      .map(rule => ({ size: rule.size, frameTier: rule.frame_tier, quantity: rule.quantity, priceCents: rule.price_cents }));
    settings.shippingVerified = Boolean(!commerceResult.error && commerceResult.data?.shipping_approved_by
      && new Date(commerceResult.data?.shipping_approved_at).getTime() <= Date.now());
    if (settings.galleryThreePriceCents === null || settings.standardShippingCents === null
      || settings.freeShippingThresholdCents === null) return fallback;
    const catalog = { ...fallback, variants, settings, source: 'database',
      // Retail availability is not supplier verification. Only the checkout SQL
      // may approve a current, evidence-backed mapping; this public projection cannot.
      purchasingVerified: variants.some(variant => variant.purchasingVerified) };
    const displayed = resolveVariant(catalog, catalog.defaultSize);
    const fromPriceCents = displayed?.available ? displayed.priceCents : null;
    catalog.marketing = { fromPriceCents,
      galleryDiscountCents: fromPriceCents === null ? 0 : Math.max(0, fromPriceCents * 3 - settings.galleryThreePriceCents) };
    return catalog;
  } catch {
    // Never return database error messages or accidentally inspect environment files.
    return fallback;
  }
}

export async function publicCatalog(client) {
  return project(client, (await definitions()).catalog);
}

export async function catalogScript(client) {
  const { source, catalog: fallback } = await definitions();
  const catalog = await project(client, fallback);
  const json = JSON.stringify(catalog).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `${source}\n;((root, config) => {
    const freeze = value => {
      if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
      return value;
    };
    root.goodcompanyCatalog = freeze(config);
    const displayed = {};
    for (const [label, spec] of Object.entries(config.sizes)) {
      const variant = config.variants.find(item => item.size === label && item.frame === config.defaultFrame);
      // Preserve all legacy rendering keys, including unavailable selections. A missing
      // DB variant stays absent from config.variants and cannot gain purchasing approval.
      displayed[label] = { width: spec.width, height: spec.height,
        price: variant ? variant.priceCents / 100 : root.goodcompanyPrintSizes[label].price };
    }
    root.goodcompanyPrintSizes = freeze(displayed);
  })(globalThis, ${json});\n`;
}