import { createHash, timingSafeEqual } from 'node:crypto';
import { assertSupabaseEnvironment } from './environment.mjs';
import { analyticsConfiguration, runAnalyticsWorkerOnce } from './analytics.mjs';

export const ANALYTICS_WORKER_MAX_JOBS = 3;
const PATH = '/api/internal/analytics-worker';

function send(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', ...(status === 405 ? { allow: 'GET' } : {}),
  });
  response.end(JSON.stringify(body));
}

async function loadAnalyticsClient(env, fetch) {
  const { createClient } = await import('@supabase/supabase-js');
  return createClient(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }, global: { fetch },
    });
}

/** Await a bounded batch; persisted leases fence overlapping scheduled requests. */
export async function handleAnalyticsScheduler(request, response, url, {
  env = process.env, client, loadClient = loadAnalyticsClient,
  runWorker = runAnalyticsWorkerOnce, fetch: transport = globalThis.fetch,
} = {}) {
  if (url.pathname !== PATH) return false;
  if (request.method !== 'GET') {
    send(response, 405, { error: 'method_not_allowed' }); return true;
  }
  if (typeof env.CRON_SECRET !== 'string' || !/^[\x21-\x7e]{32,512}$/.test(env.CRON_SECRET)) {
    send(response, 503, { error: 'analytics_worker_unavailable' }); return true;
  }
  const header = request.headers?.authorization;
  const digest = value => createHash('sha256').update(value, 'utf8').digest();
  if (typeof header !== 'string' || header.length > 1024
    || !timingSafeEqual(digest(header), digest(`Bearer ${env.CRON_SECRET}`))) {
    send(response, 401, { error: 'unauthorized' }); return true;
  }
  const config = analyticsConfiguration(env);
  if (env.ANALYTICS_WORKER_ENABLED !== 'true' || (!config.enabled && !config.metaCapiEnabled)) {
    send(response, 200, { ok: true, disabled: true, processed: 0 }); return true;
  }
  try {
    assertSupabaseEnvironment(env);
    if (!(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL)
      || !(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY)) throw new Error();
    const deadline = AbortSignal.timeout(40_000);
    const fetch = (target, options = {}) => transport(target, { ...options,
      signal: AbortSignal.any([deadline, AbortSignal.timeout(10_000),
        ...(options.signal ? [options.signal] : [])]),
    });
    const analyticsClient = client || await loadClient(env, fetch);
    const result = await runWorker({ client: analyticsClient, env, fetch, maxJobs: ANALYTICS_WORKER_MAX_JOBS });
    if (typeof result?.disabled !== 'boolean' || !Number.isInteger(result.processed)
      || result.processed < 0 || result.processed > ANALYTICS_WORKER_MAX_JOBS) throw new Error();
    send(response, 200, { ok: true, disabled: result.disabled, processed: result.processed });
  } catch {
    send(response, 503, { error: 'analytics_worker_unavailable' });
  }
  return true;
}