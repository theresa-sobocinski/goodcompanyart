import { test, expect } from '@playwright/test';
import { installOperationsFixture } from './operations-fixture.mjs';
import { installOrdersFixture, fixtureOrderId } from './orders-fixture.mjs';

test('privacy preferences persist and no third-party analytics runs without opt-in/configuration', async ({ page }) => {
  const thirdParty = [];
  page.on('request', request => { if (/posthog|facebook|resend|artelo/.test(request.url())) thirdParty.push(request.url()); });
  await page.route('**/api/analytics/config', route => route.fulfill({ json: { enabled: true, metaEnabled: false } }));
  await page.goto('/');
  const dialog = page.getByRole('dialog', { name: 'Privacy preferences' });
  await expect(page.getByRole('button', { name: 'Privacy preferences', exact: true })).toBeVisible();
  await expect(dialog).not.toBeVisible();
  expect(thirdParty).toEqual([]);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Privacy preferences', exact: true })).toBeVisible();
  await expect(dialog).not.toBeVisible();
  await page.getByRole('button', { name: 'Privacy preferences', exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Essential only' }).click();
  await expect(dialog).not.toBeVisible();
  await page.reload();
  await expect(dialog).not.toBeVisible();
  await page.getByRole('button', { name: 'Privacy preferences' }).click();
  await expect(dialog).toBeVisible();
  expect(thirdParty).toEqual([]);
});

test('disabled analytics hides the consent prompt and keeps the footer Privacy link', async ({ page }) => {
  const thirdParty = [];
  page.on('request', request => { if (/posthog|facebook/.test(request.url())) thirdParty.push(request.url()); });
  await page.route('**/api/analytics/config', route => route.fulfill({ json: { enabled: false, metaEnabled: false } }));
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Privacy', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Privacy preferences' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Privacy preferences', exact: true })).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('goodcompany:privacy-settings')));
  await expect(page.getByRole('dialog', { name: 'Privacy preferences' })).toHaveCount(0);
  expect(thirdParty).toEqual([]);
});

test('admin is a public shell with protected data and usable navigation destinations', async ({ page, request }) => {
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Administration' })).toBeVisible();
  for (const name of ['Overview','Orders','Artwork','Costs & profitability','Tools']) await expect(page.getByRole('navigation').getByRole('link', { name, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect signed-in account' })).toHaveCount(0);
  await expect(page.locator('#operations-content')).toBeHidden();
  const response = await request.get('/api/admin/operations');
  expect([401,403,503]).toContain(response.status());
  expect(JSON.stringify(await response.json())).not.toContain('netRevenueCents');
});

test('analytics and Resend routes are wired but safely disabled without credentials', async ({ request }) => {
  const config = await request.get('/api/analytics/config');
  expect(config.status()).toBe(200);
  expect(await config.json()).toMatchObject({ enabled: false, metaEnabled: false, recordingsEnabled: false });
  const webhook = await request.post('/api/resend/webhook', { data: {} });
  expect(webhook.status()).toBe(503);
});

test('business overview auto-loads four metrics, explains profit and aligns responsively', async ({ page }) => {
  const requests = await installOperationsFixture(page);
  await page.goto('/admin');
  await expect(page.locator('#operations-content')).toBeVisible();
  await expect(page.locator('.metric-card')).toHaveCount(4);
  await expect(page.locator('.metric-card').first()).toContainText('$1,250.00');
  await expect(page.locator('.metric-card').first()).toContainText('↑ 25.0%');
  await expect(page.locator('.metric-card').last()).toContainText('Estimated profit');
  await expect(page.locator('#operations-environment')).toHaveText('Test data · not real sales');
  await expect(page.getByRole('heading',{name:'Are sales growing?'})).toBeVisible();
  await expect(page.getByRole('heading',{name:'What needs attention?'})).toBeVisible();
  await expect(page.locator('#operations-alerts')).toContainText('Print order needs review');
  await expect(page.locator('#operations-blockers')).toContainText('2 AI usage entries ($12.34)');
  await expect(page.locator('#operations-connect')).toBeHidden();
  await expect(page.locator('#settings')).not.toHaveAttribute('open','');
  await expect(page.locator('#operations-financial-details')).toBeHidden();
  const viewport = page.viewportSize();
  const positions = await page.locator('.metric-card').evaluateAll(cards => cards.map(card => ({top:card.getBoundingClientRect().top,bottom:card.getBoundingClientRect().bottom})));
  if (viewport.width > 1000) expect(new Set(positions.map(p => p.top)).size).toBe(1);
  expect(positions[0].bottom).toBe(positions[1].bottom);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('#operations-period').selectOption('7');
  await expect(page.locator('#operations-report-caption')).toContainText('previous 7 days');
  expect(requests.filter(r => r.path === '/api/admin/operations').length).toBeGreaterThan(1);
  await page.evaluate(() => window.goodcompanyAuth.auth.signOut());
  await expect(page.locator('#operations-content')).toBeHidden();
  await expect(page.locator('.metric-card')).toHaveCount(0);
});

test('empty dashboard is honest and reader actions remain hidden', async ({ page }) => {
  await installOperationsFixture(page,{empty:true,role:'reader'});
  await page.goto('/admin');
  await expect(page.locator('#operations-content')).toBeVisible();
  await expect(page.locator('#operations-chart')).toContainText('No revenue in this period');
  await expect(page.locator('#operations-alerts')).toContainText('No open issues reported');
  await expect(page.locator('#operations-search-page')).toHaveText('No matching orders.');
  await expect(page.locator('#operations-ad-section')).toBeHidden();
  await expect(page.locator('#operations-resync')).toBeHidden();
  await expect(page.locator('#operations-note-form')).toBeHidden();
});

test('dashboard retry recovers and advertising dollars are converted to integer cents', async ({ page }) => {
  const requests = await installOperationsFixture(page,{failFirst:true});
  await page.goto('/admin');
  await expect(page.locator('#operations-status')).toContainText('temporarily unavailable');
  await page.getByRole('button',{name:'Try again'}).click();
  await expect(page.locator('#operations-content')).toBeVisible();
  await page.getByText('Add an advertising expense',{exact:true}).click();
  const form = page.locator('#operations-ad-form');
  await form.locator('[name=date]').fill('2026-12-05');
  await form.locator('[name=amount]').fill('125.25');
  await form.locator('[name=campaign]').fill('UI fixture campaign');
  await form.locator('[name=reason]').fill('UI-only fixture receipt');
  await form.getByRole('button',{name:'Save expense'}).click();
  await expect(page.locator('#operations-status')).toHaveText('Advertising expense saved.');
  const saved = requests.find(r => r.path.endsWith('/advertising'));
  expect(saved.body).toMatchObject({amountCents:12525,currency:'usd'});
  expect(saved.body).not.toHaveProperty('amount');
  await expect(form.locator('[name=amount]')).toHaveValue('');
});

test('Orders auto-loads readable customer/status/actions and clears on sign-out',async({page})=>{
  const mutations=await installOrdersFixture(page);
  await page.goto('/admin/orders');
  await expect(page.getByRole('heading',{name:'Orders',exact:true})).toBeVisible();
  await expect(page.locator('#commerce-controls')).toBeVisible();
  await expect(page.locator('#commerce-connect')).toBeHidden();
  await expect(page.locator('#commerce-list')).toContainText('Fixture Customer');
  await expect(page.locator('#commerce-list')).toContainText('$125.00');
  await expect(page.locator('#commerce-counts')).toContainText('Needs attention');
  await page.locator('#commerce-search').fill('no match');
  await expect(page.locator('#commerce-list')).toContainText('No matching orders');
  await page.locator('#commerce-search').fill('Fixture');
  await page.getByRole('button',{name:'Review shipping address for order '+fixtureOrderId}).click();
  await expect(page.getByRole('heading',{name:'Shipping address',exact:true})).toBeVisible();
  await expect(page.locator('#commerce-details')).toContainText('123 Fixture Lane');
  await expect(page.locator('#commerce-details')).toContainText('Milo');
  await expect(page.locator('#commerce-details pre').first()).toBeHidden();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(mutations).toEqual([]);
  await page.evaluate(()=>window.goodcompanyAuth.auth.signOut());
  await expect(page.locator('#commerce-controls')).toBeHidden();
  await expect(page.locator('#commerce-details')).toBeEmpty();
  await expect(page.locator('#commerce-list')).toBeEmpty();
});

test('Orders empty state and failed load retry are understandable',async({page})=>{
  await installOrdersFixture(page,{empty:true,failFirst:true});
  await page.goto('/admin/orders');
  await expect(page.locator('#commerce-status')).toContainText('temporarily unavailable');
  await page.getByRole('button',{name:'Try again'}).click();
  await expect(page.locator('#commerce-controls')).toBeVisible();
  await expect(page.locator('#commerce-list')).toContainText('No orders yet');
  await expect(page.locator('#commerce-status')).toContainText('no test purchase is required');
  await expect(page.locator('#commerce-supplier-setup')).toContainText('Artelo setup required');
});

test('Orders production filter shows printing rather than shipping pending',async({page})=>{
  await installOrdersFixture(page,{supplierStatus:'InProduction'});
  await page.goto('/admin/orders');await page.locator('#commerce-filter').selectOption('production');
  await expect(page.locator('#commerce-list')).toContainText('Printing');
  await expect(page.locator('#commerce-list')).not.toContainText('Shipping Pending');
  await page.locator('#commerce-filter').selectOption('delivered');await expect(page.locator('#commerce-list')).toContainText('No matching orders');
});

test('sample order works without sign-in and never calls the order API or exposes actions',async({page})=>{
  const calls=[];const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/admin/orders**',async route=>{calls.push(route.request().method());await route.fulfill({status:503,json:{error:'No order API calls allowed in sample preview'}});});
  await page.goto('/admin/orders');
  await page.getByRole('button',{name:'View sample order',exact:true}).click();
  await expect(page.locator('#commerce-sample-banner')).toBeVisible();
  await expect(page.getByRole('heading',{name:'Sample order · Milo'})).toBeVisible();
  await expect(page.locator('#commerce-details')).toContainText('DEMO-NOT-A-REAL-PACKAGE');
  await expect(page.locator('#commerce-details')).toContainText('$125.00');
  await expect(page.locator('#commerce-advanced')).toBeHidden();
  for(const name of ['Request refund','Place on hold','Release hold','Track package ↗']) await expect(page.getByRole(name==='Track package ↗'?'link':'button',{name,exact:true})).toHaveCount(0);
  await page.getByLabel('Preview stage',{exact:true}).selectOption('production');
  await expect(page.locator('#commerce-details')).toContainText('Production: Printing');
  await page.getByLabel('Preview stage',{exact:true}).selectOption('review');
  await expect(page.locator('#commerce-details')).toContainText('artwork requires visual approval');
  await page.getByLabel('Preview stage',{exact:true}).selectOption('delivered');
  await expect(page.locator('.lifecycle li.complete')).toHaveCount(7);
  await page.getByRole('button',{name:'Update orders'}).click();
  await expect(page.locator('#commerce-details')).toContainText('fictional');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(calls).toEqual([]);expect(errors).toEqual([]);
  expect(await page.evaluate(()=>sessionStorage.getItem('goodcompany-commerce-refund-requests-v1'))).toBeNull();
  await page.getByRole('button',{name:'Exit sample preview'}).click();
  await expect(page.locator('#commerce-sample-banner')).toBeHidden();await expect(page.locator('#commerce-details')).toBeEmpty();
  expect(calls).toEqual([]);
});

test('sample preview replaces real data and exit reloads only authenticated orders',async({page})=>{
  await installOrdersFixture(page);const calls=[];
  page.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/admin/orders'))calls.push(request);});
  await page.goto('/admin/orders');await expect(page.locator('#commerce-list')).toContainText('Fixture Customer');
  const before=calls.length;
  await page.getByRole('button',{name:'View sample order',exact:true}).click();
  await expect(page.locator('#commerce-list')).not.toContainText('Fixture Customer');
  await expect(page.locator('#commerce-details')).toContainText('Alex Sample');
  expect(calls).toHaveLength(before);
  await page.getByRole('button',{name:'Exit sample preview'}).click();
  await expect(page.locator('#commerce-list')).toContainText('Fixture Customer');
  await expect(page.locator('#commerce-list')).not.toContainText('Alex Sample');
  await expect(page.locator('#commerce-details')).toBeEmpty();
  expect(calls.length).toBeGreaterThan(before);expect(calls.every(request=>request.method()==='GET')).toBe(true);
});

for(const supplierStatus of ['Shipped','Delivered']) test(`Orders ${supplierStatus} journey shows safe tracking, history and responsive stages`,async({page})=>{
  const mutations=await installOrdersFixture(page,{supplierStatus});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto('/admin/orders');
  await page.locator('#commerce-filter').selectOption(supplierStatus.toLowerCase());
  await page.getByRole('button',{name:'View shipment details for order '+fixtureOrderId}).click();
  await expect(page.getByRole('heading',{name:'Order journey'})).toBeVisible();
  await expect(page.locator('.lifecycle li')).toHaveCount(7);
  await expect(page.locator('.lifecycle li.complete')).toHaveCount(supplierStatus==='Delivered'?7:6);
  await expect(page.locator('#commerce-details')).toContainText('Last supplier check:');
  await expect(page.locator('#commerce-details')).toContainText('not carrier pickup');
  const tracking=page.getByRole('link',{name:'Track package ↗'});
  await expect(tracking).toHaveAttribute('href','https://tools.usps.com/fixture');await expect(tracking).toHaveAttribute('rel','noopener noreferrer');
  await page.getByText('Supplier update history (observed times)',{exact:true}).click();
  await expect(page.locator('#commerce-details')).toContainText('Production Complete');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(errors).toEqual([]);expect(mutations).toEqual([]);
  if(supplierStatus==='Shipped') await page.screenshot({path:`/tmp/goodcompany-supplier-journey-${page.viewportSize().width}.png`,fullPage:true});
  await page.evaluate(()=>window.goodcompanyAuth.auth.signOut());
  await expect(page.locator('#commerce-details')).toBeEmpty();await expect(page.locator('#commerce-supplier-setup')).toBeEmpty();
});

test('Orders refund confirmation and retry preserve exact cents and original request ID',async({page})=>{
  const mutations=await installOrdersFixture(page,{refundFailure:true});
  await page.goto('/admin/orders');
  await page.getByRole('button',{name:'Review shipping address for order '+fixtureOrderId}).click();
  const amount=page.getByLabel('Refund amount (USD)'),reason=page.getByLabel('Refund reason');
  await amount.fill('25.25');await reason.fill('Fixture refund reason');
  page.once('dialog',dialog=>dialog.dismiss());
  await page.getByRole('button',{name:'Request refund',exact:true}).click();
  expect(mutations).toEqual([]);
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Request refund',exact:true}).click();
  await expect(page.locator('#commerce-status')).toContainText('Reservation retained');
  await expect(amount).toHaveAttribute('readonly','');
  await expect(amount).toHaveValue('25.25');
  await page.getByRole('button',{name:'Retry retained refund request'}).click();
  await expect(page.locator('#commerce-status')).toContainText('verified webhook pending');
  expect(mutations).toHaveLength(2);
  expect(mutations[0]).toEqual(mutations[1]);
  expect(mutations[0]).toMatchObject({action:'refund',amountCents:2525});
});