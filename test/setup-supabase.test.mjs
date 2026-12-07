import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { databaseEnvironment, inspectDatabase, isDirectExecution, migrationBody,
  migrationTransaction, parseArguments, parseService, planMigrations, psqlInvocation,
  readMigrations, verifyEnvironment } from '../scripts/setup-supabase.mjs';
import { bucketStatuses, checkConfiguration, configurationReport } from '../scripts/check-configuration.mjs';

const ref = 'developmentref';
const development = () => ({ APP_ENV: 'development', SUPABASE_ENV: 'development',
  SUPABASE_URL: `https://${ref}.supabase.co`, SUPABASE_PROJECT_REF: ref,
  SUPABASE_PRODUCTION_PROJECT_REF: 'productionref', PGHOST: `db.${ref}.supabase.co`,
  PGUSER: 'postgres', PGDATABASE: 'postgres', PGPORT: '5432', PGPASSWORD: 'password-canary' });
const makeMigration = (version, sql = 'create table public.example(id int);') => ({
  version, name: 'example', filename: `${version}_example.sql`, sql,
  sha256: createHash('sha256').update(sql).digest('hex'),
});
const empty = () => ({ publicObjects: 0, ledgerExists: false, applied: [] });
const record = ({ version, name, sha256 }) => ({ version, name, sha256 });

test('inspection is the default; explicit environment and production confirmation are mandatory', () => {
  assert.deepEqual(parseArguments(['--environment', 'development']), { apply: false, environment: 'development', confirmProduction: false });
  for (const args of [[], ['--apply'], ['--environment', 'test'], ['--environment'],
    ['--environment', 'production', '--apply'], ['--db-url', 'url-canary'],
    ['--environment', 'development', '--apply', '--apply']]) assert.throws(() => parseArguments(args));
  assert.equal(parseArguments(['--environment', 'production', '--apply', '--confirm-production']).apply, true);
  const options = parseArguments(['--environment', 'development']);
  assert.equal(verifyEnvironment(options, development()), ref);
  for (const patch of [{ APP_ENV: undefined }, { SUPABASE_ENV: 'production' },
    { VERCEL_ENV: 'preview' }, { NEXT_PUBLIC_SUPABASE_URL: 'https://another.supabase.co' },
    { SUPABASE_PRODUCTION_PROJECT_REF: ref }, { SUPABASE_PROJECT_REF: 'another' }]) {
    assert.throws(() => verifyEnvironment(options, { ...development(), ...patch }));
  }
  const productionOptions = parseArguments(['--environment', 'production']);
  assert.throws(() => verifyEnvironment(productionOptions, { ...development(), APP_ENV: 'production', SUPABASE_ENV: 'production' }));
  assert.equal(verifyEnvironment(productionOptions, { ...development(), APP_ENV: 'production', SUPABASE_ENV: 'production', SUPABASE_PRODUCTION_PROJECT_REF: ref }), ref);
});

test('database hosts must identify the API project; secrets go through environment, not argv or stdin', () => {
  const env = development();
  const direct = databaseEnvironment(env, ref);
  const call = psqlInvocation('begin read only; select 1; commit;', direct);
  assert.equal(call.options.env.PGPASSWORD, env.PGPASSWORD);
  assert.equal(call.options.env.PGSSLMODE, 'verify-full');
  for (const secret of [env.PGPASSWORD, env.SUPABASE_URL, env.PGHOST]) {
    assert.ok(!JSON.stringify(call.args).includes(secret));
    assert.ok(!call.options.input.includes(secret));
  }
  assert.ok(call.args.includes('-w') && call.args.includes('-X'));
  for (const patch of [{ PGHOST: 'db.productionref.supabase.co' }, { PGHOST: 'localhost' },
    { PGHOSTADDR: '127.0.0.1' }, { PGOPTIONS: '-c search_path=evil' }, { PGSSLMODE: 'disable' },
    { PGDATABASE: 'host=another' }, { PGPORT: '99999' }]) {
    assert.throws(() => databaseEnvironment({ ...env, ...patch }, ref));
  }
  const pool = { ...env, PGHOST: 'aws-0-us-east-1.pooler.supabase.com', PGUSER: `postgres.${ref}` };
  assert.equal(databaseEnvironment(pool, ref).PGHOST, pool.PGHOST);
  for (const patch of [{ SUPABASE_PROJECT_REF: undefined }, { PGUSER: 'postgres.productionref' }, { PGPORT: '6543' }]) {
    assert.throws(() => databaseEnvironment({ ...pool, ...patch }, ref));
  }
});

test('database URL decoding is private and rejects competing or bypass settings', () => {
  const env = { SUPABASE_DB_URL: `postgresql://postgres:secret%40canary@db.${ref}.supabase.co:5432/postgres?sslmode=require` };
  const connection = databaseEnvironment(env, ref);
  assert.equal(connection.PGPASSWORD, 'secret@canary');
  assert.equal(connection.SUPABASE_DB_URL, undefined);
  assert.ok(!JSON.stringify(psqlInvocation('select 1;', connection).args).includes('secret'));
  for (const patch of [{ PGHOST: `db.${ref}.supabase.co` }, { PGSERVICE: 'private' },
    { SUPABASE_DB_URL: env.SUPABASE_DB_URL + '&host=another' },
    { SUPABASE_DB_URL: env.SUPABASE_DB_URL + '&sslmode=disable' }]) {
    assert.throws(() => databaseEnvironment({ ...env, ...patch }, ref));
  }
});

test('service resolution verifies the effective hostname and never forwards PGSERVICE', () => {
  const service = parseService(`[other]\nhost=unrelated\n[private]\nhost=db.${ref}.supabase.co\nuser=postgres\ndbname=postgres\npassword=service-secret\n`, 'private');
  const resolved = databaseEnvironment({ PGSERVICE: 'private', PGSERVICEFILE: 'private-path' }, ref, service);
  assert.equal(resolved.PGPASSWORD, 'service-secret');
  assert.equal(resolved.PGSERVICE, undefined);
  assert.equal(resolved.PGSERVICEFILE, undefined);
  assert.throws(() => databaseEnvironment(development(), ref, { ...service, PGHOST: 'db.productionref.supabase.co' }));
  assert.throws(() => parseService('[private]\nhostaddr=127.0.0.1', 'private'));
  assert.throws(() => parseService('[private]\nhost=a\nhost=b', 'private'));
  assert.throws(() => parseService('[other]\nhost=a', 'private'));
});

test('pure planning refuses unknown, absent and changed baselines even for inspection', () => {
  const migrations = [makeMigration('001'), makeMigration('002', 'select 2;')];
  assert.deepEqual(planMigrations(migrations, empty()).pending, migrations);
  for (const snapshot of [
    { ...empty(), publicObjects: 1 }, { ...empty(), publicObjects: 1, ledgerExists: true },
    { ...empty(), ledgerExists: true, applied: [{ ...record(migrations[0]), sha256: null }] },
    { ...empty(), ledgerExists: true, applied: [{ ...record(migrations[0]), sha256: 'changed' }] },
    { ...empty(), ledgerExists: true, applied: [record(migrations[1])] },
    { ...empty(), ledgerExists: true, applied: [{ ...record(migrations[0]), name: 'different' }] },
    { ...empty(), ledgerExists: true, applied: [record(migrations[0]), record(migrations[0])] },
  ]) assert.throws(() => planMigrations(migrations, snapshot));
  assert.deepEqual(planMigrations(migrations, { publicObjects: 1, ledgerExists: true, applied: [record(migrations[0])] }).pending, [migrations[1]]);
  assert.equal(planMigrations(migrations, { publicObjects: 2, ledgerExists: true, applied: migrations.map(record) }).pending.length, 0);
});

test('schema and ledger inspection are read-only, including absent and CLI ledgers', () => {
  const queries = [];
  const inspect = metadata => inspectDatabase({}, sql => {
    queries.push(sql);
    return sql.includes("'publicObjects'") ? JSON.stringify(metadata) : '[]';
  });
  assert.equal(inspect({ publicObjects: 0, ledgerExists: false, columns: [] }).applied.length, 0);
  assert.equal(queries.length, 1);
  inspect({ publicObjects: 1, ledgerExists: true, columns: ['version', 'name'] });
  assert.match(queries.at(-1), /null as sha256/);
  inspect({ publicObjects: 1, ledgerExists: true, columns: ['version', 'name', 'sha256'] });
  for (const sql of queries) {
    assert.match(sql, /^begin read only;/);
    assert.doesNotMatch(sql, /create schema|create table|insert into|alter table/i);
  }
});

test('all repository migrations have ordered hashes and foundation wrapper is replaced only once', async () => {
  const migrations = await readMigrations();
  assert.ok(migrations.length >= 15, 'Include the Phase 5 migration chain.');
  for (const migration of migrations) {
    assert.match(migration.sha256, /^[a-f0-9]{64}$/);
    assert.equal(migration.sha256, createHash('sha256').update(migration.sql).digest('hex'));
    const transaction = migrationTransaction(migration, []);
    assert.match(transaction, /^begin;/);
    assert.match(transaction, /as already_applied \\gset\n\\if :already_applied/);
    assert.ok(transaction.endsWith('commit;\n'));
    assert.match(transaction, /pg_advisory_xact_lock/);
  }
  const body = migrationBody(migrations.find(migration => migration.sql.includes('create table public.customer_profiles')).sql);
  assert.ok(!body.trimStart().startsWith('begin;'));
  assert.ok(!body.trimEnd().endsWith('commit;'));
  assert.match(body, /begin\n  new.updated_at/);
  assert.throws(() => migrationBody('begin; select 1;'));
});

// Emulate only psql's conditional inclusion for in-memory SQL validation. This
// does not connect to any hosted database or run the CLI/main entrypoints.
async function executeTransaction(pg, migration, previous, skip = false) {
  let sql = migrationTransaction(migration, previous).replace('select pg_advisory_xact_lock(7142426007);', '');
  const start = sql.indexOf('select exists(select 1 from supabase_migrations.schema_migrations where version=');
  const end = sql.indexOf('\\endif', start);
  const bodyStart = sql.indexOf('\\else\n', start) + '\\else\n'.length;
  sql = sql.slice(0, start) + (skip ? '' : sql.slice(bodyStart, end)) + sql.slice(end + '\\endif'.length);
  await pg.exec(sql);
}

test('migration SQL and checksum ledger commit atomically; retry skips and drift/races stop', async () => {
  const pg = new PGlite();
  try {
    await pg.exec('create role anon; create role authenticated;');
    const first = makeMigration('001', 'begin; create table public.example(id int); insert into public.example values(1); commit;');
    await executeTransaction(pg, first, []);
    await executeTransaction(pg, first, [], true);
    assert.equal((await pg.query('select count(*)::int n from public.example')).rows[0].n, 1);
    assert.deepEqual((await pg.query('select version,name,sha256 from supabase_migrations.schema_migrations')).rows, [record(first)]);
    const second = makeMigration('002', 'create table public.rollback_canary(id int); select 1/0;');
    await assert.rejects(executeTransaction(pg, second, [record(first)]));
    await pg.exec('rollback;');
    assert.equal((await pg.query("select to_regclass('public.rollback_canary') present")).rows[0].present, null);
    assert.equal((await pg.query('select count(*)::int n from supabase_migrations.schema_migrations')).rows[0].n, 1);
    await assert.rejects(executeTransaction(pg, { ...first, sha256: 'changed' }, [], true));
    await pg.exec('rollback;');
    await assert.rejects(executeTransaction(pg, makeMigration('003', 'select 1;'), []));
    await pg.exec('rollback;');
  } finally { await pg.close(); }
});

test('apply-time recheck rejects an existing schema with no ledger without creating the ledger', async () => {
  const pg = new PGlite();
  try {
    await pg.exec('create role anon; create role authenticated; create table public.existing(id int);');
    await assert.rejects(executeTransaction(pg, makeMigration('001'), []), /manual_baseline_required/);
    await pg.exec('rollback;');
    assert.equal((await pg.query("select to_regclass('supabase_migrations.schema_migrations') present")).rows[0].present, null);
  } finally { await pg.close(); }
});

test('CLI SQL transactions retain atomicity, checksum guards and idempotent retries', async () => {
  const pg = new PGlite();
  const execute = (migration, previous) => pg.exec(migrationTransaction(migration, previous, { sqlOnly: true })
    .replace('select pg_advisory_xact_lock(7142426007);', ''));
  try {
    await pg.exec('create role anon; create role authenticated;');
    const first = makeMigration('001', "begin; create table public.example(value text); insert into public.example values('quoted canary'); commit;");
    await execute(first, []);
    await execute(first, []);
    assert.equal((await pg.query('select count(*)::int n from public.example')).rows[0].n, 1);
    assert.deepEqual((await pg.query('select version,name,sha256 from supabase_migrations.schema_migrations')).rows, [record(first)]);
    await assert.rejects(execute(makeMigration('002', 'create table public.rollback_canary(id int); select 1/0;'), [record(first)]));
    await pg.exec('rollback;');
    assert.equal((await pg.query("select to_regclass('public.rollback_canary') present")).rows[0].present, null);
    await assert.rejects(execute({ ...first, sha256: 'changed' }, []));
    await pg.exec('rollback;');
    await assert.rejects(execute(makeMigration('003', 'select 1;'), []));
    await pg.exec('rollback;');
  } finally { await pg.close(); }
});

test('configuration reports names/statuses/booleans, not credentials or URLs', () => {
  const env = { ...development(), SUPABASE_SECRET_KEY: 'secret-canary', OPENAI_API_KEY: 'openai-canary',
    STRIPE_SECRET_KEY: 'sk_test_stripe-canary', ARTELO_API_KEY: 'supplier-canary' };
  const report = configurationReport(env);
  assert.equal(report.variables.SUPABASE_SECRET_KEY, 'configured');
  assert.equal(report.integrations.paymentsAllowed, false);
  assert.equal(report.integrations.fulfillmentAllowed, false);
  for (const value of [env.PGPASSWORD, env.SUPABASE_URL, env.PGHOST, env.SUPABASE_SECRET_KEY,
    env.OPENAI_API_KEY, env.STRIPE_SECRET_KEY, env.ARTELO_API_KEY]) assert.ok(!JSON.stringify(report).includes(value));
  assert.deepEqual(bucketStatuses([{ id: 'pet-photos', public: false }, { id: 'artworks', public: true }]), { 'pet-photos': 'private', artworks: 'unsafe' });
  assert.deepEqual(bucketStatuses([]), { 'pet-photos': 'missing', artworks: 'missing' });
});

test('configured client checks buckets and queries migrations without generation/payment/fulfillment', async () => {
  const calls = [];
  const migration = makeMigration('001');
  const env = { APP_ENV: 'development', SUPABASE_ENV: 'development', SUPABASE_URL: development().SUPABASE_URL,
    SUPABASE_SECRET_KEY: 'secret-canary' };
  const dependencies = {
    readMigrations: async () => [migration],
    createClient: () => ({
      storage: { listBuckets: async () => { calls.push('buckets'); return { data: [{ id: 'pet-photos', public: false }, { id: 'artworks', public: false }] }; } },
      schema: name => { calls.push(name); return { from: table => { calls.push(table); return { select: async fields => {
        calls.push(fields); return { data: [record(migration)] };
      } }; } }; },
    }),
  };
  const result = await checkConfiguration(env, dependencies);
  assert.equal(result.checks.migrations, 'verified');
  assert.deepEqual(calls, ['buckets', 'supabase_migrations', 'schema_migrations', 'version,name,sha256']);
  assert.ok(!JSON.stringify(result).includes('secret-canary'));
  const blocked = await checkConfiguration({ ...env, SUPABASE_ENV: 'production' }, dependencies);
  assert.equal(blocked.checks.environment, 'invalid');
  assert.equal(calls.length, 4);
  dependencies.createClient = () => { throw new Error('secret-canary'); };
  assert.ok(!JSON.stringify(await checkConfiguration(env, dependencies)).includes('secret-canary'));
});

test('checker prefers read-only PostgreSQL ledger inspection when configured', async () => {
  const migration = makeMigration('001');
  const report = await checkConfiguration(development(), {
    readMigrations: async () => [migration], prepareConnection: async () => ({}),
    inspectDatabase: () => ({ publicObjects: 1, ledgerExists: true, applied: [record(migration)] }),
  });
  assert.equal(report.checks.migrations, 'verified');
  assert.equal(report.checks.storage, 'not-configured');
});

test('imports never execute the CLI and missing-environment CLI errors leak no secrets', () => {
  assert.equal(isDirectExecution(import.meta.url, ['node', '/not/the/test.mjs']), false);
  const script = new URL('../scripts/setup-supabase.mjs', import.meta.url);
  const env = { PATH: process.env.PATH, DOTENV_CONFIG_PATH: '/dev/null', SUPABASE_DB_URL: 'url-secret-canary',
    SUPABASE_SECRET_KEY: 'key-secret-canary', PGPASSWORD: 'password-secret-canary' };
  const result = spawnSync(process.execPath, [script.pathname], { env, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Specify --environment/);
  for (const value of ['url-secret-canary', 'key-secret-canary', 'password-secret-canary']) assert.ok(!(result.stdout + result.stderr).includes(value));
});