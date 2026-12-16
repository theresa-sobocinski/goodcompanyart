import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const directory = new URL('../supabase/migrations/', import.meta.url);
const migration = '202612080020_sketchbook_generation.sql';
const one = async (pg, sql, args = []) => (await pg.query(sql, args)).rows[0];
// FROM calls a volatile composite RPC once, unlike SELECT (rpc()).*.
const queue = (pg, owner, photo, request = null) =>
  one(pg, 'select * from queue_personalized_artwork($1,$2,$3,$4,false)', [owner, photo, 'sketchbook-0', request]);
const claim = pg => one(pg, 'select * from claim_artwork()');
const retry = (pg, a) => one(pg, 'select * from retry_personalized_artwork($1,$2)', [a.session_id, a.id]);
const hash = value => createHash('sha256').update(value).digest('hex');
const attempts = async (pg, id) => (await pg.query(
  'select * from artwork_generation_attempts where art_id=$1 order by attempt', [id])).rows;

async function session(pg) {
  return (await one(pg, 'insert into guest_sessions(token_hash) values($1) returning id', [randomUUID()])).id;
}
async function photo(pg, owner) {
  const info = { width: 1200, height: 1600, processedWidth: 1200, processedHeight: 1600,
    mimeType: 'image/jpeg', fileSize: 1000, warnings: [] };
  const p = await one(pg, 'select * from reserve_photo($1,$2,$3,$4,0.02,1000)',
    [owner, randomUUID(), 'Miso', JSON.stringify(info)]);
  await pg.query("update pet_photos set validation_status='valid' where id=$1", [p.id]);
  return p;
}
async function template(pg, overrides = {}) {
  const values = { design_id: 'sketchbook-0', prompt_version: randomUUID(), base_prompt: 'TEST base',
    design_prompt: 'TEST design', composition: 'portrait', palette: 'monochrome', positioning: 'center',
    background: 'plain', negative_constraints: 'no text', model: 'test-image-model', quality: 'high',
    size: '1024x1536', estimated_cost: 0.1, active: true, approved_at: new Date().toISOString(),
    sample_path: 'test-sketchbook/sample.png', reference_paths: ['test-sketchbook/reference.png'], ...overrides };
  // Column identifiers are fixture-owned, never input from an external caller.
  const keys = Object.keys(values);
  assert.ok(keys.every(k => /^[a-z_]+$/.test(k)));
  return one(pg, `insert into artwork_templates(${keys.join(',')})
    values(${keys.map((_, i) => `$${i + 1}`).join(',')}) returning *`, Object.values(values));
}
const styleTemplate = (pg, overrides = {}) => template(pg, {
  generation_prompt: 'TEST complete portrait prompt: retain the customer pet likeness.', input_order: 'style-first',
  reference_version: 'sketchbook-test-v1', reference_hashes: [hash('test reference bytes')],
  output_format: 'png', normalization_background: '#FAF9F5', ...overrides,
});
async function boot(beforeSketchbook) {
  const pg = new PGlite();
  try {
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
    assert.ok(names.includes('202612060019_supplier_lifecycle.sql'));
    assert.equal(names.at(-1), migration);
    for (const name of names) {
      if (name === migration && beforeSketchbook) await beforeSketchbook(pg);
      // Sole harness substitution: PGlite has core UUID support, not pgcrypto.
      await pg.exec((await readFile(new URL(name, directory), 'utf8'))
        .replace('create extension if not exists pgcrypto;', ''));
    }
    return { pg, names };
  } catch (error) { await pg.close(); throw error; }
}
async function asRole(pg, role, action) {
  assert.ok(['anon', 'authenticated', 'service_role'].includes(role));
  await pg.exec(`set role ${role}`);
  try { return await action(); } finally { await pg.exec('reset role'); }
}
const settle = (pg, id, cost, usage) => pg.query('select settle_gallery_cost($1,$2,$3)', [id, cost, JSON.stringify(usage)]);
async function fail(pg, id, code = 'provider_rate_limited', safe = true) {
  await pg.query(`update artworks set generation_status='failed',error_code=$2,retry_safe=$3,
    updated_at=now() where id=$1`, [id, code, safe]);
}
async function complete(pg, a, cost) {
  const version = randomUUID();
  const asset = { master: `${a.id}/${version}/master.png`, preview: `${a.id}/${version}/preview.webp`,
    originalGenerated: `${a.id}/${version}/original.png`, thumbnail: `${a.id}/${version}/thumb.webp`,
    width: 3600, height: 4800, mime: 'image/png', profile: 'sRGB', bytes: 1000, hash: hash('test output'),
    crop: { ratio: '3:4' }, normalization: 'test', assetSizes: { master: 1000 } };
  await pg.query('select complete_print_artwork($1,$2,$3,$4)', [a.id, version, JSON.stringify(asset), cost]);
  return one(pg, 'select * from artwork_versions where id=$1', [version]);
}

test('Peek migration changes only the Lounger design and isolates its editorial configuration', async () => {
  const { pg } = await boot();
  try {
    const before = (await pg.query("select * from designs where id<>'character-1' order by id")).rows;
    for (const name of ['202612080021_sketchbook_medium_quality.sql', '202612080022_graphite_customer_first.sql', '202612080023_editorial_peek.sql']) {
      await pg.exec(await readFile(new URL(name, directory), 'utf8'));
    }
    assert.deepEqual((await pg.query("select * from designs where id<>'character-1' order by id")).rows, before);
    assert.equal((await one(pg, "select * from designs where id='character-1'")).name, 'The Peek');
    assert.equal((await one(pg, "select * from designs where id='character-1'")).style_id, 'editorial');
    const { peekTemplate } = await import('../peek-template.mjs');
    const { approved, ...config } = peekTemplate({ referencePath: 'peek/ref.png', referenceHash: hash('peek'), samplePath: 'peek/sample.png', estimatedCost: 1 });
    const saved = await template(pg, { ...config, active: true, approved_at: new Date().toISOString() });
    assert.equal(saved.quality, 'medium');
    assert.equal(saved.normalization_background, '#C78D25');
    await assert.rejects(template(pg, { ...config, design_id: 'oil-0' }));
    await assert.rejects(template(pg, { ...config, prompt_version: 'wrong-reference-version' }));
  } finally { await pg.close(); }
});

test('Ink migration renames only Graphite and allows only its versioned white-paper configuration', async () => {
  const { pg } = await boot();
  try {
    for (const name of ['202612080021_sketchbook_medium_quality.sql', '202612080022_graphite_customer_first.sql', '202612080023_editorial_peek.sql']) {
      await pg.exec(await readFile(new URL(name, directory), 'utf8'));
    }
    const before = (await pg.query("select * from designs where id not in ('character-1','sketchbook-0') order by id")).rows;
    const inkStyle = await one(pg, "select style_id from designs where id='sketchbook-0'");
    await pg.exec(await readFile(new URL('202612080024_sketchbook_ink.sql', directory), 'utf8'));
    assert.deepEqual((await pg.query("select * from designs where id not in ('character-1','sketchbook-0') order by id")).rows, before);
    const design = await one(pg, "select * from designs where id='sketchbook-0'");
    assert.equal(design.name, 'The Ink');
    assert.equal(design.style_id, inkStyle.style_id);
    const { inkTemplate } = await import('../ink-template.mjs');
    const { approved, ...config } = inkTemplate({ referencePath: 'ink/ref.png', referenceHash: hash('ink'), samplePath: 'ink/sample.png', estimatedCost: 1 });
    const saved = await template(pg, { ...config, active: true, approved_at: new Date().toISOString() });
    assert.equal(saved.quality, 'medium');
    assert.equal(saved.normalization_background, '#F7F7F7');
    await assert.rejects(template(pg, { ...config, design_id: 'oil-0' }));
    await assert.rejects(template(pg, { ...config, reference_version: 'wrong-reference' }));
    await assert.rejects(template(pg, { ...config, prompt_version: 'wrong-prompt' }));
    await assert.rejects(template(pg, { ...config, normalization_background: '#FAF9F5' }));
  } finally { await pg.close(); }
});

test('Rouge migration isolates the Gesture rename and exact white palette configuration', async () => {
  const { pg } = await boot();
  try {
    for (const name of (await readdir(directory)).filter(name => name.endsWith('.sql') && name > migration && name < '202612090025_sketchbook_rouge.sql').sort()) await pg.exec(await readFile(new URL(name, directory), 'utf8'));
    const before = (await pg.query("select * from designs where id<>'sketchbook-2' order by id")).rows;
    await pg.exec(await readFile(new URL('202612090025_sketchbook_rouge.sql', directory), 'utf8'));
    assert.deepEqual((await pg.query("select * from designs where id<>'sketchbook-2' order by id")).rows, before);
    assert.equal((await one(pg, "select name from designs where id='sketchbook-2'")).name, 'The Rouge');
    const { rougeTemplate } = await import('../rouge-template.mjs');
    const { approved, ...config } = rougeTemplate({ referencePath: 'rouge/ref.png', referenceHash: hash('rouge'), samplePath: 'rouge/sample.png', estimatedCost: 1 });
    const saved = await template(pg, { ...config, approved_at: new Date().toISOString() });
    assert.equal(saved.normalization_background, '#FFFFFF');
    await assert.rejects(template(pg, { ...config, design_id: 'oil-0' }));
    await assert.rejects(template(pg, { ...config, reference_version: 'wrong-reference' }));
  } finally { await pg.close(); }
});

test('Boop migration changes only Peek and isolates its pure-white close-up configuration', async () => {
  const { pg } = await boot();
  try {
    const release = '202612090026_character_boop.sql';
    for (const name of (await readdir(directory)).filter(name => name.endsWith('.sql') && name > migration && name < release).sort()) await pg.exec(await readFile(new URL(name, directory), 'utf8'));
    const before = (await pg.query("select * from designs where id<>'character-1' order by id")).rows;
    const templatesBefore = (await pg.query('select * from artwork_templates order by id')).rows;
    await pg.exec(await readFile(new URL(release, directory), 'utf8'));
    assert.deepEqual((await pg.query("select * from designs where id<>'character-1' order by id")).rows, before);
    assert.deepEqual((await pg.query('select * from artwork_templates order by id')).rows, templatesBefore);
    const design = await one(pg, "select * from designs where id='character-1'");
    assert.equal(design.name, 'The Boop');
    assert.equal(design.style_id, 'character');
    const { boopTemplate } = await import('../boop-template.mjs');
    const { approved, ...config } = boopTemplate({ referencePath: 'boop/ref.png', referenceHash: hash('boop'), samplePath: 'boop/sample.png', estimatedCost: 1 });
    const saved = await template(pg, { ...config, approved_at: new Date().toISOString() });
    assert.equal(saved.normalization_background, '#FFFFFF');
    assert.equal(saved.quality, 'medium');
    assert.equal(saved.style_id, 'character');
    await assert.rejects(template(pg, { ...config, design_id: 'oil-0' }));
    await assert.rejects(template(pg, { ...config, reference_version: 'wrong-reference' }));
    await assert.rejects(template(pg, { ...config, prompt_version: 'wrong-prompt' }));
  } finally { await pg.close(); }
});

test('Portrait migration replaces only At Rest and leaves other designs and existing templates unchanged', async () => {
  const { pg } = await boot();
  try {
    const release = '202612090027_character_portrait.sql';
    for (const name of (await readdir(directory)).filter(name => name.endsWith('.sql') && name > migration && name < release).sort()) await pg.exec(await readFile(new URL(name, directory), 'utf8'));
    const before = (await pg.query("select * from designs where id<>'oil-2' order by id")).rows;
    const templatesBefore = (await pg.query('select * from artwork_templates order by id')).rows;
    await pg.exec(await readFile(new URL(release, directory), 'utf8'));
    assert.deepEqual((await pg.query("select * from designs where id<>'oil-2' order by id")).rows, before);
    assert.deepEqual((await pg.query('select * from artwork_templates order by id')).rows, templatesBefore);
    const design = await one(pg, "select * from designs where id='oil-2'");
    assert.equal(design.name, 'The Portrait');
    assert.equal(design.style_id, 'character');
    const { portraitTemplate } = await import('../portrait-template.mjs');
    const { approved, ...config } = portraitTemplate({ referencePath: 'portrait/ref.png', referenceHash: hash('portrait'), samplePath: 'portrait/sample.png', estimatedCost: 1 });
    const saved = await template(pg, { ...config, approved_at: new Date().toISOString() });
    assert.equal(saved.normalization_background, '#FFFFFF');
    assert.equal(saved.quality, 'medium');
    assert.equal(saved.style_id, 'character');
    await assert.rejects(template(pg, { ...config, design_id: 'oil-0' }));
    await assert.rejects(template(pg, { ...config, reference_version: 'wrong-reference' }));
    await assert.rejects(template(pg, { ...config, prompt_version: 'wrong-prompt' }));
  } finally { await pg.close(); }
});

test('Belly migration replaces only Observer and isolates the exact versioned pure-white configuration', async () => {
  const { pg } = await boot();
  try {
    const release = '202612090028_character_belly.sql';
    for (const name of (await readdir(directory)).filter(name => name.endsWith('.sql') && name > migration && name < release).sort()) await pg.exec(await readFile(new URL(name, directory), 'utf8'));
    const before = (await pg.query("select * from designs where id<>'character-0' order by id")).rows;
    const templatesBefore = (await pg.query('select * from artwork_templates order by id')).rows;
    await pg.exec(await readFile(new URL(release, directory), 'utf8'));
    assert.deepEqual((await pg.query("select * from designs where id<>'character-0' order by id")).rows, before);
    assert.deepEqual((await pg.query('select * from artwork_templates order by id')).rows, templatesBefore);
    const design = await one(pg, "select * from designs where id='character-0'");
    assert.equal(design.name, 'The Belly');
    assert.equal(design.style_id, 'character');
    const { bellyTemplate } = await import('../belly-template.mjs');
    const { approved, ...config } = bellyTemplate({ referencePath: 'belly/ref.png', referenceHash: hash('belly'), samplePath: 'belly/sample.png', estimatedCost: 1 });
    const saved = await template(pg, { ...config, approved_at: new Date().toISOString() });
    assert.equal(saved.normalization_background, '#FFFFFF');
    assert.equal(saved.quality, 'medium');
    await assert.rejects(template(pg, { ...config, design_id: 'oil-0' }));
    await assert.rejects(template(pg, { ...config, reference_version: 'wrong-reference' }));
    await assert.rejects(template(pg, { ...config, prompt_version: 'wrong-prompt' }));
  } finally { await pg.close(); }
});

test('Martini migration creates Lifestyle and changes only oil-0 display metadata without altering templates or constraints', async () => {
  const { pg } = await boot();
  try {
    const prior = '202612090028_character_belly.sql';
    const release = '202612090029_lifestyle_martini.sql';
    const names = (await readdir(directory)).filter(name => name.endsWith('.sql') && name > migration && name <= prior).sort();
    assert.equal(names.at(-1), prior);
    for (const name of names) await pg.exec(await readFile(new URL(name, directory), 'utf8'));
    // Nonempty historical fixtures ensure preservation is not a vacuous assertion.
    await template(pg, { design_id: 'oil-0', prompt_version: 'legacy-oil-before-martini' });
    await styleTemplate(pg, { prompt_version: 'unrelated-before-martini' });
    const before = (await pg.query("select * from designs where id<>'oil-0' order by id")).rows;
    const original = await one(pg, "select * from designs where id='oil-0'");
    const stylesBefore = (await pg.query('select * from art_styles order by id')).rows;
    assert.ok(!stylesBefore.some(style => style.id === 'lifestyle'));
    const templatesBefore = (await pg.query('select * from artwork_templates order by id')).rows;
    const constraints = () => pg.query(`select c.oid, c.conrelid::regclass::text as relation, c.conname,
      pg_get_constraintdef(c.oid) as definition from pg_constraint c
      join pg_namespace n on n.oid=c.connamespace where n.nspname='public' order by c.oid`);
    const constraintsBefore = (await constraints()).rows;
    await pg.exec(await readFile(new URL(release, directory), 'utf8'));
    assert.deepEqual((await pg.query("select * from designs where id<>'oil-0' order by id")).rows, before);
    assert.deepEqual((await pg.query('select * from artwork_templates order by id')).rows, templatesBefore);
    assert.deepEqual((await constraints()).rows, constraintsBefore);
    assert.deepEqual((await pg.query("select * from art_styles where id<>'lifestyle' order by id")).rows, stylesBefore);
    assert.equal((await one(pg, "select * from art_styles where id='lifestyle'")).name, 'Lifestyle');
    const design = await one(pg, "select * from designs where id='oil-0'");
    assert.equal(design.name, 'The Martini');
    assert.equal(design.style_id, 'lifestyle');
    assert.equal(typeof design.metadata.description, 'string');
    assert.ok(design.metadata.description.trim());
    assert.notEqual(design.metadata.description, original.metadata.description);
    assert.deepEqual({ ...design, name: original.name, style_id: original.style_id,
      metadata: { ...design.metadata, description: original.metadata.description } },
    { ...original, metadata: { ...original.metadata, description: original.metadata.description } });
    const { martiniTemplate } = await import('../martini-template.mjs');
    for (const purpose of ['preview', 'final']) {
      const { approved, ...config } = martiniTemplate({ referencePath: 'martini/ref.png', referenceHash: hash('martini'), samplePath: 'martini/sample.png', estimatedCost: 1, purpose });
      const saved = await template(pg, { ...config, approved_at: new Date().toISOString() });
      assert.equal(saved.style_id, 'lifestyle');
      assert.equal(saved.normalization_background, '#FAF9F5');
      assert.equal(saved.quality, purpose === 'final' ? 'high' : 'medium');
      await assert.rejects(template(pg, { ...config, prompt_version: `${config.prompt_version}-invalid-white`, normalization_background: '#FFFFFF' }));
    }
  } finally { await pg.close(); }
});

test('Bath migration adds only lifestyle-0 and preserves every existing design, style, template and other table', async () => {
  const { pg } = await boot();
  try {
    const prior = '202612090029_lifestyle_martini.sql';
    const release = '202612090030_lifestyle_bath.sql';
    const names = (await readdir(directory)).filter(name => name.endsWith('.sql') && name > migration && name <= prior).sort();
    assert.equal(names.at(-1), prior);
    for (const name of names) await pg.exec(await readFile(new URL(name, directory), 'utf8'));
    assert.equal((await one(pg, "select * from art_styles where id='lifestyle'")).name, 'Lifestyle');
    assert.equal((await one(pg, "select * from designs where id='oil-0'")).name, 'The Martini');
    assert.equal(await one(pg, "select * from designs where id='lifestyle-0'"), undefined);
    // Nonempty historical fixtures catch accidental template retirement or rewrites.
    await template(pg, { design_id: 'oil-0', prompt_version: 'legacy-before-bath' });
    await styleTemplate(pg, { prompt_version: 'unrelated-before-bath' });
    const tables = (await pg.query("select tablename from pg_tables where schemaname='public' order by tablename")).rows.map(row => row.tablename);
    const snapshot = async () => Object.fromEntries(await Promise.all(tables.map(async name => {
      assert.match(name, /^[a-z_]+$/);
      return [name, (await pg.query(`select to_jsonb(t) as row from public.${name} t order by to_jsonb(t)::text`)).rows];
    })));
    const before = await snapshot();
    const constraints = () => pg.query(`select c.oid, c.conrelid::regclass::text as relation, c.conname,
      pg_get_constraintdef(c.oid) as definition from pg_constraint c
      join pg_namespace n on n.oid=c.connamespace where n.nspname='public' order by c.oid`);
    const constraintsBefore = (await constraints()).rows;
    await pg.exec(await readFile(new URL(release, directory), 'utf8'));
    const after = await snapshot();
    assert.deepEqual(after.designs.filter(({ row }) => row.id !== 'lifestyle-0'), before.designs);
    assert.equal(after.designs.length, before.designs.length + 1);
    const bath = await one(pg, "select * from designs where id='lifestyle-0'");
    assert.equal(bath.name, 'The Bath');
    assert.equal(bath.style_id, 'lifestyle');
    assert.deepEqual(after.art_styles, before.art_styles);
    assert.deepEqual(after.artwork_templates, before.artwork_templates);
    for (const name of tables.filter(name => name !== 'designs')) {
      assert.deepEqual(after[name], before[name], `${name} must not change in the Bath migration`);
    }
    assert.deepEqual((await pg.query("select tablename from pg_tables where schemaname='public' order by tablename")).rows.map(row => row.tablename), tables);
    assert.deepEqual((await constraints()).rows, constraintsBefore);
  } finally { await pg.close(); }
});

test('Graphite style-first v2 snapshot, cache and approved print version survive subsequent template releases', async () => {
  const { pg } = await boot();
  try {
    for (const name of ['202612080021_sketchbook_medium_quality.sql', '202612080022_graphite_customer_first.sql']) {
      await pg.exec(await readFile(new URL(name, directory), 'utf8'));
    }
    const { graphiteTemplate } = await import('../graphite-template.mjs');
    const { approved, ...config } = graphiteTemplate({ referencePath: 'graphite/reference.png',
      referenceHash: hash('graphite reference'), samplePath: 'graphite/sample.png', estimatedCost: 0.1 });
    const owner = await session(pg), p = await photo(pg, owner);
    const t = await template(pg, { ...config, active: true, approved_at: new Date().toISOString() });
    const a = await queue(pg, owner, p.id, randomUUID());
    assert.equal(a.generation_parameters.generation_prompt, config.generation_prompt);
    assert.equal(a.generation_parameters.input_order, 'style-first');
    assert.equal(a.generation_parameters.quality, 'medium');
    assert.equal((await queue(pg, owner, p.id, randomUUID())).id, a.id);
    const running = await claim(pg);
    await settle(pg, running.id, 0.05, { output_tokens: 100 });
    const version = await complete(pg, running, 0.05);
    await assert.rejects(pg.query("update artwork_templates set quality='high' where id=$1", [t.id]));
    await pg.query('update artwork_templates set active=false where id=$1', [t.id]);
    await template(pg, { ...config, prompt_version: 'graphite-pencil-v3-test', active: true,
      approved_at: new Date().toISOString() });
    assert.notEqual((await queue(pg, owner, p.id, randomUUID())).id, a.id);
    const retained = await one(pg, 'select * from artwork_versions where id=$1', [version.id]);
    assert.deepEqual(retained, version);
    await assert.rejects(template(pg, { ...config, prompt_version: 'graphite-invalid', reference_hashes: [] }));
  } finally { await pg.close(); }
});

test('sketchbook: full migrations, immutable generation configuration and durable private attempts', async t => {
  let historical, oldReady;
  const { pg, names } = await boot(async db => {
    const owner = await session(db), p = await photo(db, owner), config = await template(db, {
      prompt_version: 'legacy-before-sketchbook', quality: 'legacy-quality', size: 'legacy-size',
    });
    historical = { config, artwork: await queue(db, owner, p.id, randomUUID()) };
    const readyPhoto = await photo(db, owner), a = await queue(db, owner, readyPhoto.id, randomUUID());
    await db.query("update artworks set generation_status='running',attempts=attempts+1 where id=$1", [a.id]);
    await settle(db, a.id, 0.05, { legacy: true });
    oldReady = { version: await complete(db, a, 0.05),
      artwork: await one(db, 'select * from artworks where id=$1', [a.id]) };
  });
  try {
    t.diagnostic(`Applied ${names.length} migrations through ${migration}; minimal auth/storage harness, pgcrypto statement omitted only.`);
    await pg.exec('update personalization_settings set daily_budget=1000,session_budget=100,daily_requests=100');

    await t.test('additive migration preserves existing templates and pre-migration queued snapshots', async () => {
      const current = await one(pg, 'select * from artwork_templates where id=$1', [historical.config.id]);
      for (const [key, value] of Object.entries(historical.config)) assert.deepEqual(current[key], value);
      assert.equal(current.generation_prompt, null); assert.equal(current.input_order, 'customer-first');
      assert.equal(current.reference_version, 'legacy'); assert.deepEqual(current.reference_hashes, []);
      assert.equal(current.output_format, 'png'); assert.equal(current.normalization_background, null);
      assert.deepEqual(await one(pg, 'select * from artworks where id=$1', [historical.artwork.id]), historical.artwork);
      assert.deepEqual(await attempts(pg, historical.artwork.id), []); // no invented prior attempts
      const reservations = (await pg.query('select * from cost_reservations order by id')).rows;
      const count = (await one(pg, 'select count(*)::int n from artworks')).n;
      // No original receipt: cache compatibility itself must reuse old snapshots.
      assert.deepEqual(await queue(pg, historical.artwork.session_id, historical.artwork.pet_photo_id), historical.artwork);
      assert.deepEqual(await queue(pg, oldReady.artwork.session_id, oldReady.artwork.pet_photo_id), oldReady.artwork);
      assert.equal(oldReady.artwork.generation_status, 'ready');
      assert.deepEqual(await one(pg, 'select * from artwork_versions where id=$1', [oldReady.version.id]), oldReady.version);
      assert.deepEqual(await attempts(pg, oldReady.artwork.id), []);
      const a = await claim(pg); assert.equal(a.id, historical.artwork.id);
      assert.deepEqual(await queue(pg, a.session_id, a.pet_photo_id), a); // historical running snapshot too
      assert.deepEqual(a.generation_parameters, historical.artwork.generation_parameters);
      assert.equal(a.cache_key, historical.artwork.cache_key);
      assert.equal((await one(pg, 'select count(*)::int n from artworks')).n, count);
      assert.deepEqual((await pg.query('select * from cost_reservations order by id')).rows, reservations);
      const [record] = await attempts(pg, a.id);
      assert.equal(record.reference_version, 'legacy'); assert.equal(record.attempt, 1);
      await settle(pg, a.id, 0, {}); await fail(pg, a.id);
      assert.equal((await attempts(pg, a.id))[0].status, 'failed');
      const source = await readFile(new URL(migration, directory), 'utf8');
      const original = await readFile(new URL('202612060008_personalization.sql', directory), 'utf8');
      const queueDefinition = /create(?: or replace)? function public\.queue_personalized_artwork\([\s\S]*?end \$\$;/;
      const oldComparison = "(a.generation_parameters-array['session_id','canonical_cache_key'])=\n        (parameters-array['session_id','canonical_cache_key'])";
      const newComparison = 'public.personalization_generation_identity(a.generation_parameters)=\n        public.personalization_generation_identity(parameters)';
      assert.ok(original.match(queueDefinition)?.[0].includes(oldComparison));
      assert.equal(source.match(queueDefinition)?.[0], original.match(queueDefinition)[0]
        .replace('create function', 'create or replace function').replace(oldComparison, newComparison));
      const outsideQueue = source.replace(queueDefinition, '');
      assert.doesNotMatch(outsideQueue, /create(?:\s+or\s+replace)?\s+function\s+public\.(?:queue_|claim_artwork|retry_|settle_gallery_cost)/i);
      assert.doesNotMatch(outsideQueue, /(?:insert\s+into|update|delete\s+from)\s+(?:public\.)?cost_reservations/i);
      assert.doesNotMatch(source, /(?:alter|create)\s+table\s+(?:public\.)?designs/i);
    });

    await t.test('cache identity removes only exact legacy defaults, retaining real settings and all other inputs', async () => {
      const identity = async value => (await one(pg,
        'select personalization_generation_identity($1::jsonb) identity', [JSON.stringify(value)])).identity;
      const base = historical.artwork.generation_parameters;
      const expected = { ...base }; delete expected.session_id; delete expected.canonical_cache_key;
      const defaults = { generation_prompt: null, input_order: 'customer-first', reference_version: 'legacy',
        reference_hashes: [], output_format: 'png', normalization_background: null };
      assert.deepEqual(await identity(base), expected);
      assert.deepEqual(await identity({ ...base, ...defaults, session_id: randomUUID(), canonical_cache_key: 'other' }), expected);
      for (const [key, value] of Object.entries(defaults)) {
        assert.deepEqual(await identity({ ...base, [key]: value }), expected);
      }
      const real = { generation_prompt: ['complete prompt', '', 'null', false],
        input_order: ['style-first', null, 'Customer-first'], reference_version: ['v2', null, 'Legacy'],
        reference_hashes: [[hash('reference')], null, {}, '[]'], output_format: ['jpeg', null, 'PNG'],
        normalization_background: ['#FAF9F5', '', 'null'] };
      for (const [key, values] of Object.entries(real)) for (const value of values) {
        const result = await identity({ ...base, ...defaults, [key]: value });
        assert.deepEqual(result, { ...expected, [key]: value });
        assert.notDeepEqual(result, expected, `${key}: ${JSON.stringify(value)} must remain distinct`);
      }
      for (const [key, value] of Object.entries({ photo_id: randomUUID(), id: randomUUID(), photo_hash: 'different',
        quality: 'medium', reference_paths: ['new/reference.png'], settings: { quality: 'medium' }, future_config: null })) {
        assert.deepEqual(await identity({ ...base, ...defaults, [key]: value }), { ...expected, [key]: value });
      }
      const attributes = await one(pg, `select provolatile,prosecdef from pg_proc
        where oid='public.personalization_generation_identity(jsonb)'::regprocedure`);
      assert.equal(attributes.provolatile, 'i'); assert.equal(attributes.prosecdef, false);
      for (const role of ['anon', 'authenticated']) await asRole(pg, role, async () => {
        await assert.rejects(identity(base), /permission denied/);
      });
      await asRole(pg, 'service_role', async () => {
        assert.deepEqual(await identity(base), expected);
        assert.deepEqual(await queue(pg, oldReady.artwork.session_id, oldReady.artwork.pet_photo_id), oldReady.artwork);
      });
    });

    await t.test('style inheritance and complete style-first CHECKs reject incomplete/invalid configuration', async () => {
      const valid = await styleTemplate(pg);
      assert.equal(valid.style_id, 'sketchbook'); assert.equal(valid.size, '1024x1536');
      assert.equal((await one(pg, "select name from designs where id='sketchbook-0'")).name.length > 0, true);
      const invalid = [
        { generation_prompt: null }, { generation_prompt: '' }, { generation_prompt: ' \t\n' },
        { input_order: 'other' }, { input_order: null }, { reference_version: '' },
        { reference_version: ' \t\n' }, { reference_version: null },
        { reference_hashes: [] }, { reference_hashes: null }, { reference_hashes: [null] },
        { reference_hashes: ['A'.repeat(64)] },
        { reference_hashes: ['a'.repeat(63)] }, { reference_hashes: ['g'.repeat(64)] },
        { reference_hashes: [hash('one'), hash('two')] }, { reference_paths: [] },
        { reference_paths: ['test/a.png', 'test/b.png'], reference_hashes: [hash('a'), hash('b')] },
        { quality: 'medium' }, { size: '1536x1024' }, { size: '1024x1024' },
        { output_format: 'jpeg' }, { output_format: null }, { normalization_background: null },
        { normalization_background: '#FFFFFF' }, { normalization_background: '#faf9f5' },
        { normalization_background: 'FAF9F5' }, { normalization_background: '#FAF9FG' },
      ];
      for (const overrides of invalid) await assert.rejects(styleTemplate(pg, overrides),
        /check constraint|not-null constraint/, JSON.stringify(overrides));
      await assert.rejects(styleTemplate(pg, { style_id: 'oil' }), /template_style_mismatch/);
      await assert.rejects(styleTemplate(pg, { reference_paths: [null] }), /template_reference_invalid/);
      await assert.rejects(styleTemplate(pg, { reference_paths: ['https://invalid.test/ref.png'] }), /template_reference_invalid/);
      // Customer-first remains compatible: no complete prompt/hash count/portrait/quality requirements.
      const legacy = await template(pg, { quality: 'legacy-quality', size: 'legacy-size',
        reference_paths: ['test/one.png', 'test/two.png'], reference_hashes: [hash('one')],
        normalization_background: '#aB09fF' });
      assert.equal(legacy.input_order, 'customer-first'); assert.equal(legacy.generation_prompt, null);
      await assert.rejects(template(pg, { normalization_background: '#fff' }), /check constraint/);
      await assert.rejects(template(pg, { reference_hashes: ['BAD'] }), /check constraint/);
      await assert.rejects(template(pg, { reference_version: ' ' }), /check constraint/);
      const unapproved = await styleTemplate(pg, { active: false, approved_at: null });
      assert.equal(unapproved.approved_at, null); // validation applies to drafts too
    });

    await t.test('all new template fields and approved reference storage remain immutable', async () => {
      const a = await styleTemplate(pg);
      const edits = { generation_prompt: 'different prompt', input_order: 'customer-first', reference_version: 'v2',
        reference_hashes: [hash('different')], output_format: 'jpeg', normalization_background: '#000000',
        reference_paths: ['test/changed.png'] };
      for (const [key, value] of Object.entries(edits)) await assert.rejects(pg.query(
        `update artwork_templates set ${key}=$2 where id=$1`, [a.id, value]), /template_immutable/);
      await assert.rejects(pg.query('delete from artwork_templates where id=$1', [a.id]), /template_immutable/);
      await pg.query('update artwork_templates set active=false,featured=true,display_order=4 where id=$1', [a.id]);
      await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1),('artworks',$2)",
        [a.sample_path, a.reference_paths[0]]);
      for (const path of [a.sample_path, a.reference_paths[0]]) {
        await assert.rejects(pg.query('delete from storage.objects where name=$1', [path]), /template_asset_immutable/);
        await assert.rejects(pg.query('update storage.objects set metadata=$2 where name=$1', [path, '{"changed":true}']),
          /template_asset_immutable/);
      }
      // Even inactive templates retain their approved reference object identity.
      assert.deepEqual((await one(pg, 'select reference_hashes from artwork_templates where id=$1', [a.id])).reference_hashes,
        a.reference_hashes);
    });

    await t.test('queue deduplicates and snapshots prompt/hash/version/config; a release creates a new cache', async () => {
      const config = await styleTemplate(pg), owner = await session(pg), p = await photo(pg, owner);
      const request = randomUUID(), alias = randomUUID(), a = await queue(pg, owner, p.id, request);
      assert.equal(a.template_id, config.id);
      for (const key of ['generation_prompt', 'input_order', 'reference_version', 'reference_hashes', 'reference_paths',
        'output_format', 'normalization_background', 'quality', 'size'])
        assert.deepEqual(a.generation_parameters[key], config[key]);
      assert.equal(a.generation_parameters.photo_hash, p.content_hash);
      assert.equal(a.generation_parameters.canonical_cache_key, a.cache_key);
      assert.equal((await one(pg, "select md5(($1::jsonb-'canonical_cache_key')::text) hash",
        [JSON.stringify(a.generation_parameters)])).hash, a.cache_key);
      for (const [key, value] of Object.entries({ generation_prompt: 'different prompt',
        reference_hashes: [hash('different bytes')], reference_version: 'different-version' })) {
        const altered = { ...a.generation_parameters, [key]: value };
        assert.notEqual((await one(pg, "select md5(($1::jsonb-'canonical_cache_key')::text) hash",
          [JSON.stringify(altered)])).hash, a.cache_key); // every generation input participates in identity
      }
      assert.equal((await queue(pg, owner, p.id, alias)).id, a.id);
      assert.equal((await queue(pg, owner, p.id)).id, a.id);
      assert.equal((await one(pg, 'select count(*)::int n from cost_reservations where id=$1', [a.id])).n, 1);
      assert.deepEqual(await attempts(pg, a.id), []); // queue/cache hit is not an API attempt
      for (const key of ['generation_prompt', 'reference_hashes', 'reference_version']) {
        const forged = { ...a.generation_parameters, [key]: 'forged' };
        await assert.rejects(pg.query('update artworks set generation_parameters=$2 where id=$1',
          [a.id, JSON.stringify(forged)]), /personalized_identity_immutable/);
        await assert.rejects(pg.query(`insert into artworks(pet_id,pet_photo_id,session_id,design_id,prompt_version,
          generation_model,template_id,generation_parameters,cache_key) values($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [p.pet_id,p.id,owner,a.design_id,a.prompt_version,a.generation_model,a.template_id,JSON.stringify(forged),a.cache_key]),
          /personalized_parameters_invalid/);
      }
      await pg.query('update artwork_templates set active=false where id=$1', [config.id]);
      const released = await styleTemplate(pg, { prompt_version: config.prompt_version,
        reference_version: 'sketchbook-test-v2', reference_paths: ['test-sketchbook/v2-reference.png'],
        reference_hashes: [hash('new reference bytes')] });
      const b = await queue(pg, owner, p.id);
      assert.equal(b.prompt_version, a.prompt_version); // independent reference release
      assert.equal(b.template_id, released.id); assert.notEqual(b.id, a.id); assert.notEqual(b.cache_key, a.cache_key);
      assert.deepEqual(b.generation_parameters.reference_hashes, released.reference_hashes);
      assert.equal((await queue(pg, owner, p.id, request)).id, a.id);
      assert.equal((await queue(pg, owner, p.id, alias)).id, a.id);
      assert.deepEqual(await one(pg, 'select * from artworks where id=$1', [a.id]), a);
      // Dispose of queued fixtures; no API was started, so no attempt is invented.
      await settle(pg, a.id, 0, {}); await fail(pg, a.id);
      await settle(pg, b.id, 0, {}); await fail(pg, b.id);
      assert.deepEqual(await attempts(pg, a.id), []);
    });

    await t.test('429 settles zero; retry creates attempt 2 and preserves first outcome/usage without double ledger spend', async () => {
      const config = await styleTemplate(pg), owner = await session(pg), p = await photo(pg, owner);
      const a = await queue(pg, owner, p.id); assert.equal((await claim(pg)).id, a.id);
      const [running] = await attempts(pg, a.id);
      assert.equal(running.status, 'running'); assert.equal(running.attempt, 1);
      assert.equal(running.template_id, config.id); assert.equal(running.prompt_version, config.prompt_version);
      assert.equal(running.reference_version, config.reference_version); assert.equal(running.model, config.model);
      assert.equal(Number(running.estimated_cost), 0.1); assert.equal(running.accounted_cost, null);
      assert.equal(running.charge_status, 'unknown'); assert.equal(running.completed_at, null);
      await pg.query("update artworks set provider_request_id='test-429-request',updated_at=now() where id=$1", [a.id]);
      assert.deepEqual(await attempts(pg, a.id), [running]); // non-status UPDATE does not open/rewrite an attempt
      const rejectedUsage = { http_status: 429, output_tokens: 0, cost_basis: 'provider-rejected' };
      await settle(pg, a.id, 0, rejectedUsage);
      const settled = await one(pg, 'select * from cost_reservations where id=$1', [a.id]);
      await fail(pg, a.id);
      assert.deepEqual(await one(pg, 'select * from cost_reservations where id=$1', [a.id]), settled);
      const [first] = await attempts(pg, a.id);
      assert.equal(first.status, 'failed'); assert.equal(first.error_code, 'provider_rate_limited');
      assert.equal(first.provider_request_id, 'test-429-request'); assert.equal(first.charge_status, 'settled');
      assert.equal(Number(first.accounted_cost), 0); assert.deepEqual(first.provider_usage, rejectedUsage);
      assert.ok(first.completed_at >= first.started_at);
      await fail(pg, a.id, 'changed-terminal-metadata');
      assert.deepEqual(await attempts(pg, a.id), [first]); // repeated terminal updates cannot rewrite outcome
      const pending = await retry(pg, a); assert.equal(pending.generation_status, 'queued');
      await retry(pg, a); assert.deepEqual(await attempts(pg, a.id), [first]);
      const reserve = await one(pg, 'select * from cost_reservations where id=$1', [a.id]);
      assert.equal(reserve.actual_cost, null); assert.deepEqual(reserve.provider_usage, rejectedUsage);
      const second = await claim(pg); assert.equal(second.id, a.id); assert.equal(second.attempts, 2);
      assert.equal((await queue(pg, owner, p.id)).id, a.id); // running cache also deduplicates
      const [, next] = await attempts(pg, a.id);
      assert.equal(next.attempt, 2); assert.equal(next.status, 'running'); assert.equal(next.provider_usage, null);
      assert.equal(next.provider_request_id, null); assert.equal(next.accounted_cost, null);
      const successUsage = { output_tokens: 250, cost_basis: 'provider-reported' };
      await pg.query("update artworks set provider_request_id='test-success-request' where id=$1", [a.id]);
      await settle(pg, a.id, 0.07, successUsage); await settle(pg, a.id, 0.07, successUsage);
      const ledger = await one(pg, 'select * from cost_reservations where id=$1', [a.id]);
      const version = await complete(pg, second, 0.07);
      const records = await attempts(pg, a.id);
      assert.deepEqual(records[0], first); assert.equal(records[1].status, 'succeeded');
      assert.equal(records[1].provider_request_id, 'test-success-request');
      assert.equal(records[1].charge_status, 'settled'); assert.equal(Number(records[1].accounted_cost), 0.07);
      assert.deepEqual(records[1].provider_usage, successUsage);
      assert.deepEqual(version.generation_parameters, a.generation_parameters); assert.equal(version.template_id, a.template_id);
      assert.deepEqual(await one(pg, 'select * from cost_reservations where id=$1', [a.id]), ledger);
      assert.equal(Number(ledger.spent_cost), 0.07); assert.equal(Number(ledger.actual_cost), 0.07);
      assert.equal(Number((await one(pg, 'select accounted_cost from personalization_session_economics where session_id=$1',
        [owner])).accounted_cost), 0.09); // 0.02 validation + 0.07 generation; audit adds no ledger cost
      assert.equal((await queue(pg, owner, p.id)).id, a.id); assert.deepEqual(await attempts(pg, a.id), records);
      for (const row of records) {
        await assert.rejects(pg.query('delete from artwork_generation_attempts where id=$1', [row.id]), /generation_attempt_immutable/);
        await assert.rejects(pg.query("update artwork_generation_attempts set error_code='rewrite' where id=$1", [row.id]),
          /generation_attempt_immutable/);
      }
    });

    await t.test('accounted_cost is per attempt, not cumulative; unknown retry does not inherit prior settled usage', async () => {
      await styleTemplate(pg);
      const owner = await session(pg), p = await photo(pg, owner), a = await queue(pg, owner, p.id);
      assert.equal((await claim(pg)).id, a.id);
      await settle(pg, a.id, 0.03, { attempt: 1, output_tokens: 100 }); await fail(pg, a.id);
      const [first] = await attempts(pg, a.id); assert.equal(Number(first.accounted_cost), 0.03);
      await retry(pg, a); assert.equal((await claim(pg)).attempts, 2);
      await settle(pg, a.id, 0.04, { attempt: 2, output_tokens: 200 }); await fail(pg, a.id);
      const [, second] = await attempts(pg, a.id); assert.equal(Number(second.accounted_cost), 0.04);
      assert.equal(Number((await one(pg, 'select actual_cost from cost_reservations where id=$1', [a.id])).actual_cost), 0.07);
      await retry(pg, a); assert.equal((await claim(pg)).attempts, 3);
      await pg.query("update artworks set provider_request_id='test-unknown-request' where id=$1", [a.id]);
      const ledger = await one(pg, 'select * from cost_reservations where id=$1', [a.id]);
      assert.equal(ledger.actual_cost, null); assert.equal(Number(ledger.last_settlement_cost), 0.04);
      await fail(pg, a.id, 'provider_charge_unknown', false);
      const records = await attempts(pg, a.id);
      assert.deepEqual(records[0], first); assert.deepEqual(records[1], second);
      assert.equal(records[2].status, 'failed'); assert.equal(records[2].charge_status, 'unknown');
      assert.equal(records[2].accounted_cost, null); assert.equal(records[2].provider_usage, null);
      assert.equal(records[2].provider_request_id, 'test-unknown-request');
      assert.equal(records[2].error_code, 'provider_charge_unknown');
      assert.deepEqual(await one(pg, 'select * from cost_reservations where id=$1', [a.id]), ledger);
      await assert.rejects(retry(pg, a), /retry_unavailable/);
      // Late operator reconciliation changes the authoritative ledger, never rewrites attempt history.
      await settle(pg, a.id, 0.05, { attempt: 3, reconciled: true });
      assert.deepEqual(await attempts(pg, a.id), records);
      assert.equal(Number((await one(pg, 'select spent_cost from cost_reservations where id=$1', [a.id])).spent_cost), 0.12);
    });

    await t.test('ready without settlement remains unknown; cancel closes without inventing charges', async () => {
      await styleTemplate(pg);
      const owner = await session(pg), p = await photo(pg, owner), a = await queue(pg, owner, p.id);
      assert.equal((await claim(pg)).id, a.id);
      const ledger = await one(pg, 'select * from cost_reservations where id=$1', [a.id]);
      await complete(pg, a, 0.1);
      const [record] = await attempts(pg, a.id);
      assert.equal(record.status, 'succeeded'); assert.equal(record.charge_status, 'unknown');
      assert.equal(record.accounted_cost, null); assert.equal(record.provider_usage, null);
      assert.deepEqual(await one(pg, 'select * from cost_reservations where id=$1', [a.id]), ledger);
      const p2 = await photo(pg, owner), b = await queue(pg, owner, p2.id);
      assert.equal((await claim(pg)).id, b.id);
      await pg.query("update artworks set generation_status='canceled',error_code='operator_canceled' where id=$1", [b.id]);
      const [canceled] = await attempts(pg, b.id);
      assert.equal(canceled.status, 'failed'); assert.equal(canceled.error_code, 'operator_canceled');
      assert.equal(canceled.charge_status, 'unknown'); assert.ok(canceled.completed_at);
      await assert.rejects(retry(pg, b), /retry_unavailable/);
    });

    await t.test('stale worker failure/recovery closes unknown attempts; template-null legacy jobs are untouched', async () => {
      await styleTemplate(pg);
      const owner = await session(pg), p = await photo(pg, owner), a = await queue(pg, owner, p.id);
      assert.equal((await claim(pg)).id, a.id);
      await pg.query("update artworks set updated_at=now()-interval '30 minutes' where id=$1", [a.id]);
      const ledger = await one(pg, 'select * from cost_reservations where id=$1', [a.id]);
      await pg.query(`update artworks set generation_status='failed',retry_safe=false,error_code='provider_charge_unknown',
        updated_at=now() where id=$1 and generation_status='running' and updated_at<now()-interval '20 minutes'`, [a.id]);
      const [record] = await attempts(pg, a.id);
      assert.equal(record.status, 'failed'); assert.equal(record.charge_status, 'unknown');
      assert.equal(record.accounted_cost, null); assert.equal(record.provider_usage, null); assert.ok(record.completed_at);
      assert.deepEqual(await one(pg, 'select * from cost_reservations where id=$1', [a.id]), ledger);
      await assert.rejects(retry(pg, a), /retry_unavailable/);
      const p2 = await photo(pg, owner), b = await queue(pg, owner, p2.id);
      assert.equal((await claim(pg)).id, b.id);
      await one(pg, 'select * from recover_personalized_artwork($1)', [b.id]);
      assert.equal((await attempts(pg, b.id))[0].error_code, 'provider_charge_unknown');
      const legacy = await one(pg, "select * from queue_artwork($1,$2,'oil-0','test-legacy','test-model',0.1,1000,100,100)",
        [owner, p.id]);
      assert.equal(legacy.template_id, null); assert.equal((await claim(pg)).id, legacy.id);
      await settle(pg, legacy.id, 0, {}); await fail(pg, legacy.id);
      assert.deepEqual(await attempts(pg, legacy.id), []);
    });

    await t.test('running attempt identity cannot be rewritten; uniqueness and transaction rollback preserve history', async () => {
      await styleTemplate(pg);
      const owner = await session(pg), p = await photo(pg, owner), a = await queue(pg, owner, p.id);
      assert.equal((await claim(pg)).id, a.id);
      const [record] = await attempts(pg, a.id);
      for (const sql of ["update artwork_generation_attempts set model='forged' where id=$1",
        "update artwork_generation_attempts set attempt=99,status='failed',completed_at=now() where id=$1",
        "update artwork_generation_attempts set provider_usage='{}' where id=$1",
        'delete from artwork_generation_attempts where id=$1'])
        await assert.rejects(pg.query(sql, [record.id]), /generation_attempt_immutable/);
      await assert.rejects(pg.query(`insert into artwork_generation_attempts(art_id,attempt,template_id,prompt_version,
        reference_version,model) values($1,1,$2,$3,$4,$5)`,
        [a.id, a.template_id, a.prompt_version, record.reference_version, a.generation_model]), /unique constraint/);
      await pg.exec('begin');
      await settle(pg, a.id, 0, {}); await fail(pg, a.id);
      assert.equal((await attempts(pg, a.id))[0].status, 'failed');
      await pg.exec('rollback');
      assert.deepEqual(await attempts(pg, a.id), [record]);
      assert.equal((await one(pg, 'select generation_status from artworks where id=$1', [a.id])).generation_status, 'running');
      await settle(pg, a.id, 0, {}); await fail(pg, a.id);
      // Bypassing retry to reuse attempt number fails atomically, rather than rewriting the existing row.
      await assert.rejects(pg.query("update artworks set generation_status='running' where id=$1", [a.id]), /unique constraint/);
      assert.equal((await one(pg, 'select generation_status from artworks where id=$1', [a.id])).generation_status, 'failed');
      assert.equal((await attempts(pg, a.id)).length, 1);
    });

    await t.test('attempt RLS and grants: visitors cannot read; service can SELECT but writes occur only through artwork triggers', async () => {
      assert.equal((await one(pg, "select relrowsecurity from pg_class where oid='public.artwork_generation_attempts'::regclass"))
        .relrowsecurity, true);
      assert.equal((await one(pg, "select count(*)::int n from pg_policies where tablename='artwork_generation_attempts'")).n, 0);
      for (const role of ['anon', 'authenticated']) await asRole(pg, role, async () => {
        await assert.rejects(pg.exec('select * from artwork_generation_attempts'), /permission denied/);
        await assert.rejects(pg.exec('select provider_usage from artwork_generation_attempts'), /permission denied/);
        await assert.rejects(pg.exec('delete from artwork_generation_attempts'), /permission denied/);
        for (const name of ['sketchbook_capture_generation_attempt', 'sketchbook_attempt_guard'])
          await assert.rejects(pg.exec(`select ${name}()`), /permission denied/);
      });
      await asRole(pg, 'service_role', async () => {
        assert.ok((await one(pg, 'select count(*)::int n from artwork_generation_attempts')).n > 0);
        await assert.rejects(pg.exec("update artwork_generation_attempts set status='failed'"), /permission denied/);
        await assert.rejects(pg.exec('delete from artwork_generation_attempts'), /permission denied/);
        await assert.rejects(pg.exec("insert into artwork_generation_attempts(art_id) values(null)"), /permission denied/);
        await assert.rejects(pg.exec('select sketchbook_capture_generation_attempt()'), /permission denied/);
        // SECURITY DEFINER artwork trigger writes its private table despite service_role's read-only grant.
        await styleTemplate(pg);
        const owner = await session(pg), p = await photo(pg, owner), a = await queue(pg, owner, p.id);
        assert.equal((await claim(pg)).id, a.id);
        await settle(pg, a.id, 0, { http_status: 429 }); await fail(pg, a.id);
        assert.equal((await attempts(pg, a.id))[0].charge_status, 'settled');
      });
      t.diagnostic('Offline PGlite tests exercise real PostgreSQL constraints/triggers/RPCs and grants; no provider calls, hosted migration, or multi-connection race simulation.');
    });
  } finally { await pg.close(); }
});