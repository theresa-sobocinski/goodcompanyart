import { test, expect } from '@playwright/test';

// No uploads, provider calls, or live cart mutations in viewport regressions.
test.beforeEach(async ({ page }) => {
  const cart = { id: 'responsive-cart', revision: 0, currency: 'usd', items: [], subtotalCents: 0, discountCents: 0, totalCents: 0, notices: [] };
  await page.route('**/api/gallery**', async route => {
    const path = new URL(route.request().url()).pathname;
    expect(['GET', 'POST']).toContain(route.request().method());
    if (route.request().method() === 'POST') expect(path).toBe('/api/gallery/events');
    await route.fulfill({ json: path.endsWith('/cart') ? cart : path.endsWith('/events') ? { saved: true } : {
      templates: [], pets: [], photos: [], artworks: [], activePetId: null, persistentCart: cart,
      personalization: { initialPreviews: 1, additionalPreviews: 6, regenerations: 2, maxPhotoBytes: 20971520, directUploads: true },
    } });
  });
});

async function ready(page, url = '/') {
  await page.goto(url);
  await page.waitForFunction(() => Boolean(window.goodcompanyGallery));
  await page.evaluate(() => window.goodcompanyGallery.ready);
  const consent = page.getByRole('button', { name: 'Essential only', exact: true });
  if (await consent.isVisible()) await consent.click();
}

async function noOverflow(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

for (const [width, height] of [[320, 568], [375, 667], [390, 844], [430, 932], [600, 320], [768, 1024], [850, 450], [1024, 600]]) {
  test(`storefront and dialogs adapt to ${width} × ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    for (const url of ['/', '/?collection=Sketchbook', '/?product=sketchbook-0']) {
      await ready(page, url);
      await noOverflow(page);
    }
    if (height <= 650) await expect(page.locator('.gc-product-gallery')).toHaveCSS('position', 'static');
    await page.locator('[data-upload]').first().click();
    const upload = page.locator('#upload .modal');
    await expect(upload).toBeVisible();
    const bounds = await upload.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(height + 1);
    // The photo chooser and the privacy note must remain reachable by scrolling the dialog, even in landscape.
    await page.locator('#choosePhoto').scrollIntoViewIfNeeded();
    await expect(page.locator('#choosePhoto')).toBeInViewport();
    await page.locator('#upload .upload-privacy').scrollIntoViewIfNeeded();
    await expect(page.locator('#upload .upload-privacy')).toBeInViewport();
    await page.locator('[data-close="upload"]').click();
    await page.locator('#bag').click();
    await expect(page.locator('#cart .drawer')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Close bag', exact: true })).toBeInViewport();
    await page.getByRole('button', { name: 'Continue shopping', exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByRole('button', { name: 'Continue shopping', exact: true })).toBeInViewport();
    await noOverflow(page);
    await page.getByRole('button', { name: 'Continue shopping', exact: true }).click();
    await ready(page);
    await page.locator('header [data-home]').click();
    await noOverflow(page);
    await page.locator('footer [data-shop="Sketchbook"]').click();
    await expect(page.locator('.gc-collection-page')).toBeVisible();
    await noOverflow(page);
    await page.locator('footer').getByRole('button', { name: 'FAQ', exact: true }).click();
    await expect(page.locator('#info .modal')).toBeVisible();
    const infoBounds = await page.locator('#info .modal').boundingBox();
    expect(infoBounds.y).toBeGreaterThanOrEqual(0);
    expect(infoBounds.y + infoBounds.height).toBeLessThanOrEqual(height + 1);
  });
}

test('product image selections switch with mouse and keyboard', async ({ page }) => {
  await ready(page, '/?product=oil-0');
  const scene = page.locator('.gc-product-gallery > .gc-product-scene');
  const room = page.getByRole('button', { name: 'View artwork in a room', exact: true });
  const frame = page.getByRole('button', { name: 'View selected frame visualization', exact: true });
  const artwork = page.getByRole('button', { name: 'View artwork close up', exact: true });
  const image = await scene.locator('img').first().getAttribute('src');
  await expect(scene).toHaveAttribute('data-product-scene', 'artwork');
  await room.click();
  await expect(scene).toHaveAttribute('data-product-scene', 'room');
  await expect(room).toHaveAttribute('aria-pressed', 'true');
  await expect(artwork).toHaveAttribute('aria-pressed', 'false');
  await expect(scene.locator('.gc-room-sideboard')).toBeVisible();
  await expect(scene.locator('.gc-console-measure')).toHaveText('60-inch console');
  await expect(page.locator('.gc-room-scale-note')).toBeVisible();
  await expect(room.locator('.gc-room-sideboard')).toBeVisible();
  await expect(scene.locator('img').first()).toHaveAttribute('src', image);
  await frame.focus();
  await page.keyboard.press('Enter');
  await expect(scene).toHaveAttribute('data-product-scene', 'frame');
  await expect(frame).toBeFocused();
  await expect(frame).toHaveAttribute('aria-pressed', 'true');
  await expect(scene.locator('.gc-room-sideboard')).toBeHidden();
  await expect(page.locator('.gc-room-scale-note')).toBeHidden();
  await artwork.focus();
  await page.keyboard.press('Space');
  await expect(scene).toHaveAttribute('data-product-scene', 'artwork');
  await expect(artwork).toHaveAttribute('aria-pressed', 'true');
  await noOverflow(page);
});

test('in your home scales the selected artwork against fixed furniture', async ({ page }) => {
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await ready(page, '/?product=oil-0');
    await page.getByRole('button', { name: 'View artwork in a room', exact: true }).click();
    const scene = page.locator('.gc-product-gallery > .gc-product-scene');
    let previousWidth = 0;
    let furnitureWidth = null;
    for (const size of ['9 × 12', '12 × 16', '18 × 24']) {
      await page.locator(`[data-size="${size}"]`).click();
      await expect(scene).toHaveAttribute('data-product-scene', 'room');
      await expect(scene.locator('.gc-room-size')).toHaveText(`${size} inches`);
      const print = await scene.locator('.frame').boundingBox();
      const console = await scene.locator('.gc-room-sideboard').boundingBox();
      expect(print.width).toBeGreaterThan(previousWidth);
      previousWidth = print.width;
      if (furnitureWidth !== null) expect(console.width).toBeCloseTo(furnitureWidth, 1);
      furnitureWidth = console.width;
      // The preview includes an approximate 0.75-inch frame on each side.
      expect(print.width / console.width).toBeCloseTo((Number(size.split(' × ')[0]) + 1.5) / 60, 2);
      expect(print.y + print.height).toBeLessThan(console.y);
      await expect(page.getByRole('button', { name: 'View artwork in a room', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await noOverflow(page);
    }
    await page.locator('[data-frame="black"]').click();
    await expect(scene).toHaveAttribute('data-product-scene', 'room');
    await expect(scene.locator('.frame')).toHaveClass(/black/);
  }
});

test('all products use the 60-inch console scale in the room and thumbnail', async ({ page }) => {
  await ready(page);
  const productIds = await page.evaluate(() => Object.keys(window.goodcompanyCatalog.designNames));
  expect(productIds.length).toBeGreaterThan(0);
  for (const productId of productIds) {
    await ready(page, `/?product=${productId}`);
    await page.getByRole('button', { name: 'View artwork in a room', exact: true }).click();
    await page.locator('[data-size="18 × 24"]').click();
    const scene = page.locator('.gc-product-gallery > .gc-product-scene');
    await expect(scene.locator('.gc-console-measure')).toHaveText('60-inch console');
    await expect(page.locator('.gc-room-scale-note')).toHaveText('Shown above a 60-inch console. Approximate scale; selected print size excludes the frame.');
    for (const preview of [scene, page.locator('.gc-room-thumbnail')]) {
      const print = await preview.locator('.frame').boundingBox();
      const console = await preview.locator('.gc-room-sideboard').boundingBox();
      expect(print.width / console.width).toBeCloseTo(19.5 / 60, 2);
    }
    await noOverflow(page);
  }
});

test('homepage centers the couch dog on mobile without changing the desktop crop', async ({ page }) => {
  await ready(page);
  const hero = page.locator('.hero-room');
  for (const width of [320, 375, 390, 430, 600, 700, 768, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(hero).toHaveCSS('object-position', width <= 700 ? '50% 50%' : '48% 50%');
    await expect(hero).toHaveCSS('object-fit', 'cover');
    await noOverflow(page);
  }
});

test('how it works uses simple images inside the unchanged step layout', async ({ page }) => {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await ready(page);
    const process = page.locator('#how');
    await process.scrollIntoViewIfNeeded();
    const steps = process.locator('.process-step');
    await expect(steps).toHaveCount(3);
    await expect(steps.locator('h3')).toHaveCount(3);
    await expect(steps.locator('.process-number')).toHaveText(['01', '02', '03']);
    await expect(process.getByAltText('An unframed painted portrait of a black and tan dachshund')).toHaveAttribute('src', '/artwork/how-choose-artwork-v1.webp');
    await expect(process.getByAltText('The original photo of a black and tan dachshund')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
    await expect(process.getByAltText('The same dachshund portrait in a natural oak frame')).toHaveAttribute('src', '/artwork/how-framed-artwork-v1.webp');
    await expect(process.locator('.process-image')).toHaveCount(3);
    await expect(process.locator('.process-room')).toHaveCount(1);
    for (const image of await steps.locator('img').all()) {
      await expect(image).toHaveCSS('object-fit', 'cover');
      await expect.poll(() => image.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
      const bounds = await image.boundingBox();
      expect(bounds.width / bounds.height).toBeCloseTo(4 / 3, 1);
    }
    const positions = await steps.evaluateAll(items => items.map(item => {
      const bounds = item.getBoundingClientRect();
      return { x: bounds.x, y: bounds.y };
    }));
    if (width === 1440) {
      expect(positions[0].y).toBe(positions[1].y);
      expect(positions[1].y).toBe(positions[2].y);
      expect(positions[0].x).toBeLessThan(positions[1].x);
      expect(positions[1].x).toBeLessThan(positions[2].x);
    }
    await noOverflow(page);
  }
});

test('mobile navigation has finger-sized targets and text fields avoid focus zoom', async ({ page }) => {
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await ready(page, '/?product=character-1');
    const targets = page.locator('header button:visible, .crumb button:visible, .footer button:visible');
    expect(await targets.count()).toBeGreaterThan(5);
    for (const target of await targets.all()) {
      const bounds = await target.boundingBox();
      expect(bounds.width).toBeGreaterThanOrEqual(44);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
    }
    await expect(page.getByRole('textbox', { name: 'Email address', exact: true })).toHaveCSS('font-size', '16px');
    await noOverflow(page);
    await page.locator('[data-upload]').first().click();
    for (const field of await page.locator('#upload input:not([type=file]):not([type=hidden]):not([type=checkbox]):not([type=radio]), #upload select, #upload textarea').all()) {
      await expect(field).toHaveCSS('font-size', '16px');
    }
    await page.locator('[data-close="upload"]').click();
  }
});

test('wordmark leaves confirmation and retains the current homepage after reload', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    history.replaceState(null, '', '/?order=11111111-1111-4111-8111-111111111111#confirmation=synthetic');
    window.goodcompanyGallery.showOrder('<section class="commerce-order"><h1>Test confirmation</h1></section>');
  });
  await page.locator('header [data-home]').click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('.commerce-order')).toHaveCount(0);
  await expect(page.locator('#home-artwork')).toBeVisible();
  await expect(page.locator('header nav [data-shop]')).toHaveText('Shop artwork');
  await page.reload();
  await page.waitForFunction(() => Boolean(window.goodcompanyGallery));
  await page.evaluate(() => window.goodcompanyGallery.ready);
  await expect(page.locator('#home-artwork')).toBeVisible();
  await expect(page.locator('#bag')).not.toContainText('loading');
});

test('product layout responds to resizing an already open window', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await ready(page, '/?product=sketchbook-0');
  await expect(page.locator('.gc-product-gallery')).toHaveCSS('position', 'sticky');
  await page.setViewportSize({ width: 1024, height: 400 });
  await expect(page.locator('.gc-product-gallery')).toHaveCSS('position', 'static');
  await page.setViewportSize({ width: 320, height: 568 });
  await noOverflow(page);
  await page.locator('[data-upload]').first().scrollIntoViewIfNeeded();
  await expect(page.locator('[data-upload]').first()).toBeInViewport();
});