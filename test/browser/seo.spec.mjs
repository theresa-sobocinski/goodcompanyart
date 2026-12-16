import { test, expect } from '@playwright/test';

// No session/customer/provider writes. All personal APIs are browser fixtures.
test.beforeEach(async ({ page }) => {
  const cart = { id: 'seo-fixture', revision: 0, currency: 'usd', items: [], notices: [], subtotalCents: 0, discountCents: 0, totalCents: 0 };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/analytics/config') return route.fulfill({ json: { enabled: false, metaEnabled: false } });
    if (path === '/api/gallery' || path === '/api/gallery/cart') return route.fulfill({ json: path.endsWith('/cart') ? cart : {
      pets: [], photos: [], artworks: [], templates: [], activePetId: null, persistentCart: cart,
      personalization: { initialPreviews: 1, additionalPreviews: 6, regenerations: 2, maxPhotoBytes: 20971520, directUploads: true },
    } });
    return route.fulfill({ status: 503, json: { error: 'Read-only SEO fixture.' } });
  });
});

test('SEO: discovery files exclude private and local preview URLs', async ({ request }) => {
  const robots = await request.get('/robots.txt');
  expect(robots.status()).toBe(200);
  expect(await robots.text()).toContain('Disallow: /');
  const sitemap = await request.get('/sitemap.xml');
  expect(sitemap.status()).toBe(200);
  expect(sitemap.headers()['content-type']).toContain('xml');
  expect(await sitemap.text()).not.toContain('<loc>');
});

test('SEO: server metadata, canonical and organization schema do not require JavaScript', async ({ request }) => {
  const response = await request.get('/');
  const html = await response.text();
  expect(html).toMatch(/rel="canonical" href="https:\/\/thecompanionpiece\.com\/?"/);
  expect(html).toContain('property="og:image"');
  expect(html).toContain('name="description"');
  expect(html).toContain('application/ld+json');
  expect(html).toContain('Organization');
  expect(html).toContain('<h1>');
  expect(response.headers()['x-robots-tag']).toContain('noindex');
});

test('SEO: private APIs, admin, customer queries and missing pages have HTTP noindex', async ({ request }) => {
  for (const target of ['/api/checkout-session', '/api/admin/orders', '/admin', '/?order=seo-invalid',
    '/?session_id=seo-invalid', '/?token=seo-invalid', '/?product=oil-0', '/index.html', '/preview/seo-invalid']) {
    const response = await request.get(target);
    expect(response.headers()['x-robots-tag'], target).toContain('noindex');
    expect(response.headers()['cache-control'], target).toContain('no-store');
  }
});

test('SEO: fragment credentials suppress document indexing without entering share metadata', async ({ page }) => {
  await page.goto('/#confirmation=seo-fixture');
  await page.waitForFunction(() => Boolean(window.goodcompanyGallery));
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /^https:\/\/thecompanionpiece\.com\/?$/);
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', /^https:\/\/thecompanionpiece\.com\/?$/);
});

test('SEO: hydrated homepage has a meaningful heading, image alternatives and no mobile overflow', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.goodcompanyGallery));
  await expect(page.locator('#app h1')).toHaveCount(1);
  const imagesWithoutAlt = await page.locator('#app img:not([alt])').count();
  expect(imagesWithoutAlt).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('SEO: private hash navigation adds a restrictive tag without mutating public metadata', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.goodcompanyGallery));
  // Model production's indexable head while retaining a hermetic local server.
  await page.evaluate(() => {
    document.querySelectorAll('meta[name="robots"]').forEach(meta => meta.setAttribute('content', 'index, follow'));
    location.hash = 'confirmation=seo-private-navigation-fixture';
  });
  await expect(page.locator('meta[data-private-indexing]')).toHaveAttribute('content', /noindex/);
  await expect(page.locator('meta[name="robots"]:not([data-private-indexing])')).toHaveAttribute('content', 'index, follow');
});