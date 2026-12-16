import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { Script, runInNewContext } from 'node:vm';
import { publicCatalog, catalogScript, resolveVariant, pixelDimensions } from '../catalog.mjs';
import { publicFallback } from '../seo.mjs';

const projectRoot = new URL('../', import.meta.url);
const sharedSource = await readFile(new URL('product-catalog.js', projectRoot), 'utf8');
const html = await readFile(new URL('index.html', projectRoot), 'utf8');
const inlineScript = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
  .filter(match => !/\bsrc=/.test(match[1])).map(match => match[2]).join('\n');
// Import the actual pure transform without loading Next's server-only guard.
const storefrontModule = stripTypeScriptTypes((await readFile(new URL('lib/server/storefront.ts', projectRoot), 'utf8'))
  .replace("import 'server-only';", '')
  .replace("'../../seo.mjs'", JSON.stringify(new URL('seo.mjs', projectRoot).href)));
const { transformStorefrontScript, storefrontSource } = await import(
  `data:text/javascript;base64,${Buffer.from(storefrontModule).toString('base64')}`);

const approvedSettings = { gallery_three_price_cents: 21900, duo_two_price_cents: null,
  digital_addon_price_cents: null, standard_shipping_cents: 750, free_shipping_threshold_cents: 9900 };
function database(variants, settings = approvedSettings, error = null, extras = {}) {
  const calls = [];
  return { calls, from(table) {
    return { select(fields) {
      calls.push({ table, fields });
      const tables = { product_variants: variants, cart_settings: settings, artelo_variant_mappings: [],
        commerce_bundle_prices: [], commerce_settings: null, ...extras };
      assert.ok(Object.hasOwn(tables, table), `Unexpected catalog table ${table}`);
      const result = { data: tables[table], error };
      return ['cart_settings', 'commerce_settings'].includes(table) ? { maybeSingle: async () => result } : Promise.resolve(result);
    } };
  } };
}
async function rows() {
  const fallback = await publicCatalog(null);
  return fallback.variants.map(variant => {
    const spec = fallback.sizes[variant.size];
    return { size: variant.size, frame: variant.frame, currency: 'usd', price_cents: variant.priceCents,
      available: true, print_width_inches: String(spec.width), print_height_inches: String(spec.height),
      aspect_ratio: spec.aspectRatio, orientation: spec.orientation, target_ppi: spec.targetPpi,
      bleed_inches: String(spec.bleed), safe_margin_inches: String(spec.safeMargin) };
  });
}
function browser(script) {
  const context = {};
  runInNewContext(script, context, { timeout: 1000 });
  return context;
}

test('shared definitions preserve approved legacy globals and all eight canonical frames', async () => {
  const context = browser(sharedSource);
  assert.deepEqual(JSON.parse(JSON.stringify(context.goodcompanyPrintSizes)), {
    '9 × 12': { width: 9, height: 12, price: 69 },
    '12 × 16': { width: 12, height: 16, price: 89 },
    '18 × 24': { width: 18, height: 24, price: 139 },
  });
  const catalog = context.goodcompanyCatalog;
  assert.equal(catalog.defaultSize, '12x16');
  assert.equal(catalog.defaultFrame, 'oak');
  assert.equal(Object.keys(catalog.frameOptions).length, 8);
  assert.equal(catalog.frameGroups.flatMap(group => group.items).length, 8);
  for (const frame of Object.values(catalog.frameOptions)) {
    assert.equal(frame.tier, 'standard');
    assert.equal(frame.supplierMappingVerified, false);
    assert.equal(catalog.frameLabels[frame.key], frame.label);
  }
  assert.ok(Object.isFrozen(catalog));
  assert.ok(Object.isFrozen(context.goodcompanyPrintSizes['12 × 16']));
});

test('offline marketing never verifies purchasing or supplier mappings and does not invent bundle pricing', async () => {
  const catalog = await publicCatalog(null);
  assert.equal(catalog.source, 'offline-marketing');
  assert.equal(catalog.purchasingVerified, false);
  assert.equal(catalog.supplierMappingVerified, false);
  assert.equal(catalog.settings.galleryThreePriceCents, null);
  assert.equal(catalog.marketing.galleryDiscountCents, 0);
  assert.equal(catalog.marketing.fromPriceCents, 8900);
  for (const variant of catalog.variants) {
    assert.ok(Number.isSafeInteger(variant.priceCents));
    assert.equal(variant.currency, 'usd');
    assert.equal(variant.available, false);
    assert.equal(variant.priceVerified, false);
    assert.equal(variant.purchasingVerified, false);
    assert.equal(variant.supplierMappingVerified, false);
  }
});

test('public catalog has exactly three sizes and eight frames at approved single-artwork prices', async () => {
  const prices = { '9 × 12': 6900, '12 × 16': 8900, '18 × 24': 13900 };
  const frames = ['oak', 'black', 'white', 'dark', 'metal-white', 'metal-black', 'metal-silver', 'metal-gold'].sort();
  for (const db of [null, database(await rows())]) {
    const catalog = await publicCatalog(db);
    assert.equal(catalog.source, db ? 'database' : 'offline-marketing');
    assert.deepEqual(Object.values(catalog.sizes).map(size => size.label).sort(), Object.keys(prices).sort());
    assert.deepEqual(Object.keys(catalog.frameOptions).sort(), frames);
    assert.equal(catalog.variants.length, 24);
    for (const [size, price] of Object.entries(prices)) {
      const variants = catalog.variants.filter(variant => variant.size === size);
      assert.deepEqual(Array.from(variants, variant => variant.frame).sort(), frames);
      for (const variant of variants) {
        assert.equal(variant.currency, 'usd');
        assert.equal(variant.priceCents, price, `${size}, ${variant.frame}`);
      }
    }
  }
});

test('resolution accepts only known size/frame combinations without manufacturing an identity', async () => {
  const catalog = await publicCatalog(database(await rows()));
  for (const size of Object.values(catalog.sizes)) {
    for (const frame of Object.keys(catalog.frameOptions)) {
      assert.equal(resolveVariant(catalog, size.key, frame), resolveVariant(catalog, size.label, frame));
      assert.equal(resolveVariant(catalog, size.key, frame).available, true);
    }
  }
  for (const [size, frame] of [['10x20', 'oak'], ['12x16', 'walnut'], ['__proto__', 'oak'],
    ['12x16', '__proto__'], [null, 'oak']]) assert.equal(resolveVariant(catalog, size, frame), null);
  assert.equal(resolveVariant(catalog, '12x16').frame, 'oak');
});

test('all print sizes compute trim, bleed and safe pixels at 300 ppi', async () => {
  const catalog = await publicCatalog(null);
  const expected = [[2700, 3600, 2775, 3675, 2550, 3450],
    [3600, 4800, 3675, 4875, 3450, 4650], [5400, 7200, 5475, 7275, 5250, 7050]];
  Object.values(catalog.sizes).forEach((spec, index) => {
    assert.equal(spec.aspectRatio, '3:4');
    assert.equal(spec.targetPpi, 300);
    assert.equal(spec.bleed, 0.125);
    assert.equal(spec.safeMargin, 0.25);
    assert.deepEqual(Object.values(pixelDimensions(spec)), expected[index]);
  });
  assert.throws(() => pixelDimensions({ width: NaN }), /Invalid print dimensions/);
});

test('projection reads verification identity but exposes no supplier identifiers or costs', async () => {
  const privateFields = { internal_sku: 'private-sku', supplier_product_id: 'private-supplier',
    production_cost_cents: 1234, production_cost_currency: 'usd', secret: '</script>private-secret',
    supplier_spec_verified: true };
  const db = database((await rows()).map(row => ({ ...row, ...privateFields })), { ...approvedSettings, ...privateFields });
  const catalog = await publicCatalog(db);
  assert.equal(catalog.source, 'database');
  assert.equal(catalog.purchasingVerified, false);
  assert.equal(catalog.supplierMappingVerified, false);
  const serialized = JSON.stringify(catalog);
  assert.doesNotMatch(serialized, /private-|production_cost|supplier_product_id|internal_sku|secret/);
  for (const call of db.calls) {
    assert.doesNotMatch(call.fields, /\*|sku|cost|secret|verification_evidence|verified_by/);
    assert.ok(['product_variants', 'cart_settings', 'artelo_variant_mappings', 'commerce_bundle_prices', 'commerce_settings'].includes(call.table));
  }
  assert.equal(db.calls.length, 5);
  assert.ok(catalog.variants.every(variant => variant.supplierMappingVerified === false));
  const script = await catalogScript(db);
  assert.ok(script.startsWith(sharedSource));
  assert.doesNotMatch(script, /private-|production_cost|supplier_product_id|internal_sku|secret/);
  assert.equal(browser(script).goodcompanyCatalog.source, 'database');
});

test('varying frame prices remain exact while natural oak supplies legacy display and derived savings', async () => {
  const variants = await rows();
  variants.find(row => row.size === '12 × 16' && row.frame === 'oak').price_cents = 9701;
  variants.find(row => row.size === '12 × 16' && row.frame === 'metal-gold').price_cents = 13599;
  const db = database(variants, { ...approvedSettings, gallery_three_price_cents: 22502,
    duo_two_price_cents: 17301, digital_addon_price_cents: 1201 });
  const catalog = await publicCatalog(db);
  assert.equal(resolveVariant(catalog, '12x16', 'metal-gold').priceCents, 13599);
  assert.equal(catalog.marketing.fromPriceCents, 9701);
  assert.equal(catalog.marketing.galleryDiscountCents, 6601);
  assert.equal(catalog.settings.duoTwoPriceCents, 17301);
  assert.equal(catalog.settings.digitalAddonPriceCents, 1201);
  const context = browser(await catalogScript(db));
  assert.equal(context.goodcompanyPrintSizes['12 × 16'].price, 97.01);
  assert.equal(context.goodcompanyPrintSizes['12 × 16'].width, 12);
  assert.equal(resolveVariant(context.goodcompanyCatalog, '12x16', 'metal-gold').priceCents, 13599);
  assert.ok(Object.isFrozen(context.goodcompanyCatalog.variants[0]));
  assert.ok(Object.isFrozen(context.goodcompanyPrintSizes));
});

test('only current matching supplier verification approves purchasing and exposes allowlisted specifications', async t => {
  const variants = await rows();
  const row = variants[0];
  Object.assign(row, { id: 'fixture-variant', supplier_product_id: 'private-supplier', frame_tier: 'wood',
    frame_material: 'Wood', frame_finish: 'Natural' });
  const mapping = { product_variant_id: row.id, supplier_product_id: row.supplier_product_id,
    verification_status: 'verified', last_verified_at: '2026-01-01T00:00:00Z', verified_until: '2099-01-01T00:00:00Z',
    frame_outer_width_inches: '11', frame_outer_height_inches: '14', production_cost_cents: 1234,
    product_info: { paperType: 'Fixture matte paper', includeMats: false, printingMethod: 'Pigment',
      glazingMaterial: 'Acrylic', hangingHardware: 'Fixture hanger', framedReadyToHang: true, wallFixingsIncluded: false,
      frameWidthInches: 0.75, frameDepthInches: 1.25, matSpecifications: 'Fixture mat', productionEstimate: 'Fixture estimate',
      shippingInformation: 'Fixture shipping', returnInformation: 'Fixture returns', secret: 'private-secret' } };
  const extras = { artelo_variant_mappings: [mapping], commerce_settings: { shipping_approved_at: '2026-01-01T00:00:00Z', shipping_approved_by: 'private-verifier' },
    commerce_bundle_prices: [{ size: row.size, frame_tier: 'wood', quantity: 2, price_cents: 12500, enabled: true, approved_at: '2026-01-01T00:00:00Z' }] };
  const catalog = await publicCatalog(database(variants, approvedSettings, null, extras));
  assert.equal(catalog.purchasingVerified, true);
  assert.equal(catalog.variants[0].purchasingVerified, true);
  assert.equal(catalog.variants[0].supplierMappingVerified, true);
  assert.equal(catalog.settings.shippingVerified, true);
  assert.equal(catalog.variants[1].purchasingVerified, false);
  assert.deepEqual(catalog.settings.bundlePrices, [{ size: row.size, frameTier: 'wood', quantity: 2, priceCents: 12500 }]);
  assert.equal(catalog.variants[0].productSpecifications.physicalMatIncluded, false);
  assert.equal(catalog.variants[0].productSpecifications.frameOuterWidthInches, 11);
  assert.equal(catalog.variants[0].productSpecifications.paperType, 'Fixture matte paper');
  assert.equal(catalog.variants[0].productSpecifications.frameWidthInches, 0.75);
  assert.equal(catalog.variants[0].productSpecifications.frameDepthInches, 1.25);
  assert.equal(catalog.variants[0].productSpecifications.matSpecifications, 'Fixture mat');
  assert.equal(catalog.variants[0].productSpecifications.framedReadyToHang, true);
  assert.equal(catalog.variants[0].productSpecifications.wallFixingsIncluded, false);
  assert.doesNotMatch(JSON.stringify(catalog), /private-|production_cost|supplier_product_id|verification_evidence/);
  await t.test('nested supplier paperType objects expose no nested costs in public catalog or browser output', async () => {
    const nestedMapping = { ...mapping, product_info: { ...mapping.product_info,
      paperType: { name: 'private-paper-name', production_cost_cents: 1234,
        supplier: { supplier_product_id: 'private-nested-supplier', costs: { wholesale: 777 } } } } };
    const nestedDb = database(variants, approvedSettings, null, { ...extras, artelo_variant_mappings: [nestedMapping] });
    const redacted = await publicCatalog(nestedDb);
    assert.equal(redacted.source, 'database');
    assert.equal(redacted.variants[0].purchasingVerified, true);
    assert.deepEqual(redacted.variants[0].productSpecifications, { ...catalog.variants[0].productSpecifications, paperType: null });
    assert.doesNotMatch(JSON.stringify(redacted), /private-|production_cost|supplier_product_id|wholesale|costs/);
    const redactedScript = await catalogScript(nestedDb);
    assert.doesNotMatch(redactedScript, /private-|production_cost|supplier_product_id|wholesale|costs/);
    assert.equal(browser(redactedScript).goodcompanyCatalog.variants[0].productSpecifications.paperType, null);
  });
  for (const patch of [{ product_variant_id: 'another-variant' }, { supplier_product_id: 'another-supplier' },
    { verification_status: 'unverified' }, { last_verified_at: '2099-01-01T00:00:00Z' },
    { verified_until: '2026-01-01T00:00:00Z' }, { verified_until: 'invalid' }]) {
    const rejected = await publicCatalog(database(variants, approvedSettings, null, { ...extras, artelo_variant_mappings: [{ ...mapping, ...patch }] }));
    assert.equal(rejected.purchasingVerified, false);
    assert.equal(rejected.variants[0].purchasingVerified, false);
    assert.equal(rejected.variants[0].productSpecifications, null);
  }
  const unavailable = await publicCatalog(database([{ ...row, available: false }], approvedSettings, null, extras));
  assert.equal(unavailable.variants[0].purchasingVerified, false);
});

test('shipping and bundle approval remain independent and fail closed without inventing prices', async () => {
  const variants = await rows();
  const rules = [
    { size: '12 × 16', frame_tier: 'wood', quantity: 2, price_cents: 15900, enabled: false, approved_at: '2026-01-01T00:00:00Z' },
    { size: '12 × 16', frame_tier: 'wood', quantity: 3, price_cents: 21900, enabled: true, approved_at: '2099-01-01T00:00:00Z' },
    { size: '12 × 16', frame_tier: 'metal', quantity: 2, price_cents: 1.25, enabled: true, approved_at: '2026-01-01T00:00:00Z' },
  ];
  for (const commerce_settings of [null, { shipping_approved_at: '2026-01-01T00:00:00Z' },
    { shipping_approved_at: '2099-01-01T00:00:00Z', shipping_approved_by: 'fixture' }]) {
    const catalog = await publicCatalog(database(variants, approvedSettings, null, { commerce_bundle_prices: rules, commerce_settings }));
    assert.equal(catalog.source, 'database'); assert.equal(catalog.settings.shippingVerified, false);
    assert.deepEqual(catalog.settings.bundlePrices, []); assert.equal(catalog.purchasingVerified, false);
  }
});

test('unavailable and missing combinations do not acquire fallback purchasing approval', async () => {
  const variants = (await rows()).filter(row => row.frame !== 'metal-gold');
  variants.find(row => row.size === '12 × 16' && row.frame === 'oak').available = false;
  const db = database(variants);
  const catalog = await publicCatalog(db);
  assert.equal(resolveVariant(catalog, '12x16', 'metal-gold'), null);
  assert.equal(resolveVariant(catalog, '12x16').purchasingVerified, false);
  assert.equal(catalog.marketing.fromPriceCents, null);
  assert.equal(catalog.marketing.galleryDiscountCents, 0);
  assert.equal(browser(await catalogScript(db)).goodcompanyPrintSizes['12 × 16'].price, 89);
  const missingOak = database(variants.filter(row => row.frame !== 'oak'));
  const context = browser(await catalogScript(missingOak));
  assert.equal(context.goodcompanyPrintSizes['12 × 16'].price, 89);
  assert.equal(resolveVariant(context.goodcompanyCatalog, '12x16', 'oak'), null);
  assert.equal(context.goodcompanyCatalog.marketing.fromPriceCents, null);
});

test('database failures fail closed to offline marketing without leaking their errors', async () => {
  const variants = await rows();
  for (const db of [database(variants, null), database(variants, approvedSettings, { message: 'private-secret' }),
    { from() { throw new Error('private-secret'); } }, database([...variants, variants[0]]),
    database(variants, { ...approvedSettings, gallery_three_price_cents: 1.25 })]) {
    const catalog = await publicCatalog(db);
    assert.equal(catalog.source, 'offline-marketing');
    assert.equal(catalog.purchasingVerified, false);
    assert.doesNotMatch(JSON.stringify(catalog), /private-secret/);
  }
});

test('invalid database variants are excluded, not silently replaced by approved marketing rows', async () => {
  const variants = await rows();
  const invalid = [ { price_cents: 89.5 }, { currency: 'eur' }, { frame: 'invented' },
    { print_width_inches: 13 }, { target_ppi: 0 }, { size: '__proto__' }, { available: 'yes' } ];
  const catalog = await publicCatalog(database(invalid.map(patch => ({ ...variants[0], ...patch }))));
  assert.equal(catalog.source, 'database');
  assert.equal(catalog.variants.length, 0);
  assert.equal(catalog.purchasingVerified, false);
});

test('read-time transforms compile, externalize only the hero and preserve other embedded assets', async () => {
  const transformed = transformStorefrontScript(inlineScript);
  assert.doesNotThrow(() => new Script(transformed));
  const heroPattern = /"hero"\s*:\s*"data:image\/jpeg;base64,[^"]+"/g;
  assert.equal([...inlineScript.matchAll(heroPattern)].length, 1);
  const externalized = inlineScript.replace(heroPattern, '"hero":"/artwork/desktop-dog-no-mat-v1.webp"');
  assert.match(transformed, /"hero":"\/artwork\/desktop-dog-no-mat-v1\.webp"/);
  const assets = script => [...script.matchAll(/data:image\/[^"'`\s)]+/g)].map(match => match[0]);
  assert.ok(assets(inlineScript).length > 10);
  assert.equal(assets(externalized).length, assets(inlineScript).length - 1);
  assert.deepEqual(assets(transformed), assets(externalized));
  assert.equal(transformed.slice(0, transformed.indexOf('const frameLabels=')),
    externalized.slice(0, externalized.indexOf('const frameLabels=')));
  assert.doesNotMatch(transformed, /From \$89|in\. for \$69|Math\.floor\(x\/3\)\*48|for \$219/);
  assert.match(transformed, /const frameLabels=globalThis.goodcompanyCatalog.frameLabels;/);
  assert.match(transformed, /const frameGroups=globalThis.goodcompanyCatalog.frameGroups;/);
  assert.doesNotMatch(transformed, /window\.goodcompanyStore=\{state,products,render,renderCart,toast\};render\(\);/);
  const result = await storefrontSource();
  assert.equal(result.script, transformed);
  const originalStyles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(match => match[1]).join('\n');
  assert.equal(result.styles, originalStyles);
  const originalMarkup = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)[1]
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  assert.equal(result.markup, originalMarkup.replace('<main id="app"></main>', `<main id="app">${publicFallback}</main>`));
});

test('hero pairs an original pet photo with lifestyle artwork and labels sample imagery', () => {
  const wrapper = inlineScript.slice(inlineScript.indexOf('const originalHomeMarkup = home;'),
    inlineScript.indexOf('async function generate(demo=false)'));
  const context = {
    assets: { hero: 'room.jpg', demo: 'pet.jpg', character: ['portrait.jpg'] },
    document: {},
    home: () => '<section class="hero"><img class="hero-img" src="room.jpg" alt="Three framed pet artworks above a cobalt sofa"></section>',
  };
  runInNewContext(wrapper, context);
  const markup = context.home();
  assert.match(markup, /class="hero-room" src="room.jpg"/);
  assert.match(markup, /class="hero-source"><img src="pet.jpg"/);
  assert.match(markup, /Your photo/);
  assert.match(markup, /Art made for your home/);
  assert.doesNotMatch(markup, /Illustrative example · sample photo and artwork/);
  assert.doesNotMatch(markup, /class="hero-img"/);
});

test('transformed marketing and legacy discount evaluate using hydrated DB cents', async () => {
  const variants = await rows();
  variants.find(row => row.size === '12 × 16' && row.frame === 'oak').price_cents = 9501;
  const context = browser(await catalogScript(database(variants, { ...approvedSettings, gallery_three_price_cents: 22001 })));
  const script = transformStorefrontScript(inlineScript);
  const card = script.slice(script.indexOf('function card(p)'), script.indexOf('function petbar()'));
  const pricing = script.slice(script.indexOf('function priceInfo()'), script.indexOf('function cartRows(edit)'));
  runInNewContext(`const money=n=>'$'+n.toFixed(2).replace(/\\.00$/,'');
    const esc=value=>value; const stage=()=>'';
    const sizePrices=Object.fromEntries(Object.entries(goodcompanyPrintSizes).map(([key,value])=>[key,value.price]));
    const state={cart:[{qty:3,size:'12 × 16',pet:{id:'test-pet'}}]};
    ${card} ${pricing}
    globalThis.cardResult=card({id:'test-art',name:'Test',cat:'Oil'});
    globalThis.priceResult=priceInfo();`, context);
  assert.match(context.cardResult, /From \$95\.01/);
  assert.ok(Math.abs(context.priceResult.subtotal - 285.03) < 1e-9);
  assert.equal(context.priceResult.discount, 65.02);
  assert.ok(Math.abs(context.priceResult.total - 220.01) < 1e-9);
});

test('source drift fails precisely instead of performing a broad destructive replacement', () => {
  for (const source of [inlineScript.replace('const frameLabels=', 'const renamedLabels='),
    inlineScript.replace('From $89', 'From $90'), `${inlineScript}<span>From $89</span>`]) {
    assert.throws(() => transformStorefrontScript(source), /Storefront catalog source changed/);
  }
});

test('gallery FAQ uses the shared current questions and dynamic shipping without independent retail prices', async () => {
  const gallery = await readFile(new URL('gallery-client.js', projectRoot), 'utf8');
  const helpers = gallery.slice(gallery.indexOf('  function shippingPolicyCopy()'), gallery.indexOf('  home = function ()'));
  const assignment = gallery.match(/^  infoCopy\.FAQ = .*;$/m)?.[0];
  assert.match(assignment, /storefrontFaq\(\)\.map/);
  assert.doesNotMatch(helpers, /\$\d+/);
  const settings = { standardShippingCents: 1745, freeShippingThresholdCents: 12345 };
  const context = { catalog: () => ({ settings }), infoCopy: {},
    centsValid: value => Number.isSafeInteger(value) && value >= 0,
    cartMoney: value => '$' + (value / 100).toFixed(2) };
  runInNewContext(`${helpers}\n${assignment}\nglobalThis.questions = storefrontFaq().map(([question]) => question);`, context);
  assert.deepEqual(Array.from(context.questions), [
    'Can I see my artwork before purchasing?', 'What kind of photo should I upload?',
    'Does my artwork come framed and ready to hang?', 'When will my order arrive?',
    'How much does shipping cost?', 'Do you ship internationally?', 'What is your return policy?',
  ]);
  assert.equal(context.infoCopy.FAQ.length, 7);
  assert.match(context.infoCopy.FAQ[4], /Standard shipping is \$17\.45\. Orders of \$123\.45 or more ship free/);
  settings.standardShippingCents = null;
  runInNewContext(assignment, context);
  assert.match(context.infoCopy.FAQ[4], /Shipping costs are shown in your bag when available/);
  assert.doesNotThrow(() => new Script(gallery));
});