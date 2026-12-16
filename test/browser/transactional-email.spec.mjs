import { test, expect } from '@playwright/test';

// Intercepted frontend contracts only: no real payment, email, or storage.
const orderId = '00000000-0000-4000-8000-000000000501';
const versionId = '00000000-0000-4000-8000-000000000502';
const token = 'fixture-confirmation-header-only';
const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8WQAAAAASUVORK5CYII=';

async function fixture(page, overrides = {}, { credential = true, downloadStatus = 200, checkout = false, selectedVersion } = {}) {
  // Repeated identical hash links must load a fresh storefront, not merely
  // trigger same-document navigation with the previous order view canceled.
  await page.goto('about:blank');
  const order = { id: orderId, orderNumber: 'GC-FIXTURE', paymentStatus: 'paid', fulfillmentStatus: 'awaiting_review',
    email: 'guest@example.test', confirmationEmailStatus: null,
    subtotalCents: 10900, discountCents: 0, shippingCents: 1250, taxCents: 0, totalCents: 12150,
    items: [{ id: versionId, designName: 'Purchased design', frame: 'oak', size: '12 × 16', quantity: 1,
      unitPriceCents: 10900, linePayableCents: 10900, digitalAddon: true, digitalAddonPriceCents: 2000,
      artworkVersionId: versionId, digitalReady: true, previewUrl: `data:image/png;base64,${image}` }], ...overrides };
  const downloads = [], orderRequests = [];
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (path.startsWith('/api/analytics/')) return route.fulfill({ json: { saved: true } });
    if (path.startsWith(`/api/orders/${orderId}/digital/`)) {
      downloads.push({ url: request.url(), headers: await request.allHeaders(), method: request.method() });
      return route.fulfill(downloadStatus === 200
        ? { status: 200, contentType: 'image/png', body: Buffer.from(image, 'base64') }
        : { status: downloadStatus, json: { error: 'Not found.' } });
    }
    if (path === `/api/orders/${orderId}` || path === '/api/checkout-session') {
      orderRequests.push({ url: request.url(), headers: await request.allHeaders() });
      return route.fulfill({ json: { order, paymentRecorded: true, paymentStatus: order.paymentStatus } });
    }
    const cart = { id: versionId, revision: 0, currency: 'usd', items: [], subtotalCents: 0,
      discountCents: 0, totalCents: 0, shippingCents: null, notices: [], bundleSuggestions: [] };
    if (path === '/api/gallery') return route.fulfill({ json: { pets: [], photos: [], artworks: [], templates: [], persistentCart: cart } });
    if (path === '/api/gallery/cart') return route.fulfill({ json: cart });
    if (path === '/api/gallery/events') return route.fulfill({ json: { saved: true } });
    throw new Error(`Unexpected fixture request: ${request.method()} ${path}`);
  });
  const query = checkout ? '?checkout=success&session_id=cs_test_fixture' : `?order=${orderId}`;
  const fragment = new URLSearchParams();
  if (credential) fragment.set('confirmation', token);
  if (selectedVersion) fragment.set('digitalVersion', selectedVersion);
  await page.goto(`/${query}${fragment.size ? `#${fragment}` : ''}`);
  await expect(page.locator('#orderTitle')).toBeVisible();
  await expect(page.locator('.commerce-order-item')).toHaveCount(order.items.length);
  return { order, downloads, orderRequests };
}

for (const [status, message] of [
  ['queued', 'pending'], ['running', 'pending'], ['retry', 'retrying'], ['review', 'unable'],
  ['accepted', 'accepted by our email provider'], ['delivered', 'Delivery confirmed'],
  ['failed', 'unable'], ['bounced', 'unable'], ['complained', 'unable'], ['suppressed', 'unable'], ['disabled', 'unable'],
]) test(`confirmation shows actual ${status} email delivery status`, async ({ page }) => {
  const legacy = ['accepted', 'delivered'].includes(status) ? 'sent' : ['failed', 'bounced', 'complained', 'suppressed'].includes(status) ? 'failed' : null;
  await fixture(page, { confirmationEmailStatus: legacy, confirmationEmailDeliveryStatus: status });
  await expect(page.locator('.commerce-email-status')).toContainText(message);
  if (legacy === 'sent') await expect(page.locator('.commerce-email-notice h2')).toHaveText("We've sent you a confirmation email");
  else await expect(page.locator('.commerce-email-notice')).toHaveCount(0);
  if (['review', 'failed', 'bounced', 'complained', 'suppressed', 'disabled'].includes(status)) {
    await expect(page.locator('.commerce-email-status')).toContainText('Your payment is confirmed');
    await expect(page.locator('.commerce-email-status')).toContainText('do not need to pay again');
    await expect(page.locator('.commerce-confirmation-heading')).not.toContainText("We'll email you");
  }
});

test('legacy sent and null email contracts retain their notices without actual status', async ({ page }) => {
  await fixture(page, { confirmationEmailStatus: 'sent' });
  await expect(page.locator('.commerce-email-notice h2')).toHaveText("We've sent you a confirmation email");
  await expect(page.locator('.commerce-email-status')).toHaveCount(0);
  await fixture(page, { confirmationEmailStatus: null });
  await expect(page.locator('.commerce-email-notice')).toHaveCount(0);
  await expect(page.locator('.commerce-email-status')).toHaveCount(0);
});

test('digital download fetch uses a header credential, blob URL, and no query token', async ({ page }) => {
  const { downloads, orderRequests } = await fixture(page);
  const downloaded = page.waitForEvent('download');
  await page.locator(`[data-order-download="${versionId}"]`).click();
  const download = await downloaded;
  expect(download.suggestedFilename()).toBe('companion-piece-artwork.png');
  expect(download.url()).toMatch(/^blob:/);
  expect(downloads).toHaveLength(1);
  expect(downloads[0].method).toBe('GET');
  expect(new URL(downloads[0].url).pathname).toBe(`/api/orders/${orderId}/digital/${versionId}`);
  expect(new URL(downloads[0].url).search).toBe('');
  expect(downloads[0].headers['x-order-confirmation-token']).toBe(token);
  expect(downloads[0].url).not.toContain(token);
  expect(orderRequests[0].headers['x-order-confirmation-token']).toBe(token);
  await expect(page.locator('.commerce-download-status')).toHaveText('Your download is ready.');
  await expect(page.locator('[data-order-download]')).not.toHaveAttribute('href');
  expect(await page.locator('.commerce-order').innerHTML()).not.toContain(token);
});

test('ready email fragment selects the purchased artwork without auto-download or query credentials', async ({ page }) => {
  const { downloads, orderRequests } = await fixture(page, {}, { selectedVersion: versionId });
  const button = page.locator(`[data-order-download="${versionId}"]`);
  await expect(button).toBeFocused();
  expect(downloads).toHaveLength(0);
  expect(orderRequests.length).toBeGreaterThan(0);
  for (const request of orderRequests) {
    expect(request.headers['x-order-confirmation-token']).toBe(token);
    expect(request.url).not.toContain(token);
    expect(request.url).not.toContain('digitalVersion');
  }
  expect(await page.locator('.commerce-order').innerHTML()).not.toContain(token);
  const downloading = page.waitForEvent('download');
  await button.click();
  expect((await downloading).suggestedFilename()).toBe('companion-piece-artwork.png');
  expect(downloads).toHaveLength(1);
  expect(new URL(downloads[0].url).search).toBe('');
  expect(downloads[0].headers['x-order-confirmation-token']).toBe(token);
});

test('digital download button displays preparing state and allows retry after failure', async ({ page }) => {
  await fixture(page);
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route(`**/api/orders/${orderId}/digital/${versionId}`, async route => {
    await pending;
    await route.fulfill({ status: 503, json: { error: 'unavailable' } });
  });
  const button = page.locator(`[data-order-download="${versionId}"]`);
  await button.click();
  await expect(button).toHaveText('Preparing your download…');
  await expect(button).toBeDisabled();
  await expect(button).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('.commerce-download-status')).toHaveText('Preparing your download…');
  release();
  await expect(button).toHaveText('Try download again');
  await expect(button).toBeEnabled();
  await expect(button).not.toHaveAttribute('aria-busy');
});

test('digital delivery recovers from failure and supports repeat downloads with the same credential', async ({ page }) => {
  await fixture(page);
  let attempts = 0;
  await page.route(`**/api/orders/${orderId}/digital/${versionId}`, async route => {
    attempts++;
    expect((await route.request().allHeaders())['x-order-confirmation-token']).toBe(token);
    expect(new URL(route.request().url()).search).toBe('');
    await route.fulfill(attempts === 1
      ? { status: 503, json: { error: 'Temporarily unavailable.' } }
      : { status: 200, contentType: 'image/png', body: Buffer.from(image, 'base64') });
  });
  const button = page.locator(`[data-order-download="${versionId}"]`);
  await button.click();
  await expect(button).toHaveText('Try download again');
  await expect(button).toBeEnabled();
  for (let repeat = 0; repeat < 2; repeat++) {
    const pending = page.waitForEvent('download');
    await button.click();
    const downloaded = await pending;
    expect(downloaded.suggestedFilename()).toBe('companion-piece-artwork.png');
    expect(await downloaded.failure()).toBeNull();
    await expect(button).toBeEnabled();
    await expect(page.locator('.commerce-download-status')).toHaveText('Your download is ready.');
  }
  expect(attempts).toBe(3);
});

test('partial readiness and physical-only items never grant extra downloads', async ({ page }) => {
  const outstandingId = '00000000-0000-4000-8000-000000000503';
  const physicalId = '00000000-0000-4000-8000-000000000504';
  const item = { size: '12 × 16', frame: 'oak', quantity: 1, unitPriceCents: 10900, linePayableCents: 10900 };
  const { downloads } = await fixture(page, { items: [
    { ...item, artworkVersionId: versionId, designName: 'Ready artwork', digitalAddon: true, digitalAddonPriceCents: 1500, digitalReady: true },
    { ...item, artworkVersionId: outstandingId, designName: 'Outstanding artwork', digitalAddon: true, digitalAddonPriceCents: 1500, digitalReady: false },
    { ...item, artworkVersionId: physicalId, designName: 'Physical-only artwork', digitalAddon: false, digitalAddonPriceCents: 0, digitalReady: true },
  ] }, { selectedVersion: outstandingId });
  await expect(page.locator('[data-order-download]')).toHaveCount(1);
  await expect(page.locator(`[data-order-download="${versionId}"]`)).toBeEnabled();
  await expect(page.locator('.commerce-order-item').nth(1).locator('.commerce-digital-access')).toContainText('not available yet');
  await expect(page.locator('.commerce-order-item').nth(2).locator('.commerce-digital-access')).toHaveCount(0);
  expect(downloads).toHaveLength(0);
});

for (const digitalAddonPriceCents of [0, -1, '1500', 1.5]) {
  test(`unpaid or invalid digital entitlement (${digitalAddonPriceCents}) cannot enable downloads`, async ({ page }) => {
    const { downloads } = await fixture(page, { items: [{ artworkVersionId: versionId, digitalAddon: true,
      digitalAddonPriceCents, digitalReady: true }] }, { selectedVersion: versionId });
    await expect(page.locator('[data-order-download]')).toHaveCount(0);
    expect(downloads).toHaveLength(0);
  });
}

test('checkout browser without a token directs digital access through the email link', async ({ page }) => {
  const { downloads } = await fixture(page, {}, { credential: false, checkout: true, selectedVersion: versionId });
  await expect(page.locator('[data-order-download]')).toHaveCount(0);
  await expect(page.locator('.commerce-digital-access')).toContainText('secure order link in your confirmation email');
  expect(downloads).toHaveLength(0);
});

for (const paymentStatus of ['refunded', 'partially_refunded', 'disputed', 'pending']) {
  test(`${paymentStatus} payment hides digital download and email delivery claims`, async ({ page }) => {
    const { downloads } = await fixture(page, { paymentStatus, confirmationEmailDeliveryStatus: 'delivered' });
    await expect(page.locator('[data-order-download]')).toHaveCount(0);
    await expect(page.locator('.commerce-email-status')).toHaveCount(0);
    expect(downloads).toHaveLength(0);
  });
}

test('unavailable digital artwork and sandbox orders never enable downloads', async ({ page }) => {
  const unavailable = { artworkVersionId: versionId, digitalAddon: true, digitalAddonPriceCents: 2000, digitalReady: false };
  await fixture(page, { items: [unavailable] });
  await expect(page.locator('[data-order-download]')).toHaveCount(0);
  await expect(page.locator('.commerce-digital-access')).toContainText('not available yet');
  await fixture(page, { sandbox: true });
  await expect(page.locator('[data-order-download]')).toHaveCount(0);
});

test('download authorization failure is reassuring and allows retry', async ({ page }) => {
  await fixture(page, {}, { downloadStatus: 404 });
  await page.locator('[data-order-download]').click();
  await expect(page.locator('.commerce-download-status')).toContainText('temporarily unavailable');
  await expect(page.locator('.commerce-download-status')).toContainText('Your payment is confirmed');
  await expect(page.locator('[data-order-download]')).toBeEnabled();
});