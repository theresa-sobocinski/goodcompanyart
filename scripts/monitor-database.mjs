import { readFile } from 'node:fs/promises';
import dotenv from 'dotenv';
import { verifyEnvironment, readMigrations, SetupError, isDirectExecution } from './setup-supabase.mjs';
import { main as inspect, queryCli } from './setup-supabase-cli.mjs';

// Counts only: never job payloads, storage paths, Cron commands or Vault values.
export const healthSql = `select 'missing_rls' metric,count(*)::int value from pg_class
  where relnamespace='public'::regnamespace and relkind in ('r','p') and not relrowsecurity
union all select 'public_buckets',count(*)::int from storage.buckets where public
union all select 'stranded_uploads',count(*)::int from photo_upload_receipts
  where status='processing' and expires_at<now() and lease_until<now()
union all select 'generation_over_30m',count(*)::int from artworks
  where generation_status in ('queued','running') and updated_at<now()-interval '30 minutes'
union all select 'email_over_10m',count(*)::int from customer_communication_jobs
  where status in ('queued','retry','running') and next_attempt_at<now()-interval '10 minutes'
union all select 'email_terminal_or_review',count(*)::int from customer_communication_jobs
  where status in ('failed','bounced','complained','review')
union all select 'analytics_over_10m',count(*)::int from analytics_delivery_jobs
  where status in ('queued','running') and next_attempt_at<now()-interval '10 minutes'
union all select 'failed_webhooks',count(*)::int from webhook_events where status='failed'
union all select 'supplier_review',count(*)::int from print_fulfillments where status='supplier_review'
union all select 'scheduler_missing_or_inactive',2-count(*)::int from cron.job
  where active and jobname in ('companion-development-email-worker','companion-development-analytics-worker')
union all select 'scheduler_stale_sql',count(*)::int from cron.job j
  where j.jobname in ('companion-development-email-worker','companion-development-analytics-worker')
  and not exists(select 1 from cron.job_run_details r where r.jobid=j.jobid
    and r.status='succeeded' and r.start_time>now()-interval '5 minutes')
union all select 'scheduler_sql_failures_15m',count(*)::int from cron.job_run_details r join cron.job j using(jobid)
  where j.jobname in ('companion-development-email-worker','companion-development-analytics-worker')
    and r.status='failed' and r.start_time>now()-interval '15 minutes'
union all select 'http_errors_15m',count(*)::int from net._http_response
  where created>now()-interval '15 minutes' and (timed_out or status_code is null or status_code<200 or status_code>=300)
union all select 'http_missing_5m',case when exists(select 1 from net._http_response
  where created>now()-interval '5 minutes') then 0 else 1 end
union all select 'storage_bytes',coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$'
  then (metadata->>'size')::bigint else 0 end),0) from storage.objects`;

export function assessHealth(rows, pending = 0) {
  const expected = ['missing_rls','public_buckets','stranded_uploads','generation_over_30m','email_over_10m',
    'email_terminal_or_review','analytics_over_10m','failed_webhooks','supplier_review',
    'scheduler_missing_or_inactive','scheduler_stale_sql','scheduler_sql_failures_15m','http_errors_15m','http_missing_5m','storage_bytes'];
  if (!Array.isArray(rows) || rows.length !== expected.length || expected.some(key => rows.filter(r => r.metric === key).length !== 1)
    || rows.some(r => !Number.isSafeInteger(Number(r.value)) || Number(r.value) < 0)) throw new SetupError('Unsupported health response.');
  const metrics = Object.fromEntries(rows.map(r => [r.metric, Number(r.value)]));
  const alerts = rows.filter(r => r.metric !== 'storage_bytes' && Number(r.value) > 0).map(r => r.metric);
  if (pending > 0) alerts.push('pending_migrations');
  return { healthy: alerts.length === 0, metrics, pendingMigrations: pending, alerts,
    globalHttpOnly: true, idleWorkersHeartbeatVerified: false, notificationDelivered: false };
}

export async function main(args = process.argv.slice(2), env, execute = queryCli) {
  if (args.length !== 1 || args[0] !== '--development') throw new SetupError('Explicit --development target required; no writes supported.');
  env ||= dotenv.parse(await readFile('.env.local'));
  const ref = verifyEnvironment({ environment: 'development' }, env);
  const plan = await inspect(['--environment','development'], env, execute);
  const report = assessHealth(execute(healthSql, ref, { readOnly: true }).rows, plan.pending.length);
  if (plan.applied.length + plan.pending.length !== (await readMigrations()).length) throw new SetupError('Unexpected migration state.');
  console.log(JSON.stringify({ ...report, project: ref, checkedAt: new Date().toISOString(), hostedWrites: 0 }));
  return report;
}
if (isDirectExecution(import.meta.url)) main().then(report => { if (!report.healthy) process.exitCode = 2; }).catch(error => {
  console.error(error instanceof SetupError ? error.message : 'Database monitor failed; private details suppressed.');
  process.exitCode = 1;
});