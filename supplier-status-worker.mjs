import { pathToFileURL } from 'node:url';
import { supplierTrackingConfiguration, normalizeArteloStatus } from './supplier-lifecycle.mjs';
import { createArteloStatusClient } from './artelo.mjs';
import { assertSupabaseEnvironment } from './environment.mjs';

export async function runSupplierStatusWorkerOnce({client,env=process.env,supplier,batchSize=10,clock=()=>new Date()}={}) {
  if (!Number.isInteger(batchSize) || batchSize<1 || batchSize>25) throw new Error('supplier_invalid_batch');
  const config = supplierTrackingConfiguration(env);
  if (!config.enabled) return {enabled:false,checked:0,failed:0};
  assertSupabaseEnvironment(env);
  supplier ||= createArteloStatusClient(env);
  if (!client || supplier.mock) throw new Error('supplier_status_configuration_invalid');
  const rpc = async (name,args) => { const result=await client.rpc(name,args); if(result.error) throw new Error('supplier_database_unavailable'); return result.data; };
  let checked=0, failed=0;
  for(let i=0;i<batchSize;i++) {
    // Claim one at a time so slow requests cannot expire other orders' leases.
    const rows=await rpc('supplier_claim_status',{integration:env.ARTELO_INTEGRATION_ID,live:config.live,batch_size:1});
    if(!Array.isArray(rows) || rows.length>1) throw new Error('supplier_invalid_claim');
    if(!rows.length) break;
    const row=rows[0], observedAt=clock().toISOString(); let snapshot=null, bad=false, retryAfter=0;
    try { snapshot=normalizeArteloStatus(await supplier.orderStatus(row.supplierOrderId),{...row,integration:env.ARTELO_INTEGRATION_ID}); }
    catch (error) { bad=true; failed++; retryAfter=Number.isFinite(error.retryAfter) ? Math.min(86400,Math.max(0,Math.ceil(error.retryAfter))) : 0; }
    await rpc('supplier_finish_status',{order_uuid:row.orderId,token:row.token,integration:env.ARTELO_INTEGRATION_ID,live:config.live,observed_at:observedAt,result:snapshot,failed:bad,retry_after_seconds:retryAfter});
    checked++;
  }
  return {enabled:true,checked,failed};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const {config}=await import('dotenv');config({path:process.env.DOTENV_CONFIG_PATH || '.env',quiet:true});
    const {createClient}=await import('@supabase/supabase-js');
    const env=process.env, enabled=supplierTrackingConfiguration(env).enabled;
    const client=enabled ? createClient(env.SUPABASE_URL,env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}}) : undefined;
    console.log(JSON.stringify(await runSupplierStatusWorkerOnce({client,env})));
  } catch { console.error('Supplier status worker failed; private provider/database details suppressed.');process.exitCode=1; }
}