import { analyticsConfiguration, sanitizeAnalytics, sanitizeAttribution, queueAnalytics } from './analytics.mjs';
import { PhotoError } from './photo-processing.mjs';
import { publicMetaUrl } from './meta-policy.mjs';

export async function handleAnalyticsRequest(request, response, url, { client, guestSession, rateLimit, readBody, sendJson, env = process.env }) {
  if (!url.pathname.startsWith('/api/analytics')) return false;
  const config = analyticsConfiguration(env);
  const privacyAllowed = request.headers['x-goodcompany-internal'] !== 'true' && request.headers.dnt !== '1' && request.headers['sec-gpc'] !== '1';
  const metaSource = privacyAllowed && config.metaEnabled && request.headers.host === new URL(config.metaOrigin).host && request.headers.origin === config.metaOrigin &&
    publicMetaUrl(request.headers.referer, config.metaOrigin);
  if (request.method === 'GET' && url.pathname === '/api/analytics/config') {
    const host = request.headers.host;
    const allowedHost = config.metaOrigin && host === new URL(config.metaOrigin).host;
    sendJson(response, 200, allowedHost ? config : { ...config, metaEnabled: false, metaCapiEnabled: false, pixelId: null, metaOrigin: null, metaEnvironment: null }); return true;
  }
  if (!config.enabled && !config.metaEnabled) { sendJson(response, 202, { disabled: true }); return true; }
  if (request.method !== 'POST' || !['/api/analytics/context','/api/analytics/events'].includes(url.pathname)) throw new PhotoError('Not found.', 404);
  if (request.headers.origin !== new URL(env.APP_URL || 'http://localhost:4242').origin && request.headers.origin !== config.metaOrigin) throw new PhotoError('Same-origin request required.', 403);
  const session = await guestSession(request, response, true);
  await rateLimit(`analytics:${session.id}`, 60, 60);
  let body;
  try { body = JSON.parse(await readBody(request, 8192)); } catch { throw new PhotoError('Invalid request.', 400); }
  if (url.pathname.endsWith('/context')) {
    const visitor = typeof body?.visitorId === 'string' && /^[a-f0-9-]{36}$/i.test(body.visitorId) ? body.visitorId : null;
    const analytics = privacyAllowed && config.enabled && body?.analyticsConsent === true && Boolean(visitor);
    const advertising = metaSource && body?.advertisingConsent === true && Boolean(visitor);
    // Existing SQL uses analytics_consent as delivery/visitor consent. Preserve
    // that schema while explicitly separating PostHog consent in the context.
    const consent = Boolean(analytics || advertising);
    const context = { visitor_id: visitor, analytics_consent: consent, advertising_consent: advertising, environment: config.environment,
      posthog_consent: Boolean(analytics), meta_environment: advertising ? config.metaEnvironment : null,
      meta_origin: advertising ? config.metaOrigin : null, meta_source_verified: Boolean(advertising),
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
    // Browser IDs cannot reserve authoritative purchase/refund/legacy receipt keys.
    if (body.eventId != null && (typeof body.eventId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(body.eventId))) throw new PhotoError('Invalid client event ID.', 400);
    if (!privacyAllowed || (!config.enabled && !metaSource)) { sendJson(response, 202, { accepted: false }); return true; }
    await queueAnalytics(client, session.id, safe.event, safe.properties, body.eventId);
    sendJson(response, 202, { accepted: true });
  }
  return true;
}