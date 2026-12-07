import { createClient } from '@supabase/supabase-js';
import { integrationAllowed, stripeReady } from '../environment.mjs';
import { analyticsConfiguration } from '../analytics.mjs';
import { inspectDatabase, isDirectExecution, loadServerEnvironment, parseArguments,
  planMigrations, prepareConnection, readMigrations, verifyEnvironment } from './setup-supabase.mjs';

const variableNames = [
  'APP_ENV', 'SUPABASE_ENV', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_PROJECT_REF', 'SUPABASE_PRODUCTION_PROJECT_REF', 'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_DB_URL', 'PGSERVICE', 'PGSERVICEFILE',
  'PGHOST', 'PGUSER', 'PGDATABASE', 'PGPORT', 'PGPASSWORD', 'PGSSLMODE',
  'OPENAI_API_KEY', 'OPENAI_ENV', 'GENERATION_ENABLED', 'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET', 'STRIPE_ALLOW_LIVE_PAYMENTS', 'ARTELO_API_KEY',
  'ARTELO_MODE', 'FULFILLMENT_MODE', 'PRODUCTION_FULFILLMENT_ENABLED', 'ARTELO_PHYSICAL_QA_APPROVED',
  'ANALYTICS_ENABLED', 'POSTHOG_ENV', 'POSTHOG_PROJECT_KEY', 'POSTHOG_HOST', 'POSTHOG_PRODUCTION_PROJECT_KEY',
  'META_ENABLED', 'META_ENV', 'META_PIXEL_ID', 'META_PRODUCTION_PIXEL_ID', 'META_ACCESS_TOKEN', 'META_TEST_EVENT_CODE',
  'OPERATIONS_ADMIN_USER_IDS', 'OPERATIONS_ARTELO_FINANCE_MAPPING', 'COMMUNICATIONS_MODE', 'RESEND_API_KEY',
  'RESEND_FROM_EMAIL', 'RESEND_WEBHOOK_SECRET', 'RESEND_DOMAIN_VERIFIED', 'COMMUNICATIONS_OWNER_EMAIL',
];

export function configurationReport(env) {
  return {
    variables: Object.fromEntries(variableNames.map(name => [name, env[name] ? 'configured' : 'missing'])),
    integrations: {
      supabaseClientConfigured: Boolean(env.SUPABASE_URL && (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY)),
      databaseConnectionConfigured: Boolean(env.SUPABASE_DB_URL || env.PGHOST || env.PGSERVICE),
      generationAllowed: integrationAllowed('generation', env),
      generationCredentialConfigured: Boolean(env.OPENAI_API_KEY),
      paymentsAllowed: integrationAllowed('payments', env),
      stripeReady: stripeReady(env),
      fulfillmentAllowed: integrationAllowed('fulfillment', env),
      fulfillmentCredentialConfigured: Boolean(env.ARTELO_API_KEY),
      posthogEnabled: analyticsConfiguration(env).enabled,
      metaEnabled: analyticsConfiguration(env).metaEnabled,
      resendCredentialConfigured: Boolean(env.RESEND_API_KEY),
    },
  };
}

export function bucketStatuses(buckets) {
  return Object.fromEntries(['pet-photos', 'artworks'].map(name => {
    const bucket = buckets.find(bucket => bucket.id === name);
    return [name, !bucket ? 'missing' : bucket.public === false ? 'private' : 'unsafe'];
  }));
}

export async function checkConfiguration(env, dependencies = {}) {
  const report = configurationReport(env);
  const checks = { environment: 'invalid', storage: 'not-configured', migrations: 'not-configured' };
  let ref;
  try {
    ref = verifyEnvironment(parseArguments(['--environment', env.APP_ENV]), env);
    checks.environment = 'valid';
  } catch { return { ...report, checks }; }
  const migrations = await (dependencies.readMigrations || readMigrations)();
  let client;
  if (report.integrations.supabaseClientConfigured) {
    try {
      client = (dependencies.createClient || createClient)(env.SUPABASE_URL,
        env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY, {
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
          global: { fetch: (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(10000) }) },
        });
      const { data, error } = await client.storage.listBuckets();
      checks.storage = error || !Array.isArray(data) ? 'unavailable' : bucketStatuses(data);
    } catch { checks.storage = 'unavailable'; }
  }
  if (report.integrations.databaseConnectionConfigured) {
    try {
      const connection = await (dependencies.prepareConnection || prepareConnection)(env, ref);
      const snapshot = (dependencies.inspectDatabase || inspectDatabase)(connection);
      const plan = planMigrations(migrations, snapshot);
      checks.migrations = !snapshot.ledgerExists ? 'ledger-absent' : plan.pending.length ? 'pending' : 'verified';
    } catch { checks.migrations = 'unavailable-or-unverified'; }
  } else if (client) {
    // The managed migration schema normally is NOT exposed through PostgREST.
    // Attempt a read only; never change exposed schemas or create a privileged RPC.
    try {
      const { data, error } = await client.schema('supabase_migrations').from('schema_migrations').select('version,name,sha256');
      if (error || !Array.isArray(data) || data.length === 0) checks.migrations = 'unavailable-or-unverified';
      else checks.migrations = planMigrations(migrations, { ledgerExists: true, publicObjects: 0, applied: data }).pending.length ? 'pending' : 'verified';
    } catch { checks.migrations = 'unavailable-or-unverified'; }
  }
  return { ...report, checks };
}

export async function main(args = process.argv.slice(2), env) {
  if (args.length) throw new Error('Arguments are not accepted.');
  env ||= await loadServerEnvironment();
  const report = await checkConfiguration(env);
  // Only allowlisted variable names, statuses and booleans are returned/logged.
  console.log(JSON.stringify(report, null, 2));
  if (report.checks.environment !== 'valid' || report.checks.migrations !== 'verified' ||
      typeof report.checks.storage !== 'object' || Object.values(report.checks.storage).some(status => status !== 'private')) {
    process.exitCode = 1;
  }
  return report;
}

if (isDirectExecution(import.meta.url)) {
  main().catch(() => {
    console.error('Configuration check failed; raw error details are suppressed.');
    process.exitCode = 1;
  });
}