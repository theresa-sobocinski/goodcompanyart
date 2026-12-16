import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { communicationsPolicy } from '../customer-communications.mjs';
import { runCommunicationsWorkerOnce } from '../operations-worker.mjs';
import { assertSupabaseEnvironment } from '../environment.mjs';

// Usage: node scripts/send-test-email.mjs --send-queued
// Explicit opt-in processes at most ONE existing sandbox queue job. It does not
// enqueue fixtures, select a kind, redirect a real recipient, or call Resend
// directly. The durable queue owns the persisted payload/idempotency key and
// retry window; EMAIL_TEST_RUN_ID is not used and no fresh key is minted.
// A claim can move a non-approved job to review, but cannot send it. Run only
// against the approved sandbox queue. "processed" does not mean delivered.
// Synthetic template sends are unsupported without a separate durable enqueue
// API/migration. Use preview-emails for all three synthetic templates instead.
async function loadClient(env) {
  assertSupabaseEnvironment(env);
  const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('test_queue_configuration_required');
  const { createClient } = await import('@supabase/supabase-js');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, options) => globalThis.fetch(url, { ...options, signal: AbortSignal.timeout(30_000) }) } });
}

export async function runSendTestEmailCli({ args = process.argv.slice(2), env = process.env,
  load = loadClient, worker = runCommunicationsWorkerOnce, log = console.log, error = console.error } = {}) {
  if (args.length !== 1 || args[0] !== '--send-queued') {
    error('Usage: --send-queued only. Sends the next approved existing sandbox job; synthetic sample sends and kind selection are unsupported.');
    return 1;
  }
  try {
    const validEmail = value => typeof value === 'string' && value.length <= 254 && /^[^\s@<>\x00-\x1f]+@[^\s@<>\x00-\x1f]+\.[^\s@<>\x00-\x1f]+$/.test(value);
    if (env.COMMUNICATIONS_MODE !== 'sandbox' || !validEmail(env.RESEND_TEST_RECIPIENT)
      || !validEmail(env.RESEND_REPLY_TO_EMAIL) || !validEmail(env.COMMERCE_SUPPORT_EMAIL || env.RESEND_REPLY_TO_EMAIL)
      || !communicationsPolicy(env, env.RESEND_TEST_RECIPIENT, false)) throw new Error();
    // Narrow all queue policy probes to the explicit test recipient; suppress
    // automatic owner-alert enqueueing in this isolated one-job command.
    const isolated = { ...env, RESEND_SANDBOX_RECIPIENTS: env.RESEND_TEST_RECIPIENT, COMMUNICATIONS_OWNER_EMAIL: '' };
    const client = await load(isolated);
    const result = await worker({ client, env: isolated, maxJobs: 1 });
    if (result.disabled || !Number.isInteger(result.processed) || result.processed < 0 || result.processed > 1) throw new Error();
    log(JSON.stringify({ processed: result.processed, delivered: 'not_asserted' }));
    return 0;
  } catch {
    error('Sandbox queued-email command failed. Check approved test recipient, sender/reply-to, and durable queue configuration.');
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runSendTestEmailCli();
}