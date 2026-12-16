// Read-only synthetic storefront audit. No gallery/customer/provider requests.
// Usage: node scripts/audit-performance.mjs [base URL] [repeats, 1–10]
import { chromium } from '@playwright/test';
import { gzipSync, brotliCompressSync } from 'node:zlib';

const base = new URL(process.argv[2] || 'http://127.0.0.1:4492');
if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) throw new Error('Invalid base URL');
const repeats = Number(process.argv[3] || 3);
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 10) throw new Error('Invalid repeats');
const summary = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? { samples: sorted.length, min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1) } : null;
};
console.log(JSON.stringify({ type: 'method', base: base.origin, repeats, date: new Date().toISOString(),
  gallery: 'stubbed empty successful gallery/cart; no session creation; NOT full gallery latency', analytics: 'disabled locally in browser',
  mobile: '390x844, DPR 2, CPU slowdown 4, 1.6Mbps down/750Kbps up, 150ms added latency', cache: 'fresh context, browser cache disabled' }));
for (const path of ['/', '/?product=oil-0', '/api/health', '/storefront.js', '/gallery-client.js', '/lucide.js', '/stripe-client.js', '/product-catalog.js', '/gallery.css']) {
  const samples = [];
  let metadata;
  for (let i = 0; i < repeats; i++) {
    const start = performance.now();
    const r = await fetch(new URL(path, base), { signal: AbortSignal.timeout(30000) });
    const headersMs = performance.now() - start;
    const body = Buffer.from(await r.arrayBuffer());
    samples.push({ headersMs, totalMs: performance.now() - start });
    metadata = { status: r.status, bytes: body.length, gzipBytes: gzipSync(body).length, brotliBytes: brotliCompressSync(body).length,
      cacheControl: r.headers.get('cache-control'), vercelCache: r.headers.get('x-vercel-cache'), contentEncoding: r.headers.get('content-encoding') };
  }
  console.log(JSON.stringify({ type: 'http', path, ...metadata, headersMs: summary(samples.map(x => x.headersMs)), totalMs: summary(samples.map(x => x.totalMs)) }));
}
const browser = await chromium.launch();
try {
  for (const mobile of [false, true]) for (const path of ['/', '/?product=oil-0']) {
    const samples = [];
    for (let i = 0; i < repeats; i++) {
      const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile });
      await context.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== base.origin && ['http:', 'https:'].includes(url.protocol)) return route.abort();
        if (url.pathname === '/api/analytics/config') return route.fulfill({ json: { enabled: false, metaEnabled: false, metaCapiEnabled: false } });
        if (url.pathname === '/api/gallery' || url.pathname === '/api/gallery/cart') {
          const cart = { id: 'audit-cart', revision: 0, currency: 'usd', items: [], notices: [], subtotalCents: 0, discountCents: 0, totalCents: 0 };
          return route.fulfill({ json: url.pathname.endsWith('/cart') ? cart : { templates: [], pets: [], photos: [], artworks: [], activePetId: null, persistentCart: cart,
            personalization: { initialPreviews: 1, additionalPreviews: 6, regenerations: 2, maxPhotoBytes: 20971520, directUploads: true } } });
        }
        if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 503, json: { error: 'Read-only performance audit: endpoint disabled.' } });
        if (request.method() !== 'GET') return route.abort();
        return route.continue();
      });
      await context.addInitScript(() => {
        globalThis.audit = { lcp: null, cls: 0, longTasks: [], shellMs: null };
        new PerformanceObserver(list => { for (const e of list.getEntries()) globalThis.audit.lcp = { ms: e.startTime, tag: e.element?.tagName, image: e.url ? new URL(e.url, location.href).pathname : null }; }).observe({ type: 'largest-contentful-paint', buffered: true });
        new PerformanceObserver(list => { for (const e of list.getEntries()) if (!e.hadRecentInput) globalThis.audit.cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
        new PerformanceObserver(list => { for (const e of list.getEntries()) globalThis.audit.longTasks.push(e.duration); }).observe({ type: 'longtask', buffered: true });
        new MutationObserver(() => { if (globalThis.audit.shellMs == null && document.querySelector('#storefront-shell[data-ready="true"]')) globalThis.audit.shellMs = performance.now(); }).observe(document, { subtree: true, attributes: true, childList: true });
      });
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
      if (mobile) {
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1600000 / 8, uploadThroughput: 750000 / 8 });
      }
      await page.goto(new URL(path, base).href, { waitUntil: 'load', timeout: 90000 });
      await page.waitForSelector('#storefront-shell[data-ready="true"]', { timeout: 90000 });
      if (path.includes('product=')) await page.waitForSelector('.gc-product-gallery', { timeout: 10000 });
      await page.waitForFunction(() => [...document.images].filter(image => {
        const r = image.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0;
      }).every(image => image.complete), undefined, { timeout: 90000 });
      await page.waitForLoadState('networkidle', { timeout: 90000 });
      const result = await page.evaluate(() => {
        const navigation = performance.getEntriesByType('navigation')[0];
        const resources = performance.getEntriesByType('resource');
        return { ...globalThis.audit, ttfbMs: navigation.responseStart, domContentLoadedMs: navigation.domContentLoadedEventEnd, loadMs: navigation.loadEventEnd,
          fcpMs: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null,
          tbtMs: globalThis.audit.longTasks.reduce((n, ms) => n + Math.max(0, ms - 50), 0),
          resourceCount: resources.length, encodedResourceBytes: resources.reduce((n, r) => n + r.encodedBodySize, 0),
          jsEncodedBytes: resources.filter(r => /\.js$/.test(new URL(r.name).pathname)).reduce((n, r) => n + r.encodedBodySize, 0),
          largestResources: resources.filter(r => r.encodedBodySize).sort((a, b) => b.encodedBodySize - a.encodedBodySize).slice(0, 6).map(r => ({ path: new URL(r.name).pathname, bytes: r.encodedBodySize })),
          visibleImages: [...document.images].filter(image => { const r = image.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0; }).map(image => ({ src: image.currentSrc.startsWith('data:') ? 'data-uri' : new URL(image.currentSrc, location.href).pathname, naturalWidth: image.naturalWidth, renderedWidth: Math.round(image.getBoundingClientRect().width), loading: image.loading, srcset: Boolean(image.srcset), sizes: image.sizes })) };
      });
      samples.push(result);
      console.log(JSON.stringify({ type: 'browser-sample', path, mobile, run: i + 1, ...result }));
      await context.close();
    }
    console.log(JSON.stringify({ type: 'browser-summary', path, mobile, metrics: Object.fromEntries(['ttfbMs', 'fcpMs', 'shellMs', 'tbtMs', 'cls', 'jsEncodedBytes', 'encodedResourceBytes'].map(key => [key, summary(samples.map(s => s[key]))])), lcpMs: summary(samples.map(s => s.lcp?.ms)) }));
  }
} finally { await browser.close(); }