import { test, expect } from '@playwright/test';
import sharp from 'sharp';

// App Router initializes the preserved client after React hydration. Wait for
// the client object, not gallery network completion (which tests may delay).
test.beforeEach(async ({ page, context }) => {
  const waitForClient = target => {
    for (const method of ['goto', 'reload']) {
      const navigate = target[method].bind(target);
      target[method] = async (...args) => {
        const response = await navigate(...args);
        await target.waitForFunction(() => Boolean(window.goodcompanyGallery));
        return response;
      };
    }
  };
  waitForClient(page);
  context.on('page', waitForClient);
});

const petId = '11111111-1111-4111-8111-111111111111';
const photoId = '22222222-2222-4222-8222-222222222222';
const artworkId = '33333333-3333-4333-8333-333333333333';
const petTwo = '44444444-4444-4444-8444-444444444444';
const photoTwo = '55555555-5555-4555-8555-555555555555';

async function fixture(page, options = {}) {
  // Exercise saved favorites behind the disabled launch management gate.
  await page.context().addInitScript(() => { window.__GOODCOMPANY_ARTWORK_MANAGEMENT_ENABLED = true; });
  // Approved supplier configuration is fixture evidence, never an offline
  // marketing fallback. Keep the real client verification gate in operation.
  await page.context().route('**/product-catalog.js', async route => {
    expect(new URL(route.request().url()).hostname).toBe('127.0.0.1');
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\n;((base) => {
      globalThis.goodcompanyCatalog = { ...base, purchasingVerified: true,
        settings: { ...base.settings, shippingVerified: true, bundlePrices: [] },
        variants: base.variants.map((variant, index) => ({ ...variant, id: 'fixture-variant-' + index,
          frameTier: 'standard', available: true, purchasingVerified: true, supplierMappingVerified: true,
          productSpecifications: { paperType: 'Supplier-verified fixture paper', physicalMatIncluded: false } })) };
    })(globalThis.goodcompanyCatalog);` });
  });
  const bytes = await sharp({ create: { width: 800, height: 800, channels: 3, background: '#aaccaa' } }).jpeg().toBuffer();
  const thumbnail = `data:image/jpeg;base64,${bytes.toString('base64')}`;
  const cart = { id: '66666666-6666-4666-8666-666666666666', revision: 0, currency: 'usd', items: [], subtotalCents: 0, discountCents: 0, totalCents: 0, notices: [],
    digitalAddonPriceCents: options.digitalAddonPriceCents ?? null };
  const gallery = { pets: [], photos: [], artworks: [], activePetId: null, cart: [], persistentCart: cart };
  const generations = [];
  const operations = [], events = [], claims = [], claimBodies = [], logouts = [];
  const controls = { failNext: false, conflictNext: false, dropNext: false, drops: 0, delayMutation: null, signedRevision: 0,
    getGate: null, getStarted: 0, galleryGate: null, galleryStarted: 0, claimCartId: null };
  const receipts = new Map();
  const recalculate = () => {
    cart.subtotalCents = cart.items.reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0);
    cart.totalCents = cart.subtotalCents - cart.discountCents;
    cart.shippingVerified = true;
    cart.shippingCents = cart.totalCents >= 9900 ? 0 : 750;
    cart.estimatedTotalCents = cart.totalCents + cart.shippingCents;
    cart.freeShippingRemainingCents = Math.max(0, 9900 - cart.totalCents);
    cart.taxCents = null;
    gallery.cart = cart.items;
  };
  const seed = (overrides = {}) => {
    const item = { id: '77777777-7777-4777-8777-777777777777', artworkId, artworkVersionId: '88888888-8888-4888-8888-888888888888',
      productId: 'oil-0', petId, photoId, petName: 'Miso', previewUrl: `${thumbnail}#retained-v1`, size: '12 × 16', frame: 'oak', quantity: 1,
      unitPriceCents: 8923, digitalAddon: false, available: true,
      artworkAvailable: overrides.available ?? true, variantAvailable: overrides.available ?? true, ...overrides };
    cart.items.push(item); recalculate(); return item;
  };
  await page.context().route('**/api/gallery**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    let body = {};
    if (request.method() !== 'GET' && !url.pathname.endsWith('/photos')) {
      try { body = JSON.parse(request.postData() || ''); }
      catch { return route.fulfill({ status: 400, json: { error: 'A JSON request body is required.' } }); }
    }
    let result = { saved: true };
    if (url.pathname === '/api/gallery') {
      controls.galleryStarted++;
      if (controls.galleryStarted <= (options.failGalleryReads || 0)) return route.fulfill({ status: 503, json: { error: 'Temporarily unavailable.' } });
      result = structuredClone(gallery);
      await options.initialGate; await controls.galleryGate;
    }
    else if (url.pathname.endsWith('/photos')) {
      const next = gallery.pets.length ? { pet: petTwo, photo: photoTwo } : { pet: petId, photo: photoId };
      gallery.pets.push({ id: next.pet, name: url.searchParams.get('name') || 'Miso' });
      gallery.photos.push({ id: next.photo, pet_id: next.pet, thumbnailUrl: thumbnail, validation_status: 'valid', warnings: [] });
      gallery.activePetId = next.pet;
      result = { photoId: next.photo, petId: next.pet, status: 'queued' };
    } else if (url.pathname.endsWith('/generate')) {
      generations.push(body);
      const designs = body.initial && !body.designId ? ['oil-0','character-0','sketchbook-0'] : [body.designId];
      for (const [index, design] of designs.entries()) {
        if (!gallery.artworks.some(artwork => artwork.design_id === design && artwork.pet_photo_id === body.photoId)) {
          gallery.artworks.push({ id: index ? `33333333-3333-4333-8333-33333333333${index}` : artworkId,
            pet_id: gallery.photos.find(photo => photo.id === body.photoId).pet_id,
            pet_photo_id: body.photoId, design_id: design, generation_status: 'queued', previewUrl: thumbnail, retry_safe: true, attempts: 0 });
        }
      }
      result = { artworks: gallery.artworks };
    } else if (url.pathname.endsWith('/cart')) {
      if (request.method() === 'GET') {
        for (const item of cart.items) if (item.previewUrl) item.previewUrl = `${thumbnail}#retained-${item.artworkVersionId}-signed-${controls.signedRevision}`;
        result = structuredClone(cart); controls.getStarted++;
        await controls.getGate;
      } else {
        operations.push(body);
        await controls.delayMutation;
        if (controls.failNext) {
          controls.failNext = false;
          return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Unable to save this selection.', code: 'cart_failed' }) });
        }
        if (!receipts.has(body.mutationId) && (controls.conflictNext || body.revision !== cart.revision)) {
          controls.conflictNext = false;
          cart.revision += 1;
          return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'Cart changed.', code: 'revision_conflict', cart }) });
        }
        if (receipts.has(body.mutationId)) result = receipts.get(body.mutationId);
        else {
          expect(['add', 'update', 'remove']).toContain(body.type);
          expect(body.mutationId).toMatch(/^[0-9a-f-]{36}$/);
          if (body.type === 'add') {
            const artwork = gallery.artworks.find(item => item.id === body.item.artworkId);
            const existing = cart.items.find(item => item.artworkId === body.item.artworkId && item.size === body.item.size && item.frame === body.item.frame);
            if (existing) existing.quantity += body.item.quantity;
            else seed({ ...body.item, productId: artwork.design_id, petId: artwork.pet_id, photoId: artwork.pet_photo_id,
              petName: gallery.pets.find(pet => pet.id === artwork.pet_id).name, previewUrl: `${thumbnail}#retained-v1` });
          } else if (body.type === 'update') {
            const item = cart.items.find(item => item.id === body.itemId);
            const basePriceCents = item.unitPriceCents - (item.digitalAddon ? cart.digitalAddonPriceCents || 0 : 0);
            if (Object.hasOwn(body.item, 'digitalAddon')) {
              expect(typeof body.item.digitalAddon).toBe('boolean');
              expect(!body.item.digitalAddon || cart.digitalAddonPriceCents != null).toBeTruthy();
            }
            Object.assign(item, body.item);
            item.unitPriceCents = basePriceCents + (item.digitalAddon ? cart.digitalAddonPriceCents || 0 : 0);
            if (options.discontinuedFrame && (body.item.frame || body.item.size)) {
              item.variantAvailable = item.frame !== options.discontinuedFrame;
              item.available = item.artworkAvailable && item.variantAvailable;
            }
          }
          else cart.items = cart.items.filter(item => item.id !== body.itemId);
          cart.revision += 1; recalculate();
          result = structuredClone(cart); receipts.set(body.mutationId, result);
        }
        if (controls.dropNext || controls.drops > 0) { controls.dropNext = false; controls.drops = Math.max(0, controls.drops - 1); return route.abort('failed'); }
      }
    }
    else if (url.pathname.endsWith('/claim')) {
      claims.push(request.headers().authorization); claimBodies.push(body);
      if (controls.claimCartId) cart.id = controls.claimCartId;
      result = { linked: true, cart };
    }
    else if (url.pathname.endsWith('/logout')) {
      expect(request.method()).toBe('POST'); expect(body).toEqual({}); logouts.push(body);
      Object.assign(cart, { id: `guest-${logouts.length}`, revision: 0, items: [], subtotalCents: 0, discountCents: 0, totalCents: 0, notices: [] });
      Object.assign(gallery, { pets: [], photos: [], artworks: [], activePetId: null, cart: [] });
      result = { cart };
    }
    else if (url.pathname.endsWith('/events')) {
      expect(Object.keys(body)).toEqual(['event']);
      expect(['gallery_viewed', 'product_viewed', 'cart_viewed', 'cart_restored', 'begin_checkout', 'checkout_abandoned',
        'size_selected', 'frame_selected', 'bundle_builder_opened', 'upsell_clicked']).toContain(body.event);
      events.push(body.event);
    }
    else if (url.pathname.endsWith('/active-pet')) gallery.activePetId = body.petId;
    else if (url.pathname.endsWith('/favorite')) gallery.artworks.find(artwork => artwork.id === body.artworkId).favorite = body.favorite;
    else if (url.pathname.endsWith('/retry')) gallery.artworks.find(artwork => artwork.id === body.artworkId).generation_status = 'queued';
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(result) });
  });
  return { gallery, cart, generations, bytes, thumbnail, operations, events, claims, claimBodies, logouts, controls, seed };
}

test('gallery upload saves photo without generation, supports explicit preview and pet switching', async ({ page }, testInfo) => {
  const { gallery, generations, bytes } = await fixture(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'My Gallery', exact: true })).toBeVisible();
  await page.locator('.footer [data-gallery]').click(); await page.locator('#app [data-upload]').first().click();
  await expect(page.getByRole('heading', { name: 'Upload your pet' })).toBeVisible();
  await expect(page.locator('#uploadInner')).toContainText('One photo is all you need to personalize any of our designs.');
  // Before a photo is chosen the modal is one drop zone: no pet name, camera, continue button or photo links.
  await expect(page.locator('#petName')).toHaveCount(0);
  await expect(page.locator('#generate')).toBeHidden();
  await expect(page.locator('#uploadAdded')).toBeHidden();
  for (const selector of ['#replacePhoto', '#takePhoto', '#camera']) await expect(page.locator(selector)).toHaveCount(0);
  for (const selector of ['#drop', '#choosePhoto', '.upload-tip', '.upload-privacy']) {
    expect(await page.locator(selector).evaluate(element => {
      const rect = element.getBoundingClientRect();
      const parent = document.getElementById('uploadInner').getBoundingClientRect();
      return rect.right <= parent.right && rect.left >= parent.left && element.scrollWidth <= element.clientWidth;
    })).toBeTruthy();
  }
  await page.screenshot({ path: testInfo.outputPath('upload.png'), fullPage: true });
  // Choosing a photo shows it with change/remove links; nothing is uploaded until the button is pressed.
  await page.locator('#file').setInputFiles({ name: 'pet.jpg', mimeType: 'image/jpeg', buffer: bytes });
  await expect(page.locator('#drop img')).toBeVisible();
  await expect(page.locator('#uploadAdded')).toContainText('Photo added');
  await expect(page.locator('#changePhoto')).toHaveText('Change photo');
  await expect(page.locator('#removePhoto')).toHaveText('Remove');
  await expect(page.locator('.upload-tip')).toBeHidden();
  await expect(page.locator('#generate')).toBeVisible();
  expect(gallery.photos).toHaveLength(0);
  await page.screenshot({ path: testInfo.outputPath('upload-photo-added.png'), fullPage: true });
  // Remove returns to the empty drop zone.
  await page.locator('#removePhoto').click();
  await expect(page.locator('#choosePhoto')).toBeVisible();
  await expect(page.locator('#drop img')).toHaveCount(0);
  await expect(page.locator('#generate')).toBeHidden();
  await page.locator('#file').setInputFiles({ name: 'pet.jpg', mimeType: 'image/jpeg', buffer: bytes });
  await page.locator('#generate').click();
  await expect(page.locator('#upload')).not.toHaveClass(/open/);
  await expect(page.locator('#galleryPet')).toBeVisible();
  expect(generations).toHaveLength(0);
  expect(gallery.artworks).toHaveLength(0);
  await page.locator('[data-sample-design="oil-0"] [data-preview-design]').click();
  await expect.poll(() => generations.length).toBe(1);
  expect(generations[0]).toEqual({ photoId, designId: 'oil-0' });
  expect(gallery.artworks).toHaveLength(1);
  await expect(page.getByText('Creating artwork - queued').first()).toBeVisible();
  await page.reload();
  await expect(page.getByText('Creating artwork - queued').first()).toBeVisible();
  expect(generations).toHaveLength(1);
  for (const artwork of gallery.artworks) artwork.generation_status = 'ready';
  gallery.photos[0].warnings = ['Lighting is uneven.'];
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await expect(page.getByText('Lighting is uneven.', { exact: true })).toBeVisible();
  await page.locator('[data-favorite]').first().click();
  await expect(page.locator('[data-favorite]').first()).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(page.locator('#galleryPet')).toHaveValue(petId);
  await expect(page.locator('[data-favorite]').first()).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.gallery-controls [data-upload]').click();
  await page.locator('#file').setInputFiles({ name: 'second.png', mimeType: 'image/png', buffer: bytes });
  await page.locator('#generate').click();
  await expect(page.locator('#galleryPet')).toHaveValue(petTwo);
  await page.locator('#galleryPet').selectOption(petId);
  await expect(page.locator('[data-favorite]').first()).toBeVisible();
  expect(gallery.pets).toHaveLength(2);
  expect(gallery.artworks.some(artwork => artwork.pet_photo_id === photoId)).toBeTruthy();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});

test('product upload preserves size and frame; bag and photo persist without regenerating', async ({ page }, testInfo) => {
  const { gallery, generations, bytes } = await fixture(page);
  await page.goto('/');
  await page.locator('nav [data-shop]').first().click();
  await page.locator('[data-product="oil-0"]').first().click();
  await page.locator('[data-size="18 × 24"]').click();
  await page.locator('[data-frame="black"]').click();
  await page.locator('.detail-info [data-upload]').click();
  await page.locator('#file').setInputFiles({ name: 'pet.jpg', mimeType: 'image/jpeg', buffer: bytes });
  await page.locator('#generate').click();
  await expect(page.locator('#upload')).not.toHaveClass(/open/);
  await expect(page.locator('[data-size="18 × 24"]')).toHaveClass(/selected/);
  await expect(page.locator('[data-frame="black"]')).toHaveAttribute('aria-pressed', 'true');
  expect(generations).toHaveLength(1);
  expect(generations[0].designId).toBe('oil-0');
  gallery.artworks[0].generation_status = 'ready';
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await page.locator('#add').click();
  await expect.poll(() => gallery.cart.length).toBe(1);
  await page.locator('[data-close="cart"]').first().click();
  await page.locator('[data-size="9 × 12"]').click();
  await page.locator('[data-frame="white"]').click();
  expect(generations).toHaveLength(1);
  await page.reload();
  await expect(page.locator('[data-size="9 × 12"]')).toHaveClass(/selected/);
  await expect(page.locator('[data-frame="white"]')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() => window.goodcompanyStore.state.cart.length)).toBe(1);
  await page.screenshot({ path: testInfo.outputPath('detail.png'), fullPage: true });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});

test('upload validation rejects bad photos, keeps the chooser, and accepts a valid one without an account', async ({ page }) => {
  const { gallery, bytes } = await fixture(page);
  await page.goto('/'); await page.locator('.footer [data-gallery]').click(); await page.locator('#app [data-upload]').first().click();
  await page.locator('#file').setInputFiles({ name: 'pet.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(20 * 1024 * 1024 + 1) });
  await expect(page.locator('#uploadError')).toHaveText('Choose a photo under 20 MB.');
  await expect(page.locator('#choosePhoto')).toBeVisible();
  await expect(page.locator('#drop img')).toHaveCount(0);
  await page.locator('#file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a photo') });
  await expect(page.locator('#uploadError')).toHaveText('Unsupported format. Choose a JPG, PNG, WebP, HEIC or HEIF photo.');
  await expect(page.locator('#choosePhoto')).toBeVisible();
  expect(gallery.photos).toHaveLength(0);
  // Pet name is no longer collected, and a valid photo is saved without it.
  await expect(page.locator('#petName')).toHaveCount(0);
  await page.locator('#file').setInputFiles({ name: 'pet.jpg', mimeType: 'image/jpeg', buffer: bytes });
  await page.locator('#generate').click();
  await expect(page.locator('#upload')).not.toHaveClass(/open/);
  expect(gallery.photos).toHaveLength(1);
});

test('HEIC photo displays locally and is sent once in its original format', async ({ page }) => {
  const { gallery } = await fixture(page);
  // Hold the upload so the local preview can be checked before the modal closes.
  let release; const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/gallery/photos**', async route => { await gate; await route.fallback(); });
  await page.goto('/'); await page.locator('.footer [data-gallery]').click(); await page.locator('#app [data-upload]').first().click();
  await page.locator('#file').setInputFiles('test/fixtures/valid.heic');
  await expect(page.locator('#drop img')).toBeVisible({ timeout: 20000 });
  await expect.poll(() => page.locator('#drop img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  expect(gallery.photos).toHaveLength(0);
  await page.locator('#generate').click();
  release();
  await expect(page.locator('#upload')).not.toHaveClass(/open/);
  expect(gallery.photos).toHaveLength(1);
});

test('collection drag-and-drop and failed preview retry retain the uploaded photo', async ({ page }) => {
  const { gallery, bytes, generations } = await fixture(page);
  await page.goto('/');
  await page.locator('.collection-card[data-shop="Oil"]').click();
  await page.locator('[data-product="oil-0"]').first().click();
  await page.locator('.detail-info [data-upload]').click();
  const transfer = await page.evaluateHandle(data => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(data)], 'pet.jpg', { type: 'image/jpeg' }));
    return transfer;
  }, [...bytes]);
  await page.locator('#drop').dispatchEvent('drop', { dataTransfer: transfer });
  await expect(page.locator('#upload')).not.toHaveClass(/open/);
  await expect.poll(() => generations.length).toBe(1);
  Object.assign(gallery.artworks[0], { generation_status: 'failed', attempts: 1,
    error_message: "We couldn't create this preview. Try again without losing your uploaded photo." });
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await page.locator('[data-retry-art]').first().click();
  await expect(page.getByText('Creating artwork - queued').first()).toBeVisible();
  expect(gallery.photos).toHaveLength(1);
  expect(generations).toHaveLength(1);
});

test('canonical bag loads without an empty flash and ignores legacy browser carts', async ({ page }) => {
  let release;
  const initialGate = new Promise(resolve => { release = resolve; });
  const { seed, cart, operations, events } = await fixture(page, { initialGate });
  seed();
  await page.addInitScript(() => {
    localStorage.setItem('goodcompany-gallery-cart', '[{"quantity":99}]');
    sessionStorage.setItem('goodcompany-stripe-cart', '[{"quantity":99}]');
  });
  await page.goto('/');
  await page.locator('#bag').click();
  await expect(page.locator('#bag')).toHaveText('Bag (loading…)');
  await expect(page.locator('#cartItems')).toContainText('Loading your bag');
  await expect(page.locator('#cartItems')).not.toContainText('empty');
  release();
  await expect(page.locator('#bag')).toHaveText('Bag (1)');
  await expect(page.locator('#cartBottom')).toContainText('$89.23');
  expect(await page.evaluate(() => [localStorage.getItem('goodcompany-gallery-cart'), sessionStorage.getItem('goodcompany-stripe-cart')])).toEqual([null, null]);
  expect(cart.items).toHaveLength(1);
  expect(operations).toHaveLength(0);
  expect(events).toContain('cart_restored');
});

test('bag recovers from a failed initial load on its own without a retry click', async ({ page }) => {
  const { seed, controls } = await fixture(page, { failGalleryReads: 2 });
  seed();
  await page.goto('/');
  await expect(page.locator('#bag')).toHaveText('Bag (1)', { timeout: 15000 });
  expect(controls.galleryStarted).toBeGreaterThanOrEqual(3);
  await page.locator('#bag').click();
  await expect(page.locator('[data-cart-refresh]')).toHaveCount(0);
  await expect(page.locator('#cartItems')).not.toContainText('could not be loaded');
});

test('retained artwork versions and multiple pets survive gallery changes, signed refresh and reload', async ({ page }) => {
  const { seed, cart, gallery, thumbnail, controls, generations } = await fixture(page);
  const first = seed();
  seed({ id: '99999999-9999-4999-8999-999999999999', artworkId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', artworkVersionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    petId: petTwo, photoId: photoTwo, petName: 'Pippin', previewUrl: `${thumbnail}#second-retained` });
  gallery.pets.push({ id: petId, name: 'Miso' }, { id: petTwo, name: 'Pippin' });
  gallery.photos.push({ id: photoTwo, pet_id: petId, thumbnailUrl: thumbnail, validation_status: 'valid' });
  gallery.artworks.push({ id: artworkId, pet_id: petId, pet_photo_id: photoTwo, design_id: 'oil-0', generation_status: 'ready', previewUrl: `${thumbnail}#latest-not-retained` });
  gallery.activePetId = petId;
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready);
  await page.locator('#bag').click();
  await expect(page.locator('#cartItems img').first()).toHaveAttribute('src', first.previewUrl);
  await expect(page.locator('#cartItems')).toContainText('Pippin');
  const before = first.previewUrl;
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await expect(page.locator('#cartItems img').first()).toHaveAttribute('src', before);
  controls.signedRevision = 2;
  await page.evaluate(() => window.goodcompanyGallery.refreshCart());
  await expect(page.locator('#cartItems img').first()).toHaveAttribute('src', first.previewUrl);
  expect(first.previewUrl).toContain(first.artworkVersionId);
  expect(first.previewUrl).not.toContain('latest-not-retained');
  await page.reload(); await page.evaluate(() => window.goodcompanyGallery.ready);
  expect(await page.evaluate(() => window.goodcompanyStore.state.cart.map(item => [item.artworkVersionId, item.pet.art[item.p.id]]))).toEqual(cart.items.map(item => [item.artworkVersionId, item.previewUrl]));
  expect(generations).toHaveLength(0);
});

test('size frame and rapid relative quantities serialize, persist and respect 99 limit', async ({ page }) => {
  const { seed, cart, operations, generations, controls } = await fixture(page);
  seed();
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready); await page.locator('#bag').click();
  await page.locator('[data-cart-field="size"]').selectOption('18 × 24');
  await page.locator('[data-cart-field="frame"]').selectOption('black');
  let release;
  controls.delayMutation = new Promise(resolve => { release = resolve; });
  await page.evaluate(() => { for (let i = 0; i < 5; i++) document.querySelector('[data-qty$=",1"]').click(); });
  await expect(page.locator('#cartItems .qty span')).toHaveText('6');
  release(); controls.delayMutation = null;
  await page.evaluate(() => window.goodcompanyGallery.flushCart());
  expect(cart.items[0]).toMatchObject({ quantity: 6, size: '18 × 24', frame: 'black' });
  expect(operations.filter(item => item.item?.quantity).map(item => item.item.quantity)).toEqual([2, 3, 4, 5, 6]);
  expect(operations.every(item => item.type === 'update')).toBeTruthy();
  await page.reload(); await page.evaluate(() => window.goodcompanyGallery.ready); await page.locator('#bag').click();
  await expect(page.locator('[data-cart-field="size"]')).toHaveValue('18 × 24');
  await expect(page.locator('[data-cart-field="frame"]')).toHaveValue('black');
  cart.items[0].quantity = 99; cart.revision += 1;
  await page.evaluate(() => window.goodcompanyGallery.refreshCart());
  await expect(page.getByRole('button', { name: 'Increase quantity' })).toBeDisabled();
  expect(generations).toHaveLength(0);
});

test('configured digital addon sends boolean updates and displays canonical prices without generation', async ({ page }) => {
  const { seed, cart, operations, generations } = await fixture(page, { digitalAddonPriceCents: 1234 });
  seed({ quantity: 2 });
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready); await page.locator('#bag').click();
  const addon = page.getByRole('checkbox', { name: 'Digital artwork (+$12.34)', exact: true });
  await expect(addon).toBeEnabled();
  await expect(addon).not.toBeChecked();
  await expect(page.locator('#cartBottom')).toContainText('$178.46');
  await addon.check();
  await page.evaluate(() => window.goodcompanyGallery.flushCart());
  expect(operations).toHaveLength(1);
  expect(operations[0]).toMatchObject({ type: 'update', itemId: cart.items[0].id, item: { digitalAddon: true } });
  expect(Object.keys(operations[0].item)).toEqual(['digitalAddon']);
  expect(cart.items[0]).toMatchObject({ digitalAddon: true, unitPriceCents: 10157 });
  expect(cart).toMatchObject({ subtotalCents: 20314, totalCents: 20314 });
  await expect(page.locator('#cartItems')).toContainText('$203.14');
  await expect(page.locator('#cartBottom')).toContainText('$203.14');
  await page.reload(); await page.evaluate(() => window.goodcompanyGallery.ready); await page.locator('#bag').click();
  await expect(addon).toBeChecked();
  await expect(page.locator('#cartBottom')).toContainText('$203.14');
  await addon.uncheck();
  await page.evaluate(() => window.goodcompanyGallery.flushCart());
  expect(operations).toHaveLength(2);
  expect(operations[1]).toMatchObject({ type: 'update', itemId: cart.items[0].id, item: { digitalAddon: false } });
  expect(Object.keys(operations[1].item)).toEqual(['digitalAddon']);
  expect(cart.items[0]).toMatchObject({ digitalAddon: false, unitPriceCents: 8923 });
  expect(cart).toMatchObject({ subtotalCents: 17846, totalCents: 17846 });
  await expect(addon).not.toBeChecked();
  await expect(page.locator('#cartItems')).toContainText('$178.46');
  await expect(page.locator('#cartBottom')).toContainText('$178.46');
  expect(generations).toHaveLength(0);
});

test('disabled digital addon offers no checkbox or add-on control', async ({ page }) => {
  const { seed, operations, generations } = await fixture(page, { digitalAddonPriceCents: null });
  seed({ digitalAddon: false });
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready); await page.locator('#bag').click();
  await expect(page.locator('#cartItems [data-cart-field="digitalAddon"]')).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: /Digital artwork/ })).toHaveCount(0);
  await expect(page.locator('#cartItems')).not.toContainText('Digital artwork');
  await expect(page.locator('#cartBottom')).toContainText('$89.23');
  expect(operations).toHaveLength(0);
  expect(generations).toHaveLength(0);
});

test('discontinued variant can change frame without substituting retained available artwork', async ({ page }) => {
  const { seed, cart, gallery, thumbnail, operations, generations } = await fixture(page, { discontinuedFrame: 'discontinued-oak' });
  const retained = seed({ frame: 'discontinued-oak', available: false, artworkAvailable: true, variantAvailable: false });
  const identity = { artworkId: retained.artworkId, artworkVersionId: retained.artworkVersionId,
    petId: retained.petId, photoId: retained.photoId, previewUrl: retained.previewUrl };
  gallery.pets.push({ id: petId, name: 'Miso' });
  gallery.photos.push({ id: photoTwo, pet_id: petId, thumbnailUrl: thumbnail, validation_status: 'valid' });
  gallery.artworks.push({ id: artworkId, pet_id: petId, pet_photo_id: photoTwo, design_id: 'oil-0',
    generation_status: 'ready', previewUrl: `${thumbnail}#latest-not-retained` });
  gallery.activePetId = petId;
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready); await page.locator('#bag').click();
  await expect(page.locator('#goCheckout')).toBeDisabled();
  await expect(page.locator('#cartItems img')).toHaveAttribute('src', identity.previewUrl);
  await expect(page.locator('[data-cart-field="size"]')).toBeEnabled();
  const frame = page.locator('[data-cart-field="frame"]');
  await expect(frame).toBeEnabled();
  await expect(frame).toHaveValue('discontinued-oak');
  await frame.selectOption('black');
  await page.evaluate(() => window.goodcompanyGallery.flushCart());
  expect(operations).toHaveLength(1);
  expect(operations[0]).toMatchObject({ type: 'update', itemId: retained.id, item: { frame: 'black' } });
  expect(Object.keys(operations[0].item)).toEqual(['frame']);
  expect(cart.items).toHaveLength(1);
  expect(cart.items[0]).toMatchObject({ ...identity, frame: 'black', available: true, artworkAvailable: true, variantAvailable: true });
  await expect(page.locator('#goCheckout')).toBeEnabled();
  await expect(page.locator('#cartItems .cart-unavailable')).toHaveCount(0);
  await expect(page.locator('#cartItems img')).toHaveAttribute('src', identity.previewUrl);
  await page.reload(); await page.evaluate(() => window.goodcompanyGallery.ready); await page.locator('#bag').click();
  await expect(frame).toHaveValue('black');
  await expect(page.locator('#goCheckout')).toBeEnabled();
  await expect(page.locator('#cartItems img')).toHaveAttribute('src', identity.previewUrl);
  expect(cart.items[0]).toMatchObject(identity);
  expect(generations).toHaveLength(0);
});

test('failed mutation rolls back, network retry replays UUID, conflict rebases once', async ({ page }) => {
  const { seed, cart, controls, operations } = await fixture(page);
  seed();
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready); await page.locator('#bag').click();
  controls.failNext = true;
  await page.getByRole('button', { name: 'Increase quantity' }).click();
  await expect(page.locator('#cartBottom [role="alert"]')).toContainText('Unable to save');
  await expect(page.locator('#cartItems .qty span')).toHaveText('1');
  const failure = await page.evaluate(async () => { try { await window.goodcompanyGallery.flushCart(); } catch (error) { return { code: error.code, status: error.status }; } });
  expect(failure).toEqual({ code: 'cart_failed', status: 503 });
  await page.locator('[data-cart-refresh]').click();
  await expect(page.locator('#goCheckout')).toBeEnabled();
  controls.dropNext = true;
  await page.getByRole('button', { name: 'Increase quantity' }).click();
  await page.evaluate(() => window.goodcompanyGallery.flushCart());
  expect(cart.items[0].quantity).toBe(2);
  expect(operations[1]).toEqual(operations[2]);
  controls.conflictNext = true;
  await page.getByRole('button', { name: 'Increase quantity' }).click();
  await page.evaluate(() => window.goodcompanyGallery.flushCart());
  expect(cart.items[0].quantity).toBe(3);
  expect(operations[3].mutationId).not.toBe(operations[4].mutationId);
  expect(operations[4].revision).toBe(operations[3].revision + 1);
});

test('unavailable selections remain visible without art substitution and can be removed', async ({ page }) => {
  const { seed, cart, generations } = await fixture(page);
  seed({ available: false, previewUrl: null });
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready); await page.locator('#bag').click();
  await expect(page.locator('#cartItems')).toContainText('This saved artwork is unavailable');
  await expect(page.locator('#cartItems img')).toHaveCount(0);
  await expect(page.locator('#goCheckout')).toBeDisabled();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.evaluate(() => window.goodcompanyGallery.flushCart());
  expect(cart.items).toHaveLength(0);
  expect(generations).toHaveLength(0);
});

test('cancel restores canonical cart and checkout retries send a stable identity and eligible destination', async ({ page }) => {
  const { seed, cart, operations, events } = await fixture(page);
  seed();
  const checkouts = [];
  await page.route('**/api/create-checkout-session', route => {
    checkouts.push(route.request().postDataJSON());
    return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Checkout is temporarily unavailable.' }) });
  });
  await page.goto('/?checkout=cancel&keep=yes');
  await expect(page).toHaveURL(/keep=yes$/);
  await page.locator('#bag').click();
  await expect(page.locator('#bag')).toHaveText('Bag (1)');
  await page.locator('#goCheckout').click();
  await expect(page.locator('#goCheckout')).toBeEnabled();
  await page.locator('#goCheckout').click();
  await expect.poll(() => checkouts.length).toBe(2);
  expect(checkouts[0]).toEqual(checkouts[1]);
  expect(Object.keys(checkouts[0]).sort()).toEqual(['mutationId', 'revision']);
  expect(checkouts[0].revision).toBe(cart.revision);
  expect(operations).toHaveLength(0);
  expect(events).toContain('checkout_abandoned');
  expect(events).toContain('begin_checkout');
});

test('paid return uses orderStatus and fetches canonical cart without clearing newer selections', async ({ page }) => {
  const { seed, cart, operations } = await fixture(page);
  seed();
  await page.route('**/api/checkout-session?**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ paymentStatus: 'paid', orderStatus: 'pending' }) }));
  await page.goto('/?checkout=success&session_id=cs_test_verified');
  await expect(page.locator('#toast')).toContainText('still being recorded');
  expect(cart.items).toHaveLength(1);
  expect(operations).toHaveLength(0);
  await page.locator('#bag').click();
  await expect(page.locator('#bag')).toHaveText('Bag (1)');
});

test('authenticated event claims cart with bearer and focus refreshes retained signed URLs', async ({ page }) => {
  const { seed, claims, controls, cart } = await fixture(page);
  seed();
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('goodcompany:authenticated', { detail: { accessToken: 'test-verified-bearer' } })));
  await expect.poll(() => claims).toEqual(['Bearer test-verified-bearer']);
  controls.signedRevision = 5;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => page.evaluate(() => window.goodcompanyStore.state.cart[0].previewUrl)).toBe(`${cart.items[0].previewUrl}`);
  await expect.poll(() => cart.items[0].previewUrl).toContain('signed-5');
});

test('cross-tab notifications and pageshow synchronize canonical operations', async ({ page, context }) => {
  const { seed, cart, operations } = await fixture(page);
  seed();
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready);
  const other = await context.newPage();
  await other.goto('/'); await other.evaluate(() => window.goodcompanyGallery.ready);
  await page.locator('#bag').click();
  await page.getByRole('button', { name: 'Increase quantity' }).click();
  await page.evaluate(() => window.goodcompanyGallery.flushCart());
  await expect.poll(() => other.evaluate(() => window.goodcompanyStore.state.cart[0].qty)).toBe(2);
  expect(operations).toHaveLength(1);
  cart.items[0].quantity = 4; cart.revision += 1;
  await other.evaluate(() => window.dispatchEvent(new Event('pageshow')));
  await expect.poll(() => other.evaluate(() => window.goodcompanyStore.state.cart[0].qty)).toBe(4);
  await other.close();
});

test('double-click add is guarded and a new photo leaves prior retained cart artwork untouched', async ({ page }) => {
  const { seed, gallery, cart, operations, thumbnail, controls } = await fixture(page);
  const retained = seed();
  gallery.pets.push({ id: petId, name: 'Miso' });
  gallery.photos.push({ id: photoTwo, pet_id: petId, thumbnailUrl: thumbnail, validation_status: 'valid' });
  gallery.artworks.push({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', pet_id: petId, pet_photo_id: photoTwo,
    design_id: 'oil-0', generation_status: 'ready', previewUrl: `${thumbnail}#new-photo` });
  gallery.activePetId = petId;
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready);
  await page.locator('nav [data-shop]').first().click();
  await page.locator('[data-product="oil-0"]').first().click();
  let release;
  controls.delayMutation = new Promise(resolve => { release = resolve; });
  await page.evaluate(() => { document.querySelector('#add').click(); document.querySelector('#add').click(); });
  await expect.poll(() => operations.length).toBe(1);
  await expect(page.locator('#cartItems img').first()).toHaveAttribute('src', retained.previewUrl);
  release(); controls.delayMutation = null;
  await page.evaluate(() => window.goodcompanyGallery.flushCart());
  expect(operations[0].type).toBe('add');
  expect(cart.items).toHaveLength(2);
  expect(cart.items[0].previewUrl).toBe(retained.previewUrl);
  expect(cart.items[0].quantity).toBe(1);
});

test('optional Supabase auth callback claims after bootstrap without an auth UI', async ({ page }) => {
  const { claims, seed } = await fixture(page);
  seed();
  await page.addInitScript(() => {
    window.goodcompanyAuth = { auth: { onAuthStateChange(callback) {
      callback('INITIAL_SESSION', { access_token: 'supabase-test-token' });
      return { data: { subscription: { unsubscribe() {} } } };
    } } };
  });
  await page.goto('/');
  await expect.poll(() => claims).toEqual(['Bearer supabase-test-token']);
  await expect(page.locator('#bag')).toHaveText('Bag (1)');
});

test('signed cart links refresh at 120 seconds without gallery hydration or mutation', async ({ page }) => {
  const { seed, controls, operations } = await fixture(page);
  seed();
  await page.clock.install();
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready);
  controls.signedRevision = 120;
  await page.clock.fastForward(120_001);
  await expect.poll(() => page.evaluate(() => window.goodcompanyStore.state.cart[0].previewUrl)).toContain('signed-120');
  expect(operations).toHaveLength(0);
});

test('claim uses a JSON object and delayed cart GET cannot restore the guest cart', async ({ page }) => {
  const { seed, controls, claimBodies, cart } = await fixture(page);
  seed();
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready);
  let release;
  controls.getGate = new Promise(resolve => { release = resolve; });
  const reads = controls.getStarted;
  await page.evaluate(() => { window.auditRead = window.goodcompanyGallery.refreshCart(); });
  await expect.poll(() => controls.getStarted).toBe(reads + 1);
  controls.claimCartId = 'new-account-cart';
  await page.evaluate(() => { window.auditClaim = window.goodcompanyGallery.claim('new-owner'); });
  expect(claimBodies).toHaveLength(0); // Ownership waits for the outstanding GET.
  release(); controls.getGate = null;
  await page.evaluate(() => Promise.all([window.auditRead, window.auditClaim]));
  expect(claimBodies).toEqual([{}]);
  expect(await page.evaluate(async () => (await window.goodcompanyGallery.flushCart()).id)).toBe('new-account-cart');
  expect(cart.items).toHaveLength(1);
});

test('delayed gallery read is invalidated by logout, and account gallery disappears across tabs', async ({ page, context }) => {
  const { seed, gallery, thumbnail, controls, logouts } = await fixture(page);
  seed();
  gallery.pets.push({ id: petId, name: 'Private account pet' });
  gallery.photos.push({ id: photoId, pet_id: petId, thumbnailUrl: thumbnail, validation_status: 'valid' });
  gallery.activePetId = petId;
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready);
  await page.evaluate(() => window.goodcompanyGallery.claim('account-owner'));
  const other = await context.newPage();
  await other.goto('/'); await other.evaluate(() => window.goodcompanyGallery.ready);
  let release;
  controls.galleryGate = new Promise(resolve => { release = resolve; });
  const reads = controls.galleryStarted;
  await page.evaluate(() => { window.auditGallery = window.goodcompanyGallery.refresh(); });
  await expect.poll(() => controls.galleryStarted).toBeGreaterThan(reads);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('goodcompany:signed-out')));
  expect(await page.evaluate(() => window.goodcompanyStore.state.pet)).toBeNull();
  expect(await page.evaluate(() => window.goodcompanyStore.state.cart)).toEqual([]);
  release(); controls.galleryGate = null;
  await expect.poll(() => logouts.length).toBe(1);
  await expect.poll(() => other.evaluate(() => window.goodcompanyStore.state.cart.length)).toBe(0);
  await expect.poll(() => other.evaluate(() => window.goodcompanyStore.state.pet)).toBeNull();
  expect(await page.evaluate(async () => (await window.goodcompanyGallery.flushCart()).id)).toBe('guest-1');
  expect(await page.evaluate(() => window.goodcompanyStore.state.pet)).toBeNull();
  await other.close();
});

test('Supabase SIGNED_OUT calls logout and switching account owners rotates first', async ({ page }) => {
  const { seed, claims, logouts } = await fixture(page);
  seed();
  await page.addInitScript(() => {
    window.goodcompanyAuth = { auth: { onAuthStateChange(callback) { window.auditAuth = callback; } } };
  });
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready);
  await page.evaluate(() => window.goodcompanyGallery.claim('owner-one'));
  await page.evaluate(() => window.goodcompanyGallery.claim('owner-two'));
  expect(logouts).toHaveLength(1);
  expect(claims).toEqual(['Bearer owner-one', 'Bearer owner-two']);
  await page.evaluate(() => window.auditAuth('SIGNED_OUT', null));
  await expect.poll(() => logouts.length).toBe(2);
  await expect(page.locator('#bag')).toHaveText('Bag (0)');
});

test('noninitial gallery refresh applies canonical pricing and notices at the same revision', async ({ page }) => {
  const { seed, cart } = await fixture(page);
  seed();
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready); await page.locator('#bag').click();
  cart.items[0].unitPriceCents = 9999; cart.subtotalCents = 9999; cart.totalCents = 9999;
  cart.notices = [{ code: 'price_changed', message: 'Your saved print price has changed.' }];
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await expect(page.locator('#cartBottom')).toContainText('$99.99');
  await expect(page.locator('#cartBottom')).toContainText('Your saved print price has changed.');
});

test('refreshed bearer tokens for the same account do not rotate ownership', async ({ page }) => {
  const { seed, cart, logouts, claims } = await fixture(page);
  seed();
  const token = expiration => `header.${Buffer.from(JSON.stringify({ sub: 'same-user', exp: expiration })).toString('base64url')}.signature`;
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready);
  await page.evaluate(value => window.goodcompanyGallery.claim(value), token(1));
  await page.evaluate(value => window.goodcompanyGallery.claim(value), token(2));
  expect(logouts).toHaveLength(0); expect(claims).toHaveLength(2);
  expect(cart.items).toHaveLength(1);
});

test('two lost mutation responses retain the receipt, block actions and retry the same body', async ({ page }) => {
  const { seed, controls, cart, operations } = await fixture(page);
  seed();
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready); await page.locator('#bag').click();
  controls.drops = 2;
  await page.getByRole('button', { name: 'Increase quantity' }).click();
  await expect(page.getByRole('button', { name: 'Retry saving bag' })).toBeVisible();
  expect(operations).toHaveLength(2);
  expect(operations[0]).toEqual(operations[1]);
  expect(cart.items[0].quantity).toBe(2);
  await expect(page.locator('#cartItems .qty span')).toHaveText('2');
  await expect(page.getByRole('button', { name: 'Increase quantity' })).toBeDisabled();
  await expect(page.locator('#goCheckout')).toBeDisabled();
  expect(await page.evaluate(() => {
    try { window.goodcompanyGallery.checkoutBody(); } catch { return 'blocked'; }
  })).toBe('blocked');
  const pending = await page.evaluate(() => JSON.parse(sessionStorage.getItem('goodcompany-pending-mutation')));
  expect(pending.body).toEqual(operations[0]);
  expect(JSON.stringify(pending)).not.toMatch(/previewUrl|thumbnail|accessToken|Bearer|data:image/);
  await page.getByRole('button', { name: 'Retry saving bag' }).click();
  await expect(page.locator('#goCheckout')).toBeEnabled();
  expect(operations[2]).toEqual(operations[0]);
  expect(cart.items[0].quantity).toBe(2);
  expect(await page.evaluate(() => sessionStorage.getItem('goodcompany-pending-mutation'))).toBeNull();
  await page.getByRole('button', { name: 'Increase quantity' }).click();
  await page.evaluate(() => window.goodcompanyGallery.flushCart());
  expect(cart.items[0].quantity).toBe(3);
  expect(operations[3].mutationId).not.toBe(operations[0].mutationId);
});

test('reload and refresh recover an uncertain mutation using its original receipt', async ({ page }) => {
  const { seed, controls, operations, cart } = await fixture(page);
  seed();
  await page.goto('/'); await page.evaluate(() => window.goodcompanyGallery.ready); await page.locator('#bag').click();
  controls.drops = 2;
  await page.getByRole('button', { name: 'Increase quantity' }).click();
  await expect(page.getByRole('button', { name: 'Retry saving bag' })).toBeVisible();
  await page.reload(); await page.evaluate(() => window.goodcompanyGallery.ready);
  expect(await page.evaluate(() => window.goodcompanyGallery.savingBlocked())).toBe(true);
  await page.evaluate(() => window.goodcompanyGallery.refreshCart());
  expect(operations).toHaveLength(3);
  expect(operations[2]).toEqual(operations[0]);
  expect(cart.items[0].quantity).toBe(2);
  expect(await page.evaluate(() => window.goodcompanyStore.state.cart[0].qty)).toBe(2);
});

test('payment return polls current order status and retains the server new cart', async ({ page }) => {
  const { seed, cart, operations } = await fixture(page);
  seed();
  let requests = 0;
  await page.clock.install();
  await page.route('**/api/checkout-session?**', route => {
    expect(route.request().method()).toBe('GET');
    requests++;
    if (requests === 2) cart.id = 'post-payment-cart';
    return route.fulfill({ json: { paymentStatus: 'paid', orderStatus: requests === 1 ? 'pending' : 'paid',
      order: requests === 1 ? null : { id: '11111111-1111-4111-8111-111111111111', orderNumber: 'GC-POLL',
        paymentStatus: 'paid', fulfillmentStatus: 'shipped', confirmationEmailStatus: null, items: [],
        subtotalCents: 8900, shippingCents: 695, taxCents: 0, totalCents: 9595 } } });
  });
  await page.goto('/?checkout=success&session_id=cs_test_poll&keep=yes');
  await expect(page.locator('#toast')).toContainText('still being recorded');
  await page.clock.fastForward(2001);
  await expect(page.locator('#orderTitle')).toHaveText('Thank you for your order!');
  await expect(page).toHaveURL(/keep=yes&order=11111111-1111-4111-8111-111111111111$/);
  expect(await page.evaluate(async () => (await window.goodcompanyGallery.flushCart()).id)).toBe('post-payment-cart');
  expect(cart.items).toHaveLength(1); expect(operations).toHaveLength(0);
  await page.clock.fastForward(30_000);
  expect(requests).toBe(2);
});

test('pending payment return stops after ten attempts without clearing the bag', async ({ page }) => {
  const { seed, cart, operations } = await fixture(page);
  seed();
  let requests = 0;
  await page.clock.install();
  await page.route('**/api/checkout-session?**', route => {
    requests++;
    return route.fulfill({ json: { paymentStatus: 'unpaid', orderStatus: 'pending' } });
  });
  await page.goto('/?checkout=success&session_id=cs_test_pending');
  await expect.poll(() => requests).toBe(1);
  for (let attempt = 2; attempt <= 10; attempt++) {
    await page.clock.fastForward(2001);
    await expect.poll(() => requests).toBe(attempt);
    await expect(page.locator('#toast')).toContainText('Payment is still processing');
    // Let each response finish and schedule the next bounded timer.
    await page.evaluate(() => window.goodcompanyStripe.ready);
  }
  await page.clock.fastForward(60_000);
  expect(requests).toBe(10);
  expect(cart.items).toHaveLength(1); expect(operations).toHaveLength(0);
});