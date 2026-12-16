import { test, expect } from '@playwright/test';

test('security review: private repository paths and anonymous admin data fail closed', async ({ request }) => {
  for (const target of ['/.env', '/.env.local', '/.local/sandbox-commerce/orders.json', '/server.mjs', '/package.json', '/supabase/migrations/202612150001_database_hardening.sql']) {
    const response = await request.get(target);
    expect(response.status(), target).toBe(404);
  }
  for (const target of ['/api/admin/print', '/api/admin/orders', '/api/admin/operations', '/api/admin/personalization']) {
    const response = await request.get(target);
    expect([401, 403, 503], target).toContain(response.status());
    expect(response.headers()['cache-control']).toContain('no-store');
  }
});

test('security review: hostile saved pet names render as text, not executable markup', async ({ page }) => {
  const petId = '11111111-1111-4111-8111-111111111111';
  const name = '<img src=x onerror="globalThis.__securityReviewXss=1">';
  // Exercise the saved-gallery UI behind its disabled launch feature gate.
  await page.addInitScript(() => { window.__GOODCOMPANY_ARTWORK_MANAGEMENT_ENABLED = true; });
  await page.route('**/api/analytics/config', route => route.fulfill({ json: { enabled: false, metaEnabled: false } }));
  await page.route('**/api/gallery**', route => route.fulfill({ json: {
    pets: [{ id: petId, name }], photos: [{ id: '22222222-2222-4222-8222-222222222222', pet_id: petId,
      validation_status: 'valid', thumbnailUrl: '/desktop-dog.webp', warnings: [] }], artworks: [], activePetId: petId,
    persistentCart: { id: petId, revision: 0, currency: 'usd', items: [], notices: [], subtotalCents: 0, discountCents: 0, totalCents: 0 },
  } }));
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.goodcompanyGallery));
  await page.locator('.footer [data-gallery]').click();
  await expect(page.locator('#app')).toContainText(name);
  expect(await page.evaluate(() => globalThis.__securityReviewXss)).toBeUndefined();
  await expect(page.locator('#app img[onerror]')).toHaveCount(0);
});

test('security review: API has no permissive CORS and Next framing policy is enforced', async ({ request }, testInfo) => {
  const response = await request.get('/api/health', { headers: { Origin: 'https://untrusted.invalid' } });
  expect(response.status()).toBe(200);
  expect(response.headers()['access-control-allow-origin']).toBeUndefined();
  expect(response.headers()['x-content-type-options']).toBe('nosniff');
  expect(response.headers()['cache-control']).toContain('no-store');
  if (testInfo.config.configFile.endsWith('playwright.next.config.mjs')) {
    expect(response.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(response.headers()['content-security-policy']).toContain("object-src 'none'");
  } else {
    // Confirm the documented legacy-server hardening gap, not an XSS exploit.
    expect(response.headers()['content-security-policy']).toBeUndefined();
  }
});