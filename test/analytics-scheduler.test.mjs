import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { handleAnalyticsScheduler, ANALYTICS_WORKER_MAX_JOBS } from '../analytics-scheduler.mjs';

const secret = 'synthetic-analytics-cron-token-not-real';
const env = { CRON_SECRET: secret, ANALYTICS_WORKER_ENABLED: 'true', ANALYTICS_ENABLED: 'true',
  APP_ENV: 'test', POSTHOG_ENV: 'test', POSTHOG_PROJECT_KEY: 'fixture-development',
  POSTHOG_PRODUCTION_PROJECT_KEY: 'fixture-production', POSTHOG_HOST: 'https://us.i.posthog.com',
  SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_SECRET_KEY: 'fixture' };
const noCall = () => assert.fail('No database, provider or worker call permitted');
async function invoke({ config = env, method = 'GET', pathname = '/api/internal/analytics-worker',
  authorization = `Bearer ${secret}`, ...dependencies } = {}) {
  const response = { writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(body) { this.raw = body; this.body = JSON.parse(body); } };
  const handled = await handleAnalyticsScheduler({ method, headers: { authorization } }, response,
    new URL(pathname, 'https://fixture.example.test'), { env: config, client: { rpc: noCall },
      loadClient: noCall, runWorker: noCall, fetch: noCall, ...dependencies });
  if (handled) assert.equal(response.headers['cache-control'], 'no-store');
  return { handled, ...response };
}

test('analytics scheduler handles only exact path and GET', async () => {
  for (const pathname of ['/api/internal/analytics-worker/', '/api/internal/email-worker', '/api/health']) {
    assert.equal((await invoke({ pathname })).handled, false);
  }
  for (const method of ['POST', 'HEAD', 'PUT']) {
    const result = await invoke({ method }); assert.equal(result.status, 405); assert.equal(result.headers.allow, 'GET');
  }
});

test('analytics scheduler fails closed for invalid secrets and unauthorized requests', async () => {
  for (const CRON_SECRET of [undefined, '', 'x'.repeat(31), 'x'.repeat(513), ' '.repeat(32), `${secret}\n`, 'é'.repeat(32)]) {
    assert.equal((await invoke({ config: { ...env, CRON_SECRET } })).status, 503);
  }
  for (const authorization of ['', 'Bearer wrong', `bearer ${secret}`, `Bearer ${secret} `, ['Bearer fixture'], 'x'.repeat(1025)]) {
    assert.equal((await invoke({ authorization })).status, 401);
  }
});

test('analytics scheduler defaults off and enforces project and sandbox isolation', async () => {
  for (const overrides of [{ ANALYTICS_WORKER_ENABLED: undefined }, { ANALYTICS_WORKER_ENABLED: 'TRUE' },
    { ANALYTICS_ENABLED: 'false' }, { POSTHOG_ENV: 'production' }, { STRIPE_SANDBOX_TEST_MODE: 'true' },
    { POSTHOG_PRODUCTION_PROJECT_KEY: env.POSTHOG_PROJECT_KEY }]) {
    const result = await invoke({ config: { ...env, ...overrides } });
    assert.deepEqual(result.body, { ok: true, disabled: true, processed: 0 });
  }
});

test('analytics scheduler validates database binding before constructing dependencies', async () => {
  for (const overrides of [{ SUPABASE_URL: '' }, { SUPABASE_SECRET_KEY: '' }, { SUPABASE_ENV: 'production' },
    { APP_ENV: 'preview', POSTHOG_ENV: 'preview', VERCEL_ENV: 'preview', SUPABASE_ENV: 'production' }]) {
    assert.equal((await invoke({ config: { ...env, ...overrides } })).status, 503);
  }
});

test('analytics scheduler awaits a bounded batch and only returns aggregate counts', async () => {
  const client = { rpc: noCall }; let worked = 0;
  const result = await invoke({ client: undefined,
    loadClient: async (config, fetch) => { assert.equal(config, env); assert.equal(typeof fetch, 'function'); return client; },
    runWorker: async options => {
      worked++; assert.equal(options.client, client); assert.equal(options.env, env);
      assert.equal(options.maxJobs, ANALYTICS_WORKER_MAX_JOBS); assert.equal(options.maxJobs, 3);
      return { disabled: false, processed: 2, payload: 'private', projectKey: 'private' };
    },
  });
  assert.equal(worked, 1); assert.deepEqual(result.body, { ok: true, disabled: false, processed: 2 });
});

test('analytics scheduler transport preserves an incoming aborted signal', async () => {
  const incoming = AbortSignal.abort(); let called = 0;
  await invoke({ fetch: async (target, options) => {
    called++; assert.equal(target, 'https://fixture.example.test'); assert.equal(options.signal.aborted, true);
    assert.equal(options.body, 'fixture'); return { ok: true };
  }, runWorker: async ({ fetch }) => {
    await fetch('https://fixture.example.test', { method: 'POST', body: 'fixture', signal: incoming });
    return { disabled: false, processed: 0 };
  } });
  assert.equal(called, 1);
});

test('analytics scheduler redacts failures and rejects invalid worker results', async () => {
  for (const dependencies of [{ runWorker: async () => { throw new Error(`private ${secret}`); } },
    { client: undefined, loadClient: async () => { throw new Error('private'); } },
    { runWorker: async () => ({ disabled: false, processed: 4 }) },
    { runWorker: async () => ({ disabled: false, processed: -1 }) }]) {
    const result = await invoke(dependencies); assert.equal(result.status, 503);
    assert.deepEqual(result.body, { error: 'analytics_worker_unavailable' }); assert.ok(!result.raw.includes(secret));
  }
});

test('analytics scheduler is dispatched before public analytics routes', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const dispatch = source.slice(source.indexOf('export async function handleRequest'));
  assert.ok(dispatch.indexOf('handleAnalyticsScheduler(') < dispatch.indexOf('handleAnalyticsRequest('));
});