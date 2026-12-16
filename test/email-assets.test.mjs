import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHmac } from 'node:crypto';
import sharp from 'sharp';
import { emailThumbnailUrl, verifyEmailThumbnailToken, handleEmailAssets } from '../email-assets.mjs';
import { confirmationToken } from '../order-confirmation.mjs';

const env = { SESSION_HMAC_SECRET: 'fixture-only-email-assets-secret-at-least-32', APP_ORIGIN: 'https://example.test' };
const master = await sharp({ create: { width: 800, height: 1000, channels: 3, background: '#dd2233' } }).png().toBuffer();

function fixture() {
  const job = { id: randomUUID(), order_id: randomUUID(), created_at: new Date(Date.now() - 1000).toISOString() };
  const item = { artworkVersionId: randomUUID(), digitalAddon: true, digitalAddonPriceCents: 1500,
    petName: 'Private customer', previewStoragePath: 'must-not-use' };
  const rows = { customer_communication_jobs: job,
    communication_job_versions: { job_id: job.id, artwork_version_id: item.artworkVersionId },
    gallery_orders: { id: job.order_id, items: [item] }, payments: { order_id: job.order_id, status: 'paid' },
    artwork_version_availability: { artwork_version_id: item.artworkVersionId, available: true },
    artwork_versions: { id: item.artworkVersionId, preview_storage_path: 'private/customer/preview.webp', master_storage_path: 'private/customer/master.png' } };
  const queries = [], downloads = [];
  const f = { job, item, rows, queries, downloads, body: master };
  f.client = {
    from(table) {
      const filters = {};
      const chain = { select(fields) { queries.push({ table, fields, filters }); return chain; },
        eq(key, value) { filters[key] = value; return chain; },
        async maybeSingle() {
          if (f.failTable === table) return { error: new Error('private/customer/database-secret') };
          const row = rows[table];
          return { data: row && Object.entries(filters).every(([key, value]) => row[key] === value) ? row : null };
        } };
      return chain;
    },
    storage: { from(bucket) { assert.equal(bucket, 'artworks'); return { async download(storagePath) {
      downloads.push(storagePath);
      if (f.storageError) return { error: f.storageError };
      return { data: f.blob || new Blob([f.body]) };
    }, createSignedUrl() { assert.fail('Must not sign or redirect'); } }; } },
  };
  f.thumbnail = () => new URL(emailThumbnailUrl(job, item, env));
  f.digital = () => new URL(`/api/orders/${job.order_id}/digital/${item.artworkVersionId}`, env.APP_ORIGIN);
  f.token = () => confirmationToken(job.order_id, job.id, job.created_at, env);
  return f;
}
async function handle(f, url = f.thumbnail(), headers = {}, extra = {}) {
  const response = { writeHead(status, headers) { this.status = status; this.headers = headers; }, end(body) { this.body = body; } };
  const handled = await handleEmailAssets({ method: 'GET', headers, socket: { remoteAddress: 'fixture' } }, response, url,
    { client: f.client, env, ...extra });
  return { ...response, handled };
}
function privateResponse(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers['cache-control'], 'private, no-store');
  assert.equal(response.headers['referrer-policy'], 'no-referrer');
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers.location, undefined);
  if (status !== 200) assert.doesNotMatch(response.body, /private|customer|storage|secret/i);
}

test('stable capability, origin gates and strict scoped verification', () => {
  const f = fixture(), url = f.thumbnail();
  assert.equal(f.thumbnail().href, url.href);
  assert.doesNotMatch(url.href, /Private|customer|preview|storage|petName/);
  const expires = url.searchParams.get('expires'), token = url.searchParams.get('signature');
  assert.equal(Number(expires), Math.floor(Date.parse(f.job.created_at) / 1000) + 30 * 86400);
  const verify = (j, v, e, s, configuration = env, now = Date.now()) => verifyEmailThumbnailToken(j, v, e, s, configuration, now);
  assert.ok(verify(f.job.id, f.item.artworkVersionId, expires, token));
  for (const args of [[randomUUID(), f.item.artworkVersionId, expires, token], [f.job.id, randomUUID(), expires, token],
    [f.job.id, f.item.artworkVersionId, expires, token.slice(0, -1) + '!'],
    [f.job.id, f.item.artworkVersionId, Number(expires) + 1, token]]) assert.equal(verify(...args), false);
  assert.equal(verify(f.job.id, f.item.artworkVersionId, expires, token, env, Number(expires) * 1000), false);
  assert.equal(verify(f.job.id, f.item.artworkVersionId, expires, token, {}), false);
  for (const origin of ['http://example.test', 'https://user:pass@example.test', 'https://example.test/path',
    'https://example.test/?private=1', 'https://example.test/#private', 'ftp://example.test']) {
    assert.throws(() => emailThumbnailUrl(f.job, f.item, { ...env, APP_ORIGIN: origin }));
  }
  assert.throws(() => emailThumbnailUrl(f.job, f.item, { ...env, SESSION_HMAC_SECRET: 'short' }));
  assert.ok(emailThumbnailUrl(f.job, f.item, { ...env, APP_ORIGIN: '', APP_URL: 'https://fallback.test' }).startsWith('https://fallback.test/'));
  assert.ok(emailThumbnailUrl(f.job, f.item, { ...env, APP_ORIGIN: 'http://localhost:4242', COMMUNICATIONS_MODE: 'sandbox' }));
});

test('thumbnail returns raw bounded JPEG, inside original proportions without mats or path leaks', async () => {
  const f = fixture();
  const response = await handle(f);
  privateResponse(response, 200);
  assert.ok(Buffer.isBuffer(response.body));
  assert.equal(response.headers['content-type'], 'image/jpeg');
  assert.ok(response.body.length <= 300 * 1024);
  const metadata = await sharp(response.body).metadata();
  assert.equal(metadata.width, 320);
  assert.equal(metadata.height, 400);
  const { data } = await sharp(response.body).raw().toBuffer({ resolveWithObject: true });
  assert.ok(data[0] > 200 && data[1] < 50, 'original colored corner, no white mat');
  assert.deepEqual(f.downloads, ['private/customer/preview.webp']);
  assert.doesNotMatch(JSON.stringify(response.headers), /private\/|customer|storage/);
  assert.equal(f.queries[0].fields, 'id,order_id,sandbox_order_id,created_at');
  assert.deepEqual(f.queries.find(q => q.table === 'communication_job_versions').filters,
    { job_id: f.job.id, artwork_version_id: f.item.artworkVersionId });
});

test('thumbnail denies forged, expired, cross-version, wrong expiry and missing associations before downloading', async () => {
  for (const mutate of [
    (f, u) => u.searchParams.set('signature', 'x'.repeat(43)),
    (f, u) => u.searchParams.set('expires', '1'),
    (f, u) => { u.pathname = u.pathname.replace(f.item.artworkVersionId, randomUUID()); },
    (f, u) => u.searchParams.append('expires', u.searchParams.get('expires')),
    (f, u) => u.searchParams.set('customer', 'private'),
    f => { delete f.rows.communication_job_versions; },
    f => { f.rows.gallery_orders.items = [{ artworkVersionId: randomUUID() }]; },
    f => { f.rows.artwork_version_availability.available = false; },
    (f, u) => {
      const expires = String(Number(u.searchParams.get('expires')) + 1);
      u.searchParams.set('expires', expires);
      u.searchParams.set('signature', createHmac('sha256', env.SESSION_HMAC_SECRET)
        .update(`goodcompany:email-thumbnail:${f.job.id}:${f.item.artworkVersionId}:${expires}`).digest('base64url'));
    },
  ]) {
    const f = fixture(), url = f.thumbnail(); mutate(f, url);
    privateResponse(await handle(f, url), 404);
    assert.equal(f.downloads.length, 0);
  }
});

test('paid purchased digital master is preserved byte-for-byte with safe metadata-based attachment', async () => {
  for (const [format, mime, extension] of [['png', 'image/png', 'png'], ['jpeg', 'image/jpeg', 'jpg'], ['webp', 'image/webp', 'webp']]) {
    const f = fixture(); f.body = await sharp(master).toFormat(format).toBuffer();
    const response = await handle(f, f.digital(), { 'x-order-confirmation-token': f.token() });
    privateResponse(response, 200);
    assert.deepEqual(response.body, f.body);
    assert.equal(response.headers['content-type'], mime);
    assert.equal(response.headers['content-disposition'], `attachment; filename="goodcompany-artwork.${extension}"`);
    assert.deepEqual(f.downloads, ['private/customer/master.png']);
  }
});

test('digital requires scoped header credential, paid addon and available purchased version', async () => {
  for (const mutate of [
    (f, u, h) => { delete h['x-order-confirmation-token']; u.searchParams.set('token', f.token()); },
    (f, u, h) => { h['x-order-confirmation-token'] = 'forged'; },
    (f, u, h) => { h['x-order-confirmation-token'] = confirmationToken(randomUUID(), f.job.id, f.job.created_at, env); },
    (f, u, h) => { h['x-order-confirmation-token'] = confirmationToken(f.job.order_id, randomUUID(), f.job.created_at, env); },
    (f, u, h) => { h['x-order-confirmation-token'] = confirmationToken(f.job.order_id, f.job.id, new Date(Date.now() - 31 * 86400_000).toISOString(), env); },
    (f, u) => { u.pathname = u.pathname.replace(f.item.artworkVersionId, randomUUID()); },
    f => { f.item.digitalAddon = false; },
    f => { f.item.digitalAddonPriceCents = 0; },
    f => { f.item.digitalAddonPriceCents = '1500'; },
    f => { f.item.digitalAddonPriceCents = null; },
    f => { f.rows.artwork_version_availability.available = false; },
    f => { delete f.rows.artwork_version_availability; },
    f => { f.job.order_id = randomUUID(); },
  ]) {
    const f = fixture(), url = f.digital(), headers = { 'x-order-confirmation-token': f.token() };
    mutate(f, url, headers);
    privateResponse(await handle(f, url, headers), 404);
    assert.equal(f.downloads.length, 0);
  }
  for (const status of ['refunded', 'partially_refunded', 'disputed', 'pending', 'failed']) {
    for (const digital of [false, true]) {
      const f = fixture(); f.rows.payments.status = status;
      privateResponse(await handle(f, digital ? f.digital() : f.thumbnail(), digital ? { 'x-order-confirmation-token': f.token() } : {}), 404);
      assert.equal(f.downloads.length, 0);
    }
  }
});

test('generic failures, bounded storage and unsupported formats, optional rate limiting and route handling', async () => {
  const f = fixture();
  let calls = 0;
  privateResponse(await handle(f, f.thumbnail(), {}, { rateLimit: async () => { calls++; return false; } }), 503);
  assert.equal(calls, 1); assert.equal(f.downloads.length, 0);
  f.failTable = 'payments'; privateResponse(await handle(f), 503); delete f.failTable;
  privateResponse(await handle(f, f.thumbnail(), {}, { client: null }), 503);
  f.storageError = { statusCode: 404, message: 'private/customer/path' }; privateResponse(await handle(f), 404);
  f.storageError = { statusCode: 500, message: 'private/customer/path' }; privateResponse(await handle(f), 503);
  delete f.storageError;
  f.blob = { size: 50 * 1024 * 1024 + 1, arrayBuffer() { assert.fail('Oversized object must not be allocated'); } };
  privateResponse(await handle(f, f.digital(), { 'x-order-confirmation-token': f.token() }), 404);
  delete f.blob;
  f.body = await sharp(master).tiff().toBuffer();
  privateResponse(await handle(f, f.digital(), { 'x-order-confirmation-token': f.token() }), 404);
  f.body = Buffer.from('private/customer/invalid-image'); privateResponse(await handle(f), 503);
  assert.equal((await handle(f, new URL('/unrelated', env.APP_ORIGIN))).handled, false);
  privateResponse(await handle(f, new URL('/api/email-artwork/not-a-uuid/not-a-uuid', env.APP_ORIGIN)), 404);
});

test('repeat downloads recover from transient storage failure without a new payment or credential', async () => {
  const f = fixture(), url = f.digital(), headers = { 'x-order-confirmation-token': f.token() };
  f.storageError = { statusCode: 503, message: 'private storage failure' };
  privateResponse(await handle(f, url, headers), 503);
  delete f.storageError;
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await handle(f, url, headers);
    privateResponse(response, 200);
    assert.deepEqual(response.body, master);
    const metadata = await sharp(response.body).metadata();
    assert.equal(metadata.width, 800);
    assert.equal(metadata.height, 1000);
  }
  f.rows.payments.status = 'refunded';
  const before = f.downloads.length;
  privateResponse(await handle(f, url, headers), 404);
  assert.equal(f.downloads.length, before, 'repeat requests recheck entitlement');
});

test('collection delivers each purchased immutable version independently of other missing files', async () => {
  const f = fixture(), headers = { 'x-order-confirmation-token': f.token() };
  const first = { ...f.item };
  const second = { ...f.item, artworkVersionId: randomUUID(), petName: 'Second pet' };
  const physical = { ...f.item, artworkVersionId: randomUUID(), digitalAddon: false };
  f.rows.gallery_orders.items = [first, second, physical];
  privateResponse(await handle(f, f.digital(), headers), 200);
  f.item.artworkVersionId = second.artworkVersionId;
  f.rows.artwork_versions.id = second.artworkVersionId;
  f.rows.artwork_versions.master_storage_path = 'private/second-pet/master.png';
  f.rows.artwork_version_availability.artwork_version_id = second.artworkVersionId;
  privateResponse(await handle(f, f.digital(), headers), 200);
  assert.deepEqual(f.downloads, ['private/customer/master.png', 'private/second-pet/master.png']);
  f.rows.artwork_version_availability.available = false;
  privateResponse(await handle(f, f.digital(), headers), 404);
  f.item.artworkVersionId = physical.artworkVersionId;
  privateResponse(await handle(f, f.digital(), headers), 404);
  assert.equal(f.downloads.length, 2);
});

test('digital master cannot alias a purchased preview or thumbnail', async () => {
  for (const field of ['preview_storage_path', 'thumbnail_storage_path']) {
    const f = fixture();
    f.rows.artwork_versions[field] = f.rows.artwork_versions.master_storage_path;
    privateResponse(await handle(f, f.digital(), { 'x-order-confirmation-token': f.token() }), 404);
    assert.equal(f.downloads.length, 0);
  }
});