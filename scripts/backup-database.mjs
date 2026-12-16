import { spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdir, chmod, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import dotenv from 'dotenv';
import { verifyEnvironment, readMigrations, isDirectExecution, SetupError } from './setup-supabase.mjs';
import { queryCli } from './setup-supabase-cli.mjs';
import { createClient } from '@supabase/supabase-js';

// Native pg_dump avoids Docker and never puts a database password in argv/logs.
export function privateConnection(script, ref) {
  const connection = {};
  for (const match of script.matchAll(/^export (PGHOST|PGPORT|PGUSER|PGPASSWORD|PGDATABASE)="([^"\n]*)"\s*$/gm)) {
    if (connection[match[1]] !== undefined || /[$`\\]/.test(match[2])) throw new SetupError('Unsupported private connection encoding.');
    connection[match[1]] = match[2];
  }
  if (!['PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE'].every(k => connection[k])) {
    throw new SetupError('Private CLI connection plan incomplete.');
  }
  if (!(connection.PGHOST === `db.${ref}.supabase.co` || /^aws-[a-z0-9-]+\.pooler\.supabase\.com$/.test(connection.PGHOST))) {
    throw new SetupError('Unexpected backup host.');
  }
  if (!/^[a-z0-9]+$/.test(ref) || connection.PGDATABASE !== 'postgres' || connection.PGPORT !== '5432') {
    throw new SetupError('Unexpected backup database or port.');
  }
  if (connection.PGHOST.includes('.pooler.') && connection.PGUSER !== `postgres.${ref}`) {
    throw new SetupError('Backup pooler must identify the verified project.');
  }
  const child = { ...process.env, ...connection, PGSSLMODE: 'require', PGCONNECT_TIMEOUT: '10' };
  for (const key of ['PGSERVICE', 'PGSERVICEFILE', 'PGHOSTADDR', 'PGOPTIONS', 'PGPASSFILE']) delete child[key];
  return child;
}
function native(command, args, env) {
  const result = spawnSync(command, args, { env, encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new SetupError('Private backup command failed; raw details suppressed.');
  return result.stdout;
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export async function main(args = process.argv.slice(2)) {
  if (args.length !== 2 || args[0] !== '--development' || !/^[a-z0-9-]+$/.test(args[1])) {
    throw new SetupError('Use an explicit development backup label. No restore or hosted mutation is supported.');
  }
  const env = dotenv.parse(await readFile('.env.local', 'utf8'));
  const ref = verifyEnvironment({ environment: 'development' }, env);
  const root = resolve('.local/database-backups', args[1]);
  await mkdir(resolve('.local/database-backups'), { recursive: true, mode: 0o700 });
  await chmod(resolve('.local/database-backups'), 0o700);
  await mkdir(root, { recursive: false, mode: 0o700 });
  const command = spawnSync('npx', ['--yes', 'supabase', 'db', 'dump', `--remote=${ref}`, '--dry-run'],
    { encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024 });
  if (command.status !== 0) throw new SetupError('Private backup connection unavailable.');
  const connection = privateConnection(command.stdout, ref);
  const bin = '/opt/homebrew/opt/postgresql@17/bin/';
  const archive = resolve(root, 'database.dump');
  await writeFile(archive, '', { mode: 0o600, flag: 'wx' });
  native(`${bin}pg_dump`, ['--no-password', '--format=custom', '--role=postgres', '--schema=public',
    '--schema=supabase_migrations', '--schema=auth', '--schema=storage', '--schema=vault', '--file', archive], connection);
  await chmod(archive, 0o600);
  const application = native(`${bin}pg_dump`, ['--no-password', '--role=postgres', '--schema=public', '--data-only',
    '--inserts', '--no-owner', '--no-privileges'], connection);
  await writeFile(resolve(root, 'application-data.sql'), application, { mode: 0o600 });
  // Portable restore dependencies; values never leave the private backup directory.
  const dependencies = {
    users: queryCli('select id from auth.users order by id', ref).rows,
    objects: queryCli('select id,bucket_id,name,metadata,updated_at from storage.objects order by bucket_id,name', ref).rows,
    ledger: queryCli('select version,name,sha256 from supabase_migrations.schema_migrations order by version', ref).rows,
  };
  await writeFile(resolve(root, 'dependencies.json'), JSON.stringify(dependencies), { mode: 0o600 });
  const client = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } });
  const files = [];
  await mkdir(resolve(root, 'objects'), { mode: 0o700 });
  for (const [index, object] of dependencies.objects.entries()) {
    if (!['artworks', 'pet-photos'].includes(object.bucket_id)) throw new SetupError('Unexpected storage bucket.');
    const result = await client.storage.from(object.bucket_id).download(object.name);
    if (result.error || !result.data) throw new SetupError('Private asset backup failed; no object deleted.');
    const bytes = Buffer.from(await result.data.arrayBuffer());
    if (object.metadata?.size !== undefined && bytes.length !== Number(object.metadata.size)) throw new SetupError('Asset backup size mismatch.');
    const file = `objects/${index + 1}.bin`;
    await writeFile(resolve(root, file), bytes, { mode: 0o600 });
    files.push({ file, bucket: object.bucket_id, path: object.name, bytes: bytes.length, sha256: hash(bytes) });
  }
  const migrations = await readMigrations();
  const manifest = { project: ref, environment: 'development', createdAt: new Date().toISOString(),
    archiveBytes: (await stat(archive)).size, archiveSha256: hash(await readFile(archive)),
    applicationSha256: hash(Buffer.from(application)), dependencySha256: hash(await readFile(resolve(root, 'dependencies.json'))),
    ledger: dependencies.ledger, migrations: migrations.filter(m => dependencies.ledger.some(l => l.version === m.version))
      .map(({ filename, version, name, sha256 }) => ({ filename, version, name, sha256 })), files,
    offsite: false, encryptedArchive: false, nativeFullRestoreTested: false };
  await writeFile(resolve(root, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ backupComplete: true, project: ref, archiveBytes: manifest.archiveBytes,
    objects: files.length, objectBytes: files.reduce((n, f) => n + f.bytes, 0), offsite: false,
    privatePermissions: true, hostedWrites: 0 }));
  return manifest;
}
if (isDirectExecution(import.meta.url)) main().catch(error => {
  console.error(error instanceof SetupError ? error.message : 'Backup failed; private details suppressed.');
  process.exitCode = 1;
});