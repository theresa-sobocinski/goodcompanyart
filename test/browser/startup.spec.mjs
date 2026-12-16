import { test, expect } from '@playwright/test';

test('homepage hero and product photos load from their selected display URLs', async ({ page }) => {
  await page.route('**/api/gallery**', route => route.fulfill({ json: {
    templates: [], pets: [], photos: [], artworks: [], activePetId: null,
    persistentCart: { id: 'image-check-cart', revision: 0, items: [], notices: [] },
  } }));
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.hero')).toBeVisible();
  const images = page.locator('.hero img, .gc-home-artwork-card img');
  expect(await images.count()).toBeGreaterThan(1);
  for (const image of await images.all()) {
    await image.scrollIntoViewIfNeeded();
    await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true);
  }
});

for (const url of ['/', '/?product=oil-0', '/?collection=Sketchbook']) {
  test(`browsing renders before saved gallery restoration: ${url}`, async ({ page }) => {
    const cart = { id: 'startup-cart', revision: 0, currency: 'usd', items: [], subtotalCents: 0, discountCents: 0, totalCents: 0, notices: [] };
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let galleryFinished = false;
    await page.route('**/api/gallery**', async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.endsWith('/events')) return route.fulfill({ json: { saved: true } });
      await gate;
      galleryFinished = true;
      return route.fulfill({ json: pathname.endsWith('/cart') ? cart : {
        templates: [], pets: [], photos: [], artworks: [], activePetId: null, persistentCart: cart,
        personalization: { initialPreviews: 1, additionalPreviews: 6, regenerations: 2, maxPhotoBytes: 20971520, directUploads: true },
      } });
    });
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const content = url.includes('product=') ? page.locator('.gc-product-gallery') : url.includes('collection=')
        ? page.locator('.gc-collection-page') : page.locator('.hero');
      await expect(content).toBeVisible();
      expect(galleryFinished).toBe(false);
      await expect(page.locator('#bag')).toContainText('loading');
      if (url.includes('product=')) {
        const image = page.locator('.gc-product-scene img').first();
        await expect(image).toHaveAttribute('srcset', /\/artwork\/display\/martini-example-v1-480-v1\.webp 480w/);
        await expect(page.locator('#add')).toBeDisabled();
      }
    } finally { release(); }
    await page.evaluate(() => window.goodcompanyGallery.ready);
    await expect(page.locator('#bag')).toHaveText('Bag (0)');
    // Direct navigation and refresh both retain the requested public page.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.goodcompanyGallery?.ready));
    await page.evaluate(() => window.goodcompanyGallery.ready);
    await expect(url.includes('product=') ? page.locator('.gc-product-gallery') : url.includes('collection=')
      ? page.locator('.gc-collection-page') : page.locator('.hero')).toBeVisible();
  });
}

test('Next startup scripts download together but execute in dependency order', async ({ page, baseURL }) => {
  test.skip(!baseURL.includes(':4444'), 'The legacy server embeds its storefront script.');
  const sources = ['/product-catalog.js', '/storefront.js', '/stripe-client.js', '/lucide.js', '/gallery-client.js'];
  const requested = new Set();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (sources.includes(pathname)) requested.add(pathname);
  });
  await page.route('**/product-catalog.js', async route => { await gate; await route.continue(); });
  await page.route('**/api/gallery**', route => route.fulfill({ json: {
    templates: [], pets: [], photos: [], artworks: [], activePetId: null,
    persistentCart: { id: 'startup-cart', revision: 0, items: [], notices: [] },
  } }));
  try {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => requested.size).toBe(sources.length);
  } finally { release(); }
  await expect(page.locator('#storefront-shell')).toHaveAttribute('data-ready', 'true');
  expect(await page.evaluate(() => Boolean(window.goodcompanyCatalog && window.goodcompanyStore && window.goodcompanyGallery))).toBe(true);
});