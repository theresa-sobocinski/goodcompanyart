import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  appEnvironment, integrationAllowed, assertSupabaseEnvironment,
  stripeReady, assertStripeEnvironment, assertStripeReady, EnvironmentError,
} from '../environment.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const live = {
  APP_ENV: 'production', STRIPE_ALLOW_LIVE_PAYMENTS: 'true',
  FULFILLMENT_MODE: 'live', PRODUCTION_FULFILLMENT_ENABLED: 'true',
  ARTELO_MODE: 'live', ARTELO_PHYSICAL_QA_APPROVED: 'true',
};
const remote = {
  APP_ENV: 'preview', SUPABASE_ENV: 'preview',
  SUPABASE_URL: 'https://isolated-preview.supabase.co', SUPABASE_SECRET_KEY: 'fixture-only',
  SUPABASE_PRODUCTION_PROJECT_REF: 'isolated-production',
};

// Hermetic subprocesses: never inherit local provider credentials or load a developer .env.
function child(source, env = {}, mockModules = false) {
  return execFileSync(process.execPath, [
    ...(mockModules ? ['--experimental-test-module-mocks'] : []), '--input-type=module', '-e', source,
  ], {
    cwd: root, encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: process.env.HOME, DOTENV_CONFIG_PATH: '/dev/null', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

test('deployment environment has priority and production is explicit, not NODE_ENV', () => {
  assert.equal(appEnvironment({}), 'development');
  assert.equal(appEnvironment({ NODE_ENV: 'production' }), 'development');
  assert.equal(appEnvironment({ VERCEL_ENV: 'production', NODE_ENV: 'production' }), 'development');
  assert.equal(appEnvironment({ APP_ENV: 'test', NODE_ENV: 'production' }), 'test');
  for (const VERCEL_ENV of ['preview', 'development']) {
    assert.equal(appEnvironment({ ...live, VERCEL_ENV }), VERCEL_ENV);
    assert.equal(integrationAllowed('payments', { ...live, VERCEL_ENV }), false);
    assert.equal(integrationAllowed('fulfillment', { ...live, VERCEL_ENV }), false);
  }
  assert.equal(integrationAllowed('fulfillment', { ...live, VERCEL_ENV: 'unknown' }), false);
  assert.equal(integrationAllowed('unknown', live), false);
});

test('money and manufacturing require every explicit production switch', () => {
  for (const VERCEL_ENV of [undefined, 'production']) {
    assert.equal(integrationAllowed('payments', { ...live, VERCEL_ENV }), true);
    assert.equal(integrationAllowed('artelo', { ...live, VERCEL_ENV }), true);
  }
  for (const name of ['APP_ENV', 'FULFILLMENT_MODE', 'PRODUCTION_FULFILLMENT_ENABLED', 'ARTELO_MODE', 'ARTELO_PHYSICAL_QA_APPROVED']) {
    assert.equal(integrationAllowed('fulfillment', { ...live, [name]: undefined }), false, name);
  }
  for (const value of ['false', 'TRUE', '1', true, undefined]) {
    assert.equal(integrationAllowed('payments', { ...live, STRIPE_ALLOW_LIVE_PAYMENTS: value }), false);
  }
  for (const APP_ENV of ['development', 'test', 'preview', undefined]) {
    assert.equal(integrationAllowed('artelo', { ...live, APP_ENV, ARTELO_MODE: 'test' }), false);
  }
});

test('Stripe readiness blocks live and unknown keys outside authorized production', () => {
  for (const prefix of ['sk', 'rk']) {
    const sandbox = { APP_ENV: 'preview', STRIPE_SECRET_KEY: `${prefix}_test_fixture_only` };
    assert.equal(stripeReady(sandbox), true);
    assert.equal(assertStripeReady(sandbox), true);
    const production = { ...live, STRIPE_SECRET_KEY: `${prefix}_live_fixture_only`, STRIPE_PUBLISHABLE_KEY: 'pk_live_fixture_only' };
    assert.equal(assertStripeReady(production), true);
    for (const VERCEL_ENV of ['development', 'preview']) {
      assert.equal(stripeReady({ ...production, VERCEL_ENV }), false);
      assert.throws(() => assertStripeEnvironment({ ...production, VERCEL_ENV }), EnvironmentError);
    }
    assert.equal(stripeReady({ ...production, NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_test_fixture_only' }), false);
  }
  assert.equal(assertStripeEnvironment({}), true);
  assert.throws(() => assertStripeReady({}), EnvironmentError);
  assert.throws(() => assertStripeEnvironment({ STRIPE_SECRET_KEY: 'unknown-secret' }), EnvironmentError);
  assert.throws(() => assertStripeEnvironment({ NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_live_fixture_only' }), EnvironmentError);
});

test('remote Supabase requires a matching declaration for all credential aliases', () => {
  assert.equal(assertSupabaseEnvironment({}), true);
  assert.equal(assertSupabaseEnvironment(remote), true);
  assert.equal(assertSupabaseEnvironment({ ...remote, APP_ENV: 'production', SUPABASE_ENV: 'production',
    SUPABASE_URL: 'https://isolated-production.supabase.co' }), true);
  for (const name of ['SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SECRET_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY']) {
    assert.throws(() => assertSupabaseEnvironment({ SUPABASE_URL: remote.SUPABASE_URL, [name]: 'fixture-only' }), EnvironmentError);
  }
  for (const SUPABASE_ENV of [undefined, 'production', 'development', 'unknown']) {
    assert.throws(() => assertSupabaseEnvironment({ ...remote, SUPABASE_ENV }), EnvironmentError);
  }
  assert.throws(() => assertSupabaseEnvironment({ ...remote, SUPABASE_URL: 'https://isolated-production.supabase.co' }), EnvironmentError);
  assert.throws(() => assertSupabaseEnvironment({ ...remote, NEXT_PUBLIC_SUPABASE_URL: 'https://isolated-production.supabase.co' }), EnvironmentError);
  assert.throws(() => assertSupabaseEnvironment({ ...remote, SUPABASE_URL: 'https://custom.example.com' }), EnvironmentError);
  assert.throws(() => assertSupabaseEnvironment({ ...remote, SUPABASE_URL: 'http://isolated-preview.supabase.co' }), EnvironmentError);
  const payload = Buffer.from(JSON.stringify({ ref: 'isolated-production' })).toString('base64url');
  assert.throws(() => assertSupabaseEnvironment({ ...remote, SUPABASE_SERVICE_ROLE_KEY: `fixture.${payload}.fixture` }), EnvironmentError);
  assert.throws(() => assertSupabaseEnvironment({ ...remote, APP_ENV: 'production', VERCEL_ENV: 'preview', SUPABASE_ENV: 'production' }), EnvironmentError);
});

test('only local test fixtures without a deployment can omit SUPABASE_ENV', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    const fixture = { SUPABASE_URL: `http://${host}:1234`, SUPABASE_SERVICE_ROLE_KEY: 'fixture-only' };
    assert.equal(assertSupabaseEnvironment(fixture), true);
    assert.equal(assertSupabaseEnvironment({ ...fixture, APP_ENV: 'test' }), true);
    for (const APP_ENV of ['production', 'preview', 'development']) {
      assert.throws(() => assertSupabaseEnvironment({ ...fixture, APP_ENV }), EnvironmentError);
    }
    assert.throws(() => assertSupabaseEnvironment({ ...fixture, VERCEL_ENV: 'development' }), EnvironmentError);
    assert.throws(() => assertSupabaseEnvironment({ ...fixture, SUPABASE_ENV: 'production' }), EnvironmentError);
  }
  for (const SUPABASE_URL of ['http://localhost.evil.example', 'http://127.0.0.1.evil.example', 'not-a-url', 'file:///tmp/db']) {
    assert.throws(() => assertSupabaseEnvironment({ SUPABASE_URL, SUPABASE_SECRET_KEY: 'fixture-only' }), EnvironmentError);
  }
});

test('safety errors never include environment values or credentials', () => {
  const marker = 'private-sensitive-fixture';
  try {
    assertSupabaseEnvironment({ SUPABASE_URL: marker, SUPABASE_SECRET_KEY: marker });
    assert.fail('unsafe configuration accepted');
  } catch (error) {
    assert.ok(error instanceof EnvironmentError);
    assert.equal(error.statusCode, 503);
    assert.equal(error.message.includes(marker), false);
    assert.equal(error.stack.includes(marker), false);
  }
});

test('OpenAI retains legacy defaults but blocks production-key declarations and unbounded spending', () => {
  assert.equal(integrationAllowed('generation', {}), true);
  assert.equal(integrationAllowed('generation', { GENERATION_ENABLED: 'true', OPENAI_ENV: 'test' }), true);
  assert.equal(integrationAllowed('generation', { GENERATION_ENABLED: 'false' }), false);
  assert.equal(integrationAllowed('generation', { OPENAI_ENV: 'production' }), false);
  assert.equal(integrationAllowed('generation', { ...live, OPENAI_ENV: 'production' }), true);
  assert.equal(integrationAllowed('generation', { ...live, VERCEL_ENV: 'preview', OPENAI_ENV: 'production' }), false);
  for (const name of ['GENERATION_MAX_COST_USD', 'VALIDATION_MAX_COST_USD', 'GENERATION_DAILY_BUDGET_USD', 'GENERATION_DAILY_SESSION_QUOTA', 'GENERATION_SESSION_QUOTA']) {
    for (const value of ['Infinity', 'NaN', '-1', '0', '', '1000000000']) {
      assert.equal(integrationAllowed('generation', { [name]: value }), false, `${name}: ${value}`);
    }
  }
  assert.equal(integrationAllowed('generation', { GENERATION_DAILY_SESSION_QUOTA: '1.5' }), false);
});

test('Artelo dev/preview adapters are deterministic mocks and never fetch, even in test supplier mode', () => {
  const source = `
    import assert from 'node:assert/strict';
    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error('network forbidden'); };
    const { createArteloClient } = await import('./artelo.mjs');
    const client = createArteloClient('fixture-only');
    assert.equal(client.mock, true);
    const upload = await client.upload('https://fixture.example/art.pdf', 'art.pdf');
    assert.match(upload.id, /^mock-artelo-upload-/);
    assert.deepEqual(await client.uploadStatus(upload.id), upload);
    assert.deepEqual(await client.upload('https://fixture.example/art.pdf', 'art.pdf'), upload);
    const order = await client.submit({ orderId: 'order-fixture' });
    assert.match(order.id, /^mock-artelo-order-/);
    assert.deepEqual(await client.submit({ orderId: 'order-fixture' }, true), order);
    assert.deepEqual(await client.orderStatus(order.id), order);
    assert.deepEqual(await createArteloClient('other').submit({ orderId: 'order-fixture' }), order);
    await assert.rejects(client.orderStatus('real-id'));
    assert.equal(calls, 0);
    console.log('ok');
  `;
  for (const env of [
    {}, { APP_ENV: 'development', ARTELO_MODE: 'test' }, { APP_ENV: 'test', ARTELO_MODE: 'test' },
    { ...live, VERCEL_ENV: 'preview' }, { ...live, VERCEL_ENV: 'development' },
    { NODE_ENV: 'production', ARTELO_MODE: 'live' }, { VERCEL_ENV: 'production', ARTELO_MODE: 'test' },
    { APP_ENV: 'production', VERCEL_ENV: 'production', ARTELO_API_KEY: 'fixture-only' },
  ]) assert.equal(child(source, env), 'ok');
});

test('Artelo live direct imports recheck guards before upload, submit, and reconciliation', () => {
  assert.equal(child(`
    import assert from 'node:assert/strict';
    let calls = 0;
    globalThis.fetch = async () => { calls++; return Response.json({ id: 'fixture', status: 'Success' }); };
    const { createArteloClient } = await import('./artelo.mjs');
    const client = createArteloClient('fixture-only');
    await client.upload('https://fixture.example/art.pdf', 'art.pdf');
    assert.equal(calls, 1);
    process.env.PRODUCTION_FULFILLMENT_ENABLED = 'false';
    await assert.rejects(client.upload('https://fixture.example/art.pdf', 'art.pdf'), { name: 'EnvironmentError' });
    await assert.rejects(client.submit({ orderId: 'fixture' }, false), { name: 'EnvironmentError' });
    await assert.rejects(client.submit({ orderId: 'fixture' }, true), { name: 'EnvironmentError' });
    await assert.rejects(client.orderStatus('fixture'), { name: 'EnvironmentError' });
    assert.equal(calls, 1);
    const injected = createArteloClient('fixture-only', async () => { throw new Error('must not run'); });
    assert.equal(injected.mock, true);
    console.log('ok');
  `, live), 'ok');
});

test('custom Artelo fetch is allowed for test reconciliation but not preview or disabled production', () => {
  const source = `
    import assert from 'node:assert/strict';
    const { createArteloClient } = await import('./artelo.mjs');
    let calls = 0;
    const client = createArteloClient('fixture-only', async () => {
      calls++; return Response.json([{ orderId: 'fixture', id: 'reconciled' }]);
    });
    const result = await client.submit({ orderId: 'fixture' }, true);
    console.log(JSON.stringify({ calls, id: result.id, mock: client.mock === true }));
  `;
  assert.deepEqual(JSON.parse(child(source, { APP_ENV: 'test' })), { calls: 1, id: 'reconciled', mock: false });
  for (const env of [{ APP_ENV: 'production' }, { APP_ENV: 'test', VERCEL_ENV: 'preview' }, { APP_ENV: 'development' }]) {
    const result = JSON.parse(child(source, env));
    assert.equal(result.calls, 0);
    assert.equal(result.mock, true);
  }
});

test('direct artwork provider calls fail closed without making OpenAI requests', () => {
  assert.equal(child(`
    import assert from 'node:assert/strict';
    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error('network forbidden'); };
    const { providerReady, validatePet, generatePetArtwork } = await import('./artwork-provider.mjs');
    assert.equal(providerReady(), false);
    await assert.rejects(validatePet(Buffer.from('fixture')), { statusCode: 503 });
    await assert.rejects(generatePetArtwork(Buffer.from('fixture'), 'oil-0', 'fixture'), { statusCode: 503 });
    assert.equal(calls, 0);
    console.log('ok');
  `, {
    APP_ENV: 'preview', OPENAI_ENV: 'production', OPENAI_API_KEY: 'fixture-only',
    AI_PRICING_CONFIRMED: 'true', GENERATION_ENABLED: 'true',
    VISION_INPUT_USD_PER_MILLION: '1', VISION_OUTPUT_USD_PER_MILLION: '1',
    IMAGE_TEXT_INPUT_USD_PER_MILLION: '1', IMAGE_INPUT_USD_PER_MILLION: '1', IMAGE_OUTPUT_USD_PER_MILLION: '1',
  }), 'ok');
});

test('provider readiness retains confirmed pricing and rejects invalid budgets before any requests', () => {
  assert.equal(child(`
    import assert from 'node:assert/strict';
    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error('network forbidden'); };
    const { providerReady, validatePet } = await import('./artwork-provider.mjs');
    assert.equal(providerReady(), true);
    process.env.GENERATION_DAILY_BUDGET_USD = 'Infinity';
    assert.equal(providerReady(), false);
    await assert.rejects(validatePet(Buffer.from('fixture')), { statusCode: 503 });
    process.env.GENERATION_DAILY_BUDGET_USD = '25';
    process.env.VISION_INPUT_USD_PER_MILLION = 'NaN';
    assert.equal(providerReady(), false);
    process.env.VISION_INPUT_USD_PER_MILLION = '1';
    process.env.AI_PRICING_CONFIRMED = 'false';
    assert.equal(providerReady(), false);
    assert.equal(calls, 0);
    console.log('ok');
  `, {
    APP_ENV: 'test', OPENAI_ENV: 'test', OPENAI_API_KEY: 'fixture-only',
    AI_PRICING_CONFIRMED: 'true', GENERATION_ENABLED: 'true',
    VISION_INPUT_USD_PER_MILLION: '1', VISION_OUTPUT_USD_PER_MILLION: '1',
    IMAGE_TEXT_INPUT_USD_PER_MILLION: '1', IMAGE_INPUT_USD_PER_MILLION: '1', IMAGE_OUTPUT_USD_PER_MILLION: '1',
  }), 'ok');
});

test('print worker keeps offline preparation but never claims supplier rows outside authorized production', () => {
  const source = `
    import assert from 'node:assert/strict';
    import { mock } from 'node:test';
    const calls = [];
    mock.module('./gallery.mjs', { namedExports: {
      db: { rpc: async name => { calls.push(name); return { data: [] }; } },
      checked: result => result.data,
    } });
    mock.module('./print-renderer.mjs', { namedExports: {
      loadPrintProfile: async () => { calls.push('profile'); return {}; },
      renderPrintFile: async () => {}, sha256: () => '', validatePrintFile: async () => {},
    } });
    const { runPrintWorkerOnce } = await import('./fulfillment.mjs');
    await runPrintWorkerOnce();
    assert.deepEqual(calls.slice(0, 2), ['profile', 'claim_print_job']);
    console.log(JSON.stringify(calls));
  `;
  const configured = { ...live, ARTELO_INTEGRATION_ID: 'fixture', ARTELO_API_KEY: 'fixture-only', ARTELO_API_PDF_CONFIRMED: 'true' };
  for (const env of [
    { ...configured, VERCEL_ENV: 'preview' }, { ...configured, APP_ENV: 'test', ARTELO_MODE: 'test' },
    { ...configured, APP_ENV: 'development' }, { ...configured, PRODUCTION_FULFILLMENT_ENABLED: 'false' },
  ]) assert.equal(JSON.parse(child(source, env, true)).includes('claim_print_fulfillment'), false);
  assert.equal(JSON.parse(child(source, configured, true)).includes('claim_print_fulfillment'), true);
});