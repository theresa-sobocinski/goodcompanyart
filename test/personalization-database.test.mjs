import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const directory = new URL('../supabase/migrations/', import.meta.url);
const migration = '202612060008_personalization.sql';
const one = async (pg, sql, args = []) => (await pg.query(sql, args)).rows[0];
// FROM invokes a volatile composite RPC ONCE. Never SELECT (rpc()).*.
const queue = (pg, owner, photo, design = 'oil-0', request = null, regenerate = false) =>
  one(pg, 'select * from queue_personalized_artwork($1,$2,$3,$4,$5)', [owner, photo, design, request, regenerate]);
const retry = (pg, owner, id) => one(pg, 'select * from retry_personalized_artwork($1,$2)', [owner, id]);
const claim = pg => one(pg, 'select * from claim_artwork()');
async function boot(beforePersonalization) {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,
      updated_at timestamptz,unique(bucket_id,name));
    grant usage on schema storage to service_role; grant all on storage.objects to service_role;`);
  const names = (await readdir(directory)).filter(n => n.endsWith('.sql') && n <= migration).sort();
  assert.equal(names.length, 8);
  for (const name of names) {
    if (name === migration && beforePersonalization) await beforePersonalization(pg);
    // The sole harness substitution: PGlite has core UUIDs, not pgcrypto.
    await pg.exec((await readFile(new URL(name, directory), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
  }
  return pg;
}
async function session(pg) {
  return (await one(pg, 'insert into guest_sessions(token_hash) values($1) returning id', [randomUUID()])).id;
}
async function photo(pg, owner, status = 'valid') {
  const info = { width: 1200, height: 1600, processedWidth: 1200, processedHeight: 1600,
    mimeType: 'image/jpeg', fileSize: 1000, warnings: [] };
  const p = await one(pg, 'select * from reserve_photo($1,$2,$3,$4,0.02,1000)',
    [owner, randomUUID(), 'Miso', JSON.stringify(info)]);
  await pg.query('update pet_photos set validation_status=$2 where id=$1', [p.id, status]);
  return p;
}
async function template(pg, design = 'oil-0', version = randomUUID(), overrides = {}) {
  const config = { base_prompt: 'TEST fixture only', design_prompt: 'TEST design', composition: 'portrait', palette: 'warm',
    positioning: 'center', background: 'plain', negative_constraints: 'no text', model: 'test-model',
    quality: 'test-quality', size: 'test-size', estimated_cost: 0.1, ...overrides };
  return one(pg, `insert into artwork_templates(design_id,prompt_version,base_prompt,design_prompt,composition,palette,
      positioning,background,negative_constraints,model,quality,size,estimated_cost,active,approved_at,sample_path,reference_paths)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning *`,
    [design, version, ...['base_prompt','design_prompt','composition','palette','positioning','background',
      'negative_constraints','model','quality','size','estimated_cost'].map(k => config[k]),
    overrides.active ?? true, overrides.approved_at === null ? null : overrides.approved_at ?? new Date().toISOString(),
    overrides.sample_path ?? 'test-approved/sample.png', overrides.reference_paths ?? ['test-approved/reference.png']]);
}
async function ready(pg, a) {
  // Complete through the existing legacy print RPC, exercising the extended trigger.
  await pg.query("update artworks set generation_status='running',attempts=attempts+1 where id=$1", [a.id]);
  const version = randomUUID();
  const asset = { master: `${a.session_id}/${a.id}/master.png`, preview: `${a.session_id}/${a.id}/preview.webp`,
    originalGenerated: `${a.session_id}/${a.id}/original.png`, thumbnail: `${a.session_id}/${a.id}/thumb.webp`,
    width: 3600, height: 4800, mime: 'image/png', profile: 'sRGB', bytes: 1000, hash: 'a'.repeat(64),
    crop: { ratio: '3:4' }, normalization: 'test', assetSizes: { master: 1000 } };
  await pg.query('select complete_print_artwork($1,$2,$3,0.05)', [a.id, version, JSON.stringify(asset)]);
  await pg.query('select settle_gallery_cost($1,0.05,$2)', [a.id, '{}']);
  return one(pg, 'select * from artwork_versions where id=$1', [version]);
}
async function fail(pg, a, { billed = 0.03, safe = true, code = 'test_failure' } = {}) {
  await pg.query("update artworks set generation_status='failed',attempts=greatest(attempts,1),retry_safe=$2,error_code=$3 where id=$1",
    [a.id, safe, code]);
  if (billed !== null) await pg.query('select settle_gallery_cost($1,$2,$3)', [a.id, billed, '{}']);
}
async function asRole(pg, role, action) {
  assert.ok(['anon','authenticated','service_role'].includes(role));
  await pg.exec(`set role ${role}`);
  try { return await action(); } finally { await pg.exec('reset role'); }
}

test('personalization: eight migrations, locked quotas, immutable versions and legacy RPC compatibility', async t => {
  const pg = await boot();
  try {
    await t.test('empty template catalog and exact server defaults; no invented approvals', async () => {
      assert.equal((await one(pg, 'select count(*)::int n from artwork_templates')).n, 0);
      assert.deepEqual(await one(pg, 'select * from personalization_settings'), {
        singleton: true, initial_design_ids: [], initial_previews: 3, additional_previews: 6,
        regenerations: 2, daily_requests: 12, concurrency: 3, session_budget: '12', daily_budget: '25', max_attempts: 3,
      });
      const s = await session(pg), p = await photo(pg, s);
      await assert.rejects(queue(pg, s, p.id), /template_unavailable/);
      assert.equal((await one(pg, 'select count(*)::int n from artworks')).n, 0);
      await assert.rejects(pg.exec('delete from personalization_settings'), /settings_required/);
      await assert.rejects(pg.exec('update personalization_settings set initial_previews=4'), /check constraint/);
      await assert.rejects(pg.exec("update personalization_settings set initial_design_ids=array['unknown']"), /initial_design_invalid/);
    });

    await t.test('templates inherit legacy style, require private keys and keep prompt content immutable', async () => {
      const a = await template(pg, 'oil-0', 'test-v1', { sample_path: 'templates/test/sample.png', reference_paths: ['templates/test/reference.png'] });
      assert.equal(a.style_id, 'oil');
      await assert.rejects(pg.query('update artwork_templates set base_prompt=$2 where id=$1', [a.id, 'changed']), /template_immutable/);
      await assert.rejects(pg.query('delete from artwork_templates where id=$1', [a.id]), /template_immutable/);
      await assert.rejects(template(pg, 'oil-0', 'test-v1'), /unique constraint/);
      await assert.rejects(template(pg, 'oil-1', 'bad-path', { reference_paths: ['https://example.com/secret.png'] }), /template_reference_invalid/);
      await assert.rejects(template(pg, 'oil-1', 'bad-null', { reference_paths: [null] }), /template_reference_invalid/);
      await assert.rejects(template(pg, 'oil-1', 'bad-sample', { sample_path: '../secret.png' }), /check constraint/);
      await pg.query('update artwork_templates set active=false,featured=true,display_order=9 where id=$1', [a.id]);
      await assert.rejects(pg.query('update artwork_templates set approved_at=now() where id=$1', [a.id]), /template_immutable/);
      await pg.query('update artwork_templates set active=true where id=$1', [a.id]);
      await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1),('artworks',$2)",
        [a.sample_path, a.reference_paths[0]]);
      await assert.rejects(pg.query('delete from storage.objects where name=$1', [a.sample_path]), /template_asset_immutable/);
      await assert.rejects(pg.query('update storage.objects set name=$2 where name=$1',
        [a.reference_paths[0], 'templates/other.png']), /template_asset_immutable/);
      await template(pg, 'oil-1', 'draft', { active: false, approved_at: null });
      const s = await session(pg), p = await photo(pg, s);
      await assert.rejects(queue(pg, s, p.id, 'oil-1'), /template_unavailable/);
    });

    await t.test('ownership and photo readiness; pending/success cache and durable request aliases', async () => {
      const s = await session(pg), foreign = await session(pg), p = await photo(pg, s, 'queued');
      await assert.rejects(queue(pg, foreign, p.id), /photo_unavailable/);
      for (const state of ['processing','invalid','failed']) {
        await pg.query('update pet_photos set validation_status=$2 where id=$1', [p.id, state]);
        await assert.rejects(queue(pg, s, p.id), /photo_unavailable/);
      }
      await pg.query("update pet_photos set validation_status='validating' where id=$1", [p.id]);
      const key = randomUUID(), alias = randomUUID();
      const a = await queue(pg, s, p.id, 'oil-0', key);
      assert.equal(a.prompt_version, 'test-v1'); assert.equal(a.generation_model, 'test-model');
      assert.equal(a.request_key, key); assert.equal(a.regeneration_index, 0);
      assert.equal(a.generation_parameters.photo_hash, p.content_hash);
      assert.deepEqual(a.generation_parameters.settings, { quality: 'test-quality', size: 'test-size', target_ratio: '3:4' });
      assert.equal((await queue(pg, s, p.id, 'oil-0', alias)).id, a.id);
      assert.equal((await queue(pg, s, p.id)).id, a.id);
      assert.equal((await one(pg, 'select count(*)::int n from cost_reservations where id=$1', [a.id])).n, 1);
      assert.equal(await claim(pg), undefined); // validating is not provider-ready
      await pg.query("update pet_photos set validation_status='valid' where id=$1", [p.id]);
      const v = await ready(pg, a);
      assert.equal(v.template_id, a.template_id); assert.deepEqual(v.generation_parameters, a.generation_parameters);
      assert.equal(v.generation_model, a.generation_model); assert.equal(v.content_hash, 'a'.repeat(64));
      assert.ok(v.original_generated_storage_path.endsWith('/original.png'));
      assert.equal((await queue(pg, s, p.id)).id, a.id);
      await pg.exec('update personalization_settings set concurrency=4');
      assert.equal((await queue(pg, s, p.id, 'oil-0', alias)).id, a.id);
      const changed = await queue(pg, s, p.id);
      assert.equal(changed.cache_key, a.cache_key); // operational policy changes do not invalidate images
      await pg.exec('update personalization_settings set concurrency=3');
      await assert.rejects(queue(pg, s, p.id, 'oil-0', key, true), /idempotency_conflict/);
      await assert.rejects(pg.query('update artworks set preview_storage_path=$2 where id=$1', [a.id, 'other/file.webp']), /personalized_artwork_immutable/);
      await assert.rejects(pg.query('delete from artworks where id=$1', [a.id]), /personalized_artwork_immutable/);
      await assert.rejects(pg.query('update artwork_versions set generation_parameters=$2 where id=$1', [v.id, '{}']), /artwork_version_immutable/);
      await assert.rejects(pg.query('delete from artwork_versions where id=$1', [v.id]), /artwork_version_immutable/);
    });

    await t.test('regeneration creates new immutable identities, exact prompt version and idempotent retries', async () => {
      const s = await session(pg), p = await photo(pg, s);
      await assert.rejects(queue(pg, s, p.id, 'oil-0', null, true), /regeneration_unavailable/);
      const a = await queue(pg, s, p.id); const v1 = await ready(pg, a);
      const request = randomUUID(); const b = await queue(pg, s, p.id, 'oil-0', request, true);
      assert.notEqual(b.id, a.id); assert.equal(b.prompt_version, a.prompt_version);
      assert.equal(b.regeneration_index, 1); assert.match(b.cache_key, /\/regeneration\/1$/);
      assert.equal((await queue(pg, s, p.id, 'oil-0', request, true)).id, b.id);
      const v2 = await ready(pg, b); assert.notEqual(v1.id, v2.id);
      assert.equal((await queue(pg, s, p.id)).id, a.id);
      const c = await queue(pg, s, p.id, 'oil-0', randomUUID(), true);
      await assert.rejects(queue(pg, s, p.id, 'oil-0', randomUUID(), true), /regeneration_limit/);
      // The two regenerations cannot be multiplied by uploading another photo.
      const p2 = await photo(pg, s); const otherBase = await queue(pg, s, p2.id); await ready(pg, otherBase);
      await assert.rejects(queue(pg, s, p2.id, 'oil-0', randomUUID(), true), /regeneration_limit/);
      await fail(pg, c);
      const d = await queue(pg, s, p.id, 'oil-0', randomUUID(), true);
      assert.equal(d.regeneration_index, 3); // index 2 failed: allowance refunded, identity never reused
      await fail(pg, d);
    });

    await t.test('latest approved active template wins; releases change cache, receipts preserve identity', async () => {
      const s = await session(pg), p = await photo(pg, s);
      const old = await queue(pg, s, p.id, 'oil-0', randomUUID());
      const alias = randomUUID(); assert.equal((await queue(pg, s, p.id, 'oil-0', alias)).id, old.id);
      const released = await template(pg, 'oil-0', 'test-v2', { model: 'test-new-model', quality: 'test-new-quality' });
      await template(pg, 'oil-0', 'test-future-draft', { active: false, approved_at: null });
      const fresh = await queue(pg, s, p.id);
      assert.equal(fresh.template_id, released.id); assert.equal(fresh.prompt_version, 'test-v2');
      assert.equal(fresh.generation_model, 'test-new-model'); assert.notEqual(fresh.cache_key, old.cache_key);
      assert.equal((await queue(pg, s, p.id, 'oil-0', alias)).id, old.id);
      const otherSession = await session(pg), otherPhoto = await photo(pg, otherSession);
      const other = await queue(pg, otherSession, otherPhoto.id);
      assert.notEqual(other.cache_key, fresh.cache_key);
      // Wrong template/model/snapshot cannot be smuggled into a direct service write.
      await assert.rejects(pg.query(`insert into artworks(pet_id,pet_photo_id,session_id,design_id,prompt_version,
        generation_model,template_id,generation_parameters,cache_key) values($1,$2,$3,'oil-0','test-v2','forged',$4,$5,'forged')`,
        [p.pet_id,p.id,s,released.id,JSON.stringify(fresh.generation_parameters)]), /template_identity_mismatch/);
      await pg.query('update artwork_templates set active=false where id=$1', [released.id]);
      assert.equal((await queue(pg, s, p.id)).id, old.id);
      for (const a of [old,fresh,other]) await fail(pg, a);
    });

    await t.test('verified customer sessions reuse prior galleries and photos without rewriting versions', async () => {
      const originalOwner = await session(pg), returningOwner = await session(pg), stranger = await session(pg);
      const p = await photo(pg, originalOwner), a = await queue(pg, originalOwner, p.id);
      const version = await ready(pg, a);
      const customer = randomUUID();
      await pg.query('insert into auth.users(id) values($1)', [customer]);
      await pg.query('select attach_guest($1,$2)', [originalOwner, customer]);
      await pg.query('select attach_guest($1,$2)', [returningOwner, customer]);
      await pg.query("update guest_sessions set expires_at=now()-interval '1 day' where id=$1", [originalOwner]);
      assert.equal((await queue(pg, returningOwner, p.id)).id, a.id);
      await assert.rejects(queue(pg, stranger, p.id), /photo_unavailable/);
      await template(pg, 'oil-1', 'test-account-restoration');
      const newDesign = await queue(pg, returningOwner, p.id, 'oil-1');
      assert.equal(newDesign.session_id, returningOwner);
      assert.equal(newDesign.pet_id, p.pet_id);
      await fail(pg, newDesign);
      assert.deepEqual(await one(pg, 'select * from artwork_versions where id=$1', [version.id]), version);
    });

    await t.test('initial three plus six additional is global per session, not per upload/template', async () => {
      for (let i = 1; i < 6; i++) await template(pg, `oil-${i}`, `test-${i}`);
      for (let i = 0; i < 4; i++) await template(pg, `character-${i}`, `test-${i}`);
      const s = await session(pg), p = await photo(pg, s), p2 = await photo(pg, s);
      const designs = ['oil-0','oil-1','oil-2','oil-3','oil-4','oil-5','character-0','character-1','character-2'];
      const jobs = [];
      for (let i = 0; i < 9; i++) jobs.push(await queue(pg, s, i < 3 ? p.id : p2.id, designs[i]));
      await assert.rejects(queue(pg, s, p2.id, 'character-3'), /preview_limit/);
      await fail(pg, jobs[0]);
      const replacement = await queue(pg, s, p.id, 'oil-0');
      assert.notEqual(replacement.id, jobs[0].id); assert.match(replacement.cache_key, /\/replacement\//);
      assert.equal(replacement.prompt_version, jobs[0].prompt_version);
      assert.equal((await queue(pg, s, p.id, 'oil-0')).id, replacement.id);
      await assert.rejects(retry(pg, s, jobs[0].id), /preview_limit/);
      for (const job of [...jobs.slice(1), replacement]) await fail(pg, job);
    });

    await t.test('daily successful/pending allowance ignores failures and rejects over-limit retry', async () => {
      await pg.exec('update personalization_settings set daily_requests=1');
      const s = await session(pg), p = await photo(pg, s);
      const a = await queue(pg, s, p.id);
      await assert.rejects(queue(pg, s, p.id, 'oil-1'), /daily_request_limit/);
      await fail(pg, a);
      const b = await queue(pg, s, p.id, 'oil-1');
      await assert.rejects(retry(pg, s, a.id), /daily_request_limit/);
      // Validation does not consume or require an available artwork allowance.
      await photo(pg, s);
      await fail(pg, b);
      await pg.exec('update personalization_settings set daily_requests=12');
    });

    await t.test('retry has three attempts maximum and retains all prior actual spend', async () => {
      const s = await session(pg), p = await photo(pg, s); const a = await queue(pg, s, p.id);
      await fail(pg, a);
      await assert.rejects(retry(pg, await session(pg), a.id), /retry_unavailable/);
      const pending = await retry(pg, s, a.id); assert.equal(pending.generation_status, 'queued');
      let c = await one(pg, 'select * from cost_reservations where id=$1', [a.id]);
      assert.equal(Number(c.reserved_cost), 0.13); assert.equal(Number(c.spent_cost), 0.03); assert.equal(c.actual_cost, null);
      await retry(pg, s, a.id);
      assert.deepEqual(await one(pg, 'select * from cost_reservations where id=$1', [a.id]), c);
      // Drain every other pending fixture before testing real worker claims.
      await pg.query("update artworks set generation_status='failed' where id<>$1 and generation_status in ('queued','running')", [a.id]);
      const claimed = await claim(pg); assert.equal(claimed.id, a.id); assert.equal(claimed.attempts, 2);
      await fail(pg, a, { billed: 0.04 });
      await retry(pg, s, a.id); assert.equal((await claim(pg)).attempts, 3);
      await fail(pg, a, { billed: 0.02 });
      await assert.rejects(retry(pg, s, a.id), /retry_unavailable/);
      c = await one(pg, 'select * from cost_reservations where id=$1', [a.id]);
      assert.equal(Number(c.actual_cost), 0.09); assert.equal(Number(c.spent_cost), 0.09);
    });

    await t.test('settlement replay is idempotent and conflicting amounts stay blocked', async () => {
      const s = await session(pg), p = await photo(pg, s); const a = await queue(pg, s, p.id);
      const usage = JSON.stringify({ cost_basis: 'token-rate-estimate', output_tokens: 100 });
      await pg.query('select settle_gallery_cost($1,0.03,$2)', [a.id, usage]);
      await pg.query('select settle_gallery_cost($1,0.03,$2)', [a.id, usage]);
      const ledger = await one(pg, 'select * from cost_reservations where id=$1', [a.id]);
      assert.equal(Number(ledger.spent_cost), 0.03);
      await assert.rejects(pg.query('select settle_gallery_cost($1,0.04,$2)', [a.id, usage]), /cost_settlement_conflict/);
      assert.deepEqual(await one(pg, 'select * from cost_reservations where id=$1', [a.id]), ledger);
      await pg.query("update artworks set generation_status='failed',retry_safe=false where id=$1", [a.id]);
    });

    await t.test('unknown charges and admin recovery preserve reservations; legacy retry cannot bypass', async () => {
      const s = await session(pg), p = await photo(pg, s); const a = await queue(pg, s, p.id);
      await fail(pg, a, { billed: null });
      const ledger = await one(pg, 'select * from cost_reservations where id=$1', [a.id]);
      await assert.rejects(retry(pg, s, a.id), /retry_unavailable/);
      await assert.rejects(one(pg, 'select * from retry_artwork($1,$2,0.001,1000)', [s,a.id]), /retry_unavailable/);
      await pg.query("update artworks set generation_status='running',provider_request_id='test-provider-request' where id=$1", [a.id]);
      const recovered = await one(pg, 'select * from recover_personalized_artwork($1)', [a.id]);
      assert.equal(recovered.error_code, 'provider_charge_unknown'); assert.equal(recovered.retry_safe, false);
      assert.deepEqual(await one(pg, 'select * from cost_reservations where id=$1', [a.id]), ledger);
      await assert.rejects(retry(pg, s, a.id), /retry_unavailable/);
      await pg.query("update artworks set generation_status='canceled' where id=$1", [a.id]);
      assert.equal((await one(pg, 'select generation_status from generation_jobs where id=$1', [a.id])).generation_status, 'canceled');
    });

    await t.test('session budgets include validations, retries and old unresolved reservations', async () => {
      const s = await session(pg), p = await photo(pg, s);
      await pg.exec('update personalization_settings set session_budget=0.12');
      const a = await queue(pg, s, p.id); // validation 0.02 + reservation 0.10
      await assert.rejects(queue(pg, s, p.id, 'oil-1'), /session_budget_limit/);
      await pg.query("update cost_reservations set created_at=now()-interval '10 days' where id=$1", [a.id]);
      await fail(pg, a, { billed: null });
      await assert.rejects(queue(pg, s, p.id, 'oil-1'), /session_budget_limit/);
      await pg.query('select settle_gallery_cost($1,0.03,$2)', [a.id, '{}']);
      await assert.rejects(retry(pg, s, a.id), /session_budget_limit/); // 0.02 + 0.03 + 0.10
      await pg.exec('update personalization_settings set session_budget=12');
    });

    await t.test('global daily budget includes old unknown validations and failures', async () => {
      const s = await session(pg), p = await photo(pg, s);
      await pg.query("update cost_reservations set reserved_cost=100,created_at=now()-interval '10 days' where id=$1", [p.id]);
      const other = await session(pg);
      await assert.rejects(photo(pg, other), /daily_budget_limit/);
      // Session budget also blocks s, so use a different owner to isolate global budget.
      const existing = await one(pg, 'select * from pet_photos where session_id<>$1 limit 1', [s]);
      await assert.rejects(queue(pg, existing.session_id, existing.id, 'character-3'), /daily_budget_limit/);
      await pg.query('select settle_gallery_cost($1,0,$2)', [p.id, '{}']);
      await pg.query("update cost_reservations set created_at=now()-interval '10 days' where id=$1", [p.id]);
      await photo(pg, other);
    });

    await t.test('claim enforces server concurrency for legacy AND personalized work, exact RPC fields', async () => {
      await pg.exec("update artworks set generation_status='failed' where generation_status in ('queued','running')");
      await pg.exec('update personalization_settings set concurrency=1');
      const s = await session(pg), p = await photo(pg, s);
      const legacy = await one(pg, "select * from queue_artwork($1,$2,'oil-0','test-v1','legacy-model',0.1,1000,100,100)", [s,p.id]);
      const personalized = await queue(pg, s, p.id);
      assert.equal(legacy.template_id, null); assert.notEqual(legacy.id, personalized.id);
      assert.equal((await one(pg, "select * from queue_artwork($1,$2,'oil-0','test-v1','legacy-model',0.1,1000,100,100)", [s,p.id])).id, legacy.id);
      const first = await claim(pg); assert.equal(first.id, legacy.id); assert.equal(first.attempts, 1);
      assert.equal(await claim(pg), undefined);
      await fail(pg, legacy);
      const second = await claim(pg); assert.equal(second.id, personalized.id); assert.equal(second.attempts, 1);
      for (const name of ['template_id','generation_parameters','cache_key','regeneration_index','request_key',
        'provider_request_id','completed_at','processing_duration_ms','error_code','generation_status','prompt_version'])
        assert.ok(Object.hasOwn(second, name), `RPC field: ${name}`);
      await fail(pg, personalized);
      const oldRetry = await one(pg, 'select * from retry_artwork($1,$2,0.1,1000)', [s,legacy.id]);
      assert.equal(oldRetry.generation_status, 'queued');
      await fail(pg, legacy);
      await pg.exec('update personalization_settings set concurrency=3');
      t.diagnostic(`Exact queue/claim/retry RPC fields: ${Object.keys(second).join(', ')}`);
    });

    await t.test('favorites pin exact successful versions and reject cross-session/unready art', async () => {
      const s = await session(pg), p = await photo(pg, s); const a = await queue(pg, s, p.id);
      await assert.rejects(pg.query('insert into favorites(session_id,artwork_id) values($1,$2)', [s,a.id]), /artwork_unavailable/);
      const v = await ready(pg, a);
      const f = await one(pg, 'insert into favorites(session_id,artwork_id) values($1,$2) returning *', [s,a.id]);
      assert.equal(f.version_id, v.id);
      await assert.rejects(pg.query('insert into favorites(session_id,artwork_id) values($1,$2)', [await session(pg),a.id]), /artwork_unavailable/);
      const b = await queue(pg, s, p.id, 'oil-0', null, true); const v2 = await ready(pg, b);
      await assert.rejects(pg.query('insert into favorites(session_id,artwork_id,version_id) values($1,$2,$3)', [s,b.id,v.id]), /favorite_version_mismatch/);
      await pg.query('insert into favorites(session_id,artwork_id) values($1,$2)', [s,b.id]);
      assert.notEqual(v.id, v2.id);
      assert.equal((await one(pg, 'select version_id from favorites where artwork_id=$1', [a.id])).version_id, v.id);
      await assert.rejects(pg.query('update favorites set version_id=$2 where artwork_id=$1', [a.id,v2.id]), /favorite_identity_immutable/);
    });

    await t.test('safe analytics and protected economics include nonpurchasers without revenue fanout', async () => {
      const s = await session(pg), p = await photo(pg, s); const a = await queue(pg, s, p.id); await fail(pg, a);
      await pg.query('insert into analytics_events(session_id,event_name,metadata) values($1,$2,$3)',
        [s,'preview_failed',JSON.stringify({ design_id: 'oil-0', cache_hit: false, duration_ms: 25, error_code: 'test_failure' })]);
      for (const metadata of [{ email: 'person@example.com' }, { source: 'https://secret.example' }, { source: { nested: true } }, []])
        await assert.rejects(pg.query('insert into analytics_events(session_id,event_name,metadata) values($1,$2,$3)',
          [s,'unsafe',JSON.stringify(metadata)]), /check constraint/);
      const free = await one(pg, 'select * from personalization_session_economics where session_id=$1', [s]);
      assert.equal(Number(free.purchases), 0); assert.equal(Number(free.revenue_cents), 0);
      assert.equal(Number(free.requests), 1); assert.equal(Number(free.failures), 1);
      assert.equal(Number(free.accounted_cost), 0.05); // validation 0.02 + failed attempt 0.03
      assert.equal(free.explicit_usd_cost_cents, null);
      await pg.query("insert into gallery_orders(session_id,items,status,amount_cents) values($1,'[]','paid',8900),($1,'[]','paid',6900)", [s]);
      const paid = await one(pg, 'select * from personalization_session_economics where session_id=$1', [s]);
      assert.equal(Number(paid.purchases), 2); assert.equal(Number(paid.revenue_cents), 15800);
      assert.equal(Number(paid.accounted_cost), Number(free.accounted_cost));
      const empty = await session(pg);
      assert.equal(Number((await one(pg, 'select requests from personalization_session_economics where session_id=$1', [empty])).requests), 0);
    });

    await t.test('RLS and grants make new configuration, economics and RPCs service-only', async () => {
      const customer = randomUUID(), owner = await session(pg), p = await photo(pg, owner);
      const owned = await queue(pg, owner, p.id); const version = await ready(pg, owned);
      await pg.query('insert into auth.users(id) values($1)', [customer]);
      await pg.query('select attach_guest($1,$2)', [owner,customer]);
      await pg.query("select set_config('request.jwt.claim.sub',$1,false)", [customer]);
      for (const role of ['anon','authenticated']) {
        await asRole(pg, role, async () => {
          for (const relation of ['artwork_templates','personalization_settings','personalization_requests','personalization_session_economics','generation_jobs'])
            await assert.rejects(pg.exec(`select * from ${relation}`), /permission denied/);
          for (const relation of ['artworks','artwork_versions','generation_jobs'])
            await assert.rejects(pg.exec(`select generation_parameters from ${relation}`), /permission denied/);
          for (const sql of ['select * from queue_personalized_artwork(null,null,null)',
            'select * from retry_personalized_artwork(null,null)', 'select * from recover_personalized_artwork(null)',
            'select * from claim_artwork()', 'select * from personalization_legacy_retry_internal(null,null,1,25)'])
            await assert.rejects(pg.exec(sql), /permission denied/);
          if (role === 'authenticated') {
            assert.equal((await one(pg, 'select id,generation_status from artworks where id=$1', [owned.id])).id, owned.id);
            assert.equal((await one(pg, 'select id,prompt_version from artwork_versions where id=$1', [version.id])).id, version.id);
            assert.equal((await one(pg, 'select count(*)::int n from artworks where session_id<>$1', [owner])).n, 0);
          }
        });
      }
      await asRole(pg, 'service_role', async () => {
        assert.equal((await one(pg, 'select count(*)::int n from personalization_settings')).n, 1);
        await one(pg, 'select * from personalization_session_economics limit 1');
        await assert.rejects(pg.exec('select * from personalization_legacy_retry_internal(null,null,1,25)'), /permission denied/);
        const s = await session(pg), p = await photo(pg, s); const a = await queue(pg, s, p.id);
        assert.ok(a.id); await fail(pg, a); assert.equal((await retry(pg, s, a.id)).id, a.id);
      });
      const policies = (await pg.query("select relname,relrowsecurity from pg_class where relname in ('artwork_templates','personalization_settings','personalization_requests')")).rows;
      assert.ok(policies.every(p => p.relrowsecurity));
      t.diagnostic('Compatibility warnings: existing foundation test hard-codes seven migrations; leave it unchanged. Authenticated artworks/artwork_versions reads must select legacy columns, not SELECT *, to avoid exposing private prompts; expanded generation_jobs is service-only. Worker photo ready status remains valid; claim_artwork uses native generation_status (including canceled). PGlite verifies transactional behavior but not multi-connection advisory-lock races.');
    });

    await t.test('populated legacy migration preserves ready versions and incomplete historical favorites', async () => {
      let fixture;
      const legacyPg = await boot(async db => {
        const owner = await session(db), p = await photo(db, owner);
        const a = await one(db, "select * from queue_artwork($1,$2,'oil-0','legacy-version','legacy-model',0.1,1000,100,100)", [owner,p.id]);
        const v = await ready(db, a);
        await db.query('insert into favorites(session_id,artwork_id) values($1,$2)', [owner,a.id]);
        const incomplete = await one(db, `insert into artworks(pet_id,pet_photo_id,session_id,design_id,prompt_version,generation_model,generation_status)
          values($1,$2,$3,'oil-1','incomplete','legacy-model','ready') returning *`, [p.pet_id,p.id,owner]);
        await db.query('insert into favorites(session_id,artwork_id) values($1,$2)', [owner,incomplete.id]);
        fixture = { owner,a,v,incomplete };
      });
      try {
        assert.equal((await one(legacyPg, 'select version_id from favorites where artwork_id=$1', [fixture.a.id])).version_id, fixture.v.id);
        assert.equal((await one(legacyPg, 'select version_id from favorites where artwork_id=$1', [fixture.incomplete.id])).version_id, null);
        assert.equal((await one(legacyPg, 'select template_id from artworks where id=$1', [fixture.a.id])).template_id, null);
        assert.equal((await one(legacyPg, 'select count(*)::int n from artwork_templates')).n, 0);
        const v = await one(legacyPg, 'select * from artwork_versions where id=$1', [fixture.v.id]);
        assert.equal(v.master_storage_path, fixture.v.master_storage_path);
        assert.equal(v.generation_model, 'legacy-model'); assert.equal(v.template_id, null);
        assert.deepEqual(v.generation_parameters, {});
        await assert.rejects(legacyPg.query(`insert into artworks(pet_id,pet_photo_id,session_id,design_id,prompt_version,generation_model)
          values($1,$2,$3,'oil-0','legacy-version','other')`, [fixture.a.pet_id,fixture.a.pet_photo_id,fixture.owner]), /unique constraint/);
      } finally { await legacyPg.close(); }
    });
  } finally { await pg.close(); }
});