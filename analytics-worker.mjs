import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { runAnalyticsWorkerOnce } from './analytics.mjs';
import { assertSupabaseEnvironment } from './environment.mjs';

export async function analyticsWorkerCli() {
  try {
    assertSupabaseEnvironment();
    const { createClient } = await import('@supabase/supabase-js');
    const client = createClient(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    console.log(JSON.stringify(await runAnalyticsWorkerOnce({ client })));
    return 0;
  } catch { console.error('Analytics delivery worker failed.'); return 1; }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await analyticsWorkerCli();