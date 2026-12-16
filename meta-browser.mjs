import { META_BROWSER_EVENTS, publicMetaUrl } from './meta-policy.mjs';

const suspended = new WeakSet();
const initializedPixels = new WeakMap();
export function browserPrivacyOptOut(browser = window) {
  try {
    return browser.navigator.doNotTrack === '1' || browser.navigator.globalPrivacyControl === true ||
      browser.localStorage.getItem('goodcompany-internal-testing') === 'true';
  } catch { return true; }
}
export function metaIdentifierKeys(config) {
  if (!['production','test'].includes(config?.metaEnvironment) || !/^\d+$/.test(config?.pixelId || '')) return null;
  const scope = `${config.metaEnvironment}:${config.pixelId}`;
  return { fbp: `goodcompany-fbp:${scope}`, fbc: `goodcompany-fbc:${scope}` };
}
export function suspendMetaPixel(browser = window) {
  suspended.add(browser);
  browser.fbq?.('consent', 'revoke');
}
export function browserMetaAllowed(config, browser = window) {
  try {
    return !suspended.has(browser) && config?.metaEnabled === true && publicMetaUrl(browser.location.href, config.metaOrigin) &&
      !browserPrivacyOptOut(browser);
  } catch { return false; }
}
export function clearMetaIdentifiers(browser = window) {
  const names = ['goodcompany-fbp','goodcompany-fbc'];
  try {
    for (let i = 0; i < browser.localStorage.length; i++) {
      const name = browser.localStorage.key(i);
      if (/^goodcompany-fb[pc]:/.test(name || '')) names.push(name);
    }
  } catch {}
  for (const name of names) { try { browser.localStorage.removeItem(name); } catch {} }
  for (const name of ['_fbp','_fbc']) browser.document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax${browser.location.protocol === 'https:' ? '; Secure' : ''}`;
  browser.fbq?.('consent', 'revoke');
}
export function startMetaPixel(config, browser = window) {
  if (!browserMetaAllowed(config, browser)) return false;
  if (!browser.fbq) {
    const fbq = (...args) => { if (fbq.callMethod) fbq.callMethod(...args); else fbq.queue.push(args); };
    fbq.queue = []; fbq.push = fbq; fbq.loaded = true; fbq.version = '2.0'; browser.fbq = fbq;
    const script = browser.document.createElement('script');
    script.src = 'https://connect.facebook.net/en_US/fbevents.js'; script.async = true;
    browser.document.head.append(script);
  }
  // Meta otherwise adds automatic button/form metadata and matching signals.
  browser.fbq('consent', 'revoke');
  browser.fbq('set', 'autoConfig', false, config.pixelId);
  const pixels = initializedPixels.get(browser) || new Set();
  if (!pixels.has(config.pixelId)) browser.fbq('init', config.pixelId);
  pixels.add(config.pixelId); initializedPixels.set(browser, pixels);
  browser.fbq('consent', 'grant');
  return true;
}
export function trackMetaBrowser(config, event, eventId, browser = window) {
  if (!META_BROWSER_EVENTS[event] || !browser.fbq || !browserMetaAllowed(config, browser)) return false;
  browser.fbq('trackSingle', config.pixelId, META_BROWSER_EVENTS[event], {}, { eventID: eventId });
  return true;
}
// Native history changes drive the storefront as well as Next navigation.
// Revoke BEFORE changing the URL, never after the SDK can observe a private URL.
export function watchMetaNavigation(onChange, browser = window) {
  const originals = {};
  for (const method of ['pushState','replaceState']) {
    const original = browser.history[method]; originals[method] = original;
    const wrapped = function (...args) {
      onChange(args[2] == null ? browser.location.href : new URL(args[2], browser.location.href).href);
      return original.apply(this, args);
    };
    browser.history[method] = wrapped;
    originals[`${method}Wrapper`] = wrapped;
  }
  const changed = () => onChange(browser.location.href);
  browser.addEventListener('popstate', changed); browser.addEventListener('hashchange', changed);
  browser.addEventListener('storage', changed);
  return () => {
    for (const method of ['pushState','replaceState']) if (browser.history[method] === originals[`${method}Wrapper`]) browser.history[method] = originals[method];
    browser.removeEventListener('popstate', changed); browser.removeEventListener('hashchange', changed); browser.removeEventListener('storage', changed);
  };
}