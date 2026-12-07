// Never infer permission for real money, production data, or manufacturing from NODE_ENV.
const environments = new Set(['development', 'test', 'preview', 'production']);
const enabled = value => value === 'true';

export class EnvironmentError extends Error {
  constructor() {
    super('Integration environment is not configured safely.');
    this.name = 'EnvironmentError';
    this.statusCode = 503;
  }
}

export function appEnvironment(env = process.env) {
  if (env.VERCEL_ENV === 'preview' || env.VERCEL_ENV === 'development') return env.VERCEL_ENV;
  if (env.VERCEL_ENV && env.VERCEL_ENV !== 'production') return 'development';
  return environments.has(env.APP_ENV) ? env.APP_ENV : 'development';
}

const production = env => env.APP_ENV === 'production' && appEnvironment(env) === 'production' &&
  (!env.VERCEL_ENV || env.VERCEL_ENV === 'production');

function generationAllowed(env) {
  if (env.GENERATION_ENABLED !== undefined && !enabled(env.GENERATION_ENABLED)) return false;
  if (env.OPENAI_ENV && (!environments.has(env.OPENAI_ENV) ||
      (env.OPENAI_ENV === 'production') !== production(env))) return false;
  // Keep the existing reservation defaults, but reject Infinity, NaN, zero and oversized limits.
  const bounds = [
    ['GENERATION_MAX_COST_USD', 1, 100], ['VALIDATION_MAX_COST_USD', 0.02, 10],
    ['GENERATION_DAILY_BUDGET_USD', 25, 1000], ['GENERATION_DAILY_SESSION_QUOTA', 6, 1000],
    ['GENERATION_SESSION_QUOTA', 12, 10000],
  ];
  return bounds.every(([name, fallback, maximum]) => {
    const value = Number(env[name] === undefined ? fallback : env[name]);
    return Number.isFinite(value) && value > 0 && value <= maximum &&
      (!name.endsWith('QUOTA') || Number.isInteger(value));
  });
}

export function integrationAllowed(kind, env = process.env) {
  switch (kind) {
    case 'stripe':
    case 'payments':
      return production(env) && enabled(env.STRIPE_ALLOW_LIVE_PAYMENTS);
    case 'artelo':
    case 'fulfillment':
      return production(env) && env.FULFILLMENT_MODE === 'live' &&
        enabled(env.PRODUCTION_FULFILLMENT_ENABLED) && env.ARTELO_MODE === 'live' &&
        enabled(env.ARTELO_PHYSICAL_QA_APPROVED);
    case 'openai':
    case 'generation':
      return generationAllowed(env);
    default:
      return false;
  }
}

// Includes restricted Stripe keys. Unknown key types fail closed, not as sandbox keys.
export function stripeReady(env = process.env) {
  const key = env.STRIPE_SECRET_KEY || '';
  const publicKeys = [env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY, env.STRIPE_PUBLISHABLE_KEY].filter(Boolean);
  const live = /^(sk|rk)_live_\S+$/.test(key);
  if (publicKeys.some(value => !/^pk_(test|live)_\S+$/.test(value) || value.startsWith('pk_live_') !== live)) return false;
  return /^(sk|rk)_test_\S+$/.test(key) || (live && integrationAllowed('payments', env));
}

export function assertStripeEnvironment(env = process.env) {
  if (env.STRIPE_SECRET_KEY && !stripeReady(env)) throw new EnvironmentError();
    const publicKeys = [env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY, env.STRIPE_PUBLISHABLE_KEY].filter(Boolean);
    if (publicKeys.some(value => !/^pk_(test|live)_\S+$/.test(value) ||
      (value.startsWith('pk_live_') && !integrationAllowed('payments', env)))) {
    throw new EnvironmentError();
  }
  return true;
}

export function assertStripeReady(env = process.env) {
  assertStripeEnvironment(env);
  if (!stripeReady(env)) throw new EnvironmentError();
  return true;
}

function supabaseUrl(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) throw new Error();
    return url;
  } catch { throw new EnvironmentError(); }
}

const loopback = url => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
const projectRef = url => /^([a-z0-9-]+)\.supabase\.(?:co|in)$/.exec(url.hostname)?.[1];

export function assertSupabaseEnvironment(env = process.env) {
  const keys = [env.SUPABASE_SERVICE_ROLE_KEY, env.SUPABASE_SECRET_KEY, env.NEXT_PUBLIC_SUPABASE_ANON_KEY];
  const values = [env.SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_URL].filter(Boolean);
  if (!keys.some(Boolean) && !values.length) return true;
  if (!values.length) throw new EnvironmentError();
  const urls = values.map(supabaseUrl);
  if (urls.some(url => url.origin !== urls[0].origin)) throw new EnvironmentError();
  const localTest = !env.VERCEL_ENV && (!env.APP_ENV || env.APP_ENV === 'test') && urls.every(loopback);
  if ((!localTest || env.SUPABASE_ENV) &&
      (!environments.has(env.SUPABASE_ENV) || env.SUPABASE_ENV !== appEnvironment(env))) {
    throw new EnvironmentError();
  }
  if (!localTest && urls.some(url => loopback(url) || url.protocol !== 'https:')) throw new EnvironmentError();
  if (!production(env) && env.SUPABASE_PRODUCTION_PROJECT_REF) {
    if (urls.some(url => !projectRef(url) || projectRef(url) === env.SUPABASE_PRODUCTION_PROJECT_REF)) {
      throw new EnvironmentError();
    }
    // Legacy JWT credentials also identify the project; don't trust a relabelled URL alone.
    for (const key of keys.filter(Boolean)) {
      try {
        const payload = JSON.parse(Buffer.from(key.split('.')[1] || '', 'base64url').toString());
        if (payload.ref === env.SUPABASE_PRODUCTION_PROJECT_REF) throw new EnvironmentError();
      } catch (error) { if (error instanceof EnvironmentError) throw error; }
    }
  }
  return true;
}