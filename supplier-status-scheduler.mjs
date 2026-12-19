import { createHash, timingSafeEqual } from 'node:crypto';
import { assertSupabaseEnvironment } from './environment.mjs';
import { supplierTrackingConfiguration } from './supplier-lifecycle.mjs';
import { createArteloStatusClient } from './artelo.mjs';
import { runSupplierStatusWorkerOnce } from './supplier-status-worker.mjs';

// A few orders per call keeps each run well inside the 60-second catchall.
export const SUPPLIER_STATUS_MAX_ORDERS = 3;
const PATH = '/api/internal/supplier-status-worker';

function send(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', ...(status === 405 ? { allow: 'GET' } : {}),
  });
  response.end(JSON.stringify(body));
}

async function loadSupplierClient(env, fetch) {
  const { createClient } = await import('@supabase/supabase-js');
  return createClient(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }, global: { fetch },
    });
}

/** Scheduled, read-only Artelo tracking: shipped, tracking numbers, delivered. Never manufactures. */
export async function handleSupplierStatusScheduler(request, response, url, {
  env = process.env, client, loadClient = loadSupplierClient, supplier,
  runWorker = runSupplierStatusWorkerOnce, fetch: transport = globalThis.fetch,
} = {}) {
  if (url.pathname !== PATH) return false;
  if (request.method !== 'GET') {
    send(response, 405, { error: 'method_not_allowed' }); return true;
  }
  if (typeof env.CRON_SECRET !== 'string' || !/^[\x21-\x7e]{32,512}$/.test(env.CRON_SECRET)) {
    send(response, 503, { error: 'supplier_status_unavailable' }); return true;
  }
  const header = request.headers?.authorization;
  const digest = value => createHash('sha256').update(value, 'utf8').digest();
  if (typeof header !== 'string' || header.length > 1024
    || !timingSafeEqual(digest(header), digest(`Bearer ${env.CRON_SECRET}`))) {
    send(response, 401, { error: 'unauthorized' }); return true;
  }
  if (!supplierTrackingConfiguration(env).enabled) {
    send(response, 200, { ok: true, disabled: true, checked: 0 }); return true;
  }
  try {
    assertSupabaseEnvironment(env);
    if (!(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL)
      || !(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY)) throw new Error();
    const deadline = AbortSignal.timeout(45_000);
    const bounded = limit => (target, options = {}) => transport(target, { ...options,
      signal: AbortSignal.any([deadline, AbortSignal.timeout(limit),
        ...(options.signal ? [options.signal] : [])]),
    });
    const statusClient = client || await loadClient(env, bounded(10_000));
    const result = await runWorker({ client: statusClient, env, batchSize: SUPPLIER_STATUS_MAX_ORDERS,
      supplier: supplier || createArteloStatusClient(env, bounded(12_000)) });
    if (typeof result?.enabled !== 'boolean' || !Number.isInteger(result.checked)
      || result.checked < 0 || result.checked > SUPPLIER_STATUS_MAX_ORDERS) throw new Error();
    send(response, 200, { ok: true, disabled: !result.enabled, checked: result.checked, failed: result.failed || 0 });
  } catch {
    // Never expose order ids, provider responses, credentials or raw errors.
    send(response, 503, { error: 'supplier_status_unavailable' });
  }
  return true;
}
