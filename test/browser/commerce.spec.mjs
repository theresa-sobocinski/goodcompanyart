import { test, expect } from '@playwright/test';

// Frontend contract fixtures only. No real Stripe sandbox, payment, supplier,
// storage, tax calculation, webhook, or manufacturing is exercised here.
const uuid = index => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8WQAAAAASUVORK5CYII=';
const eventsAllowed = ['cart_viewed', 'cart_restored', 'begin_checkout', 'checkout_abandoned', 'gallery_viewed', 'product_viewed', 'size_selected', 'frame_selected', 'bundle_builder_opened', 'upsell_clicked'];

async function fixture(page, { verified = true, shippingVerified = true, bundles = true, specifications = true, populated = true,
  standardShippingCents = 1250, freeShippingThresholdCents = 30000 } = {}) {
  const specs = { paperType: 'Approved matte paper', printWidthInches: 12, printHeightInches: 16, frameMaterial: 'Approved wood', frameFinish: 'Natural', physicalMatIncluded: false, frameOuterWidthInches: 13, frameOuterHeightInches: 17, printingMethod: 'Approved pigment printing', glazingMaterial: 'Approved acrylic', hangingHardware: 'Approved hanger', productionEstimate: '5–7 business days', shippingInformation: 'Verified US shipping policy', returnInformation: 'Contact support for damaged prints.' };
  await page.route('**/product-catalog.js', async route => {
    const response = await route.fetch();
    const overrides = { verified, specifications: specifications ? specs : null,
      settings: { bundlePrices: bundles ? [{ size: '12 × 16', frameTier: 'standard', quantity: 2, priceCents: 16000 }, { size: '12 × 16', frameTier: 'standard', quantity: 3, priceCents: 23000 }] : [], standardShippingCents, freeShippingThresholdCents, shippingVerified } };
    await route.fulfill({ response, body: `${await response.text()}\n;((base, options) => { globalThis.goodcompanyCatalog = { ...base, settings: options.settings, variants: base.variants.map((variant, index) => ({ ...variant, id: 'variant-' + index, priceCents: variant.size === '12 × 16' ? 8900 : 12900, purchasingVerified: options.verified && variant.frame !== 'dark', supplierMappingVerified: options.verified && variant.frame !== 'dark', available: options.verified && variant.frame !== 'dark', productSpecifications: options.specifications })) }; })(globalThis.goodcompanyCatalog, ${JSON.stringify(overrides)});` });
  });
  const cart = { id: uuid(1), revision: 0, currency: 'usd', items: [], subtotalCents: 0, discountCents: 0, totalCents: 0, estimatedTotalCents: 0, shippingCents: shippingVerified ? 1250 : null, shippingVerified, freeShippingRemainingCents: shippingVerified ? 30000 : null, taxCents: null, notices: [], bundleSuggestions: [], digitalAddonPriceCents: null };
  const gallery = { pets: [{ id: uuid(2), name: 'Miso' }, { id: uuid(3), name: 'Pippin' }], photos: [{ id: uuid(4), pet_id: uuid(2), validation_status: 'valid', thumbnailUrl: image }, { id: uuid(5), pet_id: uuid(3), validation_status: 'valid', thumbnailUrl: image }], artworks: [], activePetId: uuid(2), persistentCart: cart,
    templates: ['oil-0', 'character-0', 'sketchbook-0', 'character-1'].map((designId, index) => ({ designId, name: `Design ${index}`, styleName: designId.split('-')[0], styleId: designId.split('-')[0], sampleUrl: image, themes: [] })) };
  for (const [index, designId] of ['oil-0', 'character-0', 'sketchbook-0', 'oil-0', 'character-1'].entries()) gallery.artworks.push({ id: uuid(10 + index), artworkVersionId: uuid(20 + index), pet_id: index === 1 ? uuid(3) : uuid(2), pet_photo_id: index === 1 ? uuid(5) : uuid(4), design_id: designId, ...(designId === 'oil-0' ? { prompt_version: 'lifestyle-martini-v1' } : {}), generation_status: 'ready', regeneration_index: index === 3 ? 1 : 0, previewUrl: `${image}#version-${index}` });
  const calls = { mutations: [], events: [], generates: [], checkout: [], orders: 0, sessions: 0, cartReads: 0 };
  const controls = { drops: 0, conflict: false, reject: false, mutationGate: null, orderGate: null, orderStatus: 200, sessionOrder: null, order: null };
  const recalculate = () => {
    cart.subtotalCents = cart.items.reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0);
    cart.totalCents = cart.subtotalCents - cart.discountCents;
    if (cart.shippingVerified) { cart.shippingCents = cart.totalCents >= freeShippingThresholdCents ? 0 : standardShippingCents; cart.freeShippingRemainingCents = Math.max(0, freeShippingThresholdCents - cart.totalCents); cart.estimatedTotalCents = cart.totalCents + cart.shippingCents; }
    else { cart.shippingCents = null; cart.estimatedTotalCents = null; cart.freeShippingRemainingCents = null; }
  };
  const addItem = (artwork, item = {}) => {
    const result = { id: uuid(100 + cart.items.length), artworkId: artwork.id, artworkVersionId: artwork.artworkVersionId, productId: artwork.design_id, petId: artwork.pet_id, photoId: artwork.pet_photo_id, petName: gallery.pets.find(pet => pet.id === artwork.pet_id).name, previewUrl: artwork.previewUrl, size: '12 × 16', frame: 'oak', quantity: 1, unitPriceCents: 8900, available: true, artworkAvailable: true, digitalAddon: false, ...item };
    cart.items.push(result); recalculate(); return result;
  };
  if (populated) addItem(gallery.artworks[2]);
  const receipts = new Map();
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path.startsWith('/api/analytics/')) return route.continue();
    const body = request.method() === 'GET' ? null : request.postDataJSON();
    let result;
    if (path === '/api/gallery') result = gallery;
    else if (path === '/api/gallery/events') {
      expect(Object.keys(body)).toEqual(['event']); expect(eventsAllowed).toContain(body.event);
      calls.events.push(body); result = { saved: true };
    } else if (path === '/api/gallery/cart' && request.method() === 'GET') { calls.cartReads++; result = cart; }
    else if (path === '/api/gallery/cart') {
      calls.mutations.push(body); await controls.mutationGate;
      if (controls.reject) { controls.reject = false; return route.fulfill({ status: 409, json: { error: 'Bundle approval unavailable', code: 'bundle_unavailable' } }); }
      if (!receipts.has(body.mutationId) && controls.conflict) { controls.conflict = false; cart.revision++; return route.fulfill({ status: 409, json: { code: 'revision_conflict', error: 'Bag changed', cart } }); }
      if (!receipts.has(body.mutationId)) {
        expect(body.revision).toBe(cart.revision);
        expect(body.mutationId).toMatch(/^[0-9a-f-]{36}$/);
        expect(['add_bundle', 'add', 'update', 'remove']).toContain(body.type);
        if (body.type === 'add_bundle' || body.type === 'add') {
          const items = body.type === 'add_bundle' ? body.items : [body.item];
          expect(items).toHaveLength(body.type === 'add_bundle' ? items[0].bundle === 'duo' ? 2 : 3 : 1);
          for (const item of items) {
            expect(Object.keys(item).sort()).toEqual(['artworkId', 'artworkVersionId', ...(body.type === 'add_bundle' ? ['bundle'] : []), 'digitalAddon', 'frame', 'quantity', 'size'].sort());
            expect(item.quantity).toBe(1); expect(item.digitalAddon).toBe(false);
            const artwork = gallery.artworks.find(artwork => artwork.id === item.artworkId);
            expect(item.artworkVersionId).toBe(artwork.artworkVersionId); addItem(artwork, item);
          }
          if (body.type === 'add_bundle') cart.discountCents += items.length === 2 ? 1800 : 3700;
        } else if (body.type === 'remove') cart.items = cart.items.filter(item => item.id !== body.itemId);
        else Object.assign(cart.items.find(item => item.id === body.itemId), body.item);
        cart.revision++; recalculate(); receipts.set(body.mutationId, structuredClone(cart));
      }
      result = receipts.get(body.mutationId);
      if (controls.drops-- > 0) return route.abort('failed');
    } else if (path === '/api/create-checkout-session') {
      calls.checkout.push(body); return route.fulfill({ status: 503, json: { error: 'Fixture checkout unavailable' } });
    } else if (path === '/api/checkout-session') {
      expect(request.method()).toBe('GET');
      calls.sessions++; await controls.orderGate;
      result = { paymentStatus: controls.sessionOrder?.paymentStatus || 'unpaid', orderStatus: controls.sessionOrder?.paymentStatus === 'paid' ? 'paid' : 'pending', order: controls.sessionOrder };
    } else if (path.startsWith('/api/orders/')) {
      expect(request.method()).toBe('GET');
      calls.orders++; await controls.orderGate;
      if (controls.orderStatus !== 200) return route.fulfill({ status: controls.orderStatus, json: { error: 'Order unavailable' } });
      result = { order: controls.order };
    } else if (path === '/api/gallery/logout') {
      cart.items = []; cart.id = uuid(99); cart.revision = 0; recalculate();
      Object.assign(gallery, { pets: [], photos: [], artworks: [], activePetId: null }); result = { cart };
    } else if (path === '/api/gallery/generate') { calls.generates.push(body); result = { queued: true }; }
    else throw new Error(`Unexpected frontend fixture request: ${request.method()} ${path}`);
    await route.fulfill({ json: result });
  });
  const order = { id: uuid(500), orderNumber: 'GC-500', paymentStatus: 'paid', fulfillmentStatus: 'awaiting_review', items: [{ previewUrl: `${image}#purchased`, designName: 'Purchased design', petName: 'Miso', frame: 'oak', size: '12 × 16', quantity: 1, unitPriceCents: 8900, linePayableCents: 8000, printWidthInches: 12, printHeightInches: 16 }], subtotalCents: 8900, discountCents: 900, shippingCents: 1250, taxCents: 640, totalCents: 9890, shippingAddress: { name: 'Fixture Guest', line1: '123 Example Street', city: 'Example', state: 'CA', postalCode: '90210', country: 'US' }, productionEstimate: '5–7 business days', deliveryEstimate: 'Pending review', supportEmail: 'support@example.test', internalCostCents: 1234, supplierUrl: 'https://private.example.test/costs' };
  controls.order = order;
  return { gallery, cart, calls, controls, order, recalculate };
}

async function visit(page, url = '/') {
  await page.addInitScript(() => { window.__GOODCOMPANY_ARTWORK_SETS_ENABLED = true; });
  await page.goto(url); await page.waitForFunction(() => Boolean(window.goodcompanyGallery)); await page.evaluate(() => window.goodcompanyGallery.ready);
}
async function builder(page) {
  await page.locator('.footer [data-gallery]').click();
  await page.locator('.gallery-duo-intro [data-open-builder]').click();
  await page.locator('#allSetPets').check();
}
async function select(page, ids) { for (const id of ids) await page.locator(`[data-set-artwork="${uuid(id)}"]`).check(); }
async function flush(page) { await page.evaluate(() => window.goodcompanyGallery.flushCart()); }

const previewFinishes = ['oak', 'black', 'white', 'dark', 'metal-white', 'metal-black', 'metal-silver', 'metal-gold'];
const previewSizes = ['9 × 12', '12 × 16', '18 × 24'];
// White paper is part of this artwork, not a mat to be removed.
const portraitPreview = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><path fill="white" d="M0 0h300v400H0z"/><path fill="#16713d" d="M0 200h300v200H0z"/><circle cx="150" cy="170" r="65" fill="#1b1b1b"/></svg>');

async function expectNoMatPreviews(locator) {
  const previews = await locator.evaluateAll(frames => frames.map(frame => {
    const opening = frame.querySelector('.mat');
    const image = opening.querySelector('img');
    const rect = opening.getBoundingClientRect();
    const imageRect = image.getBoundingClientRect();
    const style = getComputedStyle(opening);
    const frameStyle = getComputedStyle(frame);
    return {
      padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
      background: style.backgroundColor, shadow: style.boxShadow,
      ratio: rect.width / rect.height, fit: getComputedStyle(image).objectFit,
      edgeDelta: Math.max(Math.abs(rect.left - imageRect.left), Math.abs(rect.top - imageRect.top), Math.abs(rect.right - imageRect.right), Math.abs(rect.bottom - imageRect.bottom)),
      framePadding: parseFloat(frameStyle.paddingTop), frameShadow: frameStyle.boxShadow,
      source: image.getAttribute('src'),
    };
  }));
  expect(previews.length).toBeGreaterThan(0);
  for (const preview of previews) {
    expect(preview.padding).toEqual(['0px', '0px', '0px', '0px']);
    expect(preview.background).toBe('rgba(0, 0, 0, 0)');
    expect(preview.shadow).toBe('none');
    expect(preview.ratio).toBeCloseTo(3 / 4, 2);
    expect(preview.fit).toBe('contain');
    expect(preview.edgeDelta).toBeLessThan(0.15);
    expect(preview.framePadding).toBeGreaterThan(0);
    expect(preview.frameShadow).not.toBe('none');
  }
  return previews;
}

test('no-mat product previews preserve artwork across all eight finishes and three sizes', async ({ page }) => {
  const { gallery } = await fixture(page, { populated: false });
  gallery.artworks.filter(artwork => artwork.design_id === 'oil-0').forEach(artwork => { artwork.previewUrl = portraitPreview; });
  // Model a customer's current design selection after the one-time release
  // reset; a fresh browser intentionally starts this design on its sample.
  await page.addInitScript(photoId => {
    localStorage.setItem('goodcompany-martini-v1', 'true');
    localStorage.setItem('goodcompany-design-photos', JSON.stringify({ 'oil-0': photoId }));
  }, uuid(4));
  await visit(page);
  await page.locator('[data-product="oil-0"]').first().click();
  for (const size of previewSizes) {
    await page.locator(`[data-size="${size}"]`).click();
    for (const finish of previewFinishes) {
      await page.locator(`[data-frame="${finish}"]`).click();
      const main = page.locator('.gc-product-print .frame');
      await expect(main).toHaveClass(new RegExp(finish));
      const previews = await expectNoMatPreviews(page.locator('.gc-product-gallery .frame'));
      expect(previews.every(preview => preview.source === portraitPreview)).toBe(true);
    }
  }
});

test('no-mat cart thumbnails preserve each purchased artwork for all finish and size combinations', async ({ page }) => {
  const { cart, recalculate } = await fixture(page);
  const original = cart.items[0];
  cart.items = previewSizes.flatMap((size, sizeIndex) => previewFinishes.map((frame, finishIndex) => ({
    ...original, id: uuid(100 + sizeIndex * 8 + finishIndex), size, frame, previewUrl: portraitPreview,
  })));
  recalculate();
  await visit(page); await page.locator('#bag').click();
  await expect(page.locator('#cartItems .frame')).toHaveCount(24);
  const previews = await expectNoMatPreviews(page.locator('#cartItems .frame'));
  expect(previews.every(preview => preview.source === portraitPreview)).toBe(true);
});

test('homepage retains the original cover scene with no-mat artwork and collection previews', async ({ page }) => {
  await fixture(page, { populated: false });
  await visit(page);
  await expect(page.locator('.hero-room')).toHaveAttribute('src', '/artwork/desktop-dog-no-mat-v1.webp');
  await expect(page.locator('.gc-quality-image > img')).toHaveAttribute('src', '/artwork/desktop-dog-no-mat-v1.webp');
  await expect(page.locator('.hero-transformation .gc-room, .gc-quality-image .gc-room')).toHaveCount(0);
  await expect.poll(() => page.locator('.hero-room').evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator('.hero-room')).toHaveAttribute('srcset', /desktop-dog-no-mat-v1-960-v1\.webp 960w/);
  expect(await page.locator('.hero-room').evaluate(image => new URL(image.currentSrc).pathname)).toMatch(/^\/artwork\/display\/desktop-dog-no-mat-v1-/);
  await expectNoMatPreviews(page.locator('#app .frame'));
  await visit(page, '/?collection=Character');
  await expectNoMatPreviews(page.locator('.gc-collection-grid .frame'));
});

test('single artwork retains color swatches and add to bag while Duo stays optional', async ({ page }) => {
  const { gallery, calls } = await fixture(page, { populated: false });
  await visit(page);
  await page.locator('nav [data-shop]').first().click();
  await page.locator('[data-product="oil-0"]').first().click();
  await expect(page.locator('.finish-option')).toHaveCount(8);
  await expect(page.locator('.finish-option .finish-photo img')).toHaveCount(8);
  await expect(page.locator('.commerce-frames')).toHaveCount(0);
  await expect(page.locator('.commerce-builder')).toHaveCount(0);
  await expect(page.locator('#add')).toBeEnabled();
  await page.locator('[data-frame="metal-gold"]').click();
  await expect(page.locator('[data-frame="metal-gold"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-frame="metal-gold"] .finish-check')).toBeVisible();
  await expect(page.locator('.detail-grid > .stage .frame')).toHaveClass(/metal-gold/);
  await expect(page.locator('.detail-grid > .stage img')).toHaveAttribute('src', gallery.artworks[0].previewUrl);
  await page.locator('#add').click(); await flush(page);
  expect(calls.mutations[0]).toMatchObject({ type: 'add', item: { artworkId: uuid(10), frame: 'metal-gold' } });
  await page.locator('[data-close="cart"]').click();
  await page.locator('.footer [data-gallery]').click();
  await expect(page.locator('.commerce-builder')).toHaveCount(0);
  await expect(page.locator('[data-set-artwork]')).toHaveCount(0);
  await page.locator('.gallery-duo-intro [data-open-builder]').click();
  await expect(page.locator('.commerce-builder')).toBeVisible();
  await page.locator('[data-close-builder]').click();
  await expect(page.locator('.commerce-builder')).toHaveCount(0);
  expect(calls.generates).toHaveLength(0);
});

test('cart size and frame dropdown chevrons are vertically centered', async ({ page }) => {
  await fixture(page, { populated: true });
  await visit(page);
  await page.locator('#bag').click();
  const selects = page.locator('#cart .cart-options select');
  await expect(selects).toHaveCount(2);
  await expect(selects.first()).toHaveCSS('appearance', 'none');
  await expect(selects.first()).toHaveCSS('background-position-y', '50%');
  await expect(selects.nth(1)).toHaveCSS('background-position-y', '50%');
});

test('mixed-pet Duo previews exact versions and atomically appends to the existing bag', async ({ page }) => {
  const { calls, cart, gallery } = await fixture(page); const retained = structuredClone(cart.items[0]);
  await visit(page); await builder(page); await select(page, [13, 11]);
  await expect(page.locator('[data-set-wall] figure')).toHaveCount(2);
  await expect(page.locator('[data-set-wall]')).toContainText('Pippin');
  await expect(page.locator('[data-set-wall]')).toContainText('Version 2');
  await expect(page.locator('.commerce-builder')).toContainText('$160.00 for 2 pieces · Save $18.00');
  await page.locator('#setFrame').selectOption('black');
  await expect(page.locator('[data-set-wall] .frame.black')).toHaveCount(2);
  await page.locator('[data-add-set]').click(); await flush(page);
  expect(calls.mutations).toHaveLength(1); expect(calls.mutations[0].type).toBe('add_bundle');
  expect(calls.mutations[0].items.map(item => [item.artworkId, item.artworkVersionId])).toEqual([13, 11].map(id => [uuid(id), gallery.artworks.find(artwork => artwork.id === uuid(id)).artworkVersionId]));
  expect(calls.mutations[0].items.every(item => item.bundle === 'duo' && item.frame === 'black')).toBe(true);
  expect(cart.items).toHaveLength(3); expect(cart.items[0]).toEqual(retained); expect(calls.generates).toHaveLength(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('Gallery has a three-piece cap and configuration-specific approved savings', async ({ page }) => {
  const { calls } = await fixture(page);
  await visit(page); await builder(page); await page.locator('#setQuantity').selectOption('3'); await select(page, [10, 11, 12]);
  await page.locator(`[data-set-artwork="${uuid(14)}"]`).click();
  await expect(page.locator(`[data-set-artwork="${uuid(14)}"]`)).not.toBeChecked();
  await expect(page.locator('[data-set-wall] figure')).toHaveCount(3);
  await expect(page.locator('.commerce-builder')).toContainText('Save $37.00');
  await page.locator('#setSize').selectOption('18 × 24');
  await expect(page.locator('[data-add-set]')).toBeDisabled(); await expect(page.locator('.commerce-builder')).not.toContainText('Save $37.00');
  await page.locator('#setSize').selectOption('12 × 16'); await page.locator('[data-add-set]').click(); await flush(page);
  expect(calls.mutations[0].items.every(item => item.bundle === 'gallery3')).toBe(true); expect(calls.generates).toHaveLength(0);
});

test('double-click atomic add and queued quantity edits serialize without replacing retained artwork', async ({ page }) => {
  const { calls, controls, cart } = await fixture(page); let release;
  controls.mutationGate = new Promise(resolve => { release = resolve; });
  const retained = structuredClone(cart.items[0]);
  await visit(page); await builder(page); await select(page, [10, 11]);
  await page.evaluate(() => { const button = document.querySelector('[data-add-set]'); button.click(); button.click(); document.querySelector('[data-qty$=",1"]').click(); });
  await expect.poll(() => calls.mutations.length).toBe(1);
  await expect(page.locator('#cartItems [data-cart-item]')).toHaveCount(3);
  await expect(page.locator('#cartItems img').first()).toHaveAttribute('src', retained.previewUrl);
  release(); controls.mutationGate = null; await flush(page);
  expect(calls.mutations.map(body => [body.type, body.revision])).toEqual([['add_bundle', 0], ['update', 1]]);
  expect(cart.items).toHaveLength(3); expect(cart.items[0]).toMatchObject({ artworkVersionId: retained.artworkVersionId, previewUrl: retained.previewUrl, quantity: 2 });
});

test('atomic lost responses persist a price-free receipt and replay unchanged after reload', async ({ page }) => {
  const { calls, controls, cart } = await fixture(page); controls.drops = 2;
  await visit(page); await builder(page); await select(page, [10, 11]); await page.locator('[data-add-set]').click();
  await expect(page.locator('[data-cart-refresh]')).toContainText('Retry saving bag');
  expect(calls.mutations).toHaveLength(2); expect(calls.mutations[1]).toEqual(calls.mutations[0]);
  const receipt = await page.evaluate(() => JSON.parse(sessionStorage.getItem('goodcompany-pending-mutation')));
  expect(receipt.body).toEqual(calls.mutations[0]); expect(JSON.stringify(receipt)).not.toMatch(/price|previewUrl|data:image|shippingAddress/);
  await page.reload(); await page.waitForFunction(() => Boolean(window.goodcompanyGallery)); await page.evaluate(() => window.goodcompanyGallery.ready);
  expect(await page.evaluate(() => window.goodcompanyGallery.savingBlocked())).toBe(true);
  await page.evaluate(() => window.goodcompanyGallery.refreshCart());
  expect(calls.mutations[2]).toEqual(calls.mutations[0]); expect(cart.items).toHaveLength(3);
  expect(await page.evaluate(() => sessionStorage.getItem('goodcompany-pending-mutation'))).toBeNull();
});

test('atomic conflict rebases once and rejected bundles do not partially add or erase selections', async ({ page }) => {
  const { controls, calls, cart } = await fixture(page); controls.reject = true;
  await visit(page); await builder(page); await select(page, [10, 11]); await page.locator('[data-add-set]').click();
  await expect(page.locator('[data-set-wall] figure')).toHaveCount(2); expect(cart.items).toHaveLength(1);
  await page.locator('[data-close="cart"]').click();
  controls.conflict = true; await page.locator('[data-add-set]').click(); await flush(page);
  expect(calls.mutations).toHaveLength(3); expect(calls.mutations[2].items).toEqual(calls.mutations[1].items);
  expect(calls.mutations[2].mutationId).not.toBe(calls.mutations[1].mutationId); expect(calls.mutations[2].revision).toBe(calls.mutations[1].revision + 1);
  expect(cart.items).toHaveLength(3);
});

test('unverified variants/specifications and bundles remain browsable but cannot be purchased', async ({ page }) => {
  const { gallery, calls } = await fixture(page, { verified: false, bundles: false, shippingVerified: false });
  gallery.artworks.find(artwork => artwork.design_id === 'character-1').prompt_version = 'character-boop-v1';
  await page.addInitScript(() => localStorage.setItem('goodcompany-boop-v1', 'true'));
  await visit(page); await page.locator('nav [data-shop]').first().click();
  await expect(page.locator('.product').first()).toBeVisible(); await expect(page.locator('#app')).not.toContainText('$219');
  await page.locator('[data-product="character-1"]').first().click();
  await expect(page.locator('#add')).toBeDisabled(); await expect(page.locator('.product-details')).toContainText('awaiting supplier verification');
  await expect(page.locator('.detail-info > .price')).toHaveText('$89.00');
  await expect(page.locator('#add')).toHaveText('Add to bag — $89.00');
  await expect(page.locator('.detail-info')).not.toContainText('230 gsm'); await expect(page.locator('.detail-info')).not.toContainText('$7.50');
  await page.locator('[data-frame="black"]').click();
  await expect(page.locator('.detail-info > .price')).toHaveText('$89.00');
  await page.locator('[data-size="18 × 24"]').click();
  await expect(page.locator('.detail-info > .price')).toHaveText('$129.00');
  await expect(page.locator('#add')).toHaveText('Add to bag — $129.00');
  await expect(page.locator('#add')).toBeDisabled();
  await page.locator('#bag').click();
  await expect(page.locator('#cartBottom')).toContainText('Awaiting verification'); await expect(page.locator('#cartBottom')).toContainText('Pending shipping');
  await expect(page.locator('#cartBottom')).not.toContainText('qualify for free shipping'); await expect(page.locator('#goCheckout')).toBeDisabled();
  await page.evaluate(() => window.goodcompanyStripe.startCheckout()); expect(calls.checkout).toHaveLength(0); expect(calls.mutations).toHaveLength(0); expect(calls.generates).toHaveLength(0);
});

test('product pricing remains visible before a preview and never displays invalid amounts', async ({ page }) => {
  const { gallery, calls } = await fixture(page, { verified: false, populated: false });
  gallery.pets = []; gallery.photos = []; gallery.artworks = []; gallery.activePetId = null;
  await visit(page, '/?product=character-1');
  await expect(page.locator('.detail-info > .price')).toHaveText('$89.00');
  await expect(page.locator('#add')).toBeDisabled();
  await page.evaluate(() => {
    const base = window.goodcompanyCatalog;
    window.goodcompanyCatalog = { ...base, variants: base.variants.map(variant => ({ ...variant,
      priceCents: variant.size === '12 × 16' && variant.frame === 'oak' ? null : variant.priceCents })) };
    window.goodcompanyStore.render();
  });
  await expect(page.locator('.detail-info > .price')).toHaveText('From $89.00');
  await expect(page.locator('#add')).toHaveText('Preview your artwork to add to bag');
  await page.evaluate(() => {
    const base = window.goodcompanyCatalog;
    window.goodcompanyCatalog = { ...base, variants: base.variants.map((variant, index) => ({ ...variant,
      priceCents: [null, -1, NaN, Infinity, 1.5][index % 5] })) };
    window.goodcompanyStore.render();
  });
  await expect(page.locator('.detail-info > .price')).toBeEmpty();
  await expect(page.locator('#add')).toBeDisabled();
  expect(calls.mutations).toHaveLength(0); expect(calls.checkout).toHaveLength(0);
});

test('product price follows an unavailable finish without enabling purchase', async ({ page }) => {
  const { gallery, calls } = await fixture(page, { populated: false });
  gallery.artworks.find(artwork => artwork.design_id === 'character-1').prompt_version = 'character-boop-v1';
  await page.addInitScript(() => localStorage.setItem('goodcompany-boop-v1', 'true'));
  await visit(page, '/?product=character-1');
  await expect(page.locator('.detail-info > .price')).toHaveText('$89.00');
  await expect(page.locator('#add')).toBeEnabled();
  await page.evaluate(() => {
    const base = window.goodcompanyCatalog;
    window.goodcompanyCatalog = { ...base, variants: base.variants.map(variant => ({ ...variant,
      priceCents: variant.frame === 'dark' ? 9900 : variant.priceCents })) };
  });
  await page.locator('[data-frame="dark"]').click();
  await expect(page.locator('.detail-info > .price')).toHaveText('$99.00');
  await expect(page.locator('#add')).toHaveText('Add to bag — $99.00');
  await expect(page.locator('#add')).toBeDisabled();
  expect(calls.mutations).toHaveLength(0); expect(calls.checkout).toHaveLength(0);
});

test('verified specs are literal, missing fields stay unknown, version selection survives configuration changes', async ({ page }) => {
  const { calls, gallery } = await fixture(page);
  await page.addInitScript(() => { window.__GOODCOMPANY_ARTWORK_MANAGEMENT_ENABLED = true; localStorage.setItem('goodcompany-martini-v1', 'true'); });
  await visit(page); await page.locator('nav [data-shop]').first().click(); await page.locator('[data-product="oil-0"]').first().click();
  await expect(page.locator('.product-details')).toContainText('Approved matte paper'); await expect(page.locator('.product-details')).not.toContainText('Physical mat included');
  await page.locator('#artworkVersion').selectOption(uuid(13)); await page.locator('[data-size="18 × 24"]').click(); await page.locator('[data-frame="black"]').click();
  await expect(page.locator('#artworkVersion')).toHaveValue(uuid(13)); await expect(page.locator('.gc-product-print .stage img')).toHaveAttribute('src', gallery.artworks[3].previewUrl);
  await page.reload(); await page.waitForFunction(() => Boolean(window.goodcompanyGallery)); await page.evaluate(() => window.goodcompanyGallery.ready);
  await expect(page.locator('#artworkVersion')).toHaveValue(uuid(13));
  await page.evaluate(() => { const base = window.goodcompanyCatalog; window.goodcompanyCatalog = { ...base, variants: base.variants.map(variant => ({ ...variant, productSpecifications: { paperType: '<img src=x onerror="window.specXss=1">', physicalMatIncluded: false } })) }; window.goodcompanyStore.render(); });
  await expect(page.locator('.product-details')).toContainText('<img src=x'); await expect(page.locator('.product-details')).toContainText('Awaiting supplier verification');
  await expect(page.locator('.product-details img')).toHaveCount(0); expect(await page.evaluate(() => window.specXss)).toBeUndefined();
  await page.locator('#add').click(); await flush(page); expect(calls.mutations[0].item.artworkVersionId).toBe(uuid(23)); expect(calls.generates).toHaveLength(0);
});

test('product breadcrumb and related artwork align with the photo grid', async ({ page }) => {
  await fixture(page);
  await visit(page, '/?product=sketchbook-0');
  const grid = await page.locator('.detail-grid.gc-portrait-detail').boundingBox();
  for (const selector of ['.section > .crumb', '.section > .section-title', '.section > .products']) {
    const bounds = await page.locator(selector).boundingBox();
    expect(Math.abs(bounds.x - grid.x)).toBeLessThan(1);
    expect(Math.abs(bounds.width - grid.width)).toBeLessThan(1);
  }
});

test('footer Shop collections omit the saved gallery banner', async ({ page }) => {
  await fixture(page);
  await visit(page);
  for (const category of ['Character', 'Sketchbook', 'Lifestyle']) {
    await page.locator(`.footer [data-shop="${category}"]`).click();
    await expect(page.locator('#app .petbar')).toHaveCount(0);
    await expect(page.locator('#app')).not.toContainText('Choose a design to preview with your saved photo.');
    await expect(page.locator('#app .product').first()).toBeVisible();
  }
});

test('renewed artwork previews replace pending URLs and preserve decoded pixels', async ({ page }) => {
  const { gallery } = await fixture(page, { populated: false });
  await page.addInitScript(() => { localStorage.setItem('goodcompany-martini-v1', 'true'); });
  gallery.artworks[0].previewUrl = '/preview-pending.webp';
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route('**/preview-pending.webp', async route => { await pending; await route.fulfill({ status: 403 }); });
  await visit(page);
  const holder = page.locator('.gc-home-artwork-card [data-product="oil-0"] .generated-artwork-image');
  await expect(holder).not.toHaveClass(/is-loaded/);
  gallery.artworks[0].previewUrl = image;
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await expect(holder).toHaveClass(/is-loaded/);
  await expect(holder.locator('img')).toHaveAttribute('src', image);
  await page.evaluate(() => { window.previewNode = document.querySelector('.gc-home-artwork-card [data-generated-preview]'); window.goodcompanyStore.render(); });
  expect(await page.evaluate(() => window.previewNode === document.querySelector('.gc-home-artwork-card [data-generated-preview]'))).toBe(true);
  release();
});

test('selected print size scales the product preview', async ({ page }) => {
  await fixture(page);
  await visit(page);
  await page.locator('nav [data-shop]').first().click();
  await page.locator('[data-product="oil-0"]').first().click();
  const previewFrame = page.locator('.gc-product-scene .gc-product-print > .stage > .frame');
  for (const view of ['artwork', 'room']) {
    await page.locator(`[data-product-view="${view}"]`).click();
    const widths = [];
    for (const size of ['9 × 12', '12 × 16', '18 × 24']) {
      await page.getByRole('button', { name: size, exact: true }).click();
      await expect(page.getByRole('button', { name: size, exact: true })).toHaveAttribute('aria-pressed', 'true');
      widths.push((await previewFrame.boundingBox()).width);
    }
    expect(widths[0] / widths[2]).toBeCloseTo(0.5, 1);
    expect(widths[1] / widths[2]).toBeCloseTo(2 / 3, 1);
  }
  await page.locator('[data-frame="black"]').click();
  await expect(previewFrame).toHaveClass(/black/);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('product information follows verified selections and shipping follows the bag', async ({ page }) => {
  const { cart, recalculate } = await fixture(page, { standardShippingCents: 695, freeShippingThresholdCents: 9900 });
  await visit(page);
  await expect(page.locator('.gc-home-faq')).toContainText('Standard shipping is $6.95. Orders of $99 or more ship free.');
  await page.locator('nav [data-shop]').first().click(); await page.locator('[data-product="oil-0"]').first().click();
  await page.evaluate(() => {
    const base = window.goodcompanyCatalog;
    window.goodcompanyCatalog = { ...base, variants: base.variants.map(variant => ({ ...variant,
      productSpecifications: { ...variant.productSpecifications,
        frameMaterial: variant.frame === 'black' ? 'Metal' : 'Oak', frameFinish: variant.frame === 'black' ? 'Black' : 'Natural',
        frameOuterWidthInches: variant.size === '18 × 24' ? 20 : 13, frameOuterHeightInches: variant.size === '18 × 24' ? 26 : 17,
        frameWidthInches: variant.frame === 'black' ? 0.5 : 0.75, frameDepthInches: 1,
        physicalMatIncluded: variant.frame === 'black', matSpecifications: 'White archival mat',
        framedReadyToHang: true, hangingHardware: 'hanging hardware attached', wallFixingsIncluded: false } })) };
    window.goodcompanyStore.render();
  });
  const sections = page.locator('.product-details details');
  await expect(sections.locator('summary')).toHaveText(['Materials & quality', 'Dimensions', 'Hanging & care', 'Shipping & returns']);
  for (const section of await sections.all()) await expect(section).not.toHaveAttribute('open', '');
  await expect(page.locator('.gc-purchase-reassurance')).toContainText('Professionally framed & ready to hang');
  await expect(page.locator('[data-purchase-shipping]')).toHaveText('Free shipping on orders of $99 or more');
  await sections.nth(0).locator('summary').click(); await sections.nth(1).locator('summary').click();
  await expect(sections.nth(0)).toContainText('Oak · Natural'); await expect(sections.nth(0)).not.toContainText('White archival mat');
  await expect(sections.nth(1)).toContainText('13 × 17 inches');
  await page.locator('[data-frame="black"]').click();
  await expect(sections.nth(0)).toHaveAttribute('open', ''); await expect(sections.nth(1)).toHaveAttribute('open', '');
  await expect(sections.nth(0)).toContainText('Metal · Black'); await expect(sections.nth(0)).toContainText('White archival mat');
  await expect(sections.nth(1)).toContainText('0.5 inches');
  await page.locator('[data-size="18 × 24"]').click(); await expect(sections.nth(1)).toContainText('20 × 26 inches');
  await sections.nth(2).locator('summary').click(); await expect(sections.nth(2)).toContainText('Wall fixings are not included.');
  await sections.nth(3).locator('summary').click(); await expect(sections.nth(3)).toContainText('Standard shipping is $6.95. Orders of $99 or more ship free.');
  cart.items[0].quantity = 2; recalculate(); cart.revision++;
  await page.evaluate(() => window.goodcompanyGallery.refreshCart());
  await expect(page.locator('[data-purchase-shipping]')).toHaveText('Your bag qualifies for free shipping');
  cart.items[0].quantity = 1; cart.items[0].unitPriceCents = 9900; recalculate(); cart.revision++;
  await page.evaluate(() => window.goodcompanyGallery.refreshCart());
  await expect(page.locator('[data-purchase-shipping]')).toHaveText('Your bag qualifies for free shipping');
  await page.evaluate(() => {
    const base = window.goodcompanyCatalog;
    window.goodcompanyCatalog = { ...base, variants: base.variants.map(variant => ({ ...variant, supplierMappingVerified: false })) };
    window.goodcompanyStore.render();
  });
  await expect(sections.nth(1)).not.toContainText('Framed size');
  await expect(sections.nth(0)).not.toContainText('White archival mat');
  await expect(sections.nth(0)).toContainText('Awaiting supplier verification');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('an unavailable configuration can switch both size and frame without losing its retained version', async ({ page }) => {
  const { cart, calls } = await fixture(page); const retained = cart.items[0];
  retained.size = 'retired size'; retained.frame = 'retired frame'; retained.available = false;
  const identity = { artworkId: retained.artworkId, artworkVersionId: retained.artworkVersionId, previewUrl: retained.previewUrl };
  await visit(page); await page.locator('#bag').click();
  await expect(page.locator('#goCheckout')).toBeDisabled();
  await page.locator('[data-cart-configuration]').selectOption('8'); await flush(page);
  expect(calls.mutations[0]).toMatchObject({ type: 'update', itemId: retained.id, item: { size: '12 × 16', frame: 'oak' } });
  expect(cart.items[0]).toMatchObject(identity); expect(calls.generates).toHaveLength(0);
});

test('digital copy upsell below frames preserves optional selection', async ({ page }) => {
  const { gallery, cart } = await fixture(page, { bundles: false, standardShippingCents: 695, freeShippingThresholdCents: 9900 });
  gallery.sandbox = { enabled: true, webhookReady: true }; cart.sandbox = true;
  await visit(page, '/?product=oil-0');
  await expect(page.locator('.gc-digital-upsell')).toContainText('Add a digital copy');
  await expect(page.locator('.gc-digital-upsell')).toContainText('+$15');
  await expect(page.locator('[data-product-digital]')).not.toBeChecked();
  await page.locator('[data-product-digital]').check();
  await page.getByRole('button', { name: '18 × 24', exact: true }).click();
  await expect(page.locator('[data-product-digital]')).toBeChecked();
  await page.locator('[data-frame="metal-gold"]').click();
  await expect(page.locator('[data-product-digital]')).toBeChecked();
  await page.locator('[data-product-digital]').uncheck();
  await page.getByRole('button', { name: '12 × 16', exact: true }).click();
  await expect(page.locator('[data-product-digital]')).not.toBeChecked();
  await page.locator('[data-frame="oak"]').click();
  await expect(page.locator('[data-product-digital]')).not.toBeChecked();
});

test('Belly upload illustration is independent from its main preview', async ({ page }) => {
  const { gallery } = await fixture(page);
  gallery.pets = []; gallery.photos = []; gallery.artworks = []; gallery.activePetId = null;
  await visit(page, '/?product=character-0');
  await expect(page.locator('.gc-product-upload .gc-upload-art')).toHaveAttribute('src', '/artwork/belly-up-black-and-tan-dachshund.png');
  await expect.poll(() => page.locator('.gc-product-print img').evaluate(img => new URL(img.src).pathname)).toBe('/artwork/belly-example-v1.png');
});

test('Ink upload illustration is independent from its main preview', async ({ page }) => {
  const { gallery } = await fixture(page);
  gallery.pets = []; gallery.photos = []; gallery.artworks = []; gallery.activePetId = null;
  gallery.templates.find(template => template.designId === 'sketchbook-0').sampleUrl = '/artwork/ink-example-portrait-v3.png';
  await visit(page, '/?product=sketchbook-0');
  await expect(page.locator('.gc-product-upload .gc-upload-art')).toHaveAttribute('src', '/artwork/dachschund-after.png');
  await expect.poll(() => page.locator('.gc-product-print img').evaluate(img => new URL(img.src).pathname)).toBe('/artwork/ink-example-portrait-v3.png');
});

test('upload boxes preserve requested legacy illustrations separately from main previews', async ({ page }) => {
  const { gallery } = await fixture(page);
  gallery.pets = []; gallery.photos = []; gallery.artworks = []; gallery.activePetId = null;
  const samples = {
    'sketchbook-0': '/artwork/ink-example-portrait-v3.png',
    'sketchbook-1': '/artwork/study-pug-example-v2.png',
    'sketchbook-2': '/artwork/rouge-example-v1.png',
    'character-1': '/artwork/boop-example-v1.png',
    'character-0': '/artwork/belly-example-v1.png',
    'oil-2': '/artwork/character-portrait-example-v1.png',
    'oil-0': '/artwork/martini-dachshund-example-v2.png',
    'lifestyle-0': '/artwork/bath-example-v1.png',
  };
  // Ink can also use an approved template sample; make the expected source
  // explicit so this test catches the old art() lookup even for that design.
  gallery.templates.find(template => template.designId === 'sketchbook-0').sampleUrl = samples['sketchbook-0'];
  for (const [designId, sampleUrl] of Object.entries(samples)) {
    await visit(page, `/?product=${designId}`);
    if (designId === 'character-0') {
      await expect(page.locator('.gc-product-upload .gc-upload-art')).toHaveAttribute('src', '/artwork/belly-up-black-and-tan-dachshund.png');
      await expect.poll(() => page.locator('.gc-product-print img').evaluate(img => new URL(img.src).pathname)).toBe(sampleUrl);
      continue;
    }
    if (designId === 'sketchbook-0') {
      await expect(page.locator('.gc-product-upload .gc-upload-art')).toHaveAttribute('src', '/artwork/dachschund-after.png');
      await expect.poll(() => page.locator('.gc-product-print img').evaluate(img => new URL(img.src).pathname)).toBe(sampleUrl);
      continue;
    }
    if (designId === 'oil-2') {
      await expect(page.locator('.gc-product-upload .gc-upload-art')).toHaveAttribute('src', '/artwork/dashschund-portrait.png');
      await expect.poll(() => page.locator('.gc-product-print img').evaluate(img => new URL(img.src).pathname)).toBe('/artwork/character-portrait-example-v1.png');
      continue;
    }
    if (designId === 'sketchbook-1') {
      await expect(page.locator('.gc-product-upload .gc-upload-art')).toHaveAttribute('src', '/artwork/dashschund-after-charc.png');
      await expect.poll(() => page.locator('.gc-product-print img').evaluate(img => new URL(img.src).pathname)).toBe('/artwork/study-pug-example-v2.png');
      continue;
    }
    if (designId === 'lifestyle-0') {
      await expect(page.locator('.gc-product-upload .gc-upload-art')).toHaveAttribute('src', '/artwork/dachshund-bubble-bath-portrait-v1.png');
      await expect.poll(() => page.locator('.gc-product-print img').evaluate(img => new URL(img.src).pathname)).toBe('/artwork/bath-example-v1.png');
      continue;
    }
    const useLegacy = ['sketchbook-0', 'sketchbook-1', 'sketchbook-2', 'oil-2', 'lifestyle-0', 'character-0'].includes(designId);
    const expectedUpload = useLegacy ? await page.evaluate(id => {
      const product = products.find(product => product.id === id);
      const images = assets[(product.cat === 'Lifestyle' ? 'Oil' : product.cat).toLowerCase()];
      return images[product.i % images.length];
    }, designId) : sampleUrl;
    await expect(page.locator('.gc-product-upload .gc-upload-art')).toHaveAttribute('src', expectedUpload);
  }
});

test('homepage personalized cards offer View your artwork while uncreated designs offer Personalize', async ({ page }) => {
  const { gallery } = await fixture(page);
  gallery.artworks.find(artwork => artwork.design_id === 'character-1').prompt_version = 'character-boop-v1';
  await visit(page);
  const boop = page.locator('.gc-home-artwork-card').filter({ has: page.locator('[data-product="character-1"]') });
  await expect(boop).toContainText('Your artwork');
  await expect(boop.locator('.gc-home-personalize')).toHaveText('View your artwork');
  await expect(page.locator('.gc-home-personalize').filter({ hasText: /^Personalize$/ }).first()).toBeVisible();
  await boop.getByRole('button', { name: 'View your artwork', exact: true }).click();
  await expect(page.locator('.detail-info h1')).toHaveText('The Boop');
});

test('shipping totals are canonical; address is collected at Checkout and retries retain identity', async ({ page }) => {
  const { cart, calls } = await fixture(page); cart.bundleSuggestions = [{ quantity: 2, priceCents: 16000, savingsCents: 1800, additionalCents: 7100, size: '12 × 16', frameTier: 'standard' }];
  await visit(page); await page.locator('#bag').click();
  await expect(page.locator('#cartBottom')).toContainText('$12.50'); await expect(page.locator('#cartBottom')).toContainText('$101.50'); await expect(page.locator('#cartBottom')).toContainText('$211.00 more after discounts');
  await expect(page.locator('#cartBottom')).toContainText('Calculated at Stripe Checkout'); await expect(page.locator('#cartBottom')).toContainText('$71.00 additional');
  await expect(page.locator('#cartBottom')).not.toContainText('$7.50');
  await expect(page.locator('.commerce-destination, #shippingState, #shippingPostalCode')).toHaveCount(0);
  await expect(page.locator('#goCheckout')).toBeEnabled(); await page.locator('#goCheckout').click(); await expect.poll(() => calls.checkout.length).toBe(1);
  await expect(page.locator('#goCheckout')).toBeEnabled(); await page.locator('#goCheckout').click(); await expect.poll(() => calls.checkout.length).toBe(2);
  expect(calls.checkout[0]).toEqual(calls.checkout[1]); expect(Object.keys(calls.checkout[0]).sort()).toEqual(['mutationId', 'revision']);
  await page.reload(); await page.waitForFunction(() => Boolean(window.goodcompanyGallery)); await page.evaluate(() => window.goodcompanyGallery.ready); await page.locator('#bag').click();
  await expect(page.locator('.commerce-destination')).toHaveCount(0); expect(calls.mutations).toHaveLength(0);
  await page.locator('[data-cart-upsell]').click(); await expect(page.locator('#setBuilderTitle')).toBeVisible(); expect(cart.items).toHaveLength(1);
  expect(calls.events.some(event => event.event === 'upsell_clicked')).toBe(true);
});

test('contextual companion navigation generates only when the on-demand preview is requested', async ({ page }) => {
  const { calls, gallery } = await fixture(page); gallery.artworks = gallery.artworks.filter(artwork => artwork.design_id !== 'character-0');
  await visit(page); await page.locator('nav [data-shop]').first().click(); await page.locator('[data-product="oil-0"]').first().click();
  await page.locator('[data-upsell-design="character-0"]').click(); expect(calls.generates).toHaveLength(0);
  await page.locator('[data-preview-design="character-0"]').click(); await expect.poll(() => calls.generates.length).toBe(1);
  expect(calls.generates[0]).toEqual({ photoId: uuid(4), designId: 'character-0' });
});

test('free shipping progress comes from verified post-discount server totals, not merchandise math', async ({ page }) => {
  const { cart, recalculate } = await fixture(page);
  cart.items[0].quantity = 4; cart.discountCents = 7000; recalculate();
  await visit(page); await page.locator('#bag').click();
  await expect(page.locator('#cartBottom')).toContainText('$14.00 more after discounts');
  await expect(page.locator('#cartBottom')).toContainText('$298.50');
  cart.discountCents = 0; recalculate(); cart.revision++;
  await page.evaluate(() => window.goodcompanyGallery.refreshCart());
  await expect(page.locator('#cartBottom')).toContainText('Your bag qualifies for verified free shipping');
  await expect(page.locator('#cartBottom')).toContainText('$356.00');
  cart.shippingVerified = false; recalculate();
  await page.evaluate(() => window.goodcompanyGallery.refreshCart());
  await expect(page.locator('#cartBottom')).not.toContainText('qualifies for verified free shipping');
  await expect(page.locator('#cartBottom')).toContainText('Pending shipping');
});

for (const sandbox of [true, false]) test(`${sandbox ? 'test' : 'regular'} bag quantity buttons persist pricing and free shipping across reloads`, async ({ page }) => {
  const { gallery, cart, calls } = await fixture(page, { bundles: false, standardShippingCents: 695, freeShippingThresholdCents: 9900 });
  if (sandbox) { gallery.sandbox = { enabled: true, webhookReady: true }; cart.sandbox = true; }
  await visit(page); await page.locator('#bag').click();
  const shipping = page.locator('#cartBottom .totalrow').filter({ hasText: 'Shipping estimate' });
  await expect(shipping).toContainText('$6.95'); await expect(shipping).not.toContainText('Free');
  await expect(page.locator('#cartBottom')).toContainText('$95.95');
  await expect(page.locator('#cartBottom')).toContainText('$10.00 more after discounts');
  await expect(page.locator('.gc-shipping-progress')).toContainText('Add $10.00 to unlock Free Shipping');
  await expect(page.getByRole('progressbar', { name: 'Progress toward free shipping' })).toHaveAttribute('value', '8900');
  if (sandbox) await expect(page.locator('#goCheckout')).toHaveText('Test Stripe Checkout');
  await page.getByRole('button', { name: 'Increase quantity', exact: true }).click();
  await expect(shipping).toContainText('Free');
  await expect(page.locator('#cartBottom')).toContainText('$178.00');
  await expect(page.locator('#cartBottom')).toContainText('Your bag qualifies for verified free shipping');
  await expect(page.locator('.gc-shipping-progress')).toContainText('Free Shipping unlocked!');
  await expect(page.getByRole('progressbar', { name: 'Progress toward free shipping' })).toHaveAttribute('value', '9900');
  expect(calls.mutations).toHaveLength(1);
  expect(calls.mutations[0]).toMatchObject({ type: 'update', itemId: cart.items[0].id, item: { quantity: 2 } });
  await visit(page); await page.locator('#bag').click();
  await expect(page.locator('#cartTitle')).toHaveText('Your bag (2)');
  await expect(shipping).toContainText('Free');
  await expect(page.locator('#cartBottom')).toContainText('$178.00');
  await page.getByRole('button', { name: 'Decrease quantity', exact: true }).click();
  await expect(shipping).toContainText('$6.95');
  await expect(page.locator('#cartBottom')).toContainText('$95.95');
  expect(calls.mutations[1]).toMatchObject({ type: 'update', item: { quantity: 1 } });
  await expect(page.getByRole('button', { name: 'Decrease quantity', exact: true })).toBeDisabled();
  await page.locator('#cartItems [data-remove]').click();
  await expect(page.locator('#cartItems')).toContainText('Your bag is empty');
  expect(cart.items).toHaveLength(0); expect(calls.mutations[2].type).toBe('remove');
});

test('success polls a curated paid order, retains newer bag items and preserves the durable authorized URL', async ({ page }) => {
  const { calls, controls, order, cart } = await fixture(page);
  await page.clock.install(); controls.sessionOrder = { ...order, paymentStatus: 'pending', fulfillmentStatus: 'not_started' };
  await visit(page, '/?checkout=success&session_id=cs_fixture_pending&keep=yes');
  await expect(page.locator('.commerce-order')).toContainText('Payment is still processing'); expect(calls.sessions).toBe(1);
  controls.sessionOrder = order; await page.clock.fastForward(2001);
  await expect(page.locator('#orderTitle')).toHaveText('Thank you for your order!'); await expect(page.locator('.commerce-order')).toContainText('You do not need to pay again');
  await expect(page.locator('.commerce-order')).toContainText('$98.90'); await expect(page.locator('.commerce-order')).toContainText('123 Example Street');
  await expect(page.locator('[data-order-link]')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`keep=yes&order=${order.id}`));
  await expect(page.locator('.commerce-order')).not.toContainText('internalCost'); await expect(page.locator('.commerce-order')).not.toContainText('private.example');
  await page.clock.fastForward(30_000); expect(calls.sessions).toBe(2); expect(calls.mutations).toHaveLength(0); expect(cart.items).toHaveLength(1);
  expect(calls.events.every(event => !/purchase/.test(event.event))).toBe(true);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('durable link requires authorization and malicious order fields render literally', async ({ page }) => {
  const { controls, order, calls } = await fixture(page);
  order.items[0].designName = '<img src=x onerror="window.orderXss=1">'; order.items[0].previewUrl = 'javascript:alert(1)';
  await visit(page, `/?order=${order.id}`);
  await expect(page.locator('.commerce-order')).toContainText('<img src=x'); await expect(page.locator('.commerce-order-items img')).toHaveCount(0);
  expect(await page.evaluate(() => window.orderXss)).toBeUndefined(); expect(calls.orders).toBe(1); expect(calls.sessions).toBe(0);
  controls.orderStatus = 403; await page.reload(); await page.waitForFunction(() => Boolean(window.goodcompanyGallery));
  await expect(page.locator('.commerce-confirmation-heading')).toContainText('This order is unavailable');
  await expect(page.locator('.commerce-order')).not.toContainText('123 Example Street'); await expect(page.locator('[data-order-link]')).toHaveCount(0);
});

test('pending order polling is bounded and refreshable without a purchase event', async ({ page }) => {
  const { controls, calls, cart } = await fixture(page); controls.order.paymentStatus = 'pending'; controls.order.fulfillmentStatus = 'not_started'; await page.clock.install();
  await visit(page, `/?order=${uuid(500)}`); await expect.poll(() => calls.orders).toBe(1);
  for (let index = 2; index <= 10; index++) { await page.clock.fastForward(2001); await expect.poll(() => calls.orders).toBe(index); await expect(page.locator('.commerce-order')).toContainText('Payment is still processing'); }
  await page.clock.fastForward(60_000); expect(calls.orders).toBe(10);
  controls.order.paymentStatus = 'paid'; await page.reload(); await expect(page.locator('#orderTitle')).toHaveText('Thank you for your order!');
  expect(calls.orders).toBe(11); expect(cart.items).toHaveLength(1); expect(calls.mutations).toHaveLength(0);
});

test('logout invalidates in-flight order reads and clears private confirmation data', async ({ page }) => {
  const { controls, calls, order } = await fixture(page); let release;
  controls.orderGate = new Promise(resolve => { release = resolve; });
  await visit(page, `/?order=${order.id}`); await expect.poll(() => calls.orders).toBe(1);
  await page.evaluate(() => window.goodcompanyGallery.logout()); release(); controls.orderGate = null;
  await expect(page.locator('.commerce-order')).toHaveCount(0); await expect(page.locator('#app')).not.toContainText('123 Example Street');
  expect(await page.evaluate(() => window.goodcompanyStore.state.cart)).toEqual([]);
});

test('canceled checkout and terminal failed orders keep the bag and never expose card fields', async ({ page }) => {
  const { cart, controls, order, calls } = await fixture(page);
  await visit(page, '/?checkout=cancel'); await expect(page).not.toHaveURL(/checkout=cancel/); expect(cart.items).toHaveLength(1);
  controls.order.paymentStatus = 'failed'; await visit(page, `/?order=${order.id}`);
  await expect(page.locator('.commerce-order')).toContainText('Payment status: failed'); await expect(page.locator('[data-order-retry]')).toHaveCount(0);
  expect(calls.mutations).toHaveLength(0); expect(cart.items).toHaveLength(1);
  await page.evaluate(() => { window.goodcompanyStore.state.page = 'checkout'; window.goodcompanyStore.render(); });
  await expect(page.locator('#checkoutForm')).toHaveCount(0); await expect(page.getByPlaceholder('Card number')).toHaveCount(0);
});