import { queryCli } from './setup-supabase-cli.mjs';
import { loadServerEnvironment, verifyEnvironment, SetupError } from './setup-supabase.mjs';

// Production only. Creates the email and Artelo status timers on the production database, PAUSED.
// The timer password is copied from the development database's vault inside this process, so the
// hosted CRON_SECRET does not change and nothing secret is printed, passed as an argument or saved.
// Vault refuses to decrypt in a read-only session, so that one select runs in a normal session.
// Usage: DOTENV_CONFIG_PATH=.env.production.local node scripts/setup-production-schedulers.mjs --configure-production
const DEVELOPMENT_REF = 'navlopvvtvpgbxhcdjyk';
const SITE = 'https://thecompanionpiece.com';
export const PRODUCTION_JOBS = [
  { name: 'companion-production-email-worker', schedule: '* * * * *', path: '/api/internal/email-worker' },
  { name: 'companion-production-supplier-status', schedule: '*/5 * * * *', path: '/api/internal/supplier-status-worker' },
];

export function schedulerSql(secret, jobs = PRODUCTION_JOBS) {
  if (!/^[\x21-\x7e]{32,512}$/.test(secret) || /['$\\]/.test(secret)) throw new SetupError('Timer secret has an unsupported format.');
  return `begin;
    create extension if not exists pg_cron;
    create extension if not exists pg_net;
    select vault.create_secret('${secret}', 'companion_email_cron_secret', 'Production worker timer authentication');
    ${jobs.map(job => `select cron.schedule('${job.name}','${job.schedule}', $command$
      select net.http_get(
        url := '${SITE}${job.path}',
        headers := jsonb_build_object('Authorization','Bearer ' ||
          (select decrypted_secret from vault.decrypted_secrets where name='companion_email_cron_secret')),
        timeout_milliseconds := 55000
      );
    $command$);
    select cron.alter_job((select jobid from cron.job where jobname='${job.name}'), active := false);`).join('\n    ')}
    commit;`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    if (process.argv.slice(2).join(' ') !== '--configure-production') throw new SetupError('Explicit --configure-production required.');
    const env = await loadServerEnvironment();
    const ref = verifyEnvironment({ environment: 'production' }, env);
    if (ref === DEVELOPMENT_REF) throw new SetupError('Refusing to treat the development project as production.');
    const existing = queryCli("select count(*)::integer n from vault.secrets where name='companion_email_cron_secret'", ref);
    if (existing.rows?.[0]?.n !== 0 && existing[0]?.n !== 0) throw new SetupError('Production timers already configured; nothing changed.');
    const source = queryCli("select decrypted_secret s from vault.decrypted_secrets where name='companion_email_cron_secret'", DEVELOPMENT_REF, { readOnly: false });
    const secret = (source.rows || source)?.[0]?.s;
    if (typeof secret !== 'string') throw new SetupError('Development timer secret not found; nothing changed.');
    queryCli(schedulerSql(secret), ref, { readOnly: false });
    const status = queryCli("select jobname,schedule,active from cron.job where jobname like 'companion-production-%' order by jobname", ref);
    console.log(JSON.stringify({ project: ref, secretStored: true, timers: status.rows || status, note: 'All timers are paused until launch.' }));
  } catch (error) {
    console.error(error instanceof SetupError ? error.message : 'Production timer setup failed; private details suppressed.');
    process.exitCode = 1;
  }
}
