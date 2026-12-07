// Official CLI transport; reuses the existing environment/checksum/transaction guards.
// CLI authentication remains in the CLI's credential store, never in app configuration.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SetupError, parseArguments, verifyEnvironment, loadServerEnvironment,
  readMigrations, inspectDatabase, planMigrations, migrationTransaction,
  isDirectExecution } from './setup-supabase.mjs';

export function queryCli(sql, ref, { readOnly = true } = {}) {
  if (!/^[a-z0-9]+$/.test(ref)) throw new SetupError('Invalid project reference.');
  const directory = mkdtempSync(join(tmpdir(), 'goodcompany-migration-'));
  try {
    const file = join(directory, 'query.sql');
    writeFileSync(file, sql, { mode: 0o600 });
    const args = ['--yes', 'supabase', 'db', 'query', `--remote=${ref}`, '--file', file,
      readOnly ? '--read-only' : '--yes'];
    const result = spawnSync('npx', args, { encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
    if (result.error || result.status !== 0) throw new SetupError('Supabase CLI database command failed; raw output is suppressed. No baseline repair was attempted.');
    try { return JSON.parse(result.stdout); }
    catch { throw new SetupError('Supabase CLI returned an unsupported response.'); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

export async function main(args = process.argv.slice(2), env, execute = queryCli) {
  const options = parseArguments(args);
  env ||= await loadServerEnvironment();
  const ref = verifyEnvironment(options, env);
  const migrations = await readMigrations();
  const snapshot = inspectDatabase({}, sql => {
    // The CLI owns the read-only transaction and rejects explicit BEGIN/COMMIT.
    const statement = sql.replace(/^begin read only;\s*/i, '').replace(/\s*commit;\s*$/i, '');
    const result = execute(statement, ref, { readOnly: true });
    if (!Array.isArray(result.rows) || result.rows.length !== 1) throw new SetupError('Unsupported inspection response.');
    return JSON.stringify(Object.values(result.rows[0])[0]);
  });
  const plan = planMigrations(migrations, snapshot);
  console.log(`Verified project: ${ref}; environment: ${options.environment}; applied: ${plan.applied.length}; pending: ${plan.pending.length}.`);
  for (const migration of plan.pending) console.log(`Pending: ${migration.filename}`);
  if (!options.apply) return plan;
  const previous = [...plan.applied];
  for (const migration of plan.pending) {
    execute(migrationTransaction(migration, previous, { sqlOnly: true }), ref, { readOnly: false });
    previous.push(migration);
    console.log(`Migration recorded: ${migration.filename}`);
  }
  console.log('Migration apply complete. No seed, payments, generation or fulfillment executed.');
  return plan;
}

if (isDirectExecution(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof SetupError ? error.message : 'Supabase CLI setup failed; raw output is suppressed.');
    process.exitCode = 1;
  });
}