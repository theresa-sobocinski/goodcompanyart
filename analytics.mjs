import { PostHog } from 'posthog-node';
import { appEnvironment } from './environment.mjs';
import { metaConfiguration } from './meta-policy.mjs';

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
    env.STRIPE_SANDBOX_TEST_MODE !== 'true' &&
    Boolean(env.POSTHOG_PROJECT_KEY) && ['https://us.i.posthog.com','https://eu.i.posthog.com'].includes(env.POSTHOG_HOST) &&
    (environment === 'production' || (env.POSTHOG_PRODUCTION_PROJECT_KEY && env.POSTHOG_PROJECT_KEY !== env.POSTHOG_PRODUCTION_PROJECT_KEY));
  return { enabled: Boolean(enabled), ...metaConfiguration(env), environment,
    projectKey: enabled ? env.POSTHOG_PROJECT_KEY : null, host: enabled ? env.POSTHOG_HOST : null,
      recordingsEnabled: false,
      setup: { enabledFlag: env.ANALYTICS_ENABLED === 'true', environmentMatches: env.POSTHOG_ENV === environment,
        projectKeyPresent: Boolean(env.POSTHOG_PROJECT_KEY), hostAllowed: ['https://us.i.posthog.com','https://eu.i.posthog.com'].includes(env.POSTHOG_HOST),
        isolatedProject: environment === 'production' || Boolean(env.POSTHOG_PRODUCTION_PROJECT_KEY && env.POSTHOG_PROJECT_KEY !== env.POSTHOG_PRODUCTION_PROJECT_KEY),
        sandboxDisabled: env.STRIPE_SANDBOX_TEST_MODE !== 'true' } };
}
export const META_EVENTS = { '$pageview': 'PageView', product_viewed: 'ViewContent', begin_checkout: 'InitiateCheckout', purchase: 'Purchase' };
export function metaPayload(row, env, purchase = null) {
  const config = metaConfiguration(env);
  const p = row.properties || {}, c = row.context || {};
  const name = META_EVENTS[row.event_name];
  if (!config.metaCapiEnabled || !name || c.advertising_consent !== true || c.meta_environment !== config.metaEnvironment || c.meta_origin !== config.metaOrigin || c.meta_source_verified !== true) return null;
  if (name === 'Purchase' && (!purchase || row.event_id !== `purchase:${row.order_id}`)) return null;
  const custom = name === 'Purchase' ? { currency: purchase.currency.toUpperCase(), value: purchase.settled_cents / 100 } : {};
  const timestamp = Math.floor(new Date(row.created_at).getTime() / 1000);
  if (!Number.isSafeInteger(timestamp) || timestamp < Date.now() / 1000 - 7 * 86400 || timestamp > Date.now() / 1000 + 60 || !/^[A-Za-z0-9:_-]{1,200}$/.test(row.event_id || '')) return null;
  const user = {};
  for (const key of ['fbp','fbc']) if (typeof c[key] === 'string' && /^fb\.\d\.\d{10,16}\.[A-Za-z0-9_-]{1,250}$/.test(c[key])) user[key] = c[key];
  // Advertising matching is identifiers-only; never email/IP/address/user agent.
  if (!Object.keys(user).length) return null;
  return { data: [{ event_name: name, event_time: timestamp, event_id: row.event_id,
    action_source: 'website', event_source_url: config.metaOrigin + '/', user_data: user, custom_data: custom }],
    ...(config.metaEnvironment === 'test' ? { test_event_code: env.META_TEST_EVENT_CODE } : {}) };
}
// Read only durable, service-protected evidence. No browser money, success URL,
// current APP_ENV or newly selected dataset can promote historical test payments.
export async function verifiedMetaPurchase(client, row, config, env) {
  if (!uuid.test(row.order_id || '') || row.event_id !== `purchase:${row.order_id}`) return null;
  const read = async (table, columns) => {
    const result = await client.from(table).select(columns).eq(table === 'gallery_orders' ? 'id' : 'order_id', row.order_id).maybeSingle();
    if (result.error) throw new Error('meta_evidence_unavailable');
    return result.data;
  };
  const [p, o, cs, attribution] = await Promise.all([
    read('payments', 'order_id,payment_intent_id,integration_key,livemode,currency,settled_cents,merchandise_cents,shipping_cents,tax_cents,status'),
    read('gallery_orders', 'id,session_id,status,stripe_session_id,total_cents,shipping_cents,settled_amount_cents'),
    read('checkout_sessions', 'order_id,stripe_session_id,payment_status,tax_status'),
    read('order_marketing_attribution', 'context'),
  ]);
  const c = attribution?.context;
  if (!p || !o || !cs || !c || p.livemode !== (config.metaEnvironment === 'production') || p.status !== 'paid' || o.status !== 'paid' || cs.payment_status !== 'paid' || cs.tax_status !== 'verified' || o.session_id !== row.session_id || !cs.stripe_session_id || cs.stripe_session_id !== o.stripe_session_id || p.integration_key !== (env.STRIPE_INTEGRATION_KEY || 'goodcompany') || p.currency !== 'usd' || !/^pi_[A-Za-z0-9_]+$/.test(p.payment_intent_id || '') || ![p.settled_cents,p.merchandise_cents,p.shipping_cents,p.tax_cents].every(n => Number.isSafeInteger(n) && n >= 0) || p.settled_cents !== p.merchandise_cents + p.shipping_cents + p.tax_cents || p.merchandise_cents !== o.total_cents || p.shipping_cents !== o.shipping_cents || p.settled_cents !== o.settled_amount_cents || c.meta_environment !== config.metaEnvironment || c.meta_origin !== config.metaOrigin || c.meta_source_verified !== true || c.advertising_consent !== true) return null;
  const result = await client.from('webhook_events').select('payload,status,signature_verifier,signature_verified_at,payload_sha256,livemode,integration_key,event_type')
    .eq('provider', 'stripe').eq('order_id', row.order_id).eq('integration_key', p.integration_key).eq('livemode', p.livemode).eq('status', 'processed')
    .in('event_type', ['checkout.session.completed','checkout.session.async_payment_succeeded']).limit(20);
  if (result.error) throw new Error('meta_evidence_unavailable');
  const bound = result.data?.some(e => e.signature_verifier === 'server-verified-stripe' && e.signature_verified_at && /^[a-f0-9]{64}$/.test(e.payload_sha256 || '') && e.livemode === p.livemode && e.integration_key === p.integration_key && e.status === 'processed' && ['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(e.event_type) && e.payload?.orderId === row.order_id && e.payload.sessionId === cs.stripe_session_id && e.payload.paymentIntentId === p.payment_intent_id && e.payload.paymentStatus === 'paid' && e.payload.currency === p.currency && e.payload.totalCents === p.settled_cents && e.payload.merchandiseCents === p.merchandise_cents && e.payload.shippingCents === p.shipping_cents && e.payload.taxCents === p.tax_cents);
  return bound ? p : null;
}
export async function queueAnalytics(client, sessionId, event, properties = {}, eventId = null) {
  try {
    if (process.env.STRIPE_SANDBOX_TEST_MODE === 'true') return false;
    const safe = sanitizeAnalytics(event, properties);
    if (!safe || !client || !uuid.test(sessionId || '')) return false;
    const { error } = await client.rpc('analytics_enqueue', { owner_id: sessionId, event_name: safe.event, properties: safe.properties,
      event_key: eventId && /^[A-Za-z0-9:_-]{1,200}$/.test(eventId) ? eventId : null });
    return !error;
  } catch { return false; }
}
export async function runAnalyticsWorkerOnce({ client, env = process.env, fetch = globalThis.fetch, posthogFactory = (key, options) => new PostHog(key, options), maxJobs = 25 } = {}) {
  const config = analyticsConfiguration(env);
  if (!config.enabled && !config.metaCapiEnabled) return { disabled: true, processed: 0 };
  if (!client || !Number.isInteger(maxJobs) || maxJobs < 1 || maxJobs > 50) throw new Error('analytics_batch_invalid');
  let posthogDeliveryFailed = false;
  const ph = config.enabled ? posthogFactory(config.projectKey, { host: config.host, fetch, flushAt: 100, flushInterval: 0, requestTimeout: 5000, fetchRetryCount: 0, disableGeoip: true,
    onCaptureFailed: () => { posthogDeliveryFailed = true; } }) : null;
  // Current SDK flush() resolves even when delivery fails. Only acknowledge a
  // flush with no error/capture-failure signal, never merely a resolved promise.
  ph?.on?.('error', () => { posthogDeliveryFailed = true; });
  let processed = 0;
  try {
    for (; processed < maxJobs; processed++) {
      const { data, error } = await client.rpc('analytics_claim', { environment_name: config.environment });
      if (error) throw new Error('analytics_database_unavailable');
      const row = data?.[0]; if (!row) break;
      let phDone = row.posthog_sent, metaDone = row.meta_sent;
      try {
        if (!config.enabled || row.context?.posthog_consent === false) phDone = true;
        if (!phDone && ph) {
          posthogDeliveryFailed = false;
          const c = row.context;
          if (c.customer_id) ph.identify({ distinctId: c.customer_id, properties: {} });
          if (c.customer_id && c.visitor_id !== c.customer_id) ph.capture({ distinctId: c.customer_id, event: '$identify', properties: { $anon_distinct_id: c.visitor_id } });
          const safe = sanitizeAnalytics(row.event_name, row.properties);
          if (!safe) throw new Error('analytics_invalid_job');
          ph.capture({ distinctId: c.customer_id || c.visitor_id, event: safe.event,
            properties: { ...safe.properties, environment: config.environment, anonymous_visitor_id: c.visitor_id, session_id: row.session_id,
              ...(c.customer_id ? { customer_id: c.customer_id } : {}), first_touch: c.first_touch, last_non_direct: c.last_non_direct,
              $insert_id: row.event_id, $ip: null }, timestamp: new Date(row.created_at) });
          await ph.flush();
          if (posthogDeliveryFailed) throw new Error('posthog_delivery_failed');
          phDone = true;
        }
      } catch { /* PostHog failure must not prevent independent Meta delivery. */ }
      try {
        if (!metaDone) {
          const purchase = config.metaCapiEnabled && row.event_name === 'purchase' ? await verifiedMetaPurchase(client, row, config, env) : null;
          const payload = metaPayload(row, env, purchase);
          if (payload) {
            const version = /^v\d{1,3}\.0$/.test(env.META_API_VERSION || '') ? env.META_API_VERSION : 'v25.0';
            const token = config.metaEnvironment === 'production' ? env.META_PRODUCTION_ACCESS_TOKEN : env.META_TEST_ACCESS_TOKEN;
            const response = await fetch(`https://graph.facebook.com/${version}/${config.pixelId}/events`, {
              method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
              body: JSON.stringify(payload), signal: AbortSignal.timeout(5000), redirect: 'error' });
            if (!response.ok || (await response.json()).events_received !== 1) throw new Error('meta_delivery_failed');
          }
          metaDone = true;
        }
      } catch { /* Independent acknowledgments make partial delivery retry safe. */ }
      const finished = await client.rpc('analytics_finish', { job_uuid: row.id, fence: row.lease_token, posthog_done: phDone, meta_done: metaDone });
      if (finished.error) throw new Error('analytics_lease_lost');
    }
  } finally { if (ph) await ph.shutdown().catch(() => {}); }
  return { disabled: false, processed };
}