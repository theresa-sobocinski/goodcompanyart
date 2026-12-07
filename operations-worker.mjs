import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { buildCommunication, communicationsPolicy, communicationsRpc, sendCommunication } from './customer-communications.mjs';
import { reconcileOperations, operationsMode } from './operations-finance.mjs';
import { assertStripeEnvironment, assertSupabaseEnvironment } from './environment.mjs';

export async function runCommunicationsWorkerOnce({ client, env = process.env, fetch, maxJobs = 10 } = {}) {
  if (!client) throw new Error('communications_client_required');
  if (!['sandbox', 'production'].includes(env.COMMUNICATIONS_MODE)) return { disabled: true, processed: 0 };
  if (!Number.isInteger(maxJobs) || maxJobs < 1 || maxJobs > 100) throw new Error('communications_batch_invalid');
  const live = env.COMMUNICATIONS_MODE === 'production';
  // Refuse claims at all when deployment/sender approvals fail.
  const probe = live ? env.RESEND_FROM_EMAIL : String(env.RESEND_SANDBOX_RECIPIENTS || '').split(',')[0]?.trim();
  if (!communicationsPolicy(env, probe, live)) return { disabled: true, processed: 0 };
  if (communicationsPolicy(env, env.COMMUNICATIONS_OWNER_EMAIL, live)) {
    await communicationsRpc(client, 'communications_queue_alerts', { owner_email: env.COMMUNICATIONS_OWNER_EMAIL, send_live: live });
  }
  let processed = 0;
  for (; processed < maxJobs; processed++) {
    const rows = await communicationsRpc(client, 'communications_claim', { send_live: live });
    const job = rows?.[0];
    if (!job) break;
    let result;
    if (!communicationsPolicy(env, job.recipient, job.livemode)) result = { outcome: 'review', failure: 'recipient_not_approved' };
    else {
      let payload;
      try { payload = job.request_payload || buildCommunication(job, env); }
      catch { result = { outcome: 'review', failure: 'template_configuration_invalid' }; }
      if (!result) {
        const begun = await communicationsRpc(client, 'communications_begin_send', { job_uuid: job.id, fence: job.lease_token, payload });
        if (!begun?.[0]) continue;
        result = await sendCommunication(begun[0], { env, fetch });
      }
    }
    await communicationsRpc(client, 'communications_finish', { job_uuid: job.id, fence: job.lease_token,
      result: result.outcome, provider_id: result.providerId || null, failure_code: result.failure || null });
  }
  return { disabled: false, processed };
}

/** One bounded finance page and communication batch; never starts the server. */
export async function runOperationsWorkerOnce({ client, stripe, artelo, env = process.env, reconcile = reconcileOperations, limit = 20, ...options } = {}) {
  if (!client) throw new Error('operations_client_required');
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('operations_batch_invalid');
  if (options.maxJobs !== undefined && (!Number.isInteger(options.maxJobs) || options.maxJobs < 1 || options.maxJobs > 100)) throw new Error('communications_batch_invalid');
  const finance = await reconcile({ client, stripe, artelo, env, limit });
  const communications = await runCommunicationsWorkerOnce({ client, env, ...options });
  return { finance, communications };
}

async function loadOperationsClients(env) {
  const [{ createClient }, { default: Stripe }, { createArteloClient }] = await Promise.all([
    import('@supabase/supabase-js'), import('stripe'), import('./artelo.mjs'),
  ]);
  return {
    client: createClient(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY,
      { auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: (url, options) => globalThis.fetch(url, { ...options, signal: AbortSignal.timeout(30_000) }) } }),
    stripe: env.STRIPE_SECRET_KEY ? new Stripe(env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2, timeout: 30_000 }) : null,
    artelo: createArteloClient(env.ARTELO_API_KEY),
  };
}

// Injectable loader/log sinks let local tests exercise CLI behavior without credentials or network calls.
export async function runOperationsWorkerCli({ env = process.env, loadClients = loadOperationsClients, log = console.log, error = console.error } = {}) {
  try {
    assertSupabaseEnvironment(env);
    assertStripeEnvironment(env);
    if (!(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL) || !(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY)) throw new Error('operations_client_required');
    const clients = await loadClients(env);
    // The scheduled CLI refreshes the complete incident snapshot before the
    // bounded finance sweep/email batch. Injected worker unit calls stay unchanged.
    await communicationsRpc(clients.client, 'operations_refresh_alerts', { live: operationsMode(env) });
    const result = await runOperationsWorkerOnce({ ...clients, env });
    log(JSON.stringify({ financeProcessed: result.finance.processed, financeBusy: result.finance.busy,
      financeComplete: result.finance.complete === true, processed: result.communications.processed, disabled: result.communications.disabled }));
    return 0;
  } catch {
    error('Operations worker failed.');
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runOperationsWorkerCli();
}