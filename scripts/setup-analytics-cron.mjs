import { queryCli } from './setup-supabase-cli.mjs';
import { loadServerEnvironment, verifyEnvironment, SetupError } from './setup-supabase.mjs';

// Reuse the existing vault-backed CRON_SECRET; never read or rotate its value.
try {
  const action = process.argv.slice(2).join(' ');
  if (!['--configure-development', '--activate-development'].includes(action)) {
    throw new SetupError('Explicit development configuration or activation required.');
  }
  const env = await loadServerEnvironment();
  const ref = verifyEnvironment({ environment: 'development' }, env);
  if (ref !== 'navlopvvtvpgbxhcdjyk') throw new SetupError('Unexpected development project.');
  const ready = queryCli(`select
    (select count(*)::integer from vault.secrets where name='companion_email_cron_secret') as secrets,
    to_regprocedure('public.analytics_claim(text)') is not null as analytics_ready,
    (select count(*)::integer from cron.job where jobname='companion-development-analytics-worker') as jobs`, ref).rows?.[0];
  if (ready?.secrets !== 1 || ready.analytics_ready !== true) throw new SetupError('Analytics cron prerequisites unavailable.');
  if (action === '--configure-development') {
    if (ready.jobs !== 0) throw new SetupError('Analytics cron already exists; no schedule was overwritten.');
    queryCli(`begin;
      select cron.schedule('companion-development-analytics-worker', '* * * * *', $command$
        select net.http_get(
          url := 'https://thecompanionpiece.com/api/internal/analytics-worker',
          headers := jsonb_build_object('Authorization', 'Bearer ' ||
            (select decrypted_secret from vault.decrypted_secrets where name='companion_email_cron_secret')),
          timeout_milliseconds := 50000
        );
      $command$);
      select cron.alter_job((select jobid from cron.job where jobname='companion-development-analytics-worker'), active := false);
      commit;`, ref, { readOnly: false });
  } else {
    const response = await fetch('https://thecompanionpiece.com/api/analytics/config', { signal: AbortSignal.timeout(10000) });
    const config = await response.json();
    const metaReady = config.metaCapiEnabled === true && config.metaEnabled === true &&
      config.metaEnvironment === 'production' && config.metaOrigin === 'https://thecompanionpiece.com';
    if (!response.ok || (!config.enabled && !metaReady) || config.environment !== 'development'
      || (config.metaEnabled && !metaReady) || config.recordingsEnabled || ready.jobs !== 1) {
      throw new SetupError('Verify deployed isolated PostHog/Meta delivery configuration before activation.');
    }
    queryCli(`select cron.alter_job((select jobid from cron.job where jobname='companion-development-analytics-worker'), active := true)`, ref, { readOnly: false });
  }
  console.log(JSON.stringify({ project: ref, cron: queryCli(
    "select jobname,schedule,active from cron.job where jobname='companion-development-analytics-worker'", ref).rows }));
} catch (error) {
  console.error(error instanceof SetupError ? error.message : 'Analytics cron setup failed; private details suppressed.');
  process.exitCode = 1;
}