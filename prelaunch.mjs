import { createHash, timingSafeEqual } from 'node:crypto';

export function prelaunchDecision(path, method, authorization, env = process.env) {
  if (env.PRELAUNCH_MODE !== 'true') return null;
  const headers = { 'x-robots-tag': 'noindex, nofollow, noarchive', 'cache-control': 'private, no-store' };
  if (path === '/robots.txt') return { status: 200, body: 'User-agent: *\nDisallow: /\n', headers: { ...headers, 'content-type': 'text/plain' } };
  // Each exempt machine endpoint performs its own cryptographic authorization.
  const machine = (method === 'POST' && ['/api/resend/webhook', '/api/stripe/webhook', '/api/artelo/webhook'].includes(path))
    || (method === 'GET' && (['/api/internal/email-worker', '/api/internal/analytics-worker'].includes(path) || /^\/api\/email-artwork\/[a-f0-9-]{36}\/[a-f0-9-]{36}$/i.test(path)));
  const unsafe = env.APP_ENV === 'production' || env.COMMUNICATIONS_MODE === 'production'
    || env.RESEND_ALLOW_PRODUCTION_SEND === 'true' || env.STRIPE_ALLOW_LIVE_PAYMENTS === 'true'
    || env.PRODUCTION_FULFILLMENT_ENABLED === 'true' || env.FULFILLMENT_MODE === 'live'
    || env.ARTELO_MODE === 'live' || env.GENERATION_ENABLED !== 'false'
    || (env.STRIPE_SECRET_KEY && !/^(sk|rk)_test_\S+$/.test(env.STRIPE_SECRET_KEY));
  if (unsafe) return { status: 503, body: 'Pre-launch configuration unavailable.', headers };
  if (machine) return { status: 0, headers };
  const password = env.PRELAUNCH_PASSWORD;
  if (typeof password !== 'string' || password.length < 32 || password.length > 512 || /[\r\n]/.test(password))
    return { status: 503, body: 'Pre-launch access is not configured.', headers };
  const digest = value => createHash('sha256').update(value).digest();
  const expected = `Basic ${Buffer.from(`preview:${password}`).toString('base64')}`;
  if (typeof authorization !== 'string' || authorization.length > 2048 || !timingSafeEqual(digest(authorization), digest(expected)))
    return { status: 401, body: 'Private pre-launch testing.', headers: { ...headers, 'www-authenticate': 'Basic realm="Private preview", charset="UTF-8"' } };
  return { status: 0, headers };
}