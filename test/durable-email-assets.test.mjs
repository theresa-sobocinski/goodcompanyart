import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { emailDigitalDownloadUrl, handleEmailAssets } from '../email-assets.mjs';
import { confirmationToken } from '../order-confirmation.mjs';

const env = { APP_ORIGIN: 'https://example.test', SESSION_HMAC_SECRET: 'fixture-only-secret-of-at-least-32-characters' };
test('digital links use order-page fragment credential and explicit reserved version selector', () => {
  const version = randomUUID(), j = { id: randomUUID(), order_id: randomUUID(), created_at: new Date().toISOString(),
    template_version: 4, email_data: { readyDigitalVersionIds: [version] } };
  const link = new URL(emailDigitalDownloadUrl(j, { artworkVersionId: version }, env));
  assert.equal(link.searchParams.get('order'), j.order_id);
  assert.deepEqual([...link.searchParams.keys()], ['order'], 'only opaque order identity, never credential in query');
  const fragment = new URLSearchParams(link.hash.slice(1));
  assert.equal(fragment.get('digitalVersion'), version);
  assert.equal(fragment.get('confirmation'), confirmationToken(j.order_id, j.id, j.created_at, env));
  assert.throws(() => emailDigitalDownloadUrl(j, { artworkVersionId: randomUUID() }, env), /assets_identity_invalid/);
});
test('v4 digital serves highres immutable version master unchanged as Companion Piece, never print original', async () => {
  const version = randomUUID(), j = { id: randomUUID(), order_id: randomUUID(), created_at: new Date().toISOString(), template_version: 4 };
  const bytes = await sharp({ create: { width: 1600, height: 2000, channels: 3, background: '#aabbcc' } }).png().toBuffer();
  const rows = { customer_communication_jobs: j, gallery_orders: { id: j.order_id, items: [{ artworkVersionId: version, digitalAddon: true, digitalAddonPriceCents: 1500 }] },
    payments: { status: 'paid' }, artwork_version_availability: { available: true },
    artwork_versions: { master_storage_path: 'private/immutable/master.png' } };
  const downloads = [], tables = [];
  const client = { from(table) {
    tables.push(table); assert.notEqual(table, 'print_render_artifacts');
    const chain = { select() { return chain; }, eq() { return chain; }, async maybeSingle() { return { data: rows[table] }; } };
    return chain;
  }, storage: { from(bucket) { assert.equal(bucket, 'artworks'); return { async download(path) {
    downloads.push(path); return { data: new Blob([bytes]) };
  } }; } } };
  const response = { writeHead(status, headers) { this.status = status; this.headers = headers; }, end(body) { this.body = body; } };
  await handleEmailAssets({ method: 'GET', headers: { 'x-order-confirmation-token': confirmationToken(j.order_id, j.id, j.created_at, env) } },
    response, new URL(`/api/orders/${j.order_id}/digital/${version}`, env.APP_ORIGIN), { client, env });
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-disposition'], 'attachment; filename="Companion Piece.png"');
  assert.deepEqual(response.body, bytes);
  assert.deepEqual(downloads, ['private/immutable/master.png']);
  assert.ok(tables.includes('artwork_versions'));
});