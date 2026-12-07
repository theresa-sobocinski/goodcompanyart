import { analyticsConfiguration, sanitizeAnalytics, sanitizeAttribution, queueAnalytics } from './analytics.mjs';
import { PhotoError } from './photo-processing.mjs';

export async function handleAnalyticsRequest(request, response, url, { client, guestSession, rateLimit, readBody, sendJson, env = process.env }) {
  if (!url.pathname.startsWith('/api/analytics')) return false;
  const config = analyticsConfiguration(env);
  if (request.method === 'GET' && url.pathname === '/api/analytics/config') { sendJson(response, 200, config); return true; }
  if (!config.enabled) { sendJson(response, 202, { disabled: true }); return true; }
  if (request.method !== 'POST' || !['/api/analytics/context','/api/analytics/events'].includes(url.pathname)) throw new PhotoError('Not found.', 404);
  if (request.headers.origin !== new URL(env.APP_URL || 'http://localhost:4242').origin) throw new PhotoError('Same-origin request required.', 403);
  const session = await guestSession(request, response, true);
  await rateLimit(`analytics:${session.id}`, 60, 60);
  let body;
  try { body = JSON.parse(await readBody(request, 8192)); } catch { throw new PhotoError('Invalid request.', 400); }
  if (url.pathname.endsWith('/context')) {
    const visitor = typeof body?.visitorId === 'string' && /^[a-f0-9-]{36}$/i.test(body.visitorId) ? body.visitorId : null;
    const consent = body?.analyticsConsent === true && Boolean(visitor);
    const advertising = consent && body.advertisingConsent === true;
    const context = { visitor_id: visitor, analytics_consent: consent, advertising_consent: advertising, environment: config.environment,
      daily_event_limit: Math.max(100, Math.min(100000, Number(env.ANALYTICS_DAILY_EVENT_LIMIT) || 10000)),
      touch: consent ? sanitizeAttribution(body.attribution) : {} };
    for (const key of ['fbp','fbc']) if (advertising && typeof body[key] === 'string' && /^fb\.\d\.\d{10,16}\.[A-Za-z0-9_-]{1,250}$/.test(body[key])) context[key] = body[key];
    const result = await client.rpc('analytics_set_context', { owner_id: session.id, input: context });
    if (result.error) { sendJson(response, 202, { saved: false }); return true; }
    sendJson(response, 200, { saved: true, sessionId: session.id, customerId: session.customer_id || null });
  } else {
    // Authoritative actions cannot be forged by browser reports.
    const safe = sanitizeAnalytics(body?.event, body?.properties);
    if (!safe || ['purchase','refund','generation_completed','generation_failed','photo_upload_completed','add_to_cart','remove_from_cart'].includes(safe.event)) throw new PhotoError('Invalid client event.', 400);
    await queueAnalytics(client, session.id, safe.event, safe.properties, body.eventId);
    sendJson(response, 202, { accepted: true });
  }
  return true;
}