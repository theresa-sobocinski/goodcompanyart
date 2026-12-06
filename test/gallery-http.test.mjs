import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cookieToken } from '../gallery.mjs';

test('guest cookie parsing rejects malformed tokens', () => {
  assert.equal(cookieToken('gc_session=short'), null);
  assert.equal(cookieToken(`other=1; gc_session=${'a'.repeat(64)}`), 'a'.repeat(64));
});

test('HTTP API issues secure guest identifiers and denies cross-session photos and artwork', async () => {
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const foreignId = '22222222-2222-4222-8222-222222222222';
  const photoId = '33333333-3333-4333-8333-333333333333';
  const artId = '44444444-4444-4444-8444-444444444444';
  const token = 'a'.repeat(64);
  const sessions = [{ id: ownerId, token_hash: createHash('sha256').update(token).digest('hex'), cart: [], active_pet_id: null, expires_at: '2099-01-01T00:00:00Z' }];
  const tables = { guest_sessions: sessions, pets: [{ id: photoId, session_id: ownerId, name: 'Pet' }],
    pet_photos: [{ id: photoId, pet_id: photoId, session_id: ownerId, thumbnail_storage_path: `thumbnails/${ownerId}/photo.webp`, validation_status: 'valid' }],
    artworks: [{ id: artId, pet_id: photoId, pet_photo_id: photoId, session_id: ownerId, design_id: 'oil-0', preview_storage_path: `previews/${ownerId}/art.webp`, generation_status: 'ready' }], favorites: [] };
  const signedPaths = [];
  let queued = 0;
  const storage = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    response.setHeader('content-type', 'application/json');
    if (url.pathname.includes('/rpc/gallery_rate_limit')) return response.end('true');
    if (url.pathname.includes('/rpc/get_cart')) return response.end(JSON.stringify({ id: ownerId, revision: 0, currency: 'usd', items: [], notices: [], subtotalCents: 0, discountCents: 0, totalCents: 0 }));
    if (url.pathname.includes('/rpc/mutate_cart')) {
      response.statusCode = 400;
      return response.end(JSON.stringify({ message: 'artwork_not_found' }));
    }
    if (url.pathname.includes('/rpc/queue_artwork')) { queued += 1; return response.end('{}'); }
    if (url.pathname.includes('/storage/v1/object/sign/')) {
      signedPaths.push(url.pathname);
      return response.end(JSON.stringify({ signedURL: `/object/sign/${url.pathname.split('/sign/')[1]}?token=fixture` }));
    }
    const table = url.pathname.split('/').at(-1);
    if (request.method === 'POST' && table === 'guest_sessions') {
      let body = ''; for await (const chunk of request) body += chunk;
      const session = { ...JSON.parse(body), id: foreignId, cart: [], active_pet_id: null, expires_at: '2099-01-01T00:00:00Z' };
      sessions.push(session); return response.end(JSON.stringify(session));
    }
    const rows = (tables[table] || []).filter(row => [...url.searchParams].every(([key, value]) => !value.startsWith('eq.') || String(row[key]) === value.slice(3)));
    response.end(JSON.stringify(rows));
  });
  storage.listen(0, '127.0.0.1'); await once(storage, 'listening');
  const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.mjs'], { cwd: new URL('../', import.meta.url),
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', APP_URL: origin,
      SUPABASE_URL: `http://127.0.0.1:${storage.address().port}`, SUPABASE_SERVICE_ROLE_KEY: 'fixture-only',
      SESSION_HMAC_SECRET: 'test-fixture-only-not-a-real-secret-key-32', STRIPE_SECRET_KEY: '', OPENAI_API_KEY: '', GALLERY_WORKER_ENABLED: 'false' },
    stdio: ['ignore','pipe','pipe'] });
  try {
    await new Promise((resolve, reject) => {
      child.stdout.on('data', bytes => { if (String(bytes).includes('listening')) resolve(); });
      child.once('error', reject); child.once('exit', code => reject(new Error(`Server stopped: ${code}`)));
    });
    const owner = await fetch(`${origin}/api/gallery`, { headers: { cookie: `gc_session=${token}` } });
    assert.equal(owner.status, 200);
    const ownerGallery = await owner.json();
    assert.equal(ownerGallery.photos.length, 1);
    assert.equal(ownerGallery.artworks.length, 1);
    assert.equal(signedPaths.length, 2);
    const guest = await fetch(`${origin}/api/gallery`);
    assert.equal(guest.status, 200);
    const cookie = guest.headers.get('set-cookie');
    assert.match(cookie, /gc_session=[a-f0-9]{64}; HttpOnly; SameSite=Lax/);
    assert.equal((await guest.json()).photos.length, 0);
    const foreign = await fetch(`${origin}/api/gallery/generate`, { method: 'POST',
      headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify({ photoId, designId: 'oil-0' }) });
    assert.equal(foreign.status, 404);
    assert.equal(queued, 0);
    const stolenCart = await fetch(`${origin}/api/gallery/cart`, { method: 'PUT',
      headers: { cookie, origin, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'add', mutationId: photoId, revision: 0, item: { artworkId: artId, quantity: 1, size: '12 × 16', frame: 'oak' } }) });
    assert.equal(stolenCart.status, 404);
    const csrf = await fetch(`${origin}/api/gallery/generate`, { method: 'POST',
      headers: { cookie: `gc_session=${token}`, origin: 'https://another-store.test', 'content-type': 'application/json' }, body: '{}' });
    assert.equal(csrf.status, 403);
    assert.equal(signedPaths.length, 2);
  } finally {
    child.kill('SIGTERM'); await once(child, 'exit');
    await new Promise(resolve => storage.close(resolve));
  }
});