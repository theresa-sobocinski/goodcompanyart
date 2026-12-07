import { test, expect } from '@playwright/test';
import sharp from 'sharp';

const petId = '11111111-1111-4111-8111-111111111111';
const photoId = '22222222-2222-4222-8222-222222222222';
const originalId = '33333333-3333-4333-8333-333333333333';
const regenId = '44444444-4444-4444-8444-444444444444';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function fixture(page, { populated = true, directUploads = true, trio = false } = {}) {
  await page.route('**/product-catalog.js', async route => {
    expect(new URL(route.request().url()).hostname).toBe('127.0.0.1');
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\n;((base) => {
      globalThis.goodcompanyCatalog = { ...base, purchasingVerified: true,
        settings: { ...base.settings, shippingVerified: true, bundlePrices: [{ size: '12 × 16', frameTier: 'standard', quantity: 2, priceCents: 15900 }${trio ? ", { size: '12 × 16', frameTier: 'standard', quantity: 3, priceCents: 21900 }" : ""}] },
        variants: base.variants.map((variant, index) => ({ ...variant, id: 'fixture-variant-' + index,
          frameTier: 'standard', available: true, purchasingVerified: true, supplierMappingVerified: true,
          productSpecifications: { paperType: 'Supplier-verified fixture paper', physicalMatIncluded: false } })) };
    })(globalThis.goodcompanyCatalog);` });
  });
  const bytes = await sharp({ create: { width: 800, height: 800, channels: 3, background: '#aaccaa' } }).jpeg().toBuffer();
  const image = `data:image/jpeg;base64,${bytes.toString('base64')}`;
  const cart = { id: '66666666-6666-4666-8666-666666666666', revision: 0, currency: 'usd', items: [], subtotalCents: 0, discountCents: 0, totalCents: 0, notices: [], digitalAddonPriceCents: null };
  const templates = [
    { designId: 'oil-0', name: 'Approved oil', styleId: 'oil', styleName: 'Oil', themes: [{ id: 'classic', name: 'Classic' }], description: 'A classic pet portrait.', sampleUrl: image, featured: true },
    { designId: 'character-0', name: 'Approved character', styleId: 'character', styleName: 'Character', themes: [{ id: 'playful', name: 'Playful' }], description: 'A playful portrait.', sampleUrl: image, featured: false },
    { designId: 'sketchbook-0', name: 'Approved sketch', styleId: 'sketchbook', styleName: 'Sketchbook', themes: [{ id: 'classic', name: 'Classic' }], description: '', sampleUrl: image, featured: false },
  ];
  if (trio) for (const i of [1,2]) templates.push({ ...templates[0], designId: 'oil-' + i, name: 'Approved oil ' + i });
  if (trio) for (const i of [1,2]) templates.push({ ...templates[1], designId: 'character-' + i, name: 'Approved character ' + i });
  const gallery = { templates, personalization: { initialPreviews: 3, additionalPreviews: 6, regenerations: 2, maxPhotoBytes: 20 * 1024 * 1024, directUploads }, pets: [], photos: [], artworks: [], activePetId: null, persistentCart: cart };
  const calls = { uploads: [], puts: [], completes: [], photos: [], generates: [], regenerates: [], mutations: [], events: [], reads: 0 };
  const controls = { completionFailures: 0, uploadStatus: 200, regenerateFailures: 0 };
  const addPhoto = (id = photoId) => {
    if (!gallery.pets.length) gallery.pets.push({ id: petId, name: 'Miso' });
    if (!gallery.photos.some(photo => photo.id === id)) gallery.photos.push({ id, pet_id: petId, thumbnailUrl: image, validation_status: 'valid', warnings: ['Lighting is uneven.'] });
    gallery.activePetId = petId;
  };
  const artwork = (id = originalId, overrides = {}) => ({ id, pet_id: petId, pet_photo_id: photoId, design_id: 'oil-0', template_id: 'approved-template', regeneration_index: 0, artworkVersionId: `version-${id}`, generation_status: 'ready', thumbnailUrl: `${image}#${id}`, previewUrl: `${image}#${id}`, favorite: false, attempts: 0, retry_safe: true, ...overrides });
  if (populated) { addPhoto(); gallery.artworks.push(artwork()); }
  await page.route('**/signed-upload**', async route => {
    calls.puts.push({ method: route.request().method(), headers: route.request().headers(), bytes: route.request().postDataBuffer() });
    await route.fulfill({ status: 200, json: { Key: 'private/pet.jpg' } });
  });
  // Every gallery route is mocked; any unexpected route fails rather than
  // reaching storage, a real provider, or the live generation worker.
  await page.route('**/api/gallery**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice('/api/gallery'.length);
    const body = request.method() === 'GET' || path === '/photos' ? {} : request.postDataJSON();
    let result = { saved: true };
    if (!path) { calls.reads++; result = gallery; }
    else if (path === '/uploads') {
      calls.uploads.push(body);
      if (controls.uploadStatus !== 200) return route.fulfill({ status: controls.uploadStatus, json: { error: 'Direct upload unavailable' } });
      result = { uploadId: 'upload-receipt', uploadUrl: new URL('/signed-upload', request.url()).href };
    } else if (path === '/uploads/complete') {
      calls.completes.push(body);
      if (controls.completionFailures-- > 0) return route.fulfill({ status: 503, json: { error: 'Completion temporarily unavailable' } });
      addPhoto(); result = { photoId, petId, status: 'queued' };
    } else if (path === '/photos') {
      calls.photos.push(request.postDataBuffer()); addPhoto(); result = { photoId, petId, status: 'queued' };
    } else if (path === '/generate') {
      calls.generates.push(body);
      const designs = body.initial ? ['oil-0', 'character-0', 'sketchbook-0'] : [body.designId];
      for (const [index, designId] of designs.entries()) {
        if (!gallery.artworks.some(item => item.design_id === designId && item.pet_photo_id === body.photoId)) gallery.artworks.push(artwork(`55555555-5555-4555-8555-55555555555${gallery.artworks.length}`, { design_id: designId, pet_photo_id: body.photoId, generation_status: 'queued' }));
      }
      result = { artworks: gallery.artworks };
    } else if (path === '/regenerate') {
      calls.regenerates.push(body);
      if (controls.regenerateFailures-- > 0) return route.fulfill({ status: 503, json: { error: 'Generation temporarily unavailable' } });
      gallery.artworks.push(artwork(regenId, { regeneration_index: 1, generation_status: 'queued' }));
      result = { artwork: gallery.artworks.at(-1) };
    } else if (path === '/favorite') gallery.artworks.find(item => item.id === body.artworkId).favorite = body.favorite;
    else if (path === '/active-pet') gallery.activePetId = body.petId;
    else if (path === '/retry') gallery.artworks.find(item => item.id === body.artworkId).generation_status = 'queued';
    else if (path === '/events') { expect(Object.keys(body)).toEqual(['event']); expect(['gallery_viewed', 'product_viewed', 'cart_viewed', 'cart_restored', 'begin_checkout', 'checkout_abandoned', 'size_selected', 'frame_selected', 'bundle_builder_opened', 'upsell_clicked']).toContain(body.event); calls.events.push(body.event); }
    else if (path === '/cart') {
      if (request.method() !== 'GET') {
        calls.mutations.push(body);
        expect(body.mutationId).toMatch(uuid); expect(body.revision).toBe(cart.revision);
        expect(['add', 'add_bundle']).toContain(body.type);
        const items = body.type === 'add_bundle' ? body.items : [body.item];
        if (body.type === 'add_bundle') {
          expect([2,3]).toContain(items.length);
          expect(new Set(items.map(item => item.artworkVersionId)).size).toBe(items.length);
          expect(items.every(item => item.quantity === 1 && item.bundle === (items.length === 2 ? 'duo' : 'gallery3'))).toBe(true);
        }
        for (const item of items) {
          const art = gallery.artworks.find(art => art.id === item.artworkId);
          expect(item.artworkVersionId).toBe(art.artworkVersionId);
          cart.items.push({ id: `item-${cart.items.length + 1}`, ...item, productId: art.design_id, petId: art.pet_id, photoId: art.pet_photo_id, petName: 'Miso', previewUrl: art.previewUrl, unitPriceCents: 8900, available: true, artworkAvailable: true, variantAvailable: true });
        }
        cart.revision++; cart.subtotalCents = cart.items.length * 8900;
        cart.discountCents = body.type === 'add_bundle' ? (items.length === 3 ? 4800 : 1900) : 0;
        cart.totalCents = cart.subtotalCents - cart.discountCents;
      }
      result = cart;
    } else throw new Error(`Unexpected mocked gallery request: ${request.method()} ${path}`);
    await route.fulfill({ json: result });
  });
  return { gallery, calls, controls, bytes, image, artwork, addPhoto };
}

async function visit(page) {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.goodcompanyGallery));
  await page.evaluate(() => window.goodcompanyGallery.ready);
}
async function detail(page) {
  await page.locator('nav [data-shop]').first().click();
  await page.locator('[data-product="oil-0"]').first().click();
}
async function uploadFile(page, bytes) {
  await page.locator('#file').setInputFiles({ name: 'pet.jpg', mimeType: 'image/jpeg', buffer: bytes });
  await page.locator('#petName').fill('Miso');
  await page.locator('#generate').click();
}

test('explicit sandbox enables the real add-to-bag controls for a source photo and sends checkout without AI', async ({ page }) => {
  const { gallery, calls, addPhoto, image } = await fixture(page, { populated: false });
  addPhoto(); gallery.templates = []; gallery.personalization.generationReady = false;
  gallery.sandbox = { enabled: true, webhookReady: true };
  const cart = { ...gallery.persistentCart, sandbox: true, shippingVerified: true, shippingCents: 0, estimatedTotalCents: 0 };
  gallery.persistentCart = cart;
  await page.route('**/api/gallery/cart', async route => {
    if (route.request().method() !== 'GET') {
      const body = route.request().postDataJSON(); calls.mutations.push(body);
      expect(body.type).toBe('add'); expect(body.item.photoId).toBe(photoId);
      expect(body.item.artworkId).toBeUndefined();
      cart.revision++; cart.items = [{ id: 'sandbox-item', ...body.item, petId, petName: 'Miso',
        previewUrl: image, unitPriceCents: 8900, available: true, artworkAvailable: true, sandbox: true }];
      cart.subtotalCents = cart.totalCents = cart.estimatedTotalCents = 8900;
    }
    await route.fulfill({ json: cart });
  });
  const checkouts = [];
  await page.route('**/api/create-checkout-session', async route => {
    checkouts.push(route.request().postDataJSON());
    await route.fulfill({ status: 503, json: { error: 'Sandbox test stops before redirect' } });
  });
  await visit(page); await detail(page);
  await expect(page.locator('#purchaseStatus')).toContainText('Stripe sandbox test only');
  await expect(page.locator('#add')).toBeEnabled();
  await page.locator('#add').click(); await page.evaluate(() => window.goodcompanyGallery.flushCart());
  await expect(page.locator('#cartItems img')).toHaveAttribute('src', image);
  await expect(page.locator('#cartBottom')).toContainText('TEST BAG');
  await expect(page.locator('.commerce-destination')).toHaveCount(0);
  await expect(page.locator('#goCheckout')).toBeEnabled();
  await page.locator('#goCheckout').click();
  await expect.poll(() => checkouts.length).toBe(1);
  expect(checkouts[0].revision).toBe(1); expect(calls.generates).toHaveLength(0);
});

test('approved templates gate on-demand CTAs without changing sample storefront', async ({ page }) => {
  const { calls } = await fixture(page);
  await visit(page);
  await page.locator('nav [data-shop]').first().click();
  await expect(page.locator('.product')).toHaveCount(18);
  await expect(page.locator('[data-preview-design="character-0"]')).toHaveText('Preview with your pet');
  await expect(page.locator('[data-preview-design="oil-1"]')).toHaveCount(0);
  await page.locator('[data-preview-design="character-0"]').click();
  await expect.poll(() => calls.generates.length).toBe(1);
  expect(calls.generates[0]).toEqual({ photoId, designId: 'character-0' });
  await page.locator('[data-product="oil-1"]').first().click();
  await expect(page.locator('.detail-info')).toContainText('Personalization unavailable for this design');
  expect(calls.generates).toHaveLength(1);
});

test('empty templates permits photo storage without generating artwork or hiding samples', async ({ page }) => {
  const { gallery, calls, bytes } = await fixture(page, { populated: false });
  gallery.templates = [];
  await visit(page);
  await expect(page.locator('header [data-gallery]')).toBeEnabled();
  await page.locator('header [data-gallery]').click(); await page.locator('#app [data-upload]').first().click();
  await expect(page.locator('#generate')).toHaveText('Save photo');
  await expect(page.locator('#uploadInner')).toContainText('Artwork generation is not available yet.');
  await uploadFile(page, bytes);
  await expect(page.locator('#upload')).not.toHaveClass(/open/);
  await expect(page.locator('.gallery-pet-photo').first()).toBeVisible();
  await expect(page.locator('#app')).toContainText('Your photo is saved privately. No AI artwork has been generated.');
  expect(calls.uploads).toHaveLength(1); expect(calls.puts).toHaveLength(1); expect(calls.completes).toHaveLength(1);
  expect(gallery.artworks).toHaveLength(0);
  gallery.photos[0].validation_status = 'queued';
  await page.reload();
  await page.waitForFunction(() => Boolean(window.goodcompanyGallery));
  await expect(page.locator('.gallery-pet-photo').first()).toBeVisible();
  await expect(page.getByText('Validating photo', { exact: true })).toHaveCount(0);
  await page.locator('nav [data-shop]').first().click();
  await expect(page.locator('.product')).toHaveCount(18);
  await page.locator('header [data-gallery]').click();
  await expect(page.locator('[data-sample-design]')).toHaveCount(18);
  await expect(page.getByText('Personalization is currently unavailable. Explore the design examples below.')).toBeVisible();
  await expect(page.locator('[data-preview-design]')).toHaveCount(0);
  expect(calls.generates).toHaveLength(0); expect(calls.uploads).toHaveLength(1);
});

for (const directUploads of [true, false]) {
  test(`unavailable AI permits ${directUploads ? 'direct' : 'legacy'} photo storage with approved templates`, async ({ page }) => {
    const { gallery, calls, bytes } = await fixture(page, { populated: false, directUploads });
    gallery.personalization.generationReady = false;
    await visit(page);
    await page.locator('header [data-gallery]').click(); await page.locator('#app [data-upload]').first().click();
    await expect(page.locator('#generate')).toHaveText('Save photo');
    await page.locator('#file').setInputFiles({ name: 'pet.jpg', mimeType: 'image/jpeg', buffer: bytes });
    await expect(page.locator('#drop img')).toBeVisible();
    await page.locator('#generate').click();
    await expect(page.locator('#upload')).not.toHaveClass(/open/);
    await expect(page.locator('#app')).toContainText('Your photo is saved privately. No AI artwork has been generated.');
    await expect(page.locator('[data-preview-design]')).toHaveCount(0);
    expect(gallery.photos).toHaveLength(1); expect(gallery.artworks).toHaveLength(0);
    expect(calls.generates).toHaveLength(0);
    expect(calls.uploads).toHaveLength(directUploads ? 1 : 0);
    expect(calls.photos).toHaveLength(directUploads ? 0 : 1);
  });
}

test('new approved design hydrates with a new style, configured sample, and exact purchasable artwork', async ({ page }) => {
  const { gallery, calls, image } = await fixture(page);
  await visit(page);
  await page.locator('nav [data-shop]').first().click();
  const legacy = await page.locator('.product').evaluateAll(elements => elements.map(element => ({
    name: element.querySelector('.captionline span').textContent,
    sample: element.querySelector('img').getAttribute('src'),
  })));
  const designId = 'mosaic-moon';
  const sampleUrl = `${image}#configured-mosaic-sample`;
  const description = 'A luminous mosaic portrait with a midnight palette.';
  gallery.templates.push({ designId, name: 'Moonlit Mosaic', styleId: 'mosaic', styleName: 'Mosaic',
    themes: [{ id: 'celestial', name: 'Celestial' }], description, sampleUrl, featured: false });
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await expect(page.locator('.product')).toHaveCount(19);
  expect(await page.locator('.product').evaluateAll(elements => elements.slice(0, 18).map(element => ({
    name: element.querySelector('.captionline span').textContent,
    sample: element.querySelector('img').getAttribute('src'),
  })))).toEqual(legacy);
  const product = page.locator(`[data-product="${designId}"]`).first();
  await expect(product).toContainText('Moonlit Mosaic');
  await expect(product).toContainText('Mosaic · Framed art');
  await expect(product.locator('img')).toHaveAttribute('src', sampleUrl);
  await product.click();
  await expect(page.locator('.detail-info h1')).toHaveText('Moonlit Mosaic');
  await expect(page.locator('.detail-info > p').first()).toHaveText(description);
  await expect(page.locator('.detail-grid > .stage img')).toHaveAttribute('src', sampleUrl);
  await page.locator('[data-size="18 × 24"]').click();
  await page.locator('[data-frame="metal-black"]').click();
  await expect(page.locator('.detail-grid > .stage img')).toHaveAttribute('src', sampleUrl);
  expect(calls.generates).toHaveLength(0); expect(calls.regenerates).toHaveLength(0);
  await page.getByRole('button', { name: 'My Gallery', exact: true }).click();
  await page.locator('#galleryStyle').selectOption('mosaic');
  await page.locator('#galleryTheme').selectOption('celestial');
  await expect(page.locator('[data-sample-design]')).toHaveCount(1);
  const example = page.locator(`[data-sample-design="${designId}"]`);
  await expect(example).toContainText('Moonlit Mosaic');
  await expect(example).toContainText('Mosaic');
  await expect(example).toContainText('Celestial');
  await expect(example.locator('img')).toHaveAttribute('src', sampleUrl);
  await example.locator('[data-preview-design]').click();
  await expect.poll(() => calls.generates.length).toBe(1);
  expect(calls.generates).toEqual([{ photoId, designId }]);
  const generated = gallery.artworks.find(art => art.design_id === designId);
  generated.generation_status = 'ready';
  generated.previewUrl = `${image}#exact-mosaic-artwork`;
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await expect(example.locator('img')).toHaveAttribute('src', sampleUrl);
  await example.getByRole('button', { name: 'Choose frame & size' }).click();
  await expect(page.locator('#artworkVersion')).toHaveValue(generated.id);
  await expect(page.locator('.detail-grid > .stage img')).toHaveAttribute('src', generated.previewUrl);
  await page.locator('[data-size="9 × 12"]').click();
  await page.locator('[data-frame="white"]').click();
  await expect(page.locator('#artworkVersion')).toHaveValue(generated.id);
  await expect(page.locator('.detail-grid > .stage img')).toHaveAttribute('src', generated.previewUrl);
  expect(calls.generates).toHaveLength(1); expect(calls.regenerates).toHaveLength(0);
  await page.locator('#add').click();
  await page.evaluate(() => window.goodcompanyGallery.flushCart());
  expect(calls.mutations[0].item).toMatchObject({ artworkId: generated.id,
    artworkVersionId: generated.artworkVersionId, size: '9 × 12', frame: 'white', quantity: 1 });
});

test('new approved design without sample never substitutes a legacy sample or another pet artwork', async ({ page }) => {
  const { gallery, calls } = await fixture(page);
  gallery.templates.push({ designId: 'oil-new', name: 'New oil design', styleId: 'oil', styleName: 'Oil',
    themes: [], description: 'Waiting for its own sample.', sampleUrl: null, featured: false });
  await visit(page);
  await page.locator('nav [data-shop]').first().click();
  await expect(page.locator('.product')).toHaveCount(19);
  const product = page.locator('[data-product="oil-new"]').first();
  await expect(product.locator('img')).toHaveCount(0);
  await expect(product).toContainText('Sample unavailable');
  await product.click();
  await expect(page.locator('.detail-grid > .stage img')).toHaveCount(0);
  await expect(page.locator('.detail-grid > .stage')).toContainText('Sample unavailable');
  await page.locator('[data-frame="black"]').click();
  await page.locator('[data-size="18 × 24"]').click();
  await expect(page.locator('.detail-grid > .stage img')).toHaveCount(0);
  await page.getByRole('button', { name: 'My Gallery', exact: true }).click();
  await expect(page.locator('[data-sample-design="oil-new"] img')).toHaveCount(0);
  await expect(page.locator('[data-sample-design="oil-new"]')).toContainText('Sample unavailable');
  expect(calls.generates).toHaveLength(0);
});

test('configured malicious metadata renders literally in shop, gallery, detail and bag without HTML injection', async ({ page }) => {
  const { gallery, calls, image, artwork } = await fixture(page);
  const name = 'Portrait & <img src=x onerror="window.catalogXss=1"> "Muse" &amp;';
  const styleName = 'Ink <svg onload="window.catalogXss=2"> & "Wash"';
  const themeName = '<iframe srcdoc="bad"> & Theme';
  const description = '<script>window.catalogXss=3</script> Soft & bright &amp;';
  const designId = 'safe-metadata';
  gallery.templates.push({ designId, name, styleId: 'ink-wash', styleName,
    themes: [{ id: 'safe-theme', name: themeName }], description, sampleUrl: `${image}#safe`, featured: false });
  await visit(page);
  await page.locator('nav [data-shop]').first().click();
  await expect(page.locator(`[data-product="${designId}"] .captionline span`).first()).toHaveText(name);
  await page.locator('.tabs button').filter({ hasText: styleName }).click();
  await expect(page.locator('.shop-title')).toHaveText(styleName);
  await page.locator(`[data-product="${designId}"]`).first().click();
  await expect(page.locator('.detail-info h1')).toHaveText(name);
  await expect(page.locator('.detail-info > .small').first()).toHaveText(`${styleName} COLLECTION`);
  await expect(page.locator('.detail-info > p').first()).toHaveText(description);
  await expect(page.locator('.detail-grid > .stage img')).toHaveAttribute('alt', `${name} framed artwork`);
  await page.locator('[data-frame="black"]').click();
  await expect(page.locator('.detail-info h1')).toHaveText(name);
  await page.getByRole('button', { name: 'My Gallery', exact: true }).click();
  await page.locator('#galleryStyle').selectOption('ink-wash');
  await page.locator('#galleryTheme').selectOption('safe-theme');
  const example = page.locator(`[data-sample-design="${designId}"]`);
  await expect(example.locator('.captionline')).toHaveText(name);
  await expect(example).toContainText(styleName);
  await expect(example).toContainText(themeName);
  await expect(example).toContainText(description);
  gallery.artworks.push(artwork('safe-artwork', { design_id: designId }));
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await example.getByRole('button', { name: 'Choose frame & size' }).click();
  await page.locator('#add').click();
  await page.evaluate(() => window.goodcompanyGallery.flushCart());
  await expect(page.locator('#cartItems')).toContainText(name);
  await expect(page.locator('#cartItems')).toContainText(styleName);
  await expect(page.locator('#app img[src="x"], #app svg[onload], #app iframe, #app script, #cartItems img[src="x"], #cartItems svg[onload], #cartItems iframe, #cartItems script')).toHaveCount(0);
  expect(await page.evaluate(() => window.catalogXss)).toBeUndefined();
  expect(calls.generates).toHaveLength(0);
});

test('direct upload completion retry retains receipt and sends exactly one selected preview from product', async ({ page }) => {
  const { gallery, calls, controls, bytes } = await fixture(page, { populated: false });
  controls.completionFailures = 1;
  await visit(page); await detail(page);
  await page.locator('[data-size="18 × 24"]').click();
  await page.locator('[data-frame="black"]').click();
  await page.locator('.detail-info [data-upload]').click();
  await uploadFile(page, bytes);
  await expect(page.locator('#uploadError')).toHaveText('Completion temporarily unavailable');
  await page.locator('#generate').click();
  await expect(page.locator('#upload')).not.toHaveClass(/open/);
  expect(calls.uploads).toEqual([{ size: bytes.length, mimeType: 'image/jpeg', petName: 'Miso' }]);
  expect(calls.puts).toHaveLength(1);
  expect(calls.puts[0]).toMatchObject({ method: 'PUT', headers: { 'content-type': 'image/jpeg', 'x-upsert': 'false' } });
  expect(calls.puts[0].bytes.equals(bytes)).toBeTruthy();
  expect(calls.completes).toEqual([{ uploadId: 'upload-receipt' }, { uploadId: 'upload-receipt' }]);
  expect(calls.photos).toHaveLength(0);
  expect(calls.generates).toEqual([{ photoId, designId: 'oil-0' }]);
  expect(gallery.artworks).toHaveLength(1);
  await expect(page.locator('[data-size="18 × 24"]')).toHaveClass(/selected/);
  await expect(page.locator('[data-frame="black"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.detail-info')).toContainText('Lighting is uneven.');
  await expect(page.locator('.detail-info')).toContainText('Creating artwork - queued');
});

test('unsupported direct upload never silently falls back to legacy photo route', async ({ page }) => {
  const { calls, controls, bytes } = await fixture(page, { populated: false });
  controls.uploadStatus = 404;
  await visit(page); await page.locator('header [data-gallery]').click(); await page.locator('#app [data-upload]').first().click();
  await uploadFile(page, bytes);
  await expect(page.locator('#uploadError')).toHaveText('Direct upload unavailable');
  expect(calls.photos).toHaveLength(0); expect(calls.puts).toHaveLength(0); expect(calls.generates).toHaveLength(0);
});

for (const legacy of ['false', 'missing']) {
  test(`legacy upload remains available when directUploads is ${legacy}`, async ({ page }) => {
    const { gallery, calls, bytes } = await fixture(page, { populated: false, directUploads: false });
    if (legacy === 'missing') { delete gallery.personalization.directUploads; delete gallery.templates; }
    await visit(page); await page.locator('header [data-gallery]').click(); await page.locator('#app [data-upload]').first().click();
    await uploadFile(page, bytes);
    await expect(page.locator('#upload')).not.toHaveClass(/open/);
    expect(calls.photos).toHaveLength(1); expect(calls.uploads).toHaveLength(0);
    expect(calls.generates).toHaveLength(0);
    await expect(page.locator('[data-artwork-id]')).toHaveCount(0);
    await page.locator('[data-sample-design="oil-0"] [data-preview-design]').click();
    await expect.poll(() => calls.generates.length).toBe(1);
    expect(calls.generates).toEqual([{ photoId, designId: 'oil-0' }]);
    await expect(page.locator('[data-artwork-id]')).toHaveCount(1);
  });
}

test('ready original stays selected through queued regeneration, completion and reload; chosen version adds exactly', async ({ page }) => {
  const { gallery, calls, controls } = await fixture(page);
  controls.regenerateFailures = 1;
  await visit(page); await detail(page);
  await expect(page.locator('#artworkVersion')).toHaveValue(originalId);
  await page.locator('[data-regenerate]').click();
  await expect(page.locator('#toast')).toContainText('Generation temporarily unavailable');
  await page.locator('[data-regenerate]').click();
  await expect(page.locator('.artwork-version-controls')).toContainText('Version 2: Creating artwork - queued');
  expect(calls.regenerates).toHaveLength(2);
  expect(calls.regenerates[0]).toEqual(calls.regenerates[1]);
  expect(calls.regenerates[0]).toEqual({ artworkId: originalId, requestId: expect.stringMatching(uuid) });
  await expect(page.locator('#artworkVersion')).toHaveValue(originalId);
  await expect(page.locator('#add')).toBeEnabled();
  await expect(page.locator('[data-regenerate]')).toBeDisabled();
  gallery.artworks[1].generation_status = 'ready';
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await expect(page.locator('#artworkVersion')).toHaveValue(originalId);
  await page.reload(); await page.waitForFunction(() => Boolean(window.goodcompanyGallery)); await page.evaluate(() => window.goodcompanyGallery.ready);
  await expect(page.locator('#artworkVersion')).toHaveValue(originalId);
  await page.locator('#artworkVersion').selectOption(regenId);
  await expect(page.locator('.detail-grid>.stage img')).toHaveAttribute('src', gallery.artworks[1].previewUrl);
  await page.reload(); await page.waitForFunction(() => Boolean(window.goodcompanyGallery)); await page.evaluate(() => window.goodcompanyGallery.ready);
  await expect(page.locator('#artworkVersion')).toHaveValue(regenId);
  await page.locator('#add').click();
  await page.evaluate(() => window.goodcompanyGallery.flushCart());
  expect(calls.mutations[0].item).toMatchObject({ artworkId: regenId, artworkVersionId: `version-${regenId}` });
  expect(calls.events).toContain('product_viewed');
});

test('gallery history includes old photos and failed versions, filters and favorites, and adds exact multi-piece set', async ({ page }) => {
  const { gallery, calls, artwork, addPhoto } = await fixture(page);
  const oldPhoto = '77777777-7777-4777-8777-777777777777';
  addPhoto(oldPhoto);
  gallery.artworks.push(artwork(regenId, { pet_photo_id: oldPhoto, regeneration_index: 1 }), artwork('failed-version', { generation_status: 'failed', regeneration_index: 2, error_message: 'Preview failed', attempts: 2 }));
  await visit(page); await page.getByRole('button', { name: 'My Gallery', exact: true }).click();
  await expect(page.locator('[data-artwork-id]')).toHaveCount(3);
  await expect(page.locator('[data-sample-design]')).toHaveCount(18);
  await expect(page.locator('[data-artwork-id="failed-version"]')).toContainText('Preview failed');
  await expect(page.locator('.gallery-pet-photo').first()).toBeVisible();
  await page.locator('#galleryTheme').selectOption('playful');
  await expect(page.locator('[data-sample-design]')).toHaveCount(1);
  await expect(page.locator('[data-artwork-id]')).toHaveCount(0);
  await page.locator('#galleryTheme').selectOption('');
  await page.locator('#galleryStyle').selectOption('oil');
  await expect(page.locator('[data-sample-design]')).toHaveCount(6);
  await page.locator(`[data-favorite="${originalId}"]`).click();
  await expect(page.locator(`[data-favorite="${originalId}"]`)).toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-gallery-filter="favorites"]').click();
  await expect(page.locator('[data-artwork-id]')).toHaveCount(1);
  await page.locator('[data-gallery-filter="all"]').click();
  await page.locator('.gallery-duo-intro [data-open-builder]').click();
  await page.locator(`[data-set-artwork="${originalId}"]`).check();
  await page.locator(`[data-set-artwork="${regenId}"]`).check();
  await expect(page.locator('.gallery-set-bar')).toContainText('2 pieces selected');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.locator('[data-add-set]').click();
  await expect.poll(() => calls.mutations.length).toBe(1);
  await page.evaluate(() => window.goodcompanyGallery.flushCart());
  expect(calls.mutations[0].type).toBe('add_bundle');
  expect(calls.mutations[0].items.map(item => [item.artworkId, item.artworkVersionId])).toEqual([[originalId, `version-${originalId}`], [regenId, `version-${regenId}`]]);
  expect(calls.events).toContain('gallery_viewed');
  await page.locator('[data-close="cart"]').click();
  await page.locator(`[data-select-artwork="${originalId}"]`).click();
  await expect(page.locator('#artworkVersion')).toHaveValue(originalId);
  await expect(page.locator('.detail-grid>.stage img')).toHaveAttribute('src', gallery.artworks[0].previewUrl);
});

test('source photo fills the frame until ready artwork replaces it without losing the selected finish', async ({ page }) => {
  const { gallery, calls, image, artwork } = await fixture(page);
  gallery.artworks = [];
  gallery.personalization.generationReady = false;
  await visit(page); await detail(page);
  await expect(page.locator('.detail-grid > .stage img')).toHaveAttribute('src', image);
  await expect(page.locator('.detail-grid > .stage')).toContainText('Your photo · artwork not generated');
  await expect(page.locator('.mini-pet')).toContainText('Original photo · not generated artwork');
  await expect(page.locator('#add')).toBeVisible();
  await expect(page.locator('#add')).toBeDisabled();
  await expect(page.locator('#purchaseStatus')).toContainText('when your artwork is ready');
  await expect(page.locator('.detail-info [data-open-builder]')).toHaveCount(0);
  await page.locator('[data-frame="black"]').click();
  const generated = artwork(); gallery.artworks.push(generated);
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await expect(page.locator('.detail-grid > .stage img')).toHaveAttribute('src', generated.previewUrl);
  await expect(page.locator('.detail-grid > .stage .frame')).toHaveClass(/black/);
  await expect(page.locator('.photo-frame-preview')).toHaveCount(0);
  await expect(page.locator('#add')).toBeEnabled();
  await page.locator('#add').click();
  await page.evaluate(() => window.goodcompanyGallery.flushCart());
  expect(calls.mutations[0]).toMatchObject({ type: 'add', item: { artworkId: originalId, artworkVersionId: `version-${originalId}`, frame: 'black' } });
  expect(calls.generates).toHaveLength(0);
});

test('unowned saved selections are discarded and newer queued jobs never substitute for ready art', async ({ page }) => {
  const { gallery, artwork } = await fixture(page);
  gallery.artworks.push(artwork(regenId, { regeneration_index: 1, generation_status: 'queued' }));
  await page.addInitScript(() => localStorage.setItem('goodcompany-gallery-view', JSON.stringify({ page: 'detail', designId: 'oil-0', selectedArtworkIds: { 'oil-0': 'someone-elses-art' }, selectedPhotoIds: { '11111111-1111-4111-8111-111111111111': 'unowned-photo' } })));
  await visit(page);
  await expect(page.locator('#artworkVersion')).toHaveValue(originalId);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('goodcompany-gallery-view')));
  expect(saved.selectedArtworkIds['oil-0']).toBe(originalId);
  expect(Object.values(saved.selectedPhotoIds)).not.toContain('unowned-photo');
  await expect(page.locator('#add')).toBeEnabled();
});

test('expired signed images trigger bounded refresh without changing selected versions', async ({ page }) => {
  const { gallery, calls } = await fixture(page);
  await page.route('**/expired-art*', route => route.fulfill({ status: 403, body: 'Expired' }));
  gallery.artworks[0].previewUrl = 'http://127.0.0.1:4343/expired-art';
  await visit(page); await detail(page);
  await expect.poll(() => calls.reads).toBeGreaterThan(1);
  const reads = calls.reads;
  await page.locator('.detail-grid>.stage img').evaluate(image => { for (let i = 0; i < 5; i++) image.dispatchEvent(new Event('error')); });
  await expect(page.locator('#artworkVersion')).toHaveValue(originalId);
  expect(calls.reads).toBe(reads);
});

test('configured photo size limit rejects file before any upload', async ({ page }) => {
  const { gallery, calls } = await fixture(page, { populated: false });
  gallery.personalization.maxPhotoBytes = 1024 * 1024;
  await visit(page); await page.locator('header [data-gallery]').click(); await page.locator('#app [data-upload]').first().click();
  await page.locator('#file').setInputFiles({ name: 'pet.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(1024 * 1024 + 1) });
  await expect(page.locator('#uploadError')).toHaveText('Choose a photo under 1 MB.');
  await expect(page.locator('#generate')).toBeDisabled();
  expect(calls.uploads).toHaveLength(0);
});
test('direct artwork browsing and trio examples create no generation requests', async ({ page }) => {
  const { calls } = await fixture(page, { populated: false });
  await visit(page);
  await expect(page.locator('.gc-reassurance')).toBeVisible();
  await expect(page.locator('.hero .primary')).toHaveText('Shop artwork →');
  await page.locator('.hero .primary').click();
  await page.locator('nav [data-shop]').first().click();
  await page.locator('.tabs [data-shop="Oil"]').click();
  await page.locator('[data-product="oil-0"]').first().click();
  expect(calls.generates).toHaveLength(0);
  expect(calls.uploads).toHaveLength(0);
  await page.locator('[data-home]').first().click();
  await page.locator('.gc-gallery-merch [data-curated-set="Oil"]').click();
  await expect(page.locator('#setBuilderTitle')).toHaveText('The Oil Gallery');
  await expect(page.locator('.gc-included figure')).toHaveCount(3);
  await expect(page.locator('.gc-set-purchase [data-upload]')).toBeDisabled();
  await expect(page.locator('[data-add-set]')).toHaveCount(0);
  expect(calls.generates).toHaveLength(0);
});


test('collection features three large designs, then a gallery set and remaining designs', async ({ page }) => {
  const { calls } = await fixture(page, { populated: false });
  await page.setViewportSize({ width: 1280, height: 900 });
  await visit(page);
  await page.locator('nav [data-shop]').first().click();
  await page.locator('.tabs [data-shop="Oil"]').click();
  const pageContent = page.locator('.gc-collection-page');
  await expect(pageContent.locator('h1')).toHaveText('Oil');
  await expect(pageContent.locator(':scope > .gc-collection-grid > .gc-design-card')).toHaveCount(3);
  await expect(pageContent.locator('.gc-more-designs .gc-design-card')).toHaveCount(3);
  await expect(pageContent.locator('.gc-design-action').first()).toHaveText('Personalize →');
  const feature = pageContent.locator('.gc-collection-set .gc-set-feature');
  await expect(feature.locator('h2')).toHaveText('Oil Set');
  await expect(feature.locator('.gc-room-prints .frame')).toHaveCount(3);
  await expect(feature.locator('[data-curated-set]')).toHaveText('Personalize the set →');
  const bounds = await feature.evaluate(element => {
    const visual = element.querySelector('.gc-set-visual').getBoundingClientRect();
    const copy = element.querySelector('.gc-set-copy').getBoundingClientRect();
    return { visualRight: visual.right, copyLeft: copy.left };
  });
  expect(bounds.visualRight).toBeLessThanOrEqual(bounds.copyLeft);
  expect(calls.generates).toHaveLength(0);
  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await feature.evaluate(element => {
    const visual = element.querySelector('.gc-set-visual').getBoundingClientRect();
    const copy = element.querySelector('.gc-set-copy').getBoundingClientRect();
    return { visualBottom: visual.bottom, copyTop: copy.top, overflow: document.documentElement.scrollWidth > innerWidth };
  });
  expect(mobile.visualBottom).toBeLessThanOrEqual(mobile.copyTop);
  expect(mobile.overflow).toBe(false);
});

test('curated gallery set requests three designs once and adds all ready artwork together', async ({ page }) => {
  const { gallery, calls, bytes } = await fixture(page, { populated: false, trio: true });
  await visit(page);
  await page.locator('nav [data-shop]').first().click();
  await page.locator('.tabs [data-shop="Oil"]').click();
  await page.locator('.gc-collection-set [data-curated-set="Oil"]').click();
  await expect(page.locator('#setBuilderTitle')).toHaveText('The Oil Gallery');
  await expect(page.locator('.gc-included figure')).toHaveCount(3);
  await expect(page.locator('.gc-set-total')).toContainText('$219');
  expect(calls.generates).toHaveLength(0);
  await page.locator('.gc-set-purchase [data-upload]').click();
  await uploadFile(page, bytes);
  await expect(page.locator('#upload')).not.toHaveClass(/open/);
  await expect.poll(() => calls.generates.length).toBe(3);
  expect(calls.generates).toEqual(['oil-0','oil-1','oil-2'].map(designId => ({ photoId, designId })));
  expect(calls.uploads).toHaveLength(1);
  for (const item of gallery.artworks) item.generation_status = 'ready';
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await expect(page.locator('.gc-included figcaption span').filter({ hasText: 'Your artwork' })).toHaveCount(3);
  await page.locator('[data-add-set]').click();
  await expect.poll(() => calls.mutations.length).toBe(1);
  expect(calls.mutations[0].type).toBe('add_bundle');
  expect(calls.mutations[0].items).toHaveLength(3);
  expect(calls.generates).toHaveLength(3);
});

test('product page exposes the photo action before print configuration', async ({ page }) => {
  await fixture(page, { populated: false });
  await visit(page); await detail(page);
  const positions = await page.locator('.detail-info').evaluate(info => ({
    upload: info.querySelector('.gc-personalize-panel [data-upload]').getBoundingClientRect().top,
    config: info.querySelector('.gc-product-config').getBoundingClientRect().top
  }));
  expect(positions.upload).toBeLessThan(positions.config);
});

test('homepage prioritizes individual artwork with integrated style filters', async ({ page }) => {
  const { calls } = await fixture(page, { populated: false });
  await visit(page);
  await expect(page.locator('#collections')).toHaveCount(0);
  await expect(page.locator('.hero .gc-hero-price')).toHaveText('From $69');
  await expect(page.locator('.hero .gc-hero-reassurance')).toBeVisible();
  await expect(page.locator('#home-artwork h2')).toHaveText('Shop artwork.');
  await expect(page.locator('#how .gc-process-examples')).toBeVisible();
  await expect(page.locator('#home-sets [data-set-count="2"]')).toHaveCount(1);
  await expect(page.locator('#home-sets [data-set-count="3"]')).toHaveCount(3);
  await expect(page.locator('.gc-home-faq .gc-home-faq-cta button')).toBeVisible();
  await expect(page.locator('.gc-home-artwork-card')).toHaveCount(6);
  await expect(page.locator('.gc-home-card-price').first()).toHaveText('From $69');
  const order = await page.locator('#app').evaluate(root => [...root.children].map(node => node.id || node.className));
  expect(order.indexOf('home-artwork')).toBe(order.indexOf('hero') + 1);
  expect(order.indexOf('how')).toBeLessThan(order.indexOf('home-sets'));
  expect(order.indexOf('home-artwork')).toBeLessThan(order.indexOf('how'));
  await page.locator('.hero .primary').click();
  await page.locator('[data-home-style="Character"]').click();
  await expect(page.locator('[data-home-style="Character"]')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('.gc-home-artwork-card')).toHaveCount(6);
  await expect(page.locator('.gc-home-card-style')).toHaveText(Array(6).fill('Character'));
  await page.locator('[data-home-style="All"]').click();
  await page.locator('[data-home-more]').click();
  await expect(page.locator('.gc-home-artwork-card')).toHaveCount(18);
  await page.locator('[data-home-more]').click();
  await expect(page.locator('.gc-home-artwork-card')).toHaveCount(6);
  await page.locator('.gc-home-artwork-card [data-product="character-1"]').click();
  await expect(page.locator('.detail-info h1')).toHaveText('The Lounger');
  expect(calls.generates).toHaveLength(0);
  expect(calls.uploads).toHaveLength(0);
});

test('homepage is usable on mobile without horizontal page overflow', async ({ page }) => {
  await fixture(page, { populated: false });
  await page.setViewportSize({ width: 390, height: 844 });
  await visit(page);
  await expect(page.locator('#home-artwork')).toBeVisible();
  const fits = await page.locator('#home-artwork').evaluate(section => section.scrollWidth <= section.clientWidth + 1);
  expect(fits).toBe(true);
  await page.locator('[data-home-style="Sketchbook"]').click();
  await expect(page.locator('.gc-home-card-style').first()).toHaveText('Sketchbook');
});


test('product format selector shows only curated verified formats and updates the product without generating', async ({ page }) => {
  const { calls } = await fixture(page, { populated: false, trio: true });
  await visit(page);
  await page.locator('nav [data-shop]').first().click();
  await page.locator('.tabs [data-shop="Character"]').click();
  await page.locator('[data-product="character-1"]').first().click();
  await expect(page.locator('[data-pdp-format="single"]')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('.gc-format-options button')).toHaveCount(3);
  await expect(page.locator('[data-product-scene]')).toHaveAttribute('data-product-scene','artwork');
  await page.locator('[data-product-view="room"]').click();
  await expect(page.locator('[data-product-scene]')).toHaveAttribute('data-product-scene','room');
  await page.locator('[data-pdp-format="character-duo"]').click();
  await expect(page.locator('.detail-info h1')).toHaveText('The Lounger');
  await expect(page.locator('.detail-info .price')).toContainText('$159');
  await expect(page.locator('.gc-multi-print > .stage')).toHaveCount(2);
  await expect(page.locator('.gc-inline-set-info .gc-product-config select')).toHaveCount(0);
  await expect(page.locator('.gc-inline-set-info .gc-product-config [data-size]')).toBeVisible();
  await expect(page.locator('.gc-inline-set-info .gc-product-config [data-frame]').first()).toBeVisible();
  await expect(page.locator('.gc-format-includes')).toContainText('The Observer');
  await page.locator('[data-pdp-format="character-trio"]').click();
  await expect(page.locator('.detail-info .price')).toContainText('$219');
  await expect(page.locator('.gc-multi-print > .stage')).toHaveCount(3);
  await page.locator('[data-pdp-format="single"]').click();
  await expect(page.locator('.detail-info h1')).toHaveText('The Lounger');
  await expect(page.locator('[data-pdp-format="single"]')).toHaveAttribute('aria-pressed','true');
  expect(calls.generates).toHaveLength(0);
  expect(calls.uploads).toHaveLength(0);
  await page.locator('.crumb [data-shop="Character"]').click();
  await page.locator('[data-product="character-2"]').first().click();
  await expect(page.locator('.gc-format-options button')).toHaveCount(2);
  await expect(page.locator('[data-pdp-format="character-duo"]')).toHaveCount(0);
  await page.locator('.crumb [data-shop="Character"]').click();
  await page.locator('[data-product="character-3"]').first().click();
  await expect(page.locator('.gc-format-selector')).toHaveCount(0);
});

test('curated Duo and Gallery entry pages share the single-product detail format', async ({ page }) => {
  await fixture(page, { populated: false, trio: true });
  await visit(page);
  await page.locator('nav [data-shop]').first().click();
  await page.locator('.tabs [data-shop="Character"]').click();
  await page.locator('.gc-gallery-merch [data-curated-set="Character"]').click();
  await expect(page.locator('.gc-set-pdp-grid')).toHaveClass(/gc-portrait-detail/);
  await expect(page.locator('.gc-product-gallery')).toBeVisible();
  await expect(page.locator('.gc-product-thumbnails [data-product-view]')).toHaveCount(3);
  await expect(page.locator('.gc-inline-set-info h1')).toHaveText('The Character Gallery');
  await expect(page.locator('.gc-format-options [data-pdp-format="character-trio"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.gc-product-upload')).toContainText('Upload a photo');
  await expect(page.locator('.gc-product-config')).toBeVisible();
  await expect(page.locator('.gc-product-config select')).toHaveCount(0);
  await expect(page.locator('.gc-product-config [data-size]')).toBeVisible();
  await expect(page.locator('.gc-product-config [data-frame]').first()).toBeVisible();
  await page.locator('[data-pdp-format="character-duo"]').click();
  await expect(page.locator('.gc-product-print > .stage')).toHaveCount(2);
  await expect(page.locator('.gc-inline-set-info h1')).toHaveText('The Lounger');
  await page.locator('.gc-product-config [data-frame="black"]').click();
  await expect(page.locator('.gc-product-print .frame.black')).toHaveCount(2);
  await page.locator('.gc-product-config [data-size]').first().click();
  await expect(page.locator('.gc-product-config [data-size][aria-pressed="true"]')).toBeVisible();
});

test('product page duo preview uses one upload and only generates its two curated designs', async ({ page }) => {
  const { gallery, calls, bytes } = await fixture(page, { populated: false, trio: true });
  await visit(page);
  await page.locator('nav [data-shop]').first().click();
  await page.locator('.tabs [data-shop="Character"]').click();
  await page.locator('[data-product="character-1"]').first().click();
  await page.locator('[data-pdp-format="character-duo"]').click();
  await page.locator('.gc-inline-set-info .gc-product-upload').click();
  await uploadFile(page, bytes);
  await expect.poll(() => calls.generates.length).toBe(2);
  expect(calls.generates).toEqual(['character-1','character-0'].map(designId => ({ photoId, designId })));
  expect(calls.uploads).toHaveLength(1);
  for (const item of gallery.artworks) item.generation_status = 'ready';
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await expect(page.locator('[data-add-set]')).toBeEnabled();
  await page.locator('[data-pdp-format="character-trio"]').click();
  await page.locator('[data-preview-set]').click();
  await expect.poll(() => calls.generates.length).toBe(3);
  expect(calls.generates[2]).toEqual({ photoId, designId: 'character-2' });
  expect(calls.uploads).toHaveLength(1);
});


test('local development shows curated formats even before artwork and supplier approval', async ({ page }) => {
  const { gallery, calls } = await fixture(page, { populated: false });
  gallery.templates = [];
  gallery.personalization.generationReady = false;
  await visit(page);
  await page.locator('nav [data-shop]').first().click();
  await page.locator('.tabs [data-shop="Character"]').click();
  await page.locator('[data-product="character-1"]').first().click();
  await expect(page.locator('.gc-format-options button')).toHaveCount(3);
  await expect(page.locator('.gc-format-preview-note')).toBeVisible();
  await page.locator('[data-pdp-format="character-duo"]').click();
  await expect(page.locator('.gc-multi-print > .stage')).toHaveCount(2);
  await expect(page.locator('.gc-inline-set-info .gc-product-upload')).toBeDisabled();
  await page.locator('[data-pdp-format="character-trio"]').click();
  await expect(page.locator('.gc-multi-print > .stage')).toHaveCount(3);
  await expect(page.locator('.gc-inline-set-info .price')).toContainText('Set pricing not yet available');
  await expect(page.locator('.gc-inline-set-info .gc-product-upload')).toBeDisabled();
  expect(calls.generates).toHaveLength(0);
  expect(calls.mutations).toHaveLength(0);
  await page.locator('[data-pdp-format="single"]').click();
  await expect(page.locator('[data-pdp-format="single"]')).toHaveAttribute('aria-pressed','true');
});
