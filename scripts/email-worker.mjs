import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';
import { assertSupabaseEnvironment } from '../environment.mjs';
import { runCommunicationsWorkerOnce } from '../operations-worker.mjs';

// Schedule frequently. A bounded email-only batch never reconciles finances or
// calls Artelo. Lease fencing and durable requests handle overlapping schedules.
try {
  assertSupabaseEnvironment(process.env);
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error();
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(30_000) }) } });
  const result = await runCommunicationsWorkerOnce({ client });
  console.log(JSON.stringify(result));
} catch {
  console.error('Email worker failed. Check server-side configuration.');
  process.exitCode = 1;
}