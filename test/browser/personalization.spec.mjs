import { test, expect } from '@playwright/test';
import sharp from 'sharp';
import { readFile } from 'node:fs/promises';

const petId = '11111111-1111-4111-8111-111111111111';
const photoId = '22222222-2222-4222-8222-222222222222';
const originalId = '33333333-3333-4333-8333-333333333333';
const regenId = '44444444-4444-4444-8444-444444444444';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function fixture(page, { populated = true, directUploads = true, trio = false, bath = false, artworkSets = true, artworkManagement = true } = {}) {
  await page.addInitScript(enabled => { window.__GOODCOMPANY_ARTWORK_SETS_ENABLED = enabled; }, artworkSets);
  // Retain coverage for dormant management features; launch tests opt out.
  await page.addInitScript(enabled => { window.__GOODCOMPANY_ARTWORK_MANAGEMENT_ENABLED = enabled; }, artworkManagement);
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
  if (bath) templates.push({ designId: 'lifestyle-0', name: 'The Bath', styleId: 'lifestyle', styleName: 'Lifestyle',
    themes: [], description: 'A painterly pet bath scene.', sampleUrl: '/artwork/bath-example-v1.png', featured: false });
  if (trio) for (const i of [1,2]) templates.push({ ...templates[0], designId: 'oil-' + i, name: 'Approved oil ' + i });
  if (trio) for (const i of [1,2]) templates.push({ ...templates[1], designId: 'character-' + i, name: 'Approved character ' + i });
  const gallery = { templates, personalization: { initialPreviews: 3, additionalPreviews: 6, regenerations: 2, maxPhotoBytes: 20 * 1024 * 1024, directUploads }, pets: [], photos: [], artworks: [], activePetId: null, persistentCart: cart };
  const calls = { uploads: [], puts: [], completes: [], photos: [], generates: [], regenerates: [], mutations: [], events: [], reads: 0 };
  // Storefront analytics go through window.goodcompanyAnalytics, which the Next.js app installs.
  // The legacy test server does not load it, so record events through a stub instead.
  await page.exposeFunction('__recordAnalyticsEvent', event => { calls.events.push(event); });
  await page.addInitScript(() => {
    window.goodcompanyAnalytics = { track: async event => { await window.__recordAnalyticsEvent(event); },
      identify() {}, reset() {}, sensitive() {}, flag() { return undefined; } };
  });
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
        if (!gallery.artworks.some(item => item.design_id === designId && item.pet_photo_id === body.photoId)) gallery.artworks.push(artwork(`55555555-5555-4555-8555-55555555555${gallery.artworks.length}`, { design_id: designId, pet_photo_id: body.photoId, generation_status: 'queued', ...(designId === 'oil-0' ? { prompt_version: 'lifestyle-martini-v1' } : {}) }));
      }
      result = { artworks: gallery.artworks };
    } else if (path === '/regenerate') {
      calls.regenerates.push(body);
      if (controls.regenerateFailures-- > 0) return route.fulfill({ status: 503, json: { error: 'Generation temporarily unavailable' } });
      // A regeneration keeps its source artwork's prompt version.
      const source = gallery.artworks.find(item => item.id === body.artworkId);
      gallery.artworks.push(artwork(regenId, { regeneration_index: 1, generation_status: 'queued',
        ...(source?.prompt_version ? { prompt_version: source.prompt_version } : {}) }));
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

// Escape text for use inside a RegExp.
const literal = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The storefront lists 8 designs: oil-1/3/4/5 and character-2..5 are deliberately hidden.
const STOREFRONT_DESIGNS = 8;

async function visit(page) {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.goodcompanyGallery));
  await page.evaluate(() => window.goodcompanyGallery.ready);
}
async function detail(page) {
  await page.locator('nav [data-shop]').first().click();
  await page.locator('[data-product="oil-0"]').first().click();
}
// Choosing a photo continues straight away: the modal has no pet name field or save button.
async function uploadFile(page, bytes) {
  await page.locator('#file').setInputFiles({ name: 'pet.jpg', mimeType: 'image/jpeg', buffer: bytes });
}

test('upload your pet saves photo first, then selecting artwork and frame loads only its preview', async ({ page }) => {
  const { gallery, calls, bytes } = await fixture(page, { populated: false, artworkSets: false });
  await visit(page);
  expect(await page.locator('.process-step h3').allTextContents()).toEqual(['Upload your pet', 'Choose your artwork & frame', 'See your framed preview']);
  await page.locator('.hero [data-start-shopping]').click();
  await expect(page.locator('#upload')).toHaveClass(/open/);
  await expect(page.locator('.hero')).toBeVisible();
  await expect(page.locator('#uploadTitle')).toHaveText('Upload your pet');
  await expect(page.locator('#uploadInner')).toContainText('One photo is all you need to personalize any of our designs.');
  await expect(page.locator('#choosePhoto')).toBeVisible();
  await expect(page.locator('#generate')).toBeHidden();
  await uploadFile(page, bytes);
  await expect(page.locator('#upload')).not.toHaveClass(/open/);
  await expect(page).toHaveURL(/create=artwork/);
  await expect(page.locator('#create-title')).toHaveText('Choose your artwork.');
  await expect(page.locator('.gc-create-intro')).toContainText('Your photo is saved');
  expect(calls.generates).toHaveLength(0);
  await expect(page.locator('.hero')).toHaveCount(0);
  await expect(page.locator('.gc-create-page .gc-home-artwork-card')).toHaveCount(8);
  await page.locator('[data-create-filter="Sketchbook"]').click();
  await expect(page.locator('.gc-create-page .gc-home-artwork-card')).toHaveCount(3);
  await page.locator('[data-create-filter="All"]').click();
  await page.locator('[data-create-preview="oil-0"]').first().click();
  await expect(page).toHaveURL(/product=oil-0/);
  await expect(page.locator('.detail-info h1')).toHaveText('The Martini');
  await expect(page.locator('.gc-personalize-panel')).toContainText('Choose your frame');
  await expect(page.locator('#add')).toBeVisible();
  await expect(page.locator('#add')).toBeDisabled();
  expect(calls.generates).toHaveLength(0);
  await expect(page.locator('.gc-product-scene > .gc-product-print')).toContainText('Choose your frame');
  await expect(page.locator('[data-frame][aria-pressed="true"]')).toHaveCount(0);
  await page.locator('[data-frame="black"]').click();
  await expect.poll(() => calls.generates.length).toBe(1);
  expect(calls.generates).toEqual([{ photoId, designId: 'oil-0' }]);
  gallery.artworks[0].prompt_version = 'lifestyle-martini-v1';
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await expect(page.locator('.gc-product-scene > .gc-product-print')).toContainText('Creating your artwork');
  await page.locator('[data-size="18 × 24"]').click();
  await page.locator('[data-frame="black"]').click();
  await page.locator('[data-frame="white"]').click();
  await page.locator('[data-frame="black"]').click();
  expect(calls.generates).toHaveLength(1);
  Object.assign(gallery.artworks[0], { generation_status: 'ready', prompt_version: 'lifestyle-martini-v1' });
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await expect(page.locator('.gc-product-scene > .gc-product-print .generated-artwork-image')).toHaveClass(/is-loaded/);
  await expect(page.locator('.gc-saved-pet [data-upload]')).toHaveText('Change photo');
  await expect(page.locator('.gc-saved-pet [data-clear-photo]')).toHaveCount(0);
  await expect(page.locator('.gc-personalize-panel .gc-product-upload')).toHaveCount(0);
  await expect(page.locator('[data-size="18 × 24"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-frame="black"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#add')).toBeEnabled();
  expect(calls.uploads).toHaveLength(1);
  expect(calls.puts).toHaveLength(1);
  expect(calls.generates).toHaveLength(1);
  await expect(page).toHaveURL(/product=oil-0/);
  await expect(page.locator('.gc-product-scene > .gc-product-print .frame')).toHaveClass(/black/);
  await expect(page.locator('section > .products [data-generated-preview]')).toHaveCount(0);
  await page.goBack();
  await expect(page.locator('#create-title')).toBeVisible();
  await expect(page.locator('.gc-create-page [data-generated-preview]')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('#create-title')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  expect(overflow).toBe(false);
});

test('artwork selection shows loading before generation responds and frame changes do not duplicate it', async ({ page }) => {
  const { gallery, calls, addPhoto } = await fixture(page, { populated: false, artworkSets: false });
  addPhoto();
  gallery.photos[0].validation_status = 'queued';
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route('**/api/gallery/generate', async route => {
    await pending;
    await route.fallback();
  });
  await visit(page);
  try {
    await page.locator('#home-artwork [data-product="oil-0"]').first().click();
    await expect(page.locator('.gc-product-scene > .gc-product-print')).toContainText('Choose your frame');
    expect(calls.generates).toHaveLength(0);
    await page.locator('[data-frame="black"]').click();
    await expect(page.locator('.gc-product-scene > .gc-product-print')).toContainText('Creating your artwork');
    await expect(page.locator('.gc-personalize-panel')).toContainText('Your artwork is on its way');
    await expect(page.locator('#add')).toBeDisabled();
    await page.locator('[data-frame="black"]').click();
    await page.locator('[data-size="18 × 24"]').click();
    expect(calls.generates).toHaveLength(0);
  } finally { release(); }
  await expect.poll(() => calls.generates.length).toBe(1);
  await expect(page.locator('.gc-personalize-panel')).not.toContainText('Your artwork is on its way');
  await expect(page.locator('.gc-product-scene > .gc-product-print')).toContainText('Creating your artwork');
  await page.locator('[data-frame="white"]').click();
  expect(calls.generates).toEqual([{ photoId, designId: 'oil-0' }]);
});

test('each new design requires its own frame choice and catalog cards stay examples', async ({ page }) => {
  const { gallery, calls, addPhoto } = await fixture(page, { populated: false, artworkSets: false });
  addPhoto();
  await visit(page);
  await page.locator('#home-artwork [data-product="oil-0"]').first().click();
  expect(calls.generates).toHaveLength(0);
  await page.locator('[data-frame="black"]').click();
  await expect.poll(() => calls.generates.length).toBe(1);
  Object.assign(gallery.artworks[0], { generation_status: 'ready', prompt_version: 'lifestyle-martini-v1' });
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await expect(page.locator('.gc-product-scene > .gc-product-print [data-generated-preview]')).toHaveCount(1);
  await page.locator('button.wordmark').click();
  await expect(page.locator('#home-artwork [data-generated-preview]')).toHaveCount(0);
  await page.locator('#home-artwork [data-product="sketchbook-0"]').first().click();
  await expect(page.locator('.gc-product-scene > .gc-product-print')).toContainText('Choose your frame');
  expect(calls.generates).toHaveLength(1);
  await expect(page.locator('[data-frame][aria-pressed="true"]')).toHaveCount(0);
  await page.locator('[data-frame="white"]').click();
  await expect.poll(() => calls.generates.length).toBe(2);
  expect(calls.generates).toEqual([{ photoId, designId: 'oil-0' }, { photoId, designId: 'sketchbook-0' }]);
  await expect(page.locator('.gc-product-scene > .gc-product-print .frame')).toHaveClass(/white/);
  await expect(page.locator('section > .products [data-generated-preview]')).toHaveCount(0);
  await page.locator('button.wordmark').click();
  await page.locator('#home-artwork [data-product="oil-0"]').first().click();
  await expect(page.locator('[data-frame="black"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.gc-product-scene > .gc-product-print .frame')).toHaveClass(/black/);
  expect(calls.generates).toHaveLength(2);
});

test('framed artwork prices match approved size pricing across all finishes', async ({ page }) => {
  await fixture(page, { populated: false, bath: true });
  await visit(page);
  await expect(page.locator('.gc-hero-price')).toContainText('From $69');
  await page.goto('/?product=lifestyle-0');
  await page.waitForFunction(() => Boolean(window.goodcompanyGallery));
  await page.evaluate(() => window.goodcompanyGallery.ready);
  const upload = page.locator('.gc-product-upload');
  await expect(upload.locator('.gc-upload-source')).toBeVisible();
  await expect(upload.locator('.gc-upload-art')).toBeVisible();
  await expect(upload.locator('.gc-upload-prompt')).toHaveText('See your pet in this design before you buy.');
  await expect(upload.locator('.gc-upload-action')).toContainText('Upload a photo');
  await expect(upload.locator('.gc-upload-reassurance')).toHaveText('Free preview. No purchase necessary.');
  await upload.click();
  await expect(page.locator('#upload')).toHaveClass(/open/);
  await page.locator('[data-close="upload"]').click();
  expect(await page.locator('.detail-info .choices [data-size]').evaluateAll(buttons => buttons.map(button => button.dataset.size))).toEqual(['9 × 12', '12 × 16', '18 × 24']);
  for (const [size, price] of [['9 × 12', '$69'], ['12 × 16', '$89'], ['18 × 24', '$139']]) {
    await page.locator(`[data-size="${size}"]`).click();
    for (const frame of ['oak', 'black', 'white', 'dark', 'metal-white', 'metal-black', 'metal-silver', 'metal-gold']) {
      await page.locator(`[data-frame="${frame}"]`).click();
      await expect(page.locator('.detail-info > .price')).toContainText(price);
    }
  }
  await expect(page.locator('body')).not.toContainText('$149');
});

test('homepage features Bath instead of Belly while preserving Belly in the catalog', async ({ page }) => {
  await fixture(page, { populated: false, bath: true });
  await visit(page);
  const homepage = page.locator('#home-artwork');
  await expect(homepage.locator('.gc-home-artwork-card')).toHaveCount(6);
  // Each homepage card is a link plus a separate Personalize button that share data-product.
  await expect(homepage.locator('.gc-home-artwork-link[data-product="lifestyle-0"]')).toBeVisible();
  await expect(homepage.locator('.gc-home-personalize[data-product="lifestyle-0"]')).toHaveText('Personalize');
  await expect(homepage.locator('.gc-home-artwork-link[data-product="lifestyle-0"] img')).toHaveAttribute('src', /bath-example-v1/);
  await expect(homepage.locator('[data-product="character-0"]')).toHaveCount(0);
  await page.locator('header [data-shop]').first().click();
  await expect(page.locator('.gc-design-card > [data-product="character-0"]').first()).toContainText('The Belly');
  await page.locator('.gc-design-card > [data-product="character-0"]').first().click();
  await expect(page.locator('.detail-info h1')).toHaveText('The Belly');
  // The main scene and the room-view thumbnail both show the print; check the main one.
  await expect(page.locator('.gc-product-scene > .gc-product-print img')).toHaveAttribute('src', '/artwork/belly-example-v1.png');
});

test('removed oil and character designs stay out of the storefront after template hydration', async ({ page }) => {
  const { gallery, calls } = await fixture(page, { populated: false });
  const hiddenIds = ['oil-1', 'oil-3', 'oil-4', 'oil-5', 'character-2', 'character-3', 'character-4', 'character-5'];
  for (const designId of hiddenIds) gallery.templates.push({ ...gallery.templates[0], designId,
    styleName: designId.startsWith('oil-') ? 'Oil' : 'Character', name: 'Removed design' });
  await visit(page);
  await expect(page.locator('[data-home-style="Oil"]')).toHaveCount(0);
  await expect(page.locator('[data-shop="Oil"]')).toHaveCount(0);
  await page.locator('nav [data-shop]').first().click();
  for (const id of hiddenIds) await expect(page.locator(`.gc-design-card [data-product="${id}"]`)).toHaveCount(0);
  for (const id of ['oil-0', 'oil-2', 'character-0', 'character-1', 'sketchbook-1']) {
    await expect(page.locator(`.gc-design-card > button[data-product="${id}"]`).first()).toBeVisible();
  }
  await expect(page.locator('[data-shop="Oil"]')).toHaveCount(0);
  await page.locator('.grouphead [data-shop="Character"]').click();
  await expect(page.locator('.gc-design-card')).toHaveCount(3);
  expect(calls.generates).toHaveLength(0);
});

test('product cards open the product page, where the pet upload starts, before a pet upload', async ({ page }) => {
  const { calls } = await fixture(page, { populated: false });
  await visit(page);
  await page.locator('nav [data-shop]').first().click();
  const card = page.locator('.gc-design-card').filter({ has: page.locator(':scope > button[data-product="oil-0"]') });
  // A shop card is one button: no separate preview or design action.
  await expect(card.locator('button')).toHaveCount(1);
  await expect(card.locator('.gc-design-action, .outline, [data-preview-design]')).toHaveCount(0);
  await card.locator(':scope > button[data-product="oil-0"]').click();
  await expect(page.locator('.detail-info')).toBeVisible();
  await page.locator('.detail-info [data-upload]').first().click();
  await expect(page.locator('#upload')).toHaveClass(/open/);
  await expect(page.locator('#uploadTitle')).toHaveText('Upload your pet');
  expect(calls.generates).toHaveLength(0);
});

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
  await expect(page.locator('#purchaseStatus')).toHaveCount(0);
  await expect(page.locator('#app')).toContainText('Stripe sandbox mode');
  await expect(page.locator('.detail-info')).not.toContainText('Simulated money');
  await expect(page.locator('.detail-info')).not.toContainText('Personalization unavailable for this design');
  await expect(page.locator('.detail-info')).not.toContainText('The preview is a visualization');
  await expect(page.locator('.detail-info')).not.toContainText('Sandbox photo preview only');
  // Product details (materials, dimensions, care, shipping) are now shown in sandbox mode too.
  await expect(page.locator('.detail-info .product-details')).toBeVisible();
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
  await expect(page.locator('.product')).toHaveCount(STOREFRONT_DESIGNS);
  // Shop cards carry no generation buttons; preview actions live on the gallery's design examples.
  await expect(page.locator('.product [data-preview-design]')).toHaveCount(0);
  await expect(page.locator('[data-product="oil-1"]')).toHaveCount(0);
  expect(calls.generates).toHaveLength(0);
  await page.getByRole('button', { name: 'My Gallery', exact: true }).click();
  const example = page.locator('[data-sample-design="character-0"] [data-preview-design="character-0"]');
  await expect(example).toHaveText('Preview with your pet');
  await expect(page.locator('[data-preview-design="oil-1"]')).toHaveCount(0);
  await example.click();
  await expect.poll(() => calls.generates.length).toBe(1);
  expect(calls.generates[0]).toEqual({ photoId, designId: 'character-0' });
});

test('empty templates permits photo storage without generating artwork or hiding samples', async ({ page }) => {
  const { gallery, calls, bytes } = await fixture(page, { populated: false });
  gallery.templates = [];
  await visit(page);
  await expect(page.locator('.footer [data-gallery]')).toBeEnabled();
  await page.locator('.footer [data-gallery]').click(); await page.locator('#app [data-upload]').first().click();
  // The same single drop zone is shown whether or not artwork generation is available.
  await expect(page.locator('#uploadTitle')).toHaveText('Upload your pet');
  await expect(page.locator('#choosePhoto')).toBeVisible();
  await expect(page.locator('#generate')).toBeHidden();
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
  await expect(page.locator('.product')).toHaveCount(STOREFRONT_DESIGNS);
  await page.locator('.footer [data-gallery]').click();
  await expect(page.locator('[data-sample-design]')).toHaveCount(STOREFRONT_DESIGNS);
  await expect(page.getByText('Personalization is currently unavailable. Explore the design examples below.')).toBeVisible();
  await expect(page.locator('[data-preview-design]')).toHaveCount(0);
  expect(calls.generates).toHaveLength(0); expect(calls.uploads).toHaveLength(1);
});

for (const directUploads of [true, false]) {
  test(`unavailable AI permits ${directUploads ? 'direct' : 'legacy'} photo storage with approved templates`, async ({ page }) => {
    const { gallery, calls, bytes } = await fixture(page, { populated: false, directUploads });
    gallery.personalization.generationReady = false;
    await visit(page);
    await page.locator('.footer [data-gallery]').click(); await page.locator('#app [data-upload]').first().click();
    await expect(page.locator('#choosePhoto')).toBeVisible();
    await expect(page.locator('#generate')).toBeHidden();
    await page.locator('#file').setInputFiles({ name: 'pet.jpg', mimeType: 'image/jpeg', buffer: bytes });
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
    name: element.querySelector('.captionline strong').textContent,
    sample: element.querySelector('img').getAttribute('src'),
  })));
  const designId = 'mosaic-moon';
  const sampleUrl = `${image}#configured-mosaic-sample`;
  const description = 'A luminous mosaic portrait with a midnight palette.';
  gallery.templates.push({ designId, name: 'Moonlit Mosaic', styleId: 'mosaic', styleName: 'Mosaic',
    themes: [{ id: 'celestial', name: 'Celestial' }], description, sampleUrl, featured: false });
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await page.evaluate(() => window.goodcompanyGallery.refresh());
  await expect(page.locator('.product')).toHaveCount(STOREFRONT_DESIGNS + 1);
  expect(await page.locator('.product').evaluateAll(elements => elements.slice(0, 8).map(element => ({
    name: element.querySelector('.captionline strong').textContent,
    sample: element.querySelector('img').getAttribute('src'),
  })))).toEqual(legacy);
  const product = page.locator(`[data-product="${designId}"]`).first();
  await expect(product).toContainText('Moonlit Mosaic');
  await expect(product.locator('.gc-design-price')).toBeVisible();
  await expect(product.locator('img')).toHaveAttribute('src', sampleUrl);
  await product.click();
  await expect(page.locator('.detail-info h1')).toHaveText('Moonlit Mosaic');
  await expect(page.locator('.detail-info > p').first()).toHaveText(description);
  // With a saved photo the product page waits for a frame choice; opening it alone never generates.
  await expect(page.locator('.gc-product-scene > .gc-product-print')).toContainText('Choose your frame');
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
  await expect(page.locator('.gc-product-scene > .gc-product-print img')).toHaveAttribute('src', generated.previewUrl);
  await page.locator('[data-size="9 × 12"]').click();
  await page.locator('[data-frame="white"]').click();
  await expect(page.locator('#artworkVersion')).toHaveValue(generated.id);
  await expect(page.locator('.gc-product-scene > .gc-product-print img')).toHaveAttribute('src', generated.previewUrl);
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
  await expect(page.locator('.product')).toHaveCount(STOREFRONT_DESIGNS + 1);
  const product = page.locator('[data-product="oil-new"]').first();
  await expect(product.locator('img')).toHaveCount(0);
  await expect(product).toContainText('Sample unavailable');
  await product.click();
  await expect(page.locator('.gc-product-scene > .gc-product-print img')).toHaveCount(0);
  await expect(page.locator('.gc-product-scene > .gc-product-print')).toContainText('Awaiting your artwork');
  await page.locator('[data-frame="black"]').click();
  await page.locator('[data-size="18 × 24"]').click();
  await expect(page.locator('.gc-product-scene > .gc-product-print img')).toHaveCount(0);
  await page.getByRole('button', { name: 'My Gallery', exact: true }).click();
  await expect(page.locator('[data-sample-design="oil-new"] img')).toHaveCount(0);
  await expect(page.locator('[data-sample-design="oil-new"]')).toContainText('Sample unavailable');
  // Choosing a frame on the product page starts a preview of this design only, from the saved photo.
  expect(calls.generates).toEqual([{ photoId, designId: 'oil-new' }]);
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
  await expect(page.locator(`[data-product="${designId}"] .captionline strong`).first()).toHaveText(name);
  // Each style group on the shop page links to its collection.
  await page.locator('.grouphead').filter({ has: page.getByRole('heading', { name: styleName, exact: true }) }).locator('[data-shop]').click();
  await expect(page.locator('.shop-title')).toHaveText(styleName);
  await page.locator(`[data-product="${designId}"]`).first().click();
  await expect(page.locator('.detail-info h1')).toHaveText(name);
  // The eyebrow now reads "The <style> collection" and is shown in capitals.
  await expect(page.locator('.detail-info > .small').first()).toHaveText(new RegExp(`^the ${literal(styleName)} collection$`, 'i'));
  await expect(page.locator('.detail-info > p').first()).toHaveText(description);
  // Re-render with a size change (a frame choice would start a generation) and check escaping holds.
  await page.locator('[data-size="18 × 24"]').click();
  await expect(page.locator('.detail-info h1')).toHaveText(name);
  await page.getByRole('button', { name: 'My Gallery', exact: true }).click();
  await page.locator('#galleryStyle').selectOption('ink-wash');
  await page.locator('#galleryTheme').selectOption('safe-theme');
  const example = page.locator(`[data-sample-design="${designId}"]`);
  await expect(example).toContainText(name);
  await expect(example).toContainText(styleName);
  await expect(example).toContainText(themeName);
  await expect(example).toContainText(description);
  // Attribute values must stay literal too, not only text.
  await expect(example.locator('img').first()).toHaveAttribute('alt', new RegExp(literal(name)));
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
  await expect(page.locator('#upload')).toHaveClass(/open/);
  // A failed upload offers a retry of the same photo, or choosing a different one.
  await expect(page.locator('#generate')).toBeVisible();
  await expect(page.locator('#generate')).toHaveText('Try again');
  await expect(page.locator('#changePhoto')).toBeVisible();
  expect(calls.generates).toHaveLength(0);
  await page.locator('#generate').click();
  await expect(page.locator('#upload')).not.toHaveClass(/open/);
  expect(calls.generates).toHaveLength(0);
  await page.locator('[data-frame="black"]').click();
  await expect.poll(() => calls.generates.length).toBe(1);
  expect(calls.uploads).toEqual([{ size: bytes.length, mimeType: 'image/jpeg', petName: '' }]);
  expect(calls.puts).toHaveLength(1);
  expect(calls.puts[0]).toMatchObject({ method: 'PUT', headers: { 'content-type': 'image/jpeg', 'x-upsert': 'false' } });
  expect(calls.puts[0].bytes.equals(bytes)).toBeTruthy();
  expect(calls.completes).toEqual([{ uploadId: 'upload-receipt' }, { uploadId: 'upload-receipt' }]);
  expect(calls.photos).toHaveLength(0);
  expect(calls.generates).toEqual([{ photoId, designId: 'oil-0' }]);
  expect(gallery.artworks).toHaveLength(1);
  await expect(page.locator('[data-size="18 × 24"]')).toHaveClass(/selected/);
  await expect(page.locator('[data-frame="black"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.mini-pet img')).toBeVisible();
  await expect(page.locator('.gc-product-scene > .gc-product-print')).toContainText('Creating your artwork');
});

test('closing homepage upload does not navigate or generate, and reopening starts clean', async ({ page }) => {
  const { calls, controls, bytes } = await fixture(page, { populated: false, artworkSets: false });
  await visit(page);
  const start = page.locator('.hero [data-start-shopping]');
  await start.click();
  await page.locator('[data-close="upload"]').click();
  await expect(page.locator('.hero')).toBeVisible();
  await expect(start).toBeFocused();
  expect(calls.uploads).toHaveLength(0);
  expect(calls.generates).toHaveLength(0);
  await start.click();
  await expect(page.locator('#choosePhoto')).toBeVisible();
  await expect(page.locator('#generate')).toBeHidden();
  await expect(page.locator('#drop img')).toHaveCount(0);
  // A failed upload leaves a preview, an error and a retry; closing and reopening clears all of it.
  controls.uploadStatus = 404;
  await uploadFile(page, bytes);
  await expect(page.locator('#uploadError')).toHaveText('Direct upload unavailable');
  await expect(page.locator('#drop img')).toBeVisible();
  await page.locator('[data-close="upload"]').click();
  await expect(start).toBeFocused();
  expect(calls.generates).toHaveLength(0);
  await start.click();
  await expect(page.locator('#uploadError')).toHaveText('');
  await expect(page.locator('#generate')).toBeHidden();
  await expect(page.locator('#changePhoto')).toBeHidden();
  await expect(page.locator('#drop img')).toHaveCount(0);
  await expect(page.locator('#choosePhoto')).toBeVisible();
});

test('unsupported direct upload never silently falls back to legacy photo route', async ({ page }) => {
  const { calls, controls, bytes } = await fixture(page, { populated: false });
  controls.uploadStatus = 404;
  await visit(page); await page.locator('.footer [data-gallery]').click(); await page.locator('#app [data-upload]').first().click();
  await uploadFile(page, bytes);
  await expect(page.locator('#uploadError')).toHaveText('Direct upload unavailable');
  expect(calls.photos).toHaveLength(0); expect(calls.puts).toHaveLength(0); expect(calls.generates).toHaveLength(0);
});

for (const legacy of ['false', 'missing']) {
  test(`legacy upload remains available when directUploads is ${legacy}`, async ({ page }) => {
    const { gallery, calls, bytes } = await fixture(page, { populated: false, directUploads: false });
    if (legacy === 'missing') { delete gallery.personalization.directUploads; delete gallery.templates; }
    await visit(page); await page.locator('.footer [data-gallery]').click(); await page.locator('#app [data-upload]').first().click();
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
  // oil-0 is now The Martini; only artwork made with its prompt version is shown for it.
  gallery.artworks[0].prompt_version = 'lifestyle-martini-v1';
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
  await expect(page.locator('.gc-product-scene > .gc-product-print img')).toHaveAttribute('src', gallery.artworks[1].previewUrl);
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
  // oil-0 is now The Martini; only artwork made with its prompt version is shown for it.
  for (const item of gallery.artworks) item.prompt_version = 'lifestyle-martini-v1';
  await visit(page); await page.getByRole('button', { name: 'My Gallery', exact: true }).click();
  await expect(page.locator('[data-artwork-id]')).toHaveCount(3);
  await expect(page.locator('[data-sample-design]')).toHaveCount(STOREFRONT_DESIGNS);
  await expect(page.locator('[data-artwork-id="failed-version"]')).toContainText('Preview failed');
  await expect(page.locator('.gallery-pet-photo').first()).toBeVisible();
  await page.locator('#galleryTheme').selectOption('playful');
  await expect(page.locator('[data-sample-design]')).toHaveCount(1);
  await expect(page.locator('[data-artwork-id]')).toHaveCount(0);
  await page.locator('#galleryTheme').selectOption('');
  await page.locator('#galleryStyle').selectOption('oil');
  await expect(page.locator('[data-sample-design]')).toHaveCount(2);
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
  await expect(page.locator('.gc-product-scene > .gc-product-print img')).toHaveAttribute('src', gallery.artworks[0].previewUrl);
});

test('product format selector shows only curated verified formats and updates the product without generating', async ({ page }) => {
  const { calls } = await fixture(page, { populated: false, trio: true });
  await visit(page);
  await page.locator('nav [data-shop]').first().click();
  await page.locator('#app .grouphead [data-shop="Character"]').click();
  await page.locator('[data-product="character-1"]').first().click();
  await expect(page.locator('[data-pdp-format="single"]')).toHaveAttribute('aria-pressed','true');
  // The Character trio needs character-2, which is hidden from the storefront, so only single and duo show.
  await expect(page.locator('.gc-format-options button')).toHaveCount(2);
  await expect(page.locator('[data-pdp-format="character-trio"]')).toHaveCount(0);
  await expect(page.locator('[data-product-scene]')).toHaveAttribute('data-product-scene','artwork');
  await page.locator('[data-product-view="room"]').click();
  await expect(page.locator('[data-product-scene]')).toHaveAttribute('data-product-scene','room');
  await page.locator('[data-pdp-format="character-duo"]').click();
  await expect(page.locator('.detail-info h1')).toHaveText('The Boop');
  await expect(page.locator('.detail-info .price')).toContainText('$159');
  await expect(page.locator('.gc-multi-print > .stage')).toHaveCount(2);
  // Size and frame are chosen with buttons in the set panel, never dropdowns.
  await expect(page.locator('.gc-inline-set-info select')).toHaveCount(0);
  await expect(page.locator('.gc-inline-set-info [data-size]')).toBeVisible();
  await expect(page.locator('.gc-inline-set-info [data-frame]').first()).toBeVisible();
  await expect(page.locator('.gc-format-includes')).toContainText('The Belly');
  await page.locator('[data-pdp-format="single"]').click();
  await expect(page.locator('.detail-info h1')).toHaveText('The Boop');
  await expect(page.locator('[data-pdp-format="single"]')).toHaveAttribute('aria-pressed','true');
});
