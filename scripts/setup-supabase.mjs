import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSupabaseEnvironment } from '../environment.mjs';

const root = new URL('../', import.meta.url);
export class SetupError extends Error {}
const fail = message => { throw new SetupError(message); };

export function parseArguments(args = []) {
  const options = { apply: false, environment: undefined, confirmProduction: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--apply' && !options.apply) options.apply = true;
    else if (args[i] === '--confirm-production' && !options.confirmProduction) options.confirmProduction = true;
    else if (args[i] === '--environment' && !options.environment) options.environment = args[++i];
    else fail('Unsupported or duplicate argument. Credentials must only be supplied through the environment.');
  }
  if (!['development', 'production'].includes(options.environment)) {
    fail('Specify --environment development or --environment production; there is no default target.');
  }
  if (options.apply && options.environment === 'production' && !options.confirmProduction) {
    fail('Production apply requires --confirm-production as well as --apply.');
  }
  return options;
}

export function verifyEnvironment(options, env) {
  if (env.APP_ENV !== options.environment || env.SUPABASE_ENV !== options.environment ||
      (env.VERCEL_ENV && env.VERCEL_ENV !== options.environment)) {
    fail('APP_ENV and SUPABASE_ENV must explicitly match --environment; deployment environment must also match.');
  }
  try { assertSupabaseEnvironment(env); } catch { fail('Supabase environment configuration is unsafe.'); }
  let url;
  try { url = new URL(env.SUPABASE_URL); } catch { fail('SUPABASE_URL must identify the hosted target project.'); }
  const ref = /^([a-z0-9]+)\.supabase\.(?:co|in)$/.exec(url.hostname)?.[1];
  if (!ref || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    fail('SUPABASE_URL must be a canonical hosted project URL.');
  }
  if (env.SUPABASE_PROJECT_REF && env.SUPABASE_PROJECT_REF !== ref) fail('Project declaration does not match the API project.');
  if (options.environment === 'development' && env.SUPABASE_PRODUCTION_PROJECT_REF === ref) fail('Development must not target the production project.');
  if (options.environment === 'production' && env.SUPABASE_PRODUCTION_PROJECT_REF !== ref) {
    fail('Production requires a matching SUPABASE_PRODUCTION_PROJECT_REF declaration.');
  }
  return ref;
}

// Resolve service files ourselves: libpq service settings can override PG environment
// settings. Pass only the resolved environment, never a service with an unverified host.
export function parseService(text, service) {
  const mapping = { host: 'PGHOST', port: 'PGPORT', user: 'PGUSER', dbname: 'PGDATABASE',
    password: 'PGPASSWORD', sslmode: 'PGSSLMODE', sslrootcert: 'PGSSLROOTCERT',
    sslcert: 'PGSSLCERT', sslkey: 'PGSSLKEY', connect_timeout: 'PGCONNECT_TIMEOUT' };
  let section;
  let found = false;
  const values = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^[#;]/.test(line)) continue;
    if (/^\[.*\]$/.test(line)) { section = line.slice(1, -1); if (section === service) found = true; continue; }
    if (section !== service) continue;
    const match = /^(\w+)\s*=\s*(.*)$/.exec(line);
    if (!match || !mapping[match[1]] || values[mapping[match[1]]] !== undefined) fail('Unsupported or duplicate database service setting.');
    values[mapping[match[1]]] = match[2];
  }
  if (!found) fail('Database service was not found in the service file.');
  return values;
}

export function databaseEnvironment(env, ref, serviceValues = {}) {
  if (env.PGHOSTADDR || env.PGOPTIONS) fail('PGHOSTADDR and PGOPTIONS are not accepted for verified setup.');
  const child = { ...env, ...serviceValues };
  delete child.PGSERVICE;
  delete child.PGSERVICEFILE;
  delete child.SUPABASE_DB_URL;
  if (env.SUPABASE_DB_URL) {
    if (env.PGSERVICE || env.PGHOST || env.PGUSER || env.PGDATABASE || env.PGPORT || env.PGPASSWORD) {
      fail('Choose SUPABASE_DB_URL or PG connection settings, not both.');
    }
    let url;
    try { url = new URL(env.SUPABASE_DB_URL); } catch { fail('Invalid database URL.'); }
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hash ||
        [...url.searchParams.keys()].some(key => key !== 'sslmode') || url.searchParams.getAll('sslmode').length > 1) {
      fail('Database URL accepts only PostgreSQL and the sslmode query setting.');
    }
    try {
      child.PGHOST = url.hostname;
      child.PGPORT = url.port || '5432';
      child.PGUSER = decodeURIComponent(url.username);
      child.PGPASSWORD = decodeURIComponent(url.password);
      child.PGDATABASE = decodeURIComponent(url.pathname.slice(1));
      child.PGSSLMODE = url.searchParams.get('sslmode') || 'verify-full';
    } catch { fail('Invalid database URL encoding.'); }
  }
  const direct = child.PGHOST === `db.${ref}.supabase.co` || child.PGHOST === `db.${ref}.supabase.in`;
  const pooler = /^aws-[a-z0-9-]+\.pooler\.supabase\.com$/.test(child.PGHOST || '');
  if (!direct && !pooler) fail('Database hostname does not match the hosted API project or a supported Supabase pooler.');
  if (pooler && (env.SUPABASE_PROJECT_REF !== ref || child.PGUSER !== `postgres.${ref}`)) {
    fail('Pooler connections require matching SUPABASE_PROJECT_REF and the project-qualified postgres user.');
  }
  if (!child.PGUSER || !child.PGDATABASE || /[\s=\/]/.test(child.PGDATABASE)) fail('Explicit PGUSER and plain PGDATABASE are required.');
  child.PGPORT ||= '5432';
  if (!/^\d+$/.test(child.PGPORT) || Number(child.PGPORT) < 1 || Number(child.PGPORT) > 65535) fail('Invalid PGPORT.');
  // Transaction-mode poolers cannot be used for this migration workflow.
  if (pooler && child.PGPORT !== '5432') fail('Use the session pooler on port 5432, not the transaction pooler.');
  child.PGSSLMODE ||= 'verify-full';
  if (!['require', 'verify-ca', 'verify-full'].includes(child.PGSSLMODE)) fail('Encrypted database transport is required.');
  child.PGCONNECT_TIMEOUT = '10';
  return child;
}

export function psqlInvocation(sql, env) {
  return { command: 'psql', args: ['-X', '-w', '-q', '-A', '-t', '--set=ON_ERROR_STOP=1'],
    options: { env, input: sql, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 } };
}

export function runPsql(sql, env) {
  const invocation = psqlInvocation(sql, env);
  const result = spawnSync(invocation.command, invocation.args, invocation.options);
  // stderr can contain connection strings, server details, or SQL data. Never echo it.
  if (result.error || result.status !== 0) fail('Database command failed. Check connectivity, permissions and SQL privately; no raw database output is logged.');
  return result.stdout.trim();
}

export const publicObjectsQuery = `select c.oid from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind in ('r','p','v','m','S','f')
  and not exists(select 1 from pg_depend d where d.classid='pg_class'::regclass and d.objid=c.oid and d.deptype='e')
  union all select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and not exists(select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')`;

export function inspectDatabase(env, execute = runPsql) {
  const metadata = JSON.parse(execute(`begin read only;
    select json_build_object('publicObjects',(select count(*) from (${publicObjectsQuery}) objects),
      'publicColumns',(select count(*) from information_schema.columns where table_schema='public'),
      'publicPolicies',(select count(*) from pg_policies where schemaname='public'),
      'publicIndexes',(select count(*) from pg_indexes where schemaname='public'),
      'rlsTables',(select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relrowsecurity),
      'ledgerExists',to_regclass('supabase_migrations.schema_migrations') is not null,
      'columns',(select coalesce(json_agg(column_name),'[]'::json) from information_schema.columns
        where table_schema='supabase_migrations' and table_name='schema_migrations'));
    commit;`, env));
  let applied = [];
  if (metadata.ledgerExists) {
    if (!['version', 'name'].every(column => metadata.columns.includes(column))) fail('Migration ledger has an unsupported structure; inspect and baseline manually.');
    const hash = metadata.columns.includes('sha256') ? 'sha256' : 'null';
    applied = JSON.parse(execute(`begin read only;
      select coalesce(json_agg(row_to_json(m) order by version),'[]'::json)
      from (select version,name,${hash} as sha256 from supabase_migrations.schema_migrations) m;
      commit;`, env));
  }
  return { ...metadata, applied };
}

export async function readMigrations(directory = new URL('supabase/migrations/', root)) {
  const files = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort();
  const versions = new Set();
  const migrations = [];
  for (const filename of files) {
    const match = /^(\d+)_([a-z0-9_]+)\.sql$/.exec(filename);
    if (!match || versions.has(match[1])) fail('Migration filenames must have unique numeric versions and safe names.');
    versions.add(match[1]);
    const bytes = await readFile(new URL(filename, directory));
    const sql = bytes.toString('utf8');
    migrations.push({ version: match[1], name: match[2], filename, sql,
      sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  if (!migrations.length) fail('No migrations found.');
  return migrations;
}

export function planMigrations(migrations, snapshot) {
  if (snapshot.publicObjects > 0 && (!snapshot.ledgerExists || snapshot.applied.length === 0)) {
    fail('Existing public schema has no migration baseline. Stop: inspect schema, back up, and baseline manually; never replay migrations blindly.');
  }
  if (!snapshot.ledgerExists && snapshot.applied.length) fail('Invalid migration ledger state.');
  const applied = [...snapshot.applied].sort((a, b) => a.version.localeCompare(b.version));
  for (let i = 0; i < applied.length; i++) {
    const local = migrations[i];
    const recorded = applied[i];
    if (!local || recorded.version !== local.version || recorded.name !== local.name) {
      fail('Migration versions or names do not form a known ordered baseline. Inspect and baseline manually.');
    }
    if (!recorded.sha256) fail('Migration checksums are missing. Verify the historical SQL and baseline SHA256 manually; do not replay.');
    if (recorded.sha256 !== local.sha256) fail('An applied migration file changed (SHA256 mismatch). Stop and investigate; do not replay.');
  }
  return { applied, pending: migrations.slice(applied.length) };
}

const literal = value => `'${value.replaceAll("'", "''")}'`;
export function migrationBody(sql) {
  // The foundation migration already owns BEGIN/COMMIT. Strip only that outer
  // pair, not BEGIN statements inside PL/pgSQL dollar-quoted functions.
  const prefix = /^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*begin\s*;/i;
  if (prefix.test(sql)) {
    if (!/commit\s*;\s*$/i.test(sql)) fail('Migration transaction wrapper is unsupported.');
    return sql.replace(prefix, '').replace(/commit\s*;\s*$/i, '');
  }
  return sql;
}

export function migrationTransaction(migration, previous, { sqlOnly = false } = {}) {
  const expected = JSON.stringify(previous.map(({ version, name, sha256 }) => ({ version, name, sha256 })));
  const current = JSON.stringify({ version: migration.version, name: migration.name, sha256: migration.sha256 });
  const applyBody = `${migrationBody(migration.sql)}
insert into supabase_migrations.schema_migrations(version,name,statements,sha256)
  values (${literal(migration.version)},${literal(migration.name)},array[${literal(migration.sql)}],${literal(migration.sha256)});`;
  const conditional = sqlOnly ? `do $apply$ begin
  if not exists(select 1 from supabase_migrations.schema_migrations where version=${literal(migration.version)}) then
    execute ${literal(applyBody)};
  end if;
end $apply$;` : `select exists(select 1 from supabase_migrations.schema_migrations where version=${literal(migration.version)}) as already_applied \\gset
\\if :already_applied
\\else
${applyBody}
\\endif`;
  return `begin;
select pg_advisory_xact_lock(7142426007);
do $setup$ begin
  if to_regclass('supabase_migrations.schema_migrations') is null and exists(${publicObjectsQuery}) then
    raise exception 'manual_baseline_required';
  end if;
end $setup$;
create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (
  version text primary key, statements text[], name text, sha256 text
);
alter table supabase_migrations.schema_migrations add column if not exists sha256 text;
revoke all on schema supabase_migrations from public, anon, authenticated;
revoke all on supabase_migrations.schema_migrations from public, anon, authenticated;
do $setup$ declare recorded jsonb; begin
  select coalesce(jsonb_agg(jsonb_build_object('version',version,'name',name,'sha256',sha256) order by version),'[]'::jsonb)
    into recorded from supabase_migrations.schema_migrations;
  if recorded <> ${literal(expected)}::jsonb and recorded <> (${literal(expected)}::jsonb || jsonb_build_array(${literal(current)}::jsonb)) then
    raise exception 'migration_ledger_changed_or_unverified';
  end if;
  if recorded = '[]'::jsonb and exists(${publicObjectsQuery}) then raise exception 'manual_baseline_required'; end if;
end $setup$;
${conditional}
commit;
`;
}

export async function loadServerEnvironment() {
  const { config } = await import('dotenv');
  config({ path: process.env.DOTENV_CONFIG_PATH || fileURLToPath(new URL('.env', root)), override: false });
  return process.env;
}

export async function prepareConnection(env, ref) {
  let service = {};
  if (env.PGSERVICE) {
    try { service = parseService(await readFile(env.PGSERVICEFILE || resolve(homedir(), '.pg_service.conf'), 'utf8'), env.PGSERVICE); }
    catch (error) { if (error instanceof SetupError) throw error; fail('Cannot read database service file. Set PGSERVICEFILE explicitly if needed.'); }
  }
  return databaseEnvironment(env, ref, service);
}

export async function main(args = process.argv.slice(2), env) {
  const options = parseArguments(args);
  env ||= await loadServerEnvironment();
  const ref = verifyEnvironment(options, env);
  const connection = await prepareConnection(env, ref);
  const migrations = await readMigrations();
  const snapshot = inspectDatabase(connection);
  console.log(`Schema inspection: public objects ${snapshot.publicObjects}; migration ledger ${snapshot.ledgerExists ? 'present' : 'absent'}.`);
  console.log(`Schema inspection: columns ${snapshot.publicColumns}; indexes ${snapshot.publicIndexes}; policies ${snapshot.publicPolicies}; RLS tables ${snapshot.rlsTables}.`);
  for (const row of snapshot.applied) {
    if (/^\d+$/.test(row.version)) console.log(`Applied migration version: ${row.version}`);
  }
  const plan = planMigrations(migrations, snapshot);
  console.log(`Mode: ${options.apply ? 'apply' : 'inspect-only'}; environment: ${options.environment}; pending migrations: ${plan.pending.length}.`);
  for (const migration of plan.pending) console.log(`Pending: ${migration.filename}`);
  if (!options.apply) return plan;
  const previous = [...plan.applied];
  for (const migration of plan.pending) {
    runPsql(migrationTransaction(migration, previous), connection);
    previous.push(migration);
    console.log(`Migration recorded: ${migration.filename}`);
  }
  console.log('Migration apply complete. No seed, generation, payments or fulfillment were executed.');
  return plan;
}

export const isDirectExecution = (url, argv = process.argv) => Boolean(argv[1]) && resolve(argv[1]) === fileURLToPath(url);
if (isDirectExecution(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof SetupError ? error.message : 'Supabase setup failed; raw error details are suppressed.');
    process.exitCode = 1;
  });
}