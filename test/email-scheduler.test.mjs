import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { handleEmailScheduler, EMAIL_WORKER_MAX_JOBS } from '../email-scheduler.mjs';
import { runCommunicationsWorkerOnce } from '../operations-worker.mjs';

// Synthetic fixtures only; no environment files, credentials or external calls.
const secret = 'test-only-cron-token-not-a-real-secret';
const env = {
  CRON_SECRET: secret, EMAIL_WORKER_ENABLED: 'true', APP_ENV: 'test',
  SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_SECRET_KEY: 'fixture',
  COMMUNICATIONS_MODE: 'sandbox', RESEND_API_KEY: 'fixture',
  RESEND_FROM_EMAIL: 'orders@sandbox.test', RESEND_DOMAIN_VERIFIED: 'true',
  RESEND_SANDBOX_ALLOWLIST_VERIFIED: 'true', RESEND_TEST_RECIPIENT: 'buyer@example.test',
  RESEND_SANDBOX_RECIPIENTS: 'buyer@example.test', RESEND_NONPRODUCTION_DOMAINS: 'sandbox.test',
  RESEND_PRODUCTION_DOMAIN: 'production.test',
};
const noCall = () => assert.fail('Must not load a client, call the database, worker or network');
function response() {
  return { writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(body) { this.raw = body; this.body = JSON.parse(body); } };
}
async function invoke(options = {}) {
  const { config = env, authorization, method = 'GET',
    pathname = '/api/internal/email-worker', ...dependencies } = options;
  const res = response();
  const header = Object.hasOwn(options, 'authorization') ? authorization : `Bearer ${secret}`;
  const handled = await handleEmailScheduler({ method, headers: { authorization: header } }, res,
    new URL(pathname, 'https://store.example.test'), {
      env: config, client: { rpc: noCall }, loadClient: noCall, runWorker: noCall, fetch: noCall,
      ...dependencies,
    });
  if (handled) assert.equal(res.headers['cache-control'], 'no-store');
  return { handled, ...res };
}

test('only the exact scheduler path is handled; unsupported method cannot run work', async () => {
  for (const pathname of ['/api/internal/email-worker/extra', '/api/internal/email-worker/', '/api/health']) {
    const result = await invoke({ pathname });
    assert.equal(result.handled, false); assert.equal(result.status, undefined);
  }
  for (const method of ['POST', 'PUT', 'HEAD', 'OPTIONS']) {
    const result = await invoke({ method });
    assert.equal(result.status, 405); assert.equal(result.headers.allow, 'GET');
  }
});

test('missing, short, whitespace, non-ASCII or oversized CRON_SECRET fails closed', async () => {
  for (const CRON_SECRET of [undefined, '', 'x'.repeat(31), 'x'.repeat(513), ' '.repeat(32),
    ` ${secret}`, `${secret}\n`, 'é'.repeat(32)]) {
    const result = await invoke({ config: { ...env, CRON_SECRET } });
    assert.equal(result.status, 503);
    assert.deepEqual(result.body, { error: 'email_worker_unavailable' });
  }
});

test('Bearer authentication rejects missing, wrong-length, same-length and malformed tokens', async () => {
  for (const authorization of [undefined, '', 'Bearer short', `Bearer ${'x'.repeat(secret.length)}`,
    `bearer ${secret}`, `Bearer ${secret} `, `Bearer  ${secret}`, `Basic ${secret}`,
    [`Bearer ${secret}`], `Bearer ${secret}, Bearer ${secret}`, 'x'.repeat(1025)]) {
    const result = await invoke({ authorization });
    assert.equal(result.status, 401); assert.deepEqual(result.body, { error: 'unauthorized' });
  }
  assert.equal((await invoke({ config: { ...env, EMAIL_WORKER_ENABLED: 'false' }, authorization: '' })).status, 401);
});

test('default off and non-exact enable flags return disabled without DB calls', async () => {
  for (const EMAIL_WORKER_ENABLED of [undefined, 'false', 'TRUE', '1', ' true ']) {
    const result = await invoke({ config: { ...env, EMAIL_WORKER_ENABLED, SUPABASE_URL: 'invalid' } });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { ok: true, disabled: true, processed: 0 });
  }
});

test('communications off or unapproved sender/production deployment makes no DB calls', async () => {
  for (const overrides of [{ COMMUNICATIONS_MODE: 'off' }, { COMMUNICATIONS_MODE: undefined },
    { RESEND_DOMAIN_VERIFIED: 'false' }, { RESEND_API_KEY: '' },
    { COMMUNICATIONS_MODE: 'production' },
    { APP_ENV: 'production', VERCEL_ENV: 'preview', COMMUNICATIONS_MODE: 'production', RESEND_ALLOW_PRODUCTION_SEND: 'true' },
    { APP_ENV: 'production', VERCEL_ENV: 'production' }]) {
    const result = await invoke({ config: { ...env, ...overrides } });
    assert.equal(result.status, 200); assert.equal(result.body.disabled, true);
  }
});

test('unsafe Supabase environment and missing URL/service key fail before worker or loader', async () => {
  for (const overrides of [{ SUPABASE_URL: 'invalid' }, { SUPABASE_URL: '' }, { SUPABASE_SECRET_KEY: '' },
    { SUPABASE_ENV: 'production' },
    { APP_ENV: 'preview', VERCEL_ENV: 'preview', SUPABASE_ENV: 'production', SUPABASE_URL: 'https://prod.supabase.co' },
    { APP_ENV: 'preview', VERCEL_ENV: 'preview', SUPABASE_ENV: 'preview', SUPABASE_URL: 'https://prod.supabase.co', SUPABASE_PRODUCTION_PROJECT_REF: 'prod' }]) {
    const result = await invoke({ config: { ...env, ...overrides } });
    assert.equal(result.status, 503); assert.deepEqual(result.body, { error: 'email_worker_unavailable' });
  }
});

test('valid authentication lazily loads bounded email-only dependencies and sanitizes result', async () => {
  const client = { rpc: noCall };
  let loaded = 0, worked = 0;
  const result = await invoke({ client: undefined,
    loadClient: async (config, fetch) => {
      loaded++; assert.equal(config, env); assert.equal(typeof fetch, 'function'); return client;
    },
    runWorker: async options => {
      worked++; assert.equal(options.client, client); assert.equal(options.env, env);
      assert.equal(options.maxJobs, 1); assert.equal(EMAIL_WORKER_MAX_JOBS, 1);
      assert.deepEqual(Object.keys(options).sort(), ['client', 'env', 'fetch', 'maxJobs']);
      return { disabled: false, processed: 1, recipient: 'private@example.test', payload: 'private' };
    },
  });
  assert.equal(loaded, 1); assert.equal(worked, 1); assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true, disabled: false, processed: 1 });
});

test('32 and 512 character secrets authenticate and an approved production environment delegates', async () => {
  for (const CRON_SECRET of ['x'.repeat(32), 'x'.repeat(512)]) {
    const config = { ...env, CRON_SECRET, APP_ENV: 'production', VERCEL_ENV: 'production',
      SUPABASE_ENV: 'production', SUPABASE_URL: 'https://production-fixture.supabase.co',
      COMMUNICATIONS_MODE: 'production', RESEND_ALLOW_PRODUCTION_SEND: 'true',
      RESEND_FROM_EMAIL: 'orders@thecompanionpiece.com', RESEND_REPLY_TO_EMAIL: 'hello@thecompanionpiece.com',
      RESEND_REPLY_TO_VERIFIED: 'true', RESEND_WEBHOOK_SECRET: 'whsec_fixture',
      APP_ORIGIN: 'https://thecompanionpiece.com', COMMUNICATIONS_PRODUCTION_NOT_BEFORE: '2026-12-13T00:00:00Z' };
    let worked = 0;
    const result = await invoke({ config, authorization: `Bearer ${CRON_SECRET}`,
      runWorker: async ({ env: passed }) => {
        worked++; assert.equal(passed, config); return { disabled: false, processed: 0 };
      },
    });
    assert.equal(worked, 1); assert.equal(result.status, 200);
    assert.equal(result.body.disabled, false);
  }
});

test('bounded transport preserves request options and combines incoming abort signal', async () => {
  const incoming = new AbortController(); incoming.abort();
  let called = 0;
  await invoke({ fetch: async (target, options) => {
    called++; assert.equal(target, 'https://fixture.example.test');
    assert.equal(options.method, 'POST'); assert.equal(options.signal.aborted, true);
    assert.equal(options.body, 'fixture'); return { ok: true };
  }, runWorker: async ({ fetch }) => {
    await fetch('https://fixture.example.test', { method: 'POST', body: 'fixture', signal: incoming.signal });
    return { disabled: false, processed: 0 };
  } });
  assert.equal(called, 1);
});

test('worker and loader failures and invalid results are redacted', async () => {
  const privateError = new Error(`private@example.test provider payload ${secret}`);
  for (const dependencies of [
    { runWorker: async () => { throw privateError; } },
    { client: undefined, loadClient: async () => { throw privateError; } },
    { runWorker: async () => ({ disabled: false, processed: 999, error: privateError.message }) },
  ]) {
    const result = await invoke(dependencies);
    assert.equal(result.status, 503); assert.deepEqual(result.body, { error: 'email_worker_unavailable' });
    assert.ok(!result.raw.includes(secret)); assert.ok(!result.raw.includes('private'));
  }
});

test('concurrent invocations delegate claims and lease fencing to the actual communications worker', async () => {
  const job = { id: 'job-fixture', lease_token: 'lease-fixture', kind: 'operations',
    template_version: 1, recipient: env.RESEND_TEST_RECIPIENT, livemode: false,
    request_payload: { subject: 'Frozen fixture' } };
  const calls = [];
  let claimed = false, sends = 0;
  const client = { async rpc(name, params) {
    calls.push({ name, params });
    if (name === 'communications_claim') {
      if (claimed) return { data: [] };
      claimed = true; return { data: [job] };
    }
    assert.equal(params.fence, job.lease_token);
    if (name === 'communications_begin_send') return { data: [{ ...job, request_payload: params.payload }] };
    if (name === 'communications_finish') return { data: true };
    assert.fail(`Unexpected non-email RPC: ${name}`);
  } };
  const runWorker = options => runCommunicationsWorkerOnce({ ...options,
    build: noCall, send: async persisted => {
      sends++; assert.equal(persisted.lease_token, job.lease_token); return { outcome: 'accepted' };
    },
  });
  const results = await Promise.all([invoke({ client, runWorker }), invoke({ client, runWorker })]);
  assert.deepEqual(results.map(result => result.body.processed).sort(), [0, 1]);
  assert.equal(sends, 1); assert.equal(calls.filter(call => call.name === 'communications_claim').length, 2);
  assert.deepEqual(calls.filter(call => call.name !== 'communications_claim').map(call => call.name),
    ['communications_begin_send', 'communications_finish']);
});

test('server dispatch hooks scheduler before other routes without a new Next route', async () => {
  const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const dispatch = source.slice(source.indexOf('export async function handleRequest'));
  assert.ok(dispatch.indexOf('handleEmailScheduler(') < dispatch.indexOf('handleNewsletterRequest('));
  assert.match(source, /import \{ handleEmailScheduler \} from '\.\/email-scheduler\.mjs'/);
});