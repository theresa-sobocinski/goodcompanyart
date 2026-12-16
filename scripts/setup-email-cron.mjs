import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { queryCli } from './setup-supabase-cli.mjs';
import { loadServerEnvironment, verifyEnvironment, SetupError } from './setup-supabase.mjs';

// Development only. No secrets in arguments, output, source or cron command.
// Start paused; activation is a separate action after hosted inbox validation.
try {
  if (process.argv.slice(2).join(' ') !== '--configure-development') throw new SetupError('Explicit development configuration required.');
  const env = await loadServerEnvironment();
  const ref = verifyEnvironment({ environment: 'development' }, env);
  if (ref !== 'navlopvvtvpgbxhcdjyk') throw new SetupError('Unexpected development project.');
  const existing = queryCli("select count(*)::integer n from vault.secrets where name='companion_email_cron_secret'", ref);
  if (existing.rows?.[0]?.n !== 0) throw new SetupError('Cron secret already configured; do not rotate blindly.');
  const secret = randomBytes(32).toString('hex');
  const configured = spawnSync('npx', ['--yes', 'vercel', 'env', 'add', 'CRON_SECRET', '--environment', 'production',
    '--project', 'goodcompanyart', '--scope', 'wallace-2f6b', '--sensitive', '--force', '--yes'], { input: secret, encoding: 'utf8' });
  if (configured.status !== 0) throw new SetupError('Hosted cron secret configuration failed; details suppressed.');
  queryCli(`begin;
    create extension if not exists pg_cron;
    create extension if not exists pg_net;
    select vault.create_secret('${secret}', 'companion_email_cron_secret', 'Dedicated development email-worker authentication');
    select cron.schedule('companion-development-email-worker','* * * * *', $command$
      select net.http_get(
        url := 'https://thecompanionpiece.com/api/internal/email-worker',
        headers := jsonb_build_object('Authorization','Bearer ' ||
          (select decrypted_secret from vault.decrypted_secrets where name='companion_email_cron_secret')),
        timeout_milliseconds := 50000
      );
    $command$);
    select cron.alter_job((select jobid from cron.job where jobname='companion-development-email-worker'), active := false);
    commit;`, ref, { readOnly: false });
  const status = queryCli("select jobname,schedule,active from cron.job where jobname='companion-development-email-worker'", ref);
  console.log(JSON.stringify({ project: ref, secretStored: true, cron: status.rows, redeployRequired: true }));
} catch (error) {
  console.error(error instanceof SetupError ? error.message : 'Cron setup failed; private details suppressed.');
  process.exitCode = 1;
}