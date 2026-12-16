import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { beginDirectUpload, finishDirectUpload, cleanupDirectUploads } from '../direct-photo-upload.mjs';

const session = { id: '11111111-1111-4111-8111-111111111111' };
const stranger = { id: '22222222-2222-4222-8222-222222222222' };
const uploadId = '33333333-3333-4333-8333-333333333333';
const photoId = '44444444-4444-4444-8444-444444444444';
const checked = result => {
  if (result.error) throw new Error(result.error.message);
  return result.data;
};
const options = { maxBytes: 20 * 1024 * 1024, checked, providerReady: () => true };
const input = { size: 3, mimeType: 'image/jpeg', petName: ' Miso ' };

function fixture() {
  const calls = [];
  const state = {
    receipt: { id: uploadId, session_id: session.id, path: `quarantine/${session.id}/${uploadId}/source`,
      status: 'pending', declared_size: 3, mime_type: 'image/jpeg', pet_name: 'Miso',
      lease_until: null, expires_at: new Date(Date.now() + 3600000).toISOString() },
    photo: { id: photoId, session_id: session.id, pet_id: 'pet-id', validation_status: 'queued' },
    blob: new Blob([Buffer.from('pet')]), cleanupRows: null,
  };
  const storage = {
    async createSignedUploadUrl(path, config) {
      calls.push(['sign', path, config]);
      return { data: { path, token: 'private-token', signedUrl: 'https://storage.invalid/private-token' } };
    },
    async download(path) { calls.push(['download', path]); return state.downloadError ? { error: { message: 'download failed' } } : { data: state.blob }; },
    async remove(paths) { calls.push(['remove', paths]); return state.removeError ? { error: { message: 'remove failed' } } : { data: paths }; },
  };
  const db = {
    storage: { from(bucket) { assert.equal(bucket, 'pet-photos'); return storage; } },
    rpc(name, args) {
      calls.push(['rpc', name, args]);
      if (name === 'recover_expired_photo_uploads') {
        if (state.recoveryError) return { error: { message: 'recovery failed' } };
        const row = state.receipt, now = new Date().toISOString();
        if (row.status === 'processing' && row.expires_at < now && row.lease_until && row.lease_until < now) {
          row.status = 'failed'; row.lease_until = null;
          return { data: 1 };
        }
        return { data: 0 };
      }
      assert.equal(name, 'claim_photo_upload');
      return { async single() {
        if (state.claimError) return { error: { message: state.claimError } };
        const row = state.receipt;
        if (args.owner_id !== row.session_id || args.upload_uuid !== row.id) return { error: { message: 'upload_unavailable' } };
        if (row.status === 'failed') return { error: { message: 'upload_failed' } };
        if (row.status === 'processing') return { error: { message: 'upload_processing' } };
        if (row.status === 'pending') {
          row.status = 'processing'; row.lease_until = new Date(Date.now() + 1200000).toISOString();
        }
        return { data: { ...row } };
      } };
    },
    from(table) {
      const filters = []; let action = 'select'; let values; let single = false; let bound;
      const query = {
        select() { return query; },
        insert(row) { action = 'insert'; values = row; return query; },
        update(row) { action = 'update'; values = row; return query; },
        delete() { action = 'delete'; return query; },
        eq(field, value) { filters.push([field, value]); return query; },
        in(field, value) { filters.push([field, value, 'in']); return query; },
        lt(field, value) { filters.push([field, value, 'lt']); return query; },
        order(field) { calls.push(['order', field]); return query; },
        limit(value) { bound = value; calls.push(['limit', value]); return query; },
        maybeSingle() { single = true; return query; },
        then(resolve, reject) {
          return Promise.resolve().then(() => {
            calls.push([table, action, values, filters]);
            if (action === 'insert') {
              if (state.insertError) return { error: { message: 'insert failed' } };
              state.receipt = { ...values, lease_until: null }; return { data: null };
            }
            const matches = row => row && filters.every(([key, value, op]) => op === 'in' ? value.includes(row[key]) : op === 'lt' ? row[key] < value : row[key] === value);
            if (table === 'pet_photos') return { data: matches(state.photo) ? state.photo : null };
            if (action === 'update') {
              if (state.updateError) return { error: { message: 'update failed' } };
              if (!matches(state.receipt)) return { data: single ? null : [] };
              Object.assign(state.receipt, values); return { data: single ? { id: state.receipt.id } : null };
            }
            if (action === 'delete') return { data: matches(state.receipt) ? [{ id: state.receipt.id }] : [] };
            return { data: (state.cleanupRows ?? [state.receipt]).filter(matches).slice(0, bound) };
          }).then(resolve, reject);
        },
      };
      return query;
    },
  };
  const uploadPhoto = async (...args) => {
    calls.push(['uploadPhoto', ...args]);
    if (state.superseded) state.receipt.lease_until = new Date(Date.now() + 2400000).toISOString();
    if (state.contentError) throw state.contentError;
    return state.photo;
  };
  return { db, state, calls, finish: (who = session, id = uploadId) => finishDirectUpload(db, who, id, { ...options, uploadPhoto }) };
}

test('begin creates a private exact-path, non-upsert capability and durable receipt without secrets', async () => {
  const { db, state, calls } = fixture();
  const result = await beginDirectUpload(db, session, input, options);
  assert.deepEqual(Object.keys(result).sort(), ['maxBytes', 'path', 'token', 'uploadId', 'uploadUrl']);
  assert.match(result.uploadId, /^[\da-f-]{36}$/);
  assert.equal(result.path, `quarantine/${session.id}/${result.uploadId}/source`);
  assert.equal(result.token, 'private-token'); assert.equal(result.maxBytes, options.maxBytes);
  assert.deepEqual(calls[0], ['sign', result.path, { upsert: false }]);
  assert.equal(state.receipt.pet_name, 'Miso'); assert.equal(state.receipt.declared_size, 3);
  assert.equal(state.receipt.status, 'pending');
  assert.ok(new Date(state.receipt.expires_at).getTime() > Date.now() + 7200000);
  assert.ok(!JSON.stringify(state.receipt).includes('private-token'));
  assert.ok(!calls.some(call => call[0] === 'analytics_events'));
});

test('begin rejects invalid sizes, MIME and sessions before signing', async () => {
  for (const size of [0, -1, 1.1, '3', NaN, Infinity, options.maxBytes + 1]) {
    const { db, calls } = fixture();
    await assert.rejects(beginDirectUpload(db, session, { ...input, size }, options), error => error.statusCode === 413);
    assert.equal(calls.length, 0);
  }
  for (const mimeType of ['', 'image/svg+xml', 'text/plain', 'image/gif']) {
    const { db, calls } = fixture();
    await assert.rejects(beginDirectUpload(db, session, { ...input, mimeType }, options), error => error.statusCode === 415);
    assert.equal(calls.length, 0);
  }
  const { db, calls } = fixture();
  await assert.rejects(beginDirectUpload(db, {}, input, options), error => error.statusCode === 401);
  assert.equal(calls.length, 0);
});

test('private photo upload does not require or call an AI provider', async () => {
  const { db, calls } = fixture();
  const result = await beginDirectUpload(db, session, input, {
    maxBytes: options.maxBytes, checked,
    providerReady() { throw new Error('Photo storage must not call AI readiness'); },
  });
  assert.ok(result.uploadId);
  assert.ok(calls.some(call => call[0] === 'sign'));
});

test('begin accepts each supported MIME, exact limits, and does not require a design', async () => {
  for (const mimeType of ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']) {
    const { db } = fixture();
    await beginDirectUpload(db, session, { size: options.maxBytes, mimeType }, options);
  }
  const { db } = fixture();
  await beginDirectUpload(db, session, { ...input, size: 1 }, { ...options, maxBytes: 1 });
  await assert.rejects(beginDirectUpload(db, session, input, { ...options, maxBytes: options.maxBytes + 1 }), TypeError);
});

test('receipt persistence failure never returns the signed capability', async () => {
  const { db, state } = fixture(); state.insertError = true;
  await assert.rejects(beginDirectUpload(db, session, input, options), /insert failed/);
});

test('finish downloads only the receipt path, saves an owned photo, removes staging, and replays without processing', async () => {
  const { finish, calls, state } = fixture();
  const result = await finish();
  assert.equal(result.id, photoId); assert.equal(state.receipt.status, 'completed');
  assert.equal(state.receipt.photo_id, photoId); assert.equal(state.receipt.lease_until, null);
  assert.deepEqual(calls.find(call => call[0] === 'uploadPhoto').slice(1), [session, Buffer.from('pet'), 'Miso']);
  assert.deepEqual(calls.find(call => call[0] === 'remove'), ['remove', [state.receipt.path]]);
  assert.equal((await finish()).id, photoId);
  assert.equal(calls.filter(call => call[0] === 'download').length, 1);
  assert.equal(calls.filter(call => call[0] === 'uploadPhoto').length, 1);
});

test('ownership, malformed identifiers and receipt path tampering never read or delete storage', async () => {
  for (const scenario of ['stranger', 'malformed', 'tampered']) {
    const { finish, state, calls } = fixture();
    if (scenario === 'tampered') state.receipt.path = 'another-owner/original';
    await assert.rejects(finish(scenario === 'stranger' ? stranger : session, scenario === 'malformed' ? '../source' : uploadId), error => error.statusCode === 404);
    assert.ok(!calls.some(call => ['download', 'remove', 'uploadPhoto'].includes(call[0])));
  }
});

test('replayed completed receipt still checks saved photo ownership', async () => {
  const { finish, state } = fixture();
  state.receipt.status = 'completed'; state.receipt.photo_id = photoId; state.photo.session_id = stranger.id;
  await assert.rejects(finish(), error => error.statusCode === 404);
});

test('processing, failed and expired claims return safe API errors without storage access', async () => {
  for (const [claimError, code] of [['upload_processing', 409], ['upload_failed', 409], ['upload_expired', 410]]) {
    const { state, finish, calls } = fixture(); state.claimError = claimError;
    await assert.rejects(finish(), error => error.statusCode === code);
    assert.ok(!calls.some(call => ['download', 'remove', 'uploadPhoto'].includes(call[0])));
  }
});

test('actual length mismatch, empty and oversized objects fail before content processing and remove staging', async () => {
  for (const bytes of [Buffer.alloc(0), Buffer.alloc(2), Buffer.alloc(options.maxBytes + 1)]) {
    const { finish, state, calls } = fixture(); state.blob = new Blob([bytes]);
    await assert.rejects(finish(), error => error.statusCode === 413);
    assert.equal(state.receipt.status, 'failed'); assert.equal(state.receipt.lease_until, null);
    assert.ok(calls.some(call => call[0] === 'remove')); assert.ok(!calls.some(call => call[0] === 'uploadPhoto'));
  }
  const { finish, state } = fixture();
  state.blob = { size: 3, arrayBuffer: async () => Buffer.alloc(4) };
  await assert.rejects(finish(), error => error.statusCode === 413);
});

test('failed content preserves validation error, marks receipt failed, deletes staging and disallows replay', async () => {
  const { finish, state, calls } = fixture(); state.contentError = new Error('invalid image bytes');
  await assert.rejects(finish(), /invalid image bytes/);
  assert.equal(state.receipt.status, 'failed'); assert.ok(calls.some(call => call[0] === 'remove'));
  await assert.rejects(finish(), error => error.statusCode === 409);
  assert.equal(calls.filter(call => call[0] === 'uploadPhoto').length, 1);
});

test('storage failures leave terminal receipts for cleanup and never report completion', async () => {
  for (const failure of ['downloadError', 'removeError']) {
    const { finish, state } = fixture(); state[failure] = true;
    await assert.rejects(finish(), /failed/); assert.equal(state.receipt.status, 'failed');
  }
  const { finish, state } = fixture(); state.contentError = new Error('original validation error'); state.removeError = true;
  await assert.rejects(finish(), /original validation error/);
});

test('a superseded lease cannot complete, fail or delete staging owned by a newer claim', async () => {
  for (const contentError of [null, new Error('invalid bytes')]) {
    const { finish, state, calls } = fixture(); state.superseded = true; state.contentError = contentError;
    await assert.rejects(finish());
    assert.equal(state.receipt.status, 'processing');
    assert.ok(!calls.some(call => call[0] === 'remove'));
  }
});

test('cleanup is bounded, fences expired processors, and removes storage before receipts', async () => {
  for (const status of ['pending', 'failed']) {
    const { db, state, calls } = fixture(); state.receipt.status = status;
    state.receipt.expires_at = new Date(Date.now() - 1000).toISOString();
    assert.equal(await cleanupDirectUploads(db, checked), 1);
    assert.ok(calls.some(call => call[0] === 'limit' && call[1] === 100));
    assert.ok(calls.findIndex(call => call[0] === 'remove') < calls.findIndex(call => call[1] === 'delete'));
  }
  for (const status of ['completed', 'processing', 'pending']) {
    const { db, state, calls } = fixture(); state.receipt.status = status;
    if (status !== 'pending') state.receipt.expires_at = new Date(Date.now() - 1000).toISOString();
    assert.equal(await cleanupDirectUploads(db, checked), 0);
    assert.ok(!calls.some(call => call[0] === 'remove'));
  }
});

test('cleanup recovers crashed uploads only after capability and lease expiry', async () => {
  for (const [capabilityExpired, leaseExpired] of [[true, true], [true, false], [false, true]]) {
    const { db, state, calls } = fixture();
    state.receipt.status = 'processing';
    state.receipt.expires_at = new Date(Date.now() + (capabilityExpired ? -60000 : 60000)).toISOString();
    state.receipt.lease_until = new Date(Date.now() + (leaseExpired ? -60000 : 60000)).toISOString();
    const recoverable = capabilityExpired && leaseExpired;
    assert.equal(await cleanupDirectUploads(db, checked), recoverable ? 1 : 0);
    assert.equal(calls.some(call => call[0] === 'remove'), recoverable);
    assert.equal(state.receipt.status, recoverable ? 'failed' : 'processing');
    assert.equal(calls[0][1], 'recover_expired_photo_uploads');
  }
});

test('cleanup fails closed when recovery is unavailable and retains fenced receipts on storage failure', async () => {
  const { db, state, calls } = fixture();
  state.receipt.status = 'processing';
  state.receipt.expires_at = state.receipt.lease_until = new Date(Date.now() - 60000).toISOString();
  state.recoveryError = true;
  await assert.rejects(cleanupDirectUploads(db, checked), /recovery failed/);
  assert.ok(!calls.some(call => call[0] === 'remove'));
  state.recoveryError = false; state.removeError = true;
  await assert.rejects(cleanupDirectUploads(db, checked), /remove failed/);
  assert.equal(state.receipt.status, 'failed');
  assert.ok(!calls.some(call => call[1] === 'delete'));
});

test('cleanup preserves receipt after storage failure and refuses untrusted paths', async () => {
  const { db, state, calls } = fixture(); state.receipt.expires_at = new Date(Date.now() - 1000).toISOString();
  state.removeError = true;
  await assert.rejects(cleanupDirectUploads(db, checked), /remove failed/);
  assert.ok(!calls.some(call => call[1] === 'delete'));
  state.removeError = false; state.receipt.path = 'outside/quarantine';
  await assert.rejects(cleanupDirectUploads(db, checked), error => error.statusCode === 404);
});

test('Postgres migration enforces owner claims, lease exclusion, replay, expiry and service-only access', async () => {
  const postgres = new PGlite();
  try {
    // Minimal existing-table stubs; production migration still uses real foreign keys.
    await postgres.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create table guest_sessions(id uuid primary key);
      create table pet_photos(id uuid primary key, session_id uuid references guest_sessions(id));
      create schema storage; create table storage.buckets(id text primary key, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      insert into storage.buckets values ('pet-photos',false,104857600,array['image/jpeg']);`);
    await postgres.exec(await readFile(new URL('../supabase/migrations/202612060009_direct_uploads.sql', import.meta.url), 'utf8'));
    await postgres.query('insert into guest_sessions values ($1),($2)', [session.id, stranger.id]);
    await postgres.query('insert into pet_photos values ($1,$2)', [photoId, session.id]);
    const insert = (id = uploadId, expires = new Date(Date.now() + 3600000).toISOString()) => postgres.query(
      "insert into photo_upload_receipts(id,session_id,path,declared_size,mime_type,expires_at) values($1,$2,$3,3,'image/jpeg',$4)",
      [id, session.id, `quarantine/${session.id}/${id}/source`, expires]);
    const claim = (who = session.id, id = uploadId) => postgres.query('select * from claim_photo_upload($1,$2)', [who, id]);
    await insert();
    await assert.rejects(claim(stranger.id), /upload_unavailable/);
    const concurrent = await Promise.allSettled([claim(), claim()]);
    assert.equal(concurrent.filter(result => result.status === 'fulfilled').length, 1);
    assert.match(concurrent.find(result => result.status === 'rejected').reason.message, /upload_processing/);
    const leased = concurrent.find(result => result.status === 'fulfilled').value.rows[0];
    assert.equal(leased.status, 'processing');
    assert.ok(new Date(leased.lease_until).getTime() > Date.now() + 19 * 60000);
    await postgres.exec("update photo_upload_receipts set lease_until=now()-interval '1 second'");
    assert.equal((await claim()).rows[0].status, 'processing');
    await postgres.query("update photo_upload_receipts set status='completed',lease_until=null,photo_id=$1,expires_at=now()-interval '1 day'", [photoId]);
    assert.equal((await claim()).rows[0].photo_id, photoId);
    await assert.rejects(claim(stranger.id), /upload_unavailable/);
    await postgres.query('update pet_photos set session_id=$1', [stranger.id]);
    await assert.rejects(claim(), /upload_unavailable/);
    await postgres.exec('delete from photo_upload_receipts');
    await insert(uploadId, new Date(Date.now() - 1000).toISOString());
    await assert.rejects(claim(), /upload_expired/);
    await postgres.exec("update photo_upload_receipts set status='failed'");
    await assert.rejects(claim(), /upload_failed/);
    await assert.rejects(postgres.query("update photo_upload_receipts set declared_size=20971521"), /check constraint/);
    await assert.rejects(postgres.query("update photo_upload_receipts set mime_type='image/svg+xml'"), /check constraint/);
    await assert.rejects(postgres.query("update photo_upload_receipts set path='another-owner/source'"), /check constraint/);
    for (const role of ['anon', 'authenticated']) {
      await postgres.exec(`set role ${role}`);
      await assert.rejects(postgres.query('select * from photo_upload_receipts'), /permission denied/);
      await assert.rejects(claim(), /permission denied/);
      await postgres.exec('reset role');
    }
    await postgres.exec('set role service_role');
    assert.equal((await postgres.query('select * from photo_upload_receipts')).rows.length, 1);
    await postgres.exec('reset role');
    const bucket = (await postgres.query('select * from storage.buckets')).rows[0];
    assert.equal(bucket.public, false); assert.equal(Number(bucket.file_size_limit), options.maxBytes);
    assert.ok(bucket.allowed_mime_types.includes('image/heic'));
  } finally { await postgres.close(); }
});