import test from 'node:test';
import assert from 'node:assert/strict';
import { privateConnection } from '../scripts/backup-database.mjs';
import { assessHealth, healthSql, main } from '../scripts/monitor-database.mjs';

const ref = 'verifiedproject';
const plan = (host = `db.${ref}.supabase.co`, user = 'postgres') =>
  `export PGHOST="${host}"\nexport PGPORT="5432"\nexport PGUSER="${user}"\nexport PGPASSWORD="synthetic-only"\nexport PGDATABASE="postgres"`;
test('private backup parser requires exact hosted project or project-qualified session pooler', () => {
  assert.equal(privateConnection(plan(), ref).PGHOST, `db.${ref}.supabase.co`);
  assert.equal(privateConnection(plan('aws-0-us-west-2.pooler.supabase.com', `postgres.${ref}`), ref).PGUSER, `postgres.${ref}`);
  for (const text of [plan('db.other.supabase.co'),plan('aws-0-us-west-2.pooler.supabase.com','postgres.other'),
    plan().replace('5432','6543'),plan().replace('PGDATABASE="postgres"','PGDATABASE="other"'),
    plan()+'\nexport PGUSER="duplicate"',plan().replace('synthetic-only','$EXPANSION'),plan().replace('synthetic-only','`command`'),
    plan().replace('synthetic-only','unsafe\\encoding'), '']) assert.throws(() => privateConnection(text,ref));
});
test('private backup connection cannot inherit libpq service/host/options overrides', () => {
  const keys=['PGSERVICE','PGSERVICEFILE','PGHOSTADDR','PGOPTIONS','PGPASSFILE'];
  const old=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  try {
    for(const k of keys)process.env[k]='unsafe-synthetic';
    const c=privateConnection(plan(),ref);
    for(const k of keys)assert.equal(c[k],undefined);
    assert.equal(c.PGSSLMODE,'require');
  } finally {for(const k of keys)if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];}
});
const metrics=['missing_rls','public_buckets','stranded_uploads','generation_over_30m','email_over_10m',
  'email_terminal_or_review','analytics_over_10m','failed_webhooks','supplier_review','scheduler_missing_or_inactive',
  'scheduler_stale_sql','scheduler_sql_failures_15m','http_errors_15m','http_missing_5m','storage_bytes'];
const rows=()=>metrics.map(metric=>({metric,value:metric==='storage_bytes'?79783617:0}));
test('monitor raises bounded queue/privacy/scheduler alerts but never claims external delivery or idle heartbeat', () => {
  assert.equal(assessHealth(rows()).healthy,true);
  const bad=rows();bad.find(r=>r.metric==='stranded_uploads').value=1;
  const report=assessHealth(bad,1);
  assert.equal(report.healthy,false);assert.deepEqual(report.alerts,['stranded_uploads','pending_migrations']);
  assert.equal(report.notificationDelivered,false);assert.equal(report.idleWorkersHeartbeatVerified,false);
  for(const badRows of [[],rows().slice(1),[...rows(),rows()[0]],rows().map(r=>({...r,value:-1}))])assert.throws(()=>assessHealth(badRows));
  assert.doesNotMatch(healthSql,/cron\.job\.command|decrypted_secrets|request_payload|\bdelete\b|\binsert\b|\bupdate\b/i);
});
test('monitor refuses implicit and production targets before querying', async () => {
  for(const args of [[],['--production'],['--development','--apply']])await assert.rejects(main(args,{},()=>assert.fail('No query expected')));
});