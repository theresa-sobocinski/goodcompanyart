import test from 'node:test';
import assert from 'node:assert/strict';
import { deploymentIndexable, indexingHeaders, privateSearchParams, robotsText, sitemapEntries, sitemapText,
  SITE_URL, SITE_TITLE, legacySeoHead, organizationData, jsonLd, publicFallback } from '../seo.mjs';

const production = { VERCEL_ENV: 'production', APP_ENV: 'development' };
test('indexing follows deployment scope and fails closed for previews and local environments', () => {
  for (const env of [{}, { APP_ENV: 'test' }, { APP_ENV: 'development' }, { VERCEL_ENV: 'preview', APP_ENV: 'production' },
    { VERCEL_ENV: 'development', APP_ENV: 'production' }, { ...production, PRELAUNCH_MODE: 'true' },
    { ...production, SEO_INDEXING_ENABLED: 'false' }]) assert.equal(deploymentIndexable(env), false);
  assert.equal(deploymentIndexable(production), true);
  assert.equal(deploymentIndexable({ APP_ENV: 'production' }), true);
});
test('only public canonical-host homepage and marketing aliases are indexable', () => {
  for (const base of [SITE_URL, 'https://www.thecompanionpiece.com']) {
    for (const suffix of ['/', '/?utm_source=google&gclid=public']) assert.deepEqual(indexingHeaders(new URL(base + suffix), production), {});
  }
  for (const base of ['http://127.0.0.1:4243', 'https://preview.vercel.app', 'https://old-store.example']) {
    assert.match(indexingHeaders(new URL(base), production)['x-robots-tag'], /noindex/);
  }
});
test('private routes and all non-marketing query keys receive noindex and private no-store', () => {
  for (const suffix of ['/api/gallery', '/api/gallery/photos', '/api/checkout-session', '/api/orders/fixture', '/api/email-artwork/fixture',
    '/api/newsletter/unsubscribe', '/admin', '/admin/orders', '/account', '/checkout', '/preview', '/uploads', '/orders/fixture', '/index.html',
    '/unknown', '/?order=fixture', '/?session_id=cs_test_fixture', '/?confirmation=fixture', '/?token=fixture', '/?photo=fixture',
    '/?product=oil-0', '/?collection=Oil', '/?utm_source=google&order=fixture', '/?Order=fixture', '/?unknown=fixture']) {
    const headers = indexingHeaders(new URL(SITE_URL + suffix), production);
    assert.match(headers['x-robots-tag'], /noindex/);
    assert.match(headers['x-robots-tag'], /noimageindex/);
    assert.equal(headers['cache-control'], 'private, no-store');
  }
  assert.equal(privateSearchParams(new URLSearchParams('order=&order=fixture')), true);
});
test('preview discovery files never advertise URLs; production sitemap lists only canonical public content', () => {
  assert.equal(robotsText({}), 'User-agent: *\nDisallow: /\n');
  assert.deepEqual(sitemapEntries({}), []);
  assert.doesNotMatch(sitemapText({}), /<loc>/);
  assert.match(robotsText(production), /Disallow: \/api\//);
  assert.match(robotsText(production), /Sitemap: https:\/\/thecompanionpiece\.com\/sitemap\.xml/);
  assert.deepEqual(sitemapEntries(production), [{ url: `${SITE_URL}/` }]);
  assert.match(sitemapText(production), /<loc>https:\/\/thecompanionpiece\.com\/<\/loc>/);
  assert.doesNotMatch(sitemapText(production), /order|checkout|preview|photo|<loc>[^<]*\?/);
});
test('organization markup and share metadata contain only public data and safely serialize', () => {
  assert.equal(organizationData['@type'], 'Organization');
  assert.equal(organizationData.url, `${SITE_URL}/`);
  assert.doesNotMatch(JSON.stringify(organizationData), /Product|Offer|aggregateRating|storage\/v1|token/);
  assert.equal(JSON.parse(jsonLd({ name: '</script><img src=x>' })).name, '</script><img src=x>');
  assert.doesNotMatch(jsonLd({ name: '</script>' }), /</);
  assert.match(legacySeoHead(production), /rel="canonical"/);
  assert.ok(legacySeoHead(production).includes(SITE_TITLE));
  assert.match(legacySeoHead(production), /og:image/);
  assert.match(legacySeoHead({}), /noindex/);
  assert.match(publicFallback, /<h1>/);
  assert.match(publicFallback, /Enable JavaScript/);
});