import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';

// Offline UI contracts: intercept every request; use the actual client and CSS.
const script = await readFile(new URL('../../stripe-client.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../../gallery.css', import.meta.url), 'utf8');
const index = await readFile(new URL('../../index.html', import.meta.url), 'utf8');
const baseCss = index.match(/<style>([\s\S]*?)<\/style>/)[1];
// A unique purchased preview, not a catalog/sample image. White is artwork paper.
const preview = 'data:image/png;base64,' + (await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><path fill="white" d="M0 0h300v400H0z"/><ellipse cx="150" cy="235" rx="85" ry="110" fill="#b27642"/><circle cx="125" cy="180" r="9"/><circle cx="175" cy="180" r="9"/><ellipse cx="150" cy="215" rx="22" ry="16"/><text x="150" y="370" text-anchor="middle">Miso</text></svg>')).png().toBuffer()).toString('base64');
const orderId = '11111111-1111-4111-8111-111111111111';
const supplierId = '22222222-2222-4222-8222-222222222222';
const token = 'offline-confirmation-token-not-a-real-credential';
const order = overrides => ({
  id: orderId, orderNumber: 'GC-2026-12013', createdAt: '2026-12-13T12:00:00Z',
  paymentStatus: 'paid', fulfillmentStatus: 'not_started', confirmationEmailStatus: null,
  email: 'miso@example.test', supportEmail: 'support@example.test', sandbox: false,
  items: [{ designName: 'The Boop', petName: 'Miso', previewUrl: preview, size: '12 × 16',
    frame: 'oak', quantity: 1, unitPriceCents: 8900, linePayableCents: 9500, digitalAddon: true }],
  subtotalCents: 10400, discountCents: 900, shippingCents: 695, taxCents: 640, totalCents: 10835,
  shippingAddress: { name: 'Miso Household', line1: '123 Example Street', line2: 'Apartment 4',
    city: 'Example', state: 'CA', postalCode: '90210', country: 'US' }, ...overrides,
});

async function confirmation(page, responseFor = () => ({ order: order() }), url = '/?checkout=success&session_id=cs_test_offline&keep=yes') {
  const calls = { reads: [], unexpected: [] };
  await page.clock.install();
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname === '/api/checkout-session' || url.pathname === `/api/orders/${orderId}`) {
      calls.reads.push({ method: request.method(), url: request.url(), headers: request.headers(), body: request.postData() });
      expect(request.method()).toBe('GET');
      const response = responseFor(calls.reads.length);
      await route.fulfill({ status: response.status || 200, json: response.json || response });
    } else if (url.pathname === '/' && request.isNavigationRequest()) {
      await route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${baseCss}</style><link rel="stylesheet" href="/gallery.css"></head><body><main id="app"></main></body></html>` });
    } else if (url.pathname === '/gallery.css') await route.fulfill({ contentType: 'text/css', body: css });
    else { calls.unexpected.push(`${request.method()} ${url.pathname}`); await route.abort(); }
  });
  await page.addInitScript(() => {
    window.confirmationCartReads = 0;
    window.confirmationEvents = [];
    window.confirmationToasts = [];
    window.goodcompanyStore = { toast(message) { window.confirmationToasts.push(message); } };
    window.goodcompanyGallery = { ready: Promise.resolve(), ownerGeneration: () => 1,
      track: async event => { window.confirmationEvents.push(event); },
      refreshCart: async () => { window.confirmationCartReads++; },
      showOrder: html => { document.getElementById('app').innerHTML = html; } };
  });
  await page.goto(url); await page.addScriptTag({ content: script });
  await page.evaluate(() => window.goodcompanyStripe.ready);
  return calls;
}

async function expectStage(page, label, completed) {
  const progress = page.getByRole('list', { name: 'Order progress' });
  await expect(progress.locator('li > span:nth-child(2)')).toHaveText(['Order confirmed', 'Preparing artwork', 'In production', 'Shipped']);
  await expect(progress.locator('[aria-current="step"]')).toHaveCount(1);
  await expect(progress.locator('[aria-current="step"] > span:nth-child(2)')).toHaveText(label);
  await expect(progress.locator('.is-complete')).toHaveCount(completed);
}

test('curated confirmation has desktop 60/40 or mobile stack, no overflow and purchased no-mat thumbnail', async ({ page }, testInfo) => {
  const calls = await confirmation(page);
  await expect(page.getByRole('heading', { name: 'Thank you for your order!' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Order summary' })).toBeVisible();
  await expect(page.locator('.commerce-order-meta')).toContainText('Order #GC-2026-12013');
  await expect(page.locator('.commerce-order-meta')).toContainText('2026');
  await expect(page.locator('.commerce-order-item')).toContainText('12 × 16 in · Natural oak');
  await expect(page.locator('.commerce-order-item')).toContainText('Qty: 1');
  await expect(page.locator('.commerce-order-item')).toContainText('Digital artwork included');
  await expect(page.locator('.commerce-order-item-heading')).toContainText('$95.00');
  for (const [label, value] of [['Subtotal', '$104.00'], ['Discount', '−$9.00'], ['Shipping', '$6.95'], ['Tax', '$6.40'], ['Total', '$108.35']]) {
    await expect(page.locator('.commerce-totals .totalrow').filter({ has: page.locator('span', { hasText: new RegExp(`^${label}$`) }) })).toContainText(value);
  }
  for (const text of ['Miso Household', '123 Example Street', 'Apartment 4', 'Example, CA 90210', 'United States']) await expect(page.locator('address')).toContainText(text);
  await expect(page.getByRole('link', { name: 'Contact us' })).toHaveAttribute('href', 'mailto:support@example.test');
  const image = page.getByRole('img', { name: 'The Boop personalized artwork' });
  await expect(image).toHaveAttribute('src', preview);
  await expect.poll(() => image.evaluate(img => img.complete && img.naturalWidth === 300 && img.naturalHeight === 400)).toBe(true);
  await expect(page.locator('.commerce-order-thumbnail .frame')).toHaveClass('frame oak');
  await expect(page.locator('.commerce-order-thumbnail .mat')).toHaveCount(0);
  const geometry = await page.locator('.commerce-confirmation-layout').evaluate(layout => {
    const details = layout.querySelector('.commerce-confirmation-details').getBoundingClientRect();
    const summary = layout.querySelector('.commerce-order-summary').getBoundingClientRect();
    const frame = layout.querySelector('.frame'), img = frame.querySelector('img');
    const frameRect = frame.getBoundingClientRect(), imageRect = img.getBoundingClientRect();
    return { details: details.toJSON(), summary: summary.toJSON(), columns: getComputedStyle(layout).gridTemplateColumns.split(' ').length,
      overflow: document.documentElement.scrollWidth > innerWidth, ratio: frameRect.width / frameRect.height,
      fit: getComputedStyle(img).objectFit, padding: getComputedStyle(img).padding, border: getComputedStyle(img).borderTopWidth,
      framePadding: parseFloat(getComputedStyle(frame).paddingTop), edgeInset: Math.max(imageRect.left - frameRect.left,
        frameRect.right - imageRect.right, imageRect.top - frameRect.top, frameRect.bottom - imageRect.bottom) };
  });
  expect(geometry.overflow).toBe(false); expect(geometry.fit).toBe('contain');
  expect(geometry.padding).toBe('0px'); expect(geometry.border).toBe('0px'); expect(geometry.ratio).toBeCloseTo(3 / 4, 2);
  expect(geometry.framePadding).toBeGreaterThan(0); expect(geometry.edgeInset).toBeLessThanOrEqual(geometry.framePadding + 1);
  if (testInfo.project.name === 'mobile') {
    expect(geometry.columns).toBe(1); expect(geometry.summary.top).toBeGreaterThanOrEqual(geometry.details.bottom);
    expect(geometry.summary.width).toBeCloseTo(geometry.details.width, 0);
  } else {
    expect(geometry.columns).toBe(2); expect(geometry.details.width / (geometry.details.width + geometry.summary.width)).toBeCloseTo(0.6, 2);
    expect(geometry.summary.left).toBeGreaterThan(geometry.details.right); expect(geometry.summary.top).toBeCloseTo(geometry.details.top, 0);
  }
  expect(calls.unexpected).toEqual([]);
});

test('confirmation heading contains its text and stays aligned without navigation styles', async ({ page }) => {
  await confirmation(page);
  await expect(page.getByRole('heading', { name: 'Thank you for your order!' })).toBeVisible();
  const geometry = await page.locator('.commerce-confirmation-layout').evaluate(layout => {
    const details = layout.querySelector('.commerce-confirmation-details').getBoundingClientRect();
    const heading = layout.querySelector('.commerce-confirmation-heading');
    const headingRect = heading.getBoundingClientRect();
    const copy = heading.querySelector('div').getBoundingClientRect();
    const meta = heading.querySelector('.commerce-order-meta').getBoundingClientRect();
    const progress = layout.querySelector('.commerce-progress').getBoundingClientRect();
    const styles = getComputedStyle(heading);
    return { details: details.toJSON(), heading: headingRect.toJSON(), copy: copy.toJSON(),
      meta: meta.toJSON(), progress: progress.toJSON(), position: styles.position,
      padding: styles.padding, border: styles.borderBottomWidth };
  });
  expect(geometry.position).toBe('static');
  expect(geometry.padding).toBe('0px');
  expect(geometry.border).toBe('0px');
  expect(geometry.heading.left).toBeCloseTo(geometry.details.left, 0);
  expect(geometry.heading.width).toBeCloseTo(geometry.details.width, 0);
  expect(geometry.heading.bottom).toBeGreaterThanOrEqual(geometry.copy.bottom);
  expect(geometry.heading.bottom).toBeGreaterThanOrEqual(geometry.meta.bottom);
  expect(geometry.progress.top - geometry.heading.bottom).toBeGreaterThanOrEqual(28);
});

test('paid order confirms immediately before fulfillment or email completes', async ({ page }) => {
  const calls = await confirmation(page);
  await expect(page.locator('#orderTitle')).toHaveText('Thank you for your order!');
  await expectStage(page, 'Order confirmed', 1); await expect(page.locator('.commerce-email-notice')).toHaveCount(0);
  expect(calls.reads).toHaveLength(1); await expect(page).toHaveURL(`/?keep=yes&order=${orderId}`);
});

test('verified payment retains Checkout return until durable webhook recording', async ({ page }) => {
  const calls = await confirmation(page, count => ({ order: order(), paymentRecorded: count > 1 }));
  await expect(page.locator('#orderTitle')).toHaveText('Thank you for your order!');
  expect(new URL(page.url()).searchParams.get('session_id')).toBe('cs_test_offline');
  await page.clock.fastForward(5001);
  await expect.poll(() => calls.reads.length).toBe(2);
  await expect(page).toHaveURL(`/?keep=yes&order=${orderId}`);
});

for (const [status, label, completed] of [
  ['not_started', 'Order confirmed', 1], ['preparing', 'Preparing artwork', 2], ['ready', 'Preparing artwork', 2],
  ['submitting', 'Preparing artwork', 2], ['submitted', 'Preparing artwork', 2], ['supplier_review', 'Preparing artwork', 2],
  ['in_production', 'In production', 3], ['shipped', 'Shipped', 4], ['delivered', 'Shipped', 4],
]) test(`actual fulfillment ${status} selects only the evidenced stage`, async ({ page }) => {
  await confirmation(page, () => ({ order: order({ fulfillmentStatus: status }) })); await expectStage(page, label, completed);
});

test('polling advances actual stages without delaying payment confirmation or making writes', async ({ page }) => {
  const states = ['not_started', 'preparing', 'in_production', 'shipped'];
  const calls = await confirmation(page, count => ({ order: order({ fulfillmentStatus: states[Math.min(count - 1, 3)] }) }));
  for (const [index, label] of ['Order confirmed', 'Preparing artwork', 'In production', 'Shipped'].entries()) {
    if (index) { await page.clock.fastForward(5001); await expect.poll(() => calls.reads.length).toBe(index + 1); }
    await expect(page.locator('#orderTitle')).toHaveText('Thank you for your order!'); await expectStage(page, label, index + 1);
  }
  await page.clock.fastForward(60_000); expect(calls.reads).toHaveLength(4);
  expect(calls.reads.every(read => read.method === 'GET' && read.body === null)).toBe(true); expect(calls.unexpected).toEqual([]);
});

for (const status of [null, 'queued', 'pending', 'sending', 'disabled', 'failed', 'sent', 'delivered']) test(`email notice requires curated sent evidence: ${status}`, async ({ page }) => {
  await confirmation(page, () => ({ order: order({ confirmationEmailStatus: status }) }));
  const sent = ['sent', 'delivered'].includes(status);
  await expect(page.locator('.commerce-email-notice')).toHaveCount(sent ? 1 : 0);
  if (sent) {
    await expect(page.getByRole('heading', { name: "We've sent you a confirmation email" })).toBeVisible();
    await expect(page.locator('.commerce-email-notice')).toContainText('miso@example.test');
  }
  await expect(page.locator('#orderTitle')).toHaveText('Thank you for your order!');
});

test('sent status without recipient cannot claim an email was sent', async ({ page }) => {
  await confirmation(page, () => ({ order: order({ confirmationEmailStatus: 'sent', email: null }) }));
  await expect(page.locator('.commerce-email-notice')).toHaveCount(0);
});

test('sandbox marker is explicit but technical IDs and debug supplier links are absent from DOM', async ({ page }) => {
  const calls = await confirmation(page, () => ({ sandbox: true, order: order({ sandbox: true, fulfillmentStatus: 'in_production',
    stripePaymentId: 'pi_offline_private', arteloOrderId: supplierId, arteloUploadIds: ['upload_offline_private'], confirmationEmailStatus: 'disabled' }) }));
  for (const text of ['Test order', 'No real charge, manufacturing or shipping', 'Your test bag is retained']) await expect(page.getByRole('note')).toContainText(text);
  await expect(page.locator('#orderTitle')).toHaveText('Thank you for your order!'); await expectStage(page, 'Order confirmed', 1);
  const dom = await page.locator('body').evaluate(body => body.outerHTML);
  for (const hidden of [orderId, supplierId, 'pi_offline_private', 'upload_offline_private', 'cs_test_offline']) expect(dom).not.toContain(hidden);
  await expect(page.getByRole('link', { name: /Artelo|order link/i })).toHaveCount(0);
  await expect(page.locator('.commerce-email-notice')).toHaveCount(0);
  expect(await page.evaluate(() => window.confirmationCartReads)).toBe(0); expect(calls.unexpected).toEqual([]);
});

for (const status of ['awaiting_review', 'held', 'failed', 'canceled']) test(`fulfillment ${status} and failed email preserve confirmed payment`, async ({ page }) => {
  const calls = await confirmation(page, () => ({ order: order({ fulfillmentStatus: status, confirmationEmailStatus: 'failed' }) }));
  await expect(page.locator('#orderTitle')).toHaveText('Thank you for your order!');
  await expect(page.locator('.commerce-confirmation-notice').first()).toContainText('You do not need to pay again');
  await expect(page.locator('.commerce-confirmation-notice').last()).toContainText('we couldn’t send your confirmation email. Your order is saved');
  await expectStage(page, 'Order confirmed', 1); await expect(page.locator('.commerce-email-notice')).toHaveCount(0);
  await expect(page.locator('.commerce-order-summary')).toContainText('$108.35'); expect(calls.unexpected).toEqual([]);
});

test('failed GET refresh preserves the last paid snapshot', async ({ page }) => {
  const calls = await confirmation(page, count => count === 1 ? { order: order() } : { status: 503, json: { error: 'Offline status unavailable' } });
  await page.clock.fastForward(5001);
  await expect(page.getByRole('status')).toContainText('Your payment is confirmed. Order updates are temporarily unavailable; your order is saved');
  await expect(page.locator('#orderTitle')).toHaveText('Thank you for your order!');
  await expect(page.locator('.commerce-order-summary')).toContainText('$108.35');
  expect(calls.reads).toHaveLength(2); expect(calls.unexpected).toEqual([]);
});

test('fragment token uses dedicated header with no token DOM; refresh is GET-only and continue routes to collection', async ({ page }) => {
  const calls = await confirmation(page, () => ({ order: order() }), `/?order=${orderId}#confirmation=${token}`);
  expect(await page.locator('body').evaluate(body => body.outerHTML)).not.toContain(token);
  await page.clock.fastForward(5001); await expect.poll(() => calls.reads.length).toBe(2);
  await page.reload(); await page.addScriptTag({ content: script }); await page.evaluate(() => window.goodcompanyStripe.ready);
  expect(calls.reads).toHaveLength(3);
  for (const read of calls.reads) {
    expect(read.method).toBe('GET'); expect(read.body).toBeNull(); expect(read.headers['x-order-confirmation-token']).toBe(token);
    expect(read.headers.authorization).toBeUndefined(); expect(read.url).not.toContain(token);
    expect(new URL(read.url).pathname).toBe(`/api/orders/${orderId}`);
  }
  expect(calls.unexpected).toEqual([]); expect(await page.locator('body').evaluate(body => body.outerHTML)).not.toContain(token);
  await page.getByRole('button', { name: 'Continue shopping' }).click(); await expect(page).toHaveURL('/?collection=All');
  await page.clock.fastForward(60_000); expect(calls.reads).toHaveLength(3); expect(calls.unexpected).toEqual([]);
});

test('Stripe paid flag alone without recorded order cannot claim a completed order', async ({ page }) => {
  await confirmation(page, () => ({ sandbox: true, paymentStatus: 'paid', orderStatus: 'pending', webhookConfirmed: false }));
  await expect(page.locator('#orderTitle')).toHaveText('Your order confirmation');
  await expect(page.locator('.commerce-confirmation-heading')).toContainText('Your order is still being recorded');
  await expect(page.getByRole('list', { name: 'Order progress' })).toHaveCount(0); await expect(page.locator('.commerce-email-notice')).toHaveCount(0);
});

test('cancel return preserves bag without reading payment or making a purchase request', async ({ page }) => {
  const calls = await confirmation(page, () => { throw new Error('Cancel must not fetch an order'); }, '/?checkout=cancel&keep=yes');
  expect(calls.reads).toEqual([]); expect(calls.unexpected).toEqual([]);
  expect(await page.evaluate(() => window.confirmationCartReads)).toBe(0);
  expect(await page.evaluate(() => window.confirmationEvents)).toEqual(['checkout_abandoned']);
  expect(await page.evaluate(() => window.confirmationToasts)).toContain('Checkout canceled. Your bag is ready.');
  await expect(page).toHaveURL('/?keep=yes');
});

for (const status of ['pending', 'failed', 'canceled', 'partially_refunded', 'refunded', 'disputed']) {
  test(`payment ${status} cannot claim success or clear the saved bag`, async ({ page }) => {
    const calls = await confirmation(page, () => ({ order: order({ paymentStatus: status }) }));
    await expect(page.locator('#orderTitle')).toHaveText('Your order confirmation');
    await expect(page.getByRole('list', { name: 'Order progress' })).toHaveCount(0);
    expect(await page.evaluate(() => window.confirmationCartReads)).toBe(0);
    expect(calls.reads).toHaveLength(1); expect(calls.unexpected).toEqual([]);
  });
}