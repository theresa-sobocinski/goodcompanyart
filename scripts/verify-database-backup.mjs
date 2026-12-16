import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { readMigrations, isDirectExecution, SetupError } from './setup-supabase.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const one = async (pg, sql, args = []) => (await pg.query(sql, args)).rows[0];

// Offline application recovery drill, not an in-place hosted restoration.
export async function main(args = process.argv.slice(2)) {
  if (args.length !== 1 || !/^[a-z0-9-]+$/.test(args[0])) throw new SetupError('Explicit private backup label required.');
  const root = resolve('.local/database-backups', args[0]);
  const manifest = JSON.parse(await readFile(resolve(root, 'manifest.json'), 'utf8'));
  if (manifest.environment !== 'development' || manifest.project !== 'navlopvvtvpgbxhcdjyk') throw new SetupError('Unexpected restore source.');
  const data = await readFile(resolve(root, 'application-data.sql'));
  const dependenciesBytes = await readFile(resolve(root, 'dependencies.json'));
  if (hash(await readFile(resolve(root, 'database.dump'))) !== manifest.archiveSha256
    || hash(data) !== manifest.applicationSha256 || hash(dependenciesBytes) !== manifest.dependencySha256) {
    throw new SetupError('Backup checksum mismatch.');
  }
  const dependencies = JSON.parse(dependenciesBytes);
  const migrations = await readMigrations();
  for (const recorded of manifest.migrations) {
    if (!migrations.some(m => m.version === recorded.version && m.sha256 === recorded.sha256)) throw new SetupError('Backup migration checksum mismatch.');
  }
  let objectBytes = 0;
  for (const f of manifest.files) {
    if (!/^objects\/\d+\.bin$/.test(f.file)) throw new SetupError('Unsafe backup object path.');
    const bytes = await readFile(resolve(root, f.file));
    if (bytes.length !== f.bytes || hash(bytes) !== f.sha256) throw new SetupError('Object checksum mismatch.');
    objectBytes += bytes.length;
  }
  const pg = new PGlite();
  const start = Date.now();
  let phase = 'schema';
  try {
    await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql as
        $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;
      create schema storage;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,
        updated_at timestamptz,unique(bucket_id,name));`);
    for (const m of migrations.filter(m => manifest.migrations.some(r => r.version === m.version))) {
      await pg.exec(m.sql.replace(/create extension if not exists pgcrypto;/gi, ''));
    }
    for (const user of dependencies.users) await pg.query('insert into auth.users values($1)', [user.id]);
    for (const o of dependencies.objects) await pg.query('insert into storage.objects(id,bucket_id,name,metadata,updated_at) values($1,$2,$3,$4,$5)',
      [o.id, o.bucket_id, o.name, JSON.stringify(o.metadata), o.updated_at]);
    phase = 'data-import';
    // Fixtures rebuild schema; restore only data. Disable triggers only inside this
    // local transaction, then restore integrity checks and verify access boundaries.
    const sql = data.toString().replace(/^\\(?:restrict|unrestrict)[^\n]*$/gm, '');
    await pg.exec('begin; set local session_replication_role=replica; truncate ' +
      (await pg.query("select quote_ident(relname) name from pg_class where relnamespace='public'::regnamespace and relkind='r'")).rows
        .map(r => `public.${r.name}`).join(',') + ' cascade;');
    await pg.exec(sql);
    await pg.exec('commit');
    await pg.exec('set search_path=public,pg_temp');
    phase = 'verification';
    const counts = await one(pg, `select (select count(*)::int from guest_sessions) sessions,
      (select count(*)::int from artworks) artworks,(select count(*)::int from artwork_versions) versions,
      (select count(*)::int from gallery_orders) orders,(select count(*)::int from payments) payments`);
    const unsafe = await one(pg, "select count(*)::int n from pg_class where relnamespace='public'::regnamespace and relkind='r' and not relrowsecurity");
    if (unsafe.n !== 0) throw new SetupError('Restored RLS failed.');
    if ((await pg.query('select public from storage.buckets')).rows.some(r => r.public)) throw new SetupError('Restored bucket privacy failed.');
    await pg.exec('set role anon');
    let denied = false;
    try { await pg.query('select * from pet_photos'); } catch { denied = true; }
    await pg.exec('reset role');
    if (!denied) throw new SetupError('Restored anonymous access failed.');
    // Check restored FK relationships explicitly: trigger-disabled import itself
    // is not proof of integrity, and PostgreSQL does not recheck valid FKs for us.
    const bad = await one(pg, `select
      (select count(*) from pet_photos p left join pets t on t.id=p.pet_id where t.id is null) +
      (select count(*) from artworks a left join pet_photos p on p.id=a.pet_photo_id where p.id is null) +
      (select count(*) from artwork_versions v left join artworks a on a.id=v.artwork_id where a.id is null) +
      (select count(*) from payments p left join gallery_orders o on o.id=p.order_id where o.id is null) as n`);
    if (Number(bad.n) !== 0) throw new SetupError('Restored relational integrity failed.');
    const dangling = await one(pg, `select count(*)::int n from artwork_versions v
      where not exists(select 1 from storage.objects o where o.bucket_id='artworks' and o.name=v.master_storage_path)
      or not exists(select 1 from storage.objects o where o.bucket_id='artworks' and o.name=v.preview_storage_path)`);
    if (dangling.n !== 0) throw new SetupError('Restored version bytes missing.');
    console.log(JSON.stringify({ offlineApplicationRestore: true, counts, migrations: manifest.migrations.length,
      assetsVerified: manifest.files.length, assetBytes: objectBytes, anonymousDenied: true, rlsVerified: true,
      versionStorageVerified: true, elapsedMs: Date.now() - start, hostedWrites: 0,
      fullPlatformRestoreTested: false, authAndVaultFullRestoreTested: false, offsite: false }));
  } catch (error) {
    if (error instanceof SetupError) throw error;
    const code = /^[A-Z0-9]{5}$/.test(error.code || '') ? error.code : 'private';
    throw new SetupError(`Offline recovery failed at ${phase} (${code}); private details suppressed.`);
  } finally { await pg.close(); }
}
if (isDirectExecution(import.meta.url)) main().catch(error => {
  console.error(error instanceof SetupError ? error.message : 'Offline recovery drill failed; private details suppressed.');
  process.exitCode = 1;
});