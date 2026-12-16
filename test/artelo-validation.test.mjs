import test from 'node:test';
import assert from 'node:assert/strict';
import { createArteloValidationClient, ArteloError } from '../artelo.mjs';
import { integrationAllowed, EnvironmentError } from '../environment.mjs';
import { publicCatalog } from '../catalog.mjs';
import { candidateFrames, main, pacedValidationClient, validateArtelo, validationEnvironment } from '../scripts/validate-artelo.mjs';
import { arteloProductInfo, arteloMappingMatches } from '../artelo-manufacturing.mjs';
import { arteloQuoteCosts } from '../artelo-costs.mjs';

const enabled = { APP_ENV: 'development', ARTELO_API_KEY: 'fixture-only', ARTELO_READ_ONLY_VALIDATION_ENABLED: 'true' };
const costs = { productionCost: 20, arteloShipping: 8, packaging: 0, branding: 0, giftMessage: 0,
  holidayFees: 0.35, wholesaleDiscount: 0, usSalesTax: 1.5, gst: 0, hst: 0, pst: 0, total: 29.85 };

test('real validation is independently opted-in and local-only, never manufacturing permission', async () => {
  let calls = 0;
  const request = async () => { calls++; return Response.json({ success: true }); };
  for (const env of [{}, { ...enabled, ARTELO_API_KEY: '' }, { ...enabled, ARTELO_READ_ONLY_VALIDATION_ENABLED: 'false' },
    ...['test', 'preview', 'production'].map(APP_ENV => ({ ...enabled, APP_ENV })),
    ...['development', 'preview', 'production'].map(VERCEL_ENV => ({ ...enabled, VERCEL_ENV }))]) {
    const client = createArteloValidationClient(env, request);
    for (const call of [() => client.authenticate(), () => client.catalog(),
      () => client.productCosts({}), () => client.priceCheck({})]) assert.throws(call, EnvironmentError);
  }
  assert.equal(calls, 0);
  const env = { ...enabled };
  const client = createArteloValidationClient(env, request);
  assert.equal((await client.authenticate()).success, true);
  assert.equal(integrationAllowed('fulfillment', env), false);
  assert.deepEqual(Object.keys(client).sort(), ['authenticate', 'catalog', 'priceCheck', 'productCosts']);
  env.ARTELO_READ_ONLY_VALIDATION_ENABLED = 'false';
  assert.throws(() => client.catalog(), EnvironmentError);
  assert.equal(calls, 1);
});

test('validation reuses guarded transport with only documented non-mutating endpoints', async () => {
  const calls = [];
  const client = createArteloValidationClient(enabled, async (url, init) => {
    calls.push({ url, init }); return Response.json({ success: true });
  });
  await client.authenticate(); await client.catalog();
  await client.productCosts({ size: 'x9x12' }); await client.priceCheck({ currency: 'USD' });
  assert.deepEqual(calls.map(({ url, init }) => [url, init.method]), [
    ['https://www.artelo.com/api/open/authentication/check', 'GET'],
    ['https://www.artelo.com/api/open/catalog/get', 'GET'],
    ['https://www.artelo.com/api/open/catalog/get-costs', 'POST'],
    ['https://www.artelo.com/api/open/orders/price-check', 'POST'],
  ]);
  for (const { init } of calls) {
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.authorization, 'Bearer fixture-only');
    assert.ok(init.signal instanceof AbortSignal);
  }
  const failing = createArteloValidationClient(enabled, async () => new Response('private response body', {
    status: 429, headers: { 'Retry-After': '12' },
  }));
  await assert.rejects(failing.catalog(), error => error instanceof ArteloError && error.retryAfter === 12 &&
    !error.message.includes('private response') && !error.message.includes(enabled.ARTELO_API_KEY));
});

test('Development pull fills missing names without overriding existing local/process secrets', async () => {
  const files = {
    '.env.artelo-vercel-development.local': 'ARTELO_API_KEY=pulled\nOTHER_SECRET=pulled\nNEW_SECRET=new',
    '.env': 'OTHER_SECRET=base\nBASE_SECRET=base',
    '.env.local': 'OTHER_SECRET=local',
  };
  const env = await validationEnvironment({ ARTELO_API_KEY: 'process-key' }, async url =>
    files[url.pathname.split('/').at(-1)]);
  assert.equal(env.ARTELO_API_KEY, 'process-key');
  assert.equal(env.OTHER_SECRET, 'local');
  assert.equal(env.BASE_SECRET, 'base');
  assert.equal(env.NEW_SECRET, 'new');
  await assert.rejects(main([]), /explicit_read_only_permission_required/);
});

function fixture(overrides = {}) {
  const calls = [];
  return { calls, client: {
    authenticate: async () => ({ success: true }),
    catalog: async () => [{ id: 'IndividualArtPrint', name: 'Individual Art Print' }],
    productCosts: async options => {
      calls.push({ kind: 'productCosts', options });
      if (options.paperType === '230 gsm archival matte') throw new ArteloError(400, 0);
      return { productionCost: options.frameStyle === 'Unframed' ? 5 : options.catalogProductId === 'PictureFrame' ? 12 : 20,
        shippingCost: 8, packagingCost: 0 };
    },
    priceCheck: async options => { calls.push({ kind: 'priceCheck', options }); return { orderCosts: { ...costs } }; },
    ...overrides,
  } };
}

test('report quotes all 24 existing variants and labels unknown assumptions, with no writes or orders', async () => {
  const { calls, client } = fixture();
  const catalog = await publicCatalog(null);
  const assumptions = { status: 'fixture', variants: [{ size: '9 × 12', frame: 'oak',
    production_cost_cents: 1500, production_cost_currency: 'usd' }] };
  const report = await validateArtelo(client, catalog, assumptions);
  assert.equal(report.variants.length, 24);
  assert.ok(report.variants.every(item => item.status === 'accepted'));
  assert.equal(report.variants.find(item => item.size === '9 × 12' && item.frame === 'oak').productionDeltaCents, 500);
  assert.equal(report.variants.find(item => item.frame === 'black').productionDeltaCents, null);
  assert.equal(report.legacyPaperLabel.httpStatus, 400);
  assert.equal(report.componentComparisons.length, 6);
  assert.ok(report.componentComparisons.every(item => item.assemblyResidual === 3));
  assert.equal(report.scope.ordersCreated, 0);
  assert.equal(report.printRequirements.apiUploadAcceptance, 'not-tested');
  assert.equal(report.printGeometry[0].canvasWidth, 2775);
  const quotes = calls.filter(item => item.kind === 'priceCheck');
  assert.equal(quotes.length, 48);
  for (const [index, { options }] of quotes.entries()) {
    assert.equal(options.items[0].productInfo.frameColor, candidateFrames[
      report.variants.find(item => item.candidateFrameColor === options.items[0].productInfo.frameColor).frame]);
    assert.equal(options.items[0].productInfo.includeMats, index % 2 === 1);
    assert.equal(options.items[0].productInfo.includeHangingPins, index % 2 === 0);
    assert.equal(options.items[0].productInfo.includeFramingService, true);
    assert.equal(options.items[0].productInfo.designs[0].sourceImage.url, 'https://example.invalid/no-artwork.png');
    assert.equal(options.currency, 'USD');
  }
  assert.equal(JSON.stringify(report).includes('fixture-only'), false);
  assert.ok(catalog.variants.every(item => item.supplierMappingVerified === false));
});

test('all 24 MVP configurations use only documented standard frame, portrait, no-mat and assembled-pin options', async () => {
  const catalog = await publicCatalog(null);
  for (const variant of catalog.variants) {
    const info = arteloProductInfo(variant.size, variant.frame);
    assert.equal(info.frameColor, candidateFrames[variant.frame]);
    assert.equal(info.orientation, 'Vertical');
    assert.equal(info.paperType, 'ArchivalMatteFineArt');
    assert.equal(info.includeMats, false);
    assert.equal(info.includeHangingPins, true);
    assert.equal(info.includeFramingService, true);
    assert.equal(info.packagingType, 'Standard');
    assert.equal(Object.hasOwn(info, 'frameType'), false);
    assert.ok(arteloMappingMatches({ product_info: info }, variant.size, variant.frame));
    assert.equal(arteloMappingMatches({ product_info: { ...info, includeMats: true } }, variant.size, variant.frame), false);
  }
  assert.throws(() => arteloProductInfo('10 × 10', 'oak'), /unsupported/);
  assert.throws(() => arteloProductInfo('9 × 12', 'premium'), /unsupported/);
});

test('supplier quotes retain variable fractional shipping, taxes, discounts and fees without fixed totals', () => {
  const quote = { ...costs, arteloShipping: 7.8435, usSalesTax: 2.13, holidayFees: 0.35,
    gst: 0.22, hst: 0.13, pst: 0.07, branding: 0.5, giftMessage: 1, packaging: 0.4,
    wholesaleDiscount: 0.75, total: 31.8935 };
  const parsed = arteloQuoteCosts(quote);
  assert.equal(parsed.arteloShipping, 7.8435);
  assert.equal(parsed.estimateOnly, true);
  assert.ok(Math.abs(parsed.supplierTaxes - 2.55) < 1e-9);
  assert.equal(parsed.additionalFees, 2.25);
  assert.throws(() => arteloQuoteCosts({ ...quote, total: 32 }), /unexplained_quote_total/);
  assert.throws(() => arteloQuoteCosts({ ...quote, gst: null }), /invalid_cost_response/);
});

test('read-only diagnostics pace requests and honor bounded Retry-After without retrying authentication failures', async () => {
  const delays = []; let attempts = 0;
  const { client } = fixture({ authenticate: async () => {
    if (attempts++ < 1) throw new ArteloError(429, 10);
    return { success: true };
  } });
  assert.equal((await pacedValidationClient(client, async ms => delays.push(ms)).authenticate()).success, true);
  assert.deepEqual(delays, [1000, 10000]);
  attempts = 0;
  const failed = fixture({ authenticate: async () => { attempts++; throw new ArteloError(429, 1); } });
  await assert.rejects(pacedValidationClient(failed.client, async () => {}).authenticate(), { status: 429 });
  assert.equal(attempts, 4);
  const denied = fixture({ authenticate: async () => { throw new ArteloError(401, 0); } });
  await assert.rejects(pacedValidationClient(denied.client, async () => {}).authenticate(), { status: 401 });
});

test('comparison separates mat removal from hanging pins and preserves historical quote provenance', async () => {
  const catalog = await publicCatalog(null);
  const { client } = fixture({
    productCosts: async options => ({ productionCost: 20 + (options.includeMats ? 6.1 : 0) +
      (options.includeHangingPins ? 1.58 : 0) + (options.includeFramingService ? 7.11 : 0), shippingCost: 7.8435, packagingCost: 0 }),
    priceCheck: async options => {
      const info = options.items[0].productInfo;
      const productionCost = info.includeMats ? 32.73 : 28.21;
      const usSalesTax = info.includeMats ? 2.43 : 2.16;
      return { orderCosts: { ...costs, productionCost, arteloShipping: 7.8435, usSalesTax,
        total: productionCost + 7.8435 + usSalesTax + 0.35 } };
    },
  });
  const previous = { checkedAt: '2026-12-13T08:53:51.057Z', variants: [
    { size: '12 × 16', frame: 'oak', status: 'accepted', costs: { productionCost: 32.73 } },
  ] };
  const report = await validateArtelo(client, catalog, {}, previous);
  assert.ok(report.variants.every(item => item.productionSavings === 4.52 && item.totalSavings === 4.79));
  assert.ok(report.componentComparisons.every(item => item.matRemovalSavings === 6.1 &&
    item.hangingPinsDelta === 1.58 && Math.abs(item.framingServiceDelta - 7.11) < 1e-9));
  assert.equal(report.previousCheckedAt, previous.checkedAt);
  assert.equal(report.variants.find(item => item.size === '12 × 16' && item.frame === 'oak').historicalCosts.productionCost, 32.73);
  assert.ok(report.dashboardComparison.every(item => item.productionDifference === 0 && item.shippingDifference === 0.0035));
});

test('pricing validation distinguishes rejected configuration from authentication/rate/provider failures', async () => {
  const catalog = await publicCatalog(null);
  for (const status of [401, 403, 429, 500]) {
    const { client } = fixture({ productCosts: async () => { throw new ArteloError(status, 42); } });
    await assert.rejects(validateArtelo(client, catalog), error => error.status === status);
  }
  const { client } = fixture({ priceCheck: async () => { throw new ArteloError(400, 0); } });
  const report = await validateArtelo(client, catalog);
  assert.ok(report.variants.every(item => item.status === 'rejected' && item.httpStatus === 400));
  const invalid = fixture({ priceCheck: async () => ({ orderCosts: { ...costs, total: NaN } }) });
  await assert.rejects(validateArtelo(invalid.client, catalog), /artelo_invalid_cost_response/);
  const denied = fixture({ authenticate: async () => ({ success: false }) });
  await assert.rejects(validateArtelo(denied.client, catalog), /artelo_authentication_failed/);
  assert.equal(denied.calls.length, 0);
});