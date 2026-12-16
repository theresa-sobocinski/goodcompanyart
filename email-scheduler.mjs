import { createHash, timingSafeEqual } from 'node:crypto';
import { assertSupabaseEnvironment } from './environment.mjs';
import { communicationsPolicy } from './customer-communications.mjs';
import { runCommunicationsWorkerOnce } from './operations-worker.mjs';

// One job per invocation leaves room inside the existing 60-second catchall.
export const EMAIL_WORKER_MAX_JOBS = 1;
const PATH = '/api/internal/email-worker';

function validSecret(secret) {
  // Canonical printable ASCII tokens: no whitespace, ambiguous encoding or headers.
  return typeof secret === 'string' && /^[\x21-\x7e]{32,512}$/.test(secret);
}

function authorized(header, secret) {
  if (typeof header !== 'string' || header.length > 1024) return false;
  const digest = value => createHash('sha256').update(value, 'utf8').digest();
  // Fixed-length digests permit constant-time comparison even for unequal tokens.
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}

function send(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...(status === 405 ? { allow: 'GET' } : {}),
  });
  response.end(JSON.stringify(body));
}

async function loadEmailClient(env, fetch) {
  const { createClient } = await import('@supabase/supabase-js');
  return createClient(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch },
    });
}

/** Email-only, awaited work. Database leases, not process-local locks, fence overlaps. */
export async function handleEmailScheduler(request, response, url, {
  env = process.env, client, loadClient = loadEmailClient,
  runWorker = runCommunicationsWorkerOnce, fetch: transport = globalThis.fetch,
} = {}) {
  if (url.pathname !== PATH) return false;
  if (request.method !== 'GET') {
    send(response, 405, { error: 'method_not_allowed' });
    return true;
  }
  if (!validSecret(env.CRON_SECRET)) {
    send(response, 503, { error: 'email_worker_unavailable' });
    return true;
  }
  if (!authorized(request.headers?.authorization, env.CRON_SECRET)) {
    send(response, 401, { error: 'unauthorized' });
    return true;
  }
  const live = env.COMMUNICATIONS_MODE === 'production';
  const probe = live ? env.RESEND_FROM_EMAIL
    : env.RESEND_TEST_RECIPIENT || String(env.RESEND_SANDBOX_RECIPIENTS || '').split(',')[0]?.trim();
  if (env.EMAIL_WORKER_ENABLED !== 'true' || !communicationsPolicy(env, probe, live)) {
    send(response, 200, { ok: true, disabled: true, processed: 0 });
    return true;
  }
  try {
    // Must precede client construction and every claim, including injected workers.
    assertSupabaseEnvironment(env);
    if (!(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL)
      || !(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY)) throw new Error();
    // Bound both database and provider I/O. No detached timeout race or background send.
    const deadline = AbortSignal.timeout(40_000);
    const fetch = (target, options = {}) => transport(target, { ...options,
      signal: AbortSignal.any([deadline, AbortSignal.timeout(10_000),
        ...(options.signal ? [options.signal] : [])]),
    });
    const emailClient = client || await loadClient(env, fetch);
    const result = await runWorker({ client: emailClient, env, fetch, maxJobs: EMAIL_WORKER_MAX_JOBS });
    if (typeof result?.disabled !== 'boolean' || !Number.isInteger(result.processed)
      || result.processed < 0 || result.processed > EMAIL_WORKER_MAX_JOBS) throw new Error();
    send(response, 200, { ok: true, disabled: result.disabled, processed: result.processed });
  } catch {
    // Never expose recipients, payloads, provider responses, credentials or raw errors.
    send(response, 503, { error: 'email_worker_unavailable' });
  }
  return true;
}