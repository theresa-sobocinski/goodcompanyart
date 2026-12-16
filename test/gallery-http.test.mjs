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
    artworks: [{ id: artId, pet_id: photoId, pet_photo_id: photoId, session_id: ownerId, design_id: 'character-1', prompt_version: 'character-boop-v1', preview_storage_path: `previews/${ownerId}/art.webp`, generation_status: 'ready',
      generation_parameters: { base_prompt: 'SECRET PROMPT' }, provider_request_id: 'private-provider-id', master_storage_path: 'private/master.png' }], favorites: [],
    personalization_settings: [{ singleton: true, initial_previews: 3, additional_previews: 6, regenerations: 2,
      initial_design_ids: ['oil-0','character-0','sketchbook-0'] }],
    artwork_templates: ['oil-0','character-0','sketchbook-0','oil-1'].map(design_id => ({
      design_id, style_id: design_id.split('-')[0], active: true, approved_at: '2026-01-01T00:00:00Z',
      sample_path: null, featured: design_id.endsWith('-0') })),
    designs: [], art_styles: [], themes: [], design_themes: [] };
  const signedPaths = [];
  let queued = 0;
  const queuedRequests = [];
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
    if (url.pathname.includes('/rpc/queue_personalized_artwork')) {
      let body = ''; for await (const chunk of request) body += chunk;
      const input = JSON.parse(body); queuedRequests.push(input); queued++;
      return response.end(JSON.stringify({ id: artId, design_id: input.design, generation_status: 'queued',
        generation_parameters: { base_prompt: 'SECRET PROMPT', reference_paths: ['private/reference.png'] },
        master_storage_path: 'private/master.png', provider_request_id: 'private-provider-id' }));
    }
    if (url.pathname.includes('/storage/v1/object/sign/')) {
      signedPaths.push(url.pathname);
      return response.end(JSON.stringify({ signedURL: `/object/sign/${url.pathname.split('/sign/')[1]}?token=fixture` }));
    }
    const table = url.pathname.split('/').at(-1);
    if (table === 'personalization_settings') return response.end(JSON.stringify(tables.personalization_settings[0]));
    if (request.method === 'POST' && table === 'guest_sessions') {
      let body = ''; for await (const chunk of request) body += chunk;
      const session = { ...JSON.parse(body), id: foreignId, cart: [], active_pet_id: null, expires_at: '2099-01-01T00:00:00Z' };
      sessions.push(session); return response.end(JSON.stringify(session));
    }
    const rows = (tables[table] || []).filter(row => [...url.searchParams].every(([key, value]) => !value.startsWith('eq.') || String(row[key]) === value.slice(3)));
    const columns = url.searchParams.get('select');
    const projected = columns && columns !== '*' ? rows.map(row => Object.fromEntries(columns.split(',').filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]))) : rows;
    response.end(JSON.stringify(projected));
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
    assert.equal(ownerGallery.artworks[0].design_id, 'character-1');
    assert.equal(ownerGallery.artworks[0].prompt_version, 'character-boop-v1');
    assert.ok(ownerGallery.artworks[0].previewUrl);
    assert.doesNotMatch(JSON.stringify(ownerGallery), /SECRET|private-provider|generation_parameters|master_storage_path/);
    assert.equal(ownerGallery.personalization.generationReady, false);
    assert.equal(signedPaths.length, 2);
    const malformedPhoto = await fetch(`${origin}/api/gallery/photos`, { method: 'POST',
      headers: { cookie: `gc_session=${token}`, origin, 'content-type': 'application/octet-stream' },
      body: Buffer.from('not an image') });
    // Storage no longer requires AI; byte validation still rejects invalid images.
    assert.equal(malformedPhoto.status, 415);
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
    const initial = await fetch(`${origin}/api/gallery/generate`, { method: 'POST',
      headers: { cookie: `gc_session=${token}`, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ photoId, initial: true, designId: 'oil-1' }) });
    assert.equal(initial.status, 202);
    const initialResult = await initial.json();
    assert.deepEqual(initialResult.artworks.map(item => item.design_id), ['oil-1','character-0','sketchbook-0']);
    assert.doesNotMatch(JSON.stringify(initialResult), /SECRET|private|generation_parameters|master_storage_path/);
    assert.equal(queued, 3);
    assert.ok(queuedRequests.every(input => input.owner_id === ownerId && input.photo_uuid === photoId && !input.regenerate));
    const onDemand = await fetch(`${origin}/api/gallery/generate`, { method: 'POST',
      headers: { cookie: `gc_session=${token}`, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ photoId, designId: 'oil-0' }) });
    assert.equal(onDemand.status, 202);
    assert.equal(queued, 4);
    const invalid = await fetch(`${origin}/api/gallery/generate`, { method: 'POST',
      headers: { cookie: `gc_session=${token}`, origin, 'content-type': 'application/json' }, body: 'null' });
    assert.equal(invalid.status, 400);
    assert.equal(queued, 4);
  } finally {
    child.kill('SIGTERM'); await once(child, 'exit');
    await new Promise(resolve => storage.close(resolve));
  }
});