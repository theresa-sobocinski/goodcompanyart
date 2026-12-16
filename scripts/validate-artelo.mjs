import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { parse } from 'dotenv';
import { createArteloValidationClient, ArteloError } from '../artelo.mjs';
import { appEnvironment, assertSupabaseEnvironment, integrationAllowed } from '../environment.mjs';
import { publicCatalog } from '../catalog.mjs';
import { printGeometry, PRINT_SPEC } from '../print-spec.mjs';
import { ARTELO_FRAME_COLORS, ARTELO_MVP_OPTIONS, arteloProductInfo } from '../artelo-manufacturing.mjs';
import { arteloQuoteCosts } from '../artelo-costs.mjs';

const root = new URL('../', import.meta.url);
const developmentFile = new URL('.env.artelo-vercel-development.local', root);
const reportFile = new URL('.local/artelo-mvp-validation.json', root);
const previousReportFile = new URL('.local/artelo-readonly-validation.json', root);

// Diagnostic candidates only: never write these into approved supplier mappings.
export const candidateFrames = ARTELO_FRAME_COLORS;

export async function validationEnvironment(existing = process.env, read = readFile) {
  const load = async (url, required = false) => {
    try { return parse(await read(url)); }
    catch (error) { if (error.code === 'ENOENT' && !required) return {}; throw new Error('validation_environment_unavailable'); }
  };
  // Existing local/process secrets win; the pulled file only fills missing names.
  return { ...await load(developmentFile, true), ...await load(new URL('.env', root)),
    ...await load(new URL('.env.local', root)), ...existing };
}

function numericCosts(value, names) {
  if (!value || names.some(name => typeof value[name] !== 'number' || !Number.isFinite(value[name]) || value[name] < 0)) {
    throw new Error('artelo_invalid_cost_response');
  }
  return Object.fromEntries(names.map(name => [name, value[name]]));
}

async function attempt(work) {
  try { return { status: 'accepted', costs: await work() }; }
  catch (error) {
    // Authentication/rate/network failures are not evidence of an unsupported SKU.
    if (!(error instanceof ArteloError) || ![400, 404].includes(error.status)) throw error;
    return { status: 'rejected', httpStatus: error.status };
  }
}

const productCostFields = ['productionCost', 'shippingCost', 'packagingCost'];
const difference = (before, after) => Number((before - after).toFixed(6));

// Avoid quote bursts and honor bounded supplier Retry-After responses. This
// wrapper only repeats the four non-mutating methods; it never retries writes.
export function pacedValidationClient(client, wait = pause) {
  return Object.freeze(Object.fromEntries(['authenticate', 'catalog', 'productCosts', 'priceCheck'].map(name =>
    [name, async (...args) => {
      await wait(1000);
      for (let retry = 0; ; retry++) {
        try { return await client[name](...args); }
        catch (error) {
          if (!(error instanceof ArteloError) || error.status !== 429 || retry >= 3 || error.retryAfter > 60) throw error;
          await wait(Math.max(1, error.retryAfter || 1) * 1000);
        }
      }
    }])));
}

export async function validateArtelo(client, catalog, assumptions = { status: 'not-read' }, previous = null) {
  const auth = await client.authenticate();
  if (auth?.success !== true) throw new Error('artelo_authentication_failed');
  const products = await client.catalog();
  if (!Array.isArray(products) || !products.some(item => item.id === 'IndividualArtPrint')) {
    throw new Error('artelo_catalog_invalid');
  }
  const report = { checkedAt: new Date().toISOString(), authentication: 'success', currency: 'USD',
    catalog: products.map(({ id, name }) => ({ id, name })), assumptions,
    scope: { quantity: 1, destination: 'US / Miami FL 33101 (synthetic quote address)',
      ...ARTELO_MVP_OPTIONS,
      paperType: 'ArchivalMatteFineArt', ordersCreated: 0, supplierMappingsModified: 0 },
    componentComparisons: [], variants: [], printGeometry: [] };
  const productCosts = options => client.productCosts(options).then(value => numericCosts(value, productCostFields));
  for (const [label, size] of Object.entries(catalog.sizes)) {
    const base = { catalogProductId: 'IndividualArtPrint', size: `x${size.width}x${size.height}`,
      paperType: ARTELO_MVP_OPTIONS.paperType, includeFramingService: true, includeHangingPins: true,
      includeMats: false, packagingType: 'Standard', quantity: 1, shippingDestination: 'US' };
    report.printGeometry.push({ size: label, ...printGeometry(label) });
    const printOnly = await attempt(() => productCosts({ ...base, frameStyle: 'Unframed',
      includeFramingService: false, includeMats: false, includeHangingPins: false }));
    for (const [material, frameStyle] of [['oak', 'Oak'], ['metal', 'Metal']]) {
      const framed = await attempt(() => productCosts({ ...base, frameStyle }));
      const unassembled = await attempt(() => productCosts({ ...base, frameStyle, includeFramingService: false }));
      const withoutPins = await attempt(() => productCosts({ ...base, frameStyle, includeHangingPins: false }));
      const withMatSamePins = await attempt(() => productCosts({ ...base, frameStyle, includeMats: true }));
      const frameOnly = await attempt(() => productCosts({ ...base, catalogProductId: 'PictureFrame',
        frameStyle, paperType: null, includeFramingService: false }));
      report.componentComparisons.push({ size: label, material, printOnly, frameOnly, unassembled, framed,
        withoutPins, withMatSamePins,
        hangingPinsDelta: [withoutPins, framed].every(item => item.status === 'accepted')
          ? difference(framed.costs.productionCost, withoutPins.costs.productionCost) : null,
        matRemovalSavings: [withMatSamePins, framed].every(item => item.status === 'accepted')
          ? difference(withMatSamePins.costs.productionCost, framed.costs.productionCost) : null,
        framingServiceDelta: [unassembled, framed].every(item => item.status === 'accepted')
          ? Number((framed.costs.productionCost - unassembled.costs.productionCost).toFixed(6)) : null,
        // Difference between separate configurations, not a supplier-invoiced fee.
        assemblyResidual: [printOnly, frameOnly, framed].every(item => item.status === 'accepted')
          ? Number((framed.costs.productionCost - printOnly.costs.productionCost - frameOnly.costs.productionCost).toFixed(6)) : null });
    }
  }
  for (const variant of catalog.variants) {
    const frameColor = candidateFrames[variant.frame];
    if (!frameColor) {
      report.variants.push({ size: variant.size, frame: variant.frame, status: 'unmapped' });
      continue;
    }
    const getQuote = async productInfo => {
      const value = await client.priceCheck({ orderId: 'goodcompany-readonly-validation', currency: 'USD',
        customerAddress: { name: 'API Validation Only', street1: '100 Main St', city: 'Miami',
          state: 'FL', zipcode: '33101', country: 'US' },
        items: [{ orderItemId: 'validation-1', quantity: 1, unitPrice: variant.priceCents / 100,
          productInfo: { ...productInfo,
            // Artelo requires one design even for price-check. This non-resolving
            // placeholder contains no customer artwork and is never uploaded.
            designs: [{ sourceImage: { url: 'https://example.invalid/no-artwork.png' } }] } }] });
      return arteloQuoteCosts(value?.orderCosts);
    };
    const productInfo = arteloProductInfo(variant.size, variant.frame);
    const quote = await attempt(() => getQuote(productInfo));
    // Reprice the prior options now to separate configuration savings from drift.
    const previousConfiguration = await attempt(() => getQuote({ ...productInfo, includeMats: true, includeHangingPins: false }));
    const historical = previous?.variants?.find(item => item.size === variant.size && item.frame === variant.frame);
    const assumed = assumptions.variants?.find(item => item.size === variant.size && item.frame === variant.frame);
    report.variants.push({ size: variant.size, frame: variant.frame, candidateFrameColor: frameColor,
      retailPriceCents: variant.priceCents, ...quote,
      previousConfiguration, historicalCosts: historical?.status === 'accepted' ? historical.costs : null,
      productionSavings: [quote, previousConfiguration].every(item => item.status === 'accepted')
        ? difference(previousConfiguration.costs.productionCost, quote.costs.productionCost) : null,
      totalSavings: [quote, previousConfiguration].every(item => item.status === 'accepted')
        ? difference(previousConfiguration.costs.total, quote.costs.total) : null,
      assumedProductionCents: assumed?.production_cost_cents ?? null,
      productionDeltaCents: quote.status === 'accepted' && Number.isSafeInteger(assumed?.production_cost_cents) &&
        assumed.production_cost_currency === 'usd'
        ? Math.round(quote.costs.productionCost * 100) - assumed.production_cost_cents : null });
  }
  report.legacyPaperLabel = await attempt(() => productCosts({ catalogProductId: 'IndividualArtPrint',
    size: 'x9x12', frameStyle: 'Oak', paperType: '230 gsm archival matte', includeMats: true,
    includeFramingService: true, includeHangingPins: false, packagingType: 'Standard',
    quantity: 1, shippingDestination: 'US' }));
  report.printRequirements = { ...PRINT_SPEC, apiUploadAcceptance: 'not-tested', physicalQa: 'not-tested' };
  report.previousCheckedAt = previous?.checkedAt ?? null;
  report.dashboardComparison = report.variants.filter(item => item.size === '12 × 16').map(item => ({
    frame: item.frame, dashboardProduction: 28.21, dashboardShipping: 7.84,
    productionDifference: item.status === 'accepted' ? difference(item.costs.productionCost, 28.21) : null,
    shippingDifference: item.status === 'accepted' ? difference(item.costs.arteloShipping, 7.84) : null,
    dashboardOptionsIndependentlyVerified: false,
  }));
  return report;
}

async function localAssumptions(env) {
  if (!(env.SUPABASE_URL && (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY))) {
    return { status: 'database-not-configured' };
  }
  assertSupabaseEnvironment(env);
  // Reuse the established server DB client, preserving all process/local secrets.
  for (const [name, value] of Object.entries(env)) if (process.env[name] === undefined) process.env[name] = value;
  const { db, checked } = await import('../gallery.mjs');
  const variants = checked(await db.from('product_variants').select(
    'size,frame,paper_type,mat_configuration,production_cost_cents,production_cost_currency,supplier_product_id'));
  const mappings = checked(await db.from('artelo_variant_mappings').select(
    'supplier_product_id,verification_status,production_cost_cents,production_cost_currency,shipping_estimate_cents,shipping_estimate_currency'));
  const customerShippingPolicy = checked(await db.from('cart_settings').select(
    'standard_shipping_cents,free_shipping_threshold_cents').maybeSingle());
  return { status: 'read-only-development-database', variants, mappings, customerShippingPolicy };
}

export async function main(args = process.argv.slice(2)) {
  if (args.length !== 1 || args[0] !== '--allow-read-only') throw new Error('explicit_read_only_permission_required');
  const env = await validationEnvironment();
  if (env.VERCEL_ENV || appEnvironment(env) !== 'development' || integrationAllowed('fulfillment', env)) {
    throw new Error('local_validation_requires_disabled_fulfillment');
  }
  const client = pacedValidationClient(createArteloValidationClient({ ...env, ARTELO_READ_ONLY_VALIDATION_ENABLED: 'true' }));
  let previous;
  try { previous = JSON.parse(await readFile(previousReportFile, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('previous_validation_report_invalid'); }
  const report = await validateArtelo(client, await publicCatalog(null), await localAssumptions(env), previous);
  const output = JSON.stringify(report, null, 2);
  if (!env.ARTELO_API_KEY || output.includes(env.ARTELO_API_KEY)) throw new Error('unsafe_validation_output');
  await mkdir(new URL('.local/', root), { recursive: true, mode: 0o700 });
  await writeFile(reportFile, output + '\n', { mode: 0o600 });
  console.log(output);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    // Never log provider response bodies, request headers, environment or raw stacks.
    console.error(JSON.stringify({ validation: 'failed', error: error instanceof ArteloError ? 'artelo_http_error' : 'validation_error',
      httpStatus: error.status || null, retryAfter: error.retryAfter || null }));
    process.exitCode = 1;
  });
}