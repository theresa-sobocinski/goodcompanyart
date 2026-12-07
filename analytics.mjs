import { PostHog } from 'posthog-node';
import { appEnvironment } from './environment.mjs';

export const ANALYTICS_EVENTS = new Set(`collection_viewed product_viewed art_style_selected design_selected homepage_cta_clicked photo_upload_started photo_upload_completed photo_upload_failed generation_requested generation_completed generation_failed generation_cache_hit gallery_viewed additional_preview_requested artwork_regenerated artwork_favorited generation_limit_reached size_selected frame_selected gallery_builder_opened bundle_selected add_to_cart remove_from_cart cart_viewed cart_restored upsell_clicked bundle_discount_applied begin_checkout checkout_failed purchase refund $pageview`.split(' '));
const aliases = { personalized_artwork_added_to_cart: 'add_to_cart', bundle_builder_opened: 'gallery_builder_opened' };
const stringKeys = new Set(['art_style','design_id','template_version','product_variant_id','print_size','frame_finish','bundle_type','currency','device_category']);
const numberKeys = new Set(['quantity','value','duration_ms']);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export function sanitizeAnalytics(event, properties = {}) {
  event = aliases[event] || event;
  if (!ANALYTICS_EVENTS.has(event)) return null;
  const safe = {};
  for (const [key, value] of Object.entries(properties || {})) {
    if (stringKeys.has(key) && typeof value === 'string' && /^[a-zA-Z0-9 _×.:-]{1,120}$/.test(value)) safe[key] = value;
    if (numberKeys.has(key) && typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e9) safe[key] = value;
    if (key === 'cache_hit' && typeof value === 'boolean') safe[key] = value;
    if (key === 'product_ids' && Array.isArray(value)) safe[key] = value.filter(id => typeof id === 'string' && /^[a-zA-Z0-9_.:-]{1,120}$/.test(id)).slice(0, 30);
  }
  return { event, properties: safe };
}
// Attribution values are campaign identifiers, never arbitrary URLs or query strings.
export function sanitizeAttribution(input = {}) {
  const output = {};
  for (const key of ['utm_source','utm_medium','utm_campaign','utm_content','utm_term']) {
    if (typeof input[key] === 'string' && /^[a-zA-Z0-9_. -]{1,120}$/.test(input[key])) output[key] = input[key];
  }
  for (const key of ['referrer','landing_page']) {
    try {
      const url = new URL(input[key]);
      if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
        // Only public route names; strip all queries, private IDs, fragments.
        output[key] = key === 'referrer' ? url.origin : url.origin + (/^\/(?:collections|products)\/[a-z0-9-]+\/?$/.test(url.pathname) ? url.pathname : '/');
      }
    } catch {}
  }
  return output;
}
export function analyticsConfiguration(env = process.env) {
  const environment = appEnvironment(env);
  const enabled = env.ANALYTICS_ENABLED === 'true' && env.POSTHOG_ENV === environment &&
    Boolean(env.POSTHOG_PROJECT_KEY) && ['https://us.i.posthog.com','https://eu.i.posthog.com'].includes(env.POSTHOG_HOST) &&
    (environment === 'production' || (env.POSTHOG_PRODUCTION_PROJECT_KEY && env.POSTHOG_PROJECT_KEY !== env.POSTHOG_PRODUCTION_PROJECT_KEY));
  const metaEnabled = enabled && env.META_ENABLED === 'true' && /^\d+$/.test(env.META_PIXEL_ID || '') && env.META_ENV === environment &&
    (environment === 'production' || (env.META_PRODUCTION_PIXEL_ID && env.META_PIXEL_ID !== env.META_PRODUCTION_PIXEL_ID && env.META_TEST_EVENT_CODE));
  return { enabled: Boolean(enabled), metaEnabled: Boolean(metaEnabled), environment,
    projectKey: enabled ? env.POSTHOG_PROJECT_KEY : null, host: enabled ? env.POSTHOG_HOST : null,
    pixelId: metaEnabled ? env.META_PIXEL_ID : null, recordingsEnabled: false };
}
export const META_EVENTS = { '$pageview': 'PageView', product_viewed: 'ViewContent', add_to_cart: 'AddToCart', begin_checkout: 'InitiateCheckout', purchase: 'Purchase', photo_upload_completed: 'PetPhotoUploaded', generation_completed: 'ArtworkGenerated', gallery_viewed: 'PersonalizedGalleryViewed' };
export function metaPayload(row, env) {
  const p = row.properties || {}, c = row.context || {};
  const name = META_EVENTS[row.event_name];
  if (!name || c.advertising_consent !== true) return null;
  const custom = { ...(p.currency ? { currency: p.currency.toUpperCase() } : {}), ...(p.value != null ? { value: p.value } : {}),
    ...(row.order_id ? { order_id: row.order_id } : {}), ...(p.product_ids ? { content_ids: p.product_ids, content_type: 'product' } : {}),
    ...(p.quantity ? { num_items: p.quantity } : {}) };
  const user = {};
  for (const key of ['fbp','fbc']) if (typeof c[key] === 'string' && /^fb\.\d\.\d{10,16}\.[A-Za-z0-9_-]{1,250}$/.test(c[key])) user[key] = c[key];
  // Advertising matching is identifiers-only; never email/IP/address/user agent.
  if (!Object.keys(user).length) return null;
  return { data: [{ event_name: name, event_time: Math.floor(new Date(row.created_at).getTime() / 1000), event_id: row.event_id,
    action_source: 'website', user_data: user, custom_data: custom }], ...(env.META_TEST_EVENT_CODE ? { test_event_code: env.META_TEST_EVENT_CODE } : {}) };
}
export async function queueAnalytics(client, sessionId, event, properties = {}, eventId = null) {
  try {
    const safe = sanitizeAnalytics(event, properties);
    if (!safe || !client || !uuid.test(sessionId || '')) return false;
    const { error } = await client.rpc('analytics_enqueue', { owner_id: sessionId, event_name: safe.event, properties: safe.properties,
      event_key: eventId && /^[A-Za-z0-9:_-]{1,200}$/.test(eventId) ? eventId : null });
    return !error;
  } catch { return false; }
}
export async function runAnalyticsWorkerOnce({ client, env = process.env, fetch = globalThis.fetch, posthogFactory = (key, options) => new PostHog(key, options), maxJobs = 25 } = {}) {
  const config = analyticsConfiguration(env);
  if (!config.enabled) return { disabled: true, processed: 0 };
  if (!client || !Number.isInteger(maxJobs) || maxJobs < 1 || maxJobs > 50) throw new Error('analytics_batch_invalid');
  let posthogDeliveryFailed = false;
  const ph = posthogFactory(config.projectKey, { host: config.host, flushAt: 100, flushInterval: 0, requestTimeout: 5000, fetchRetryCount: 0, disableGeoip: true,
    onCaptureFailed: () => { posthogDeliveryFailed = true; } });
  // Current SDK flush() resolves even when delivery fails. Only acknowledge a
  // flush with no error/capture-failure signal, never merely a resolved promise.
  ph.on?.('error', () => { posthogDeliveryFailed = true; });
  let processed = 0;
  try {
    for (; processed < maxJobs; processed++) {
      const { data, error } = await client.rpc('analytics_claim', { environment_name: config.environment });
      if (error) throw new Error('analytics_database_unavailable');
      const row = data?.[0]; if (!row) break;
      let phDone = row.posthog_sent, metaDone = row.meta_sent;
      try {
        if (!phDone) {
          posthogDeliveryFailed = false;
          const c = row.context;
          if (c.customer_id) ph.identify({ distinctId: c.customer_id, properties: {} });
          if (c.customer_id && c.visitor_id !== c.customer_id) ph.capture({ distinctId: c.customer_id, event: '$identify', properties: { $anon_distinct_id: c.visitor_id } });
          const safe = sanitizeAnalytics(row.event_name, row.properties);
          if (!safe) throw new Error('analytics_invalid_job');
          ph.capture({ distinctId: c.customer_id || c.visitor_id, event: safe.event,
            properties: { ...safe.properties, anonymous_visitor_id: c.visitor_id, session_id: row.session_id,
              ...(c.customer_id ? { customer_id: c.customer_id } : {}), first_touch: c.first_touch, last_non_direct: c.last_non_direct,
              $insert_id: row.event_id, $ip: null }, timestamp: new Date(row.created_at) });
          await ph.flush();
          if (posthogDeliveryFailed) throw new Error('posthog_delivery_failed');
          phDone = true;
        }
        if (!metaDone) {
          const payload = config.metaEnabled ? metaPayload(row, env) : null;
          if (payload && !env.META_ACCESS_TOKEN) throw new Error('meta_unconfigured');
          if (payload) {
            const response = await fetch(`https://graph.facebook.com/${env.META_API_VERSION || 'v25.0'}/${config.pixelId}/events`, {
              method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${env.META_ACCESS_TOKEN}` },
              body: JSON.stringify(payload), signal: AbortSignal.timeout(5000), redirect: 'error' });
            if (!response.ok || (await response.json()).events_received !== 1) throw new Error('meta_delivery_failed');
          }
          metaDone = true;
        }
      } catch { /* Independent acknowledgments make partial delivery retry safe. */ }
      const finished = await client.rpc('analytics_finish', { job_uuid: row.id, fence: row.lease_token, posthog_done: phDone, meta_done: metaDone });
      if (finished.error) throw new Error('analytics_lease_lost');
    }
  } finally { await ph.shutdown().catch(() => {}); }
  return { disabled: false, processed };
}