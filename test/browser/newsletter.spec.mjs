import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('goodcompany-consent-v1', JSON.stringify({ analytics: false, advertising: false })));
});

test('newsletter shows inline success after storage succeeds, with no email confirmation', async ({ page }) => {
  let writes = 0;
  await page.route('**/api/newsletter/subscribe', async route => {
    writes++;
    expect(route.request().postDataJSON()).toEqual({ email: 'person@example.com' });
    await route.fulfill({ json: { status: 'subscribed', message: "You've been added to the newsletter." } });
  });
  await page.goto('/');
  await page.locator('#newsletter-status').waitFor({ state: 'attached' });
  await page.locator('#subscribe input').fill('person@example.com');
  await page.getByRole('button', { name: 'Subscribe', exact: true }).click();
  await expect(page.locator('#newsletter-status')).toHaveText("You've been added to the newsletter.");
  await expect(page.locator('#subscribe input')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Subscribe', exact: true })).toBeEnabled();
  expect(writes).toBe(1);
  await expect(page.locator('#newsletter-consent')).toContainText('Unsubscribe anytime');
});

test('newsletter preserves email on failure and lets the customer retry', async ({ page }) => {
  let attempts = 0;
  await page.route('**/api/newsletter/subscribe', route => {
    attempts++;
    return route.fulfill(attempts === 1 ? { status: 503, json: { error: 'newsletter_unavailable' } } : { json: { status: 'subscribed' } });
  });
  await page.goto('/');
  await page.locator('#newsletter-status').waitFor({ state: 'attached' });
  await page.locator('#subscribe input').fill('person@example.com');
  await page.getByRole('button', { name: 'Subscribe', exact: true }).click();
  await expect(page.locator('#newsletter-status')).toHaveText("We couldn't add you. Please try again.");
  await expect(page.locator('#subscribe input')).toHaveValue('person@example.com');
  await page.getByRole('button', { name: 'Subscribe', exact: true }).click();
  await expect(page.locator('#newsletter-status')).toHaveText("You've been added to the newsletter.");
  expect(attempts).toBe(2);
});