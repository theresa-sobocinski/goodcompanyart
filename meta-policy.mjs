// Shared browser/server policy. No secrets, SDKs, commerce environment or PII.
export const META_BROWSER_EVENTS = Object.freeze({ '$pageview': 'PageView', product_viewed: 'ViewContent', begin_checkout: 'InitiateCheckout' });
export const META_PUBLIC_PRODUCTS = Object.freeze(['character-0','character-1','oil-0','oil-2','lifestyle-0','sketchbook-0','sketchbook-1','sketchbook-2']);
export function publicMetaUrl(value, origin) {
  try {
    const url = new URL(value);
    if (url.origin !== origin || url.username || url.password || url.hash || url.pathname !== '/') return false;
    const seen = new Set();
    for (const [key, val] of url.searchParams) {
      if (seen.has(key)) return false;
      seen.add(key);
      if (key === 'product' && META_PUBLIC_PRODUCTS.includes(val)) continue;
      if (key === 'collection' && ['Character','Lifestyle','Sketchbook'].includes(val)) continue;
      if (key === 'fbclid' && /^[A-Za-z0-9_-]{20,250}$/.test(val)) continue;
      if (key === 'utm_source' && ['meta','facebook','instagram','fb','ig'].includes(val)) continue;
      if (key === 'utm_medium' && ['cpc','paid_social','social'].includes(val)) continue;
      // Only opaque numeric campaign/ad IDs, not freeform terms or pet names.
      if (['utm_campaign','utm_content','utm_term'].includes(key) && /^\d{5,30}$/.test(val)) continue;
      return false;
    }
    return true;
  } catch { return false; }
}
export function metaOrigin(value, production = true) {
  try {
    const url = new URL(value);
    if (url.origin !== value || url.username || url.password) return null;
    const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
    if (production && (url.protocol !== 'https:' || local || url.hostname.endsWith('.vercel.app') || !/^[a-z][a-z0-9.-]+\.[a-z]{2,}$/.test(url.hostname))) return null;
    if (!production && !['http:','https:'].includes(url.protocol)) return null;
    return value;
  } catch { return null; }
}
export function metaConfiguration(env = process.env) {
  const mode = env.META_MARKETING_ENV;
  const production = mode === 'production';
  const origin = metaOrigin(production ? env.META_PUBLIC_ORIGIN : env.META_TEST_ORIGIN, production);
  const pixelId = production ? env.META_PRODUCTION_PIXEL_ID : env.META_TEST_PIXEL_ID;
  const isolated = /^\d{5,30}$/.test(env.META_PRODUCTION_PIXEL_ID || '') && /^\d{5,30}$/.test(env.META_TEST_PIXEL_ID || '') && env.META_PRODUCTION_PIXEL_ID !== env.META_TEST_PIXEL_ID;
  const hosting = production ? env.VERCEL_ENV === 'production' : env.META_TEST_MODE === 'true' && env.VERCEL_ENV !== 'preview' && /^TEST[A-Za-z0-9]{1,100}$/.test(env.META_TEST_EVENT_CODE || '');
  const enabled = env.META_ENABLED === 'true' && ['production','test'].includes(mode) && isolated && hosting && Boolean(origin) && env.META_INTERNAL_TRAFFIC !== 'true' && env.STRIPE_SANDBOX_TEST_MODE !== 'true';
  const token = production ? env.META_PRODUCTION_ACCESS_TOKEN : env.META_TEST_ACCESS_TOKEN;
  return { metaEnabled: Boolean(enabled), metaCapiEnabled: Boolean(enabled && env.META_CAPI_ENABLED === 'true' && token),
    metaEnvironment: enabled ? mode : null, metaOrigin: enabled ? origin : null, pixelId: enabled ? pixelId : null };
}