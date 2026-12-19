import test from 'node:test';
import assert from 'node:assert/strict';
import { handleSupplierStatusScheduler, SUPPLIER_STATUS_MAX_ORDERS } from '../supplier-status-scheduler.mjs';

const secret = 'synthetic-supplier-cron-token-not-real';
const enabledEnv = { CRON_SECRET: secret, ARTELO_API_KEY: 'fixture', ARTELO_INTEGRATION_ID: 'fixture-integration',
  ARTELO_STATUS_SYNC_ENABLED: 'true', APP_ENV: 'production', SUPABASE_ENV: 'production', ARTELO_MODE: 'live',
  SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_SECRET_KEY: 'fixture' };
const disabledEnv = { ...enabledEnv, ARTELO_STATUS_SYNC_ENABLED: 'false' };
const noCall = () => assert.fail('No database, provider or worker call permitted');
async function invoke({ config = disabledEnv, method = 'GET', pathname = '/api/internal/supplier-status-worker',
  authorization = `Bearer ${secret}`, ...dependencies } = {}) {
  const response = { writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(body) { this.raw = body; this.body = JSON.parse(body); } };
  const handled = await handleSupplierStatusScheduler({ method, headers: { authorization } }, response,
    new URL(pathname, 'https://fixture.example.test'), { env: config, client: { rpc: noCall },
      loadClient: noCall, runWorker: noCall, supplier: { orderStatus: noCall }, fetch: noCall, ...dependencies });
  if (handled) assert.equal(response.headers['cache-control'], 'no-store');
  return { handled, ...response };
}

test('supplier status scheduler handles only its exact path and GET', async () => {
  for (const pathname of ['/api/internal/supplier-status-worker/', '/api/internal/email-worker', '/api/artelo/webhook']) {
    assert.equal((await invoke({ pathname })).handled, false);
  }
  for (const method of ['POST', 'HEAD']) {
    const result = await invoke({ method }); assert.equal(result.status, 405); assert.equal(result.headers.allow, 'GET');
  }
});

test('supplier status scheduler fails closed on bad secrets and unauthorized calls', async () => {
  for (const CRON_SECRET of [undefined, '', 'x'.repeat(31), `${secret}\n`]) {
    assert.equal((await invoke({ config: { ...disabledEnv, CRON_SECRET } })).status, 503);
  }
  for (const authorization of ['', 'Bearer wrong', `bearer ${secret}`, `Bearer ${secret} `]) {
    assert.equal((await invoke({ authorization })).status, 401);
  }
});

test('supplier status scheduler does nothing while status sync is switched off', async () => {
  for (const config of [disabledEnv, { ...enabledEnv, APP_ENV: 'development' }, { ...enabledEnv, ARTELO_MODE: 'off' }]) {
    const result = await invoke({ config });
    assert.equal(result.status, 200); assert.deepEqual(result.body, { ok: true, disabled: true, checked: 0 });
  }
});

test('supplier status scheduler runs a bounded batch and hides errors', async () => {
  let seen;
  const ok = await invoke({ config: enabledEnv, runWorker: async args => { seen = args; return { enabled: true, checked: 2, failed: 1 }; } });
  assert.equal(ok.status, 200); assert.deepEqual(ok.body, { ok: true, disabled: false, checked: 2, failed: 1 });
  assert.equal(seen.batchSize, SUPPLIER_STATUS_MAX_ORDERS);
  const bad = await invoke({ config: enabledEnv, runWorker: async () => { throw new Error('order 123 secret detail'); } });
  assert.equal(bad.status, 503); assert.equal(bad.raw.includes('123'), false);
  const odd = await invoke({ config: enabledEnv, runWorker: async () => ({ enabled: true, checked: 99 }) });
  assert.equal(odd.status, 503);
});

test('production timer setup creates paused jobs and rejects unsafe secrets', async () => {
  const { schedulerSql, PRODUCTION_JOBS } = await import('../scripts/setup-production-schedulers.mjs');
  const sql = schedulerSql('a'.repeat(64));
  for (const job of PRODUCTION_JOBS) {
    assert.ok(sql.includes(`cron.schedule('${job.name}'`));
    assert.ok(sql.includes(`jobname='${job.name}'), active := false`));
  }
  assert.ok(sql.includes('https://thecompanionpiece.com/api/internal/supplier-status-worker'));
  for (const bad of ['short', "x'".repeat(20), 'a$'.repeat(20)]) assert.throws(() => schedulerSql(bad));
});
