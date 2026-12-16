import { test, expect } from '@playwright/test';

// All analytics and third-party traffic is intercepted. No provider writes.
async function setup(page, baseURL, { dnt = false, gpc = false, internal = false } = {}) {
  const contexts = [], reports = [], scripts = [];
  await page.addInitScript(({ dnt,gpc,internal }) => {
    if (dnt) Object.defineProperty(navigator,'doNotTrack',{ value:'1', configurable:true });
    if (gpc) Object.defineProperty(navigator,'globalPrivacyControl',{ value:true, configurable:true });
    if (internal) localStorage.setItem('goodcompany-internal-testing','true');
    window.metaCalls = [];
  }, { dnt,gpc,internal });
  await page.route('https://**/*', route => route.fulfill({ status:200, contentType:'text/plain', body:'' }));
  await page.route('https://connect.facebook.net/**', route => {
    scripts.push(route.request().url());
    return route.fulfill({ status:200, contentType:'application/javascript', body:`const q=window.fbq.queue||[]; window.metaCalls.push(...q); window.fbq.callMethod=(...a)=>window.metaCalls.push(a);` });
  });
  await page.route('**/api/analytics/config', route => route.fulfill({ json: {
    enabled:false, metaEnabled:true, metaCapiEnabled:false, metaEnvironment:'test', environment:'test',
    metaOrigin:new URL(baseURL).origin, pixelId:'1175821665180808', projectKey:null, host:null, recordingsEnabled:false,
  } }));
  await page.route('**/api/analytics/context', route => {
    const body = route.request().postDataJSON(); contexts.push(body);
    return route.fulfill({ json:{ saved:true, sessionId:'11111111-1111-4111-8111-111111111111' } });
  });
  await page.route('**/api/analytics/events', route => { reports.push(route.request().postDataJSON()); return route.fulfill({ status:202,json:{ accepted:true } }); });
  return { contexts,reports,scripts };
}
test('Meta-only opt-in, exact browser/server dedup, no Purchase, and revocation clear identifiers', async ({ page,baseURL }) => {
  const f = await setup(page,baseURL);
  await page.goto('/?product=character-1&utm_source=meta&fbclid=OpaqueClickIdentifier_123');
  await expect(page.getByRole('dialog',{ name:'Privacy preferences' })).not.toBeVisible();
  await page.getByRole('button',{ name:'Privacy preferences',exact:true }).click();
  await expect(page.getByRole('button',{ name:'Allow advertising',exact:true })).toBeVisible();
  expect(f.scripts).toHaveLength(0); expect(f.reports).toHaveLength(0);
  await page.getByRole('button',{ name:'Allow advertising',exact:true }).click();
  await expect.poll(() => f.reports.filter(r => r.event === '$pageview').length).toBe(1);
  await expect.poll(() => f.scripts.length).toBe(1);
  const calls = await page.evaluate(() => window.metaCalls);
  expect(calls).toContainEqual(['set','autoConfig',false,'1175821665180808']);
  const view = calls.find(c => c[0] === 'trackSingle' && c[1] === '1175821665180808' && c[2] === 'PageView');
  expect(view[4].eventID).toBe(f.reports.find(r => r.event === '$pageview').eventId);
  expect(f.contexts.some(c => c.advertisingConsent === true && c.analyticsConsent === false)).toBe(true);
  await page.evaluate(() => window.goodcompanyAnalytics.track('purchase',{ value:9999, currency:'usd' }));
  expect(f.reports.some(r => r.event === 'purchase')).toBe(false);
  await page.getByRole('button',{ name:'Privacy preferences',exact:true }).click();
  await page.getByRole('button',{ name:'Essential only',exact:true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('goodcompany-fbp:test:1175821665180808'))).toBe(null);
  await expect.poll(() => f.contexts.at(-1)?.advertisingConsent).toBe(false);
  expect((await page.context().cookies()).filter(c => ['_fbp','_fbc'].includes(c.name))).toHaveLength(0);
  expect((await page.evaluate(() => window.metaCalls)).at(-1)).toEqual(['consent','revoke']);
});
test('private SPA query suspends browser, preserves consent/source IDs, and blocks later events even back on public URL', async ({ page,baseURL }) => {
  const f = await setup(page,baseURL); await page.goto('/');
  await page.getByRole('button',{ name:'Privacy preferences',exact:true }).click();
  await page.getByRole('button',{ name:'Allow both',exact:true }).click();
  await expect.poll(() => f.reports.filter(r => r.event === '$pageview').length).toBe(1);
  await expect.poll(() => f.scripts.length).toBe(1);
  const before = f.reports.length;
  const contextsBefore = f.contexts.length;
  const fbp = await page.evaluate(() => localStorage.getItem('goodcompany-fbp:test:1175821665180808'));
  expect(fbp).toBeTruthy();
  await page.evaluate(async () => { history.pushState({},'', '/?order=private-fixture'); await window.goodcompanyAnalytics.track('product_viewed'); });
  expect(f.reports.length).toBe(before);
  expect(await page.evaluate(() => localStorage.getItem('goodcompany-fbp:test:1175821665180808'))).toBe(fbp);
  expect(f.contexts.length).toBe(contextsBefore);
  await page.evaluate(async () => { history.replaceState({},'', '/'); window.goodcompanyAnalytics.sensitive(); window.goodcompanyAnalytics.sensitive(); await window.goodcompanyAnalytics.track('product_viewed', { pet_name:'private' }); });
  expect(f.reports.length).toBe(before); expect(f.contexts.length).toBe(contextsBefore);
  expect((await page.evaluate(() => window.metaCalls)).at(-1)).toEqual(['consent','revoke']);
  await page.getByRole('button',{ name:'Privacy preferences',exact:true }).click();
  await page.getByRole('button',{ name:'Allow both',exact:true }).click();
  await page.evaluate(async () => { window.goodcompanyAnalytics.identify(); await window.goodcompanyAnalytics.track('product_viewed'); });
  expect(f.reports.length).toBe(before); expect(f.contexts.length).toBe(contextsBefore);
  expect((await page.evaluate(() => window.metaCalls)).at(-1)).toEqual(['consent','revoke']);
  await page.getByRole('button',{ name:'Privacy preferences',exact:true }).click();
  await page.getByRole('button',{ name:'Essential only',exact:true }).click();
  await expect.poll(() => f.contexts.at(-1)?.advertisingConsent).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem('goodcompany-fbp:test:1175821665180808'))).toBe(null);
  const after = f.contexts.length;
  await page.evaluate(() => window.goodcompanyAnalytics.identify());
  expect(f.contexts.length).toBe(after);
});
for (const withdraw of [false,true]) test(`pending public context followed by ${withdraw ? 'withdrawal' : 'private suspension'} cannot regrant browser SDK`, async ({ page,baseURL }) => {
  const f = await setup(page,baseURL); let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route('**/api/analytics/context', async route => {
    const body = route.request().postDataJSON(); f.contexts.push(body);
    if (body.advertisingConsent) await pending;
    return route.fulfill({ json:{ saved:true,sessionId:'11111111-1111-4111-8111-111111111111' } });
  });
  await page.goto('/');
  await page.getByRole('button',{ name:'Privacy preferences',exact:true }).click();
  await page.getByRole('button',{ name:'Allow advertising',exact:true }).click();
  await expect.poll(() => f.contexts.some(c => c.advertisingConsent)).toBe(true);
  const contextsBefore = f.contexts.length;
  await page.evaluate(() => window.goodcompanyAnalytics.sensitive());
  if (withdraw) {
    await page.getByRole('button',{ name:'Privacy preferences',exact:true }).click();
    await page.getByRole('button',{ name:'Essential only',exact:true }).click();
  }
  release();
  if (withdraw) await expect.poll(() => f.contexts.at(-1)?.advertisingConsent).toBe(false);
  await page.evaluate(async () => { window.goodcompanyAnalytics.identify(); await window.goodcompanyAnalytics.track('product_viewed'); });
  expect(f.scripts).toHaveLength(0); expect(f.reports).toHaveLength(0);
  if (!withdraw) { expect(f.contexts).toHaveLength(contextsBefore); expect(f.contexts.at(-1).advertisingConsent).toBe(true); }
});
for (const signal of ['dnt','gpc','internal','withdraw']) test(`actual ${signal} after private suspension clears trusted consent and identifiers`, async ({ page,baseURL }) => {
  const f = await setup(page,baseURL); await page.goto('/');
  await page.getByRole('button',{ name:'Privacy preferences',exact:true }).click();
  await page.getByRole('button',{ name:'Allow advertising',exact:true }).click();
  await expect.poll(() => f.reports.length).toBeGreaterThan(0);
  await page.evaluate(async signal => {
    window.goodcompanyAnalytics.sensitive();
    if (signal === 'dnt') Object.defineProperty(navigator,'doNotTrack',{ value:'1',configurable:true });
    if (signal === 'gpc') Object.defineProperty(navigator,'globalPrivacyControl',{ value:true,configurable:true });
    if (signal === 'internal') localStorage.setItem('goodcompany-internal-testing','true');
    if (signal === 'withdraw') { localStorage.setItem('goodcompany-consent-v1',JSON.stringify({ analytics:false,advertising:false })); window.dispatchEvent(new StorageEvent('storage')); }
    await window.goodcompanyAnalytics.track('product_viewed');
  }, signal);
  await expect.poll(() => f.contexts.at(-1)?.advertisingConsent).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem('goodcompany-fbp:test:1175821665180808'))).toBe(null);
});
test('private entry with saved consent does not overwrite established source or reuse another dataset IDs', async ({ page,baseURL }) => {
  const f = await setup(page,baseURL);
  await page.addInitScript(() => {
    localStorage.setItem('goodcompany-consent-v1',JSON.stringify({ analytics:false,advertising:true }));
    localStorage.setItem('goodcompany-fbp:production:3060207107674664','fb.1.1796515200000.production');
    localStorage.setItem('goodcompany-fbp','fb.1.1796515200000.legacy');
  });
  await page.goto('/?pet_name=private'); await expect(page.locator('#storefront-shell')).toHaveAttribute('data-ready','true');
  expect(f.contexts).toHaveLength(0); expect(f.scripts).toHaveLength(0);
  await page.goto('/');
  await expect.poll(() => f.contexts.some(c => c.advertisingConsent)).toBe(true);
  expect(f.contexts.find(c => c.advertisingConsent).fbp).not.toMatch(/production|legacy/);
});
for (const options of [{ dnt:true },{ gpc:true },{ internal:true }]) test(`no tracking despite opt-in with ${JSON.stringify(options)}`, async ({ page,baseURL }) => {
  const f = await setup(page,baseURL,options); await page.goto('/');
  // DNT/GPC/internal may suppress the prompt entirely; saved consent cannot override them.
  await page.evaluate(() => localStorage.setItem('goodcompany-consent-v1',JSON.stringify({ analytics:true,advertising:true })));
  await page.reload(); await expect(page.locator('#storefront-shell')).toHaveAttribute('data-ready','true');
  expect(f.scripts).toHaveLength(0); expect(f.reports).toHaveLength(0);
  expect(await page.evaluate(() => localStorage.getItem('goodcompany-fbp'))).toBe(null);
});
test('private initial query with saved consent never loads Pixel', async ({ page,baseURL }) => {
  const f = await setup(page,baseURL);
  await page.addInitScript(() => localStorage.setItem('goodcompany-consent-v1',JSON.stringify({ analytics:true,advertising:true })));
  await page.goto('/?product=character-1&pet_name=private');
  await expect(page.locator('#storefront-shell')).toHaveAttribute('data-ready','true');
  expect(f.scripts).toHaveLength(0); expect(f.reports).toHaveLength(0);
});