'use client';
import { useEffect, useRef, useState } from 'react';
import posthog from 'posthog-js';
import { publicMetaUrl } from '../meta-policy.mjs';
import { browserMetaAllowed, browserPrivacyOptOut, clearMetaIdentifiers, metaIdentifierKeys, startMetaPixel, suspendMetaPixel, trackMetaBrowser, watchMetaNavigation } from '../meta-browser.mjs';

type Consent = { analytics: boolean; advertising: boolean };
type Analytics = { track: (event: string, properties?: Record<string, unknown>) => Promise<void>; identify: (customerId?: string) => void; reset: () => void; sensitive: () => void; flag: (key: string, fallback: boolean | string) => boolean | string };
declare global { interface Window { goodcompanyAnalytics?: Analytics; fbq?: ((...args: unknown[]) => void) & { queue?: unknown[][]; push?: unknown; loaded?: boolean; version?: string; callMethod?: (...args: unknown[]) => void }; } }
const key = 'goodcompany-consent-v1';

export default function AnalyticsClient() {
  const [visible, setVisible] = useState(false);
  const [trackingAvailable, setTrackingAvailable] = useState(false);
  const [consent, setConsent] = useState<Consent>({ analytics: false, advertising: false });
  const [consentLoaded, setConsentLoaded] = useState(false);
  const suspended = useRef(false);
  const contextRequests = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    let disposed = false;
    let available = false;
    void (async () => {
      try {
        const response = await fetch('/api/analytics/config', { signal: AbortSignal.timeout(3000) });
        if (!response.ok) return;
        const config = await response.json();
        if (disposed || (config.enabled !== true && !browserMetaAllowed(config))) return;
        available = true;
        setTrackingAvailable(true);
        // Preferences open only on request; missing/invalid consent stays opted out.
        try { const saved = localStorage.getItem(key); if (saved) { const parsed = JSON.parse(saved); setConsent({ analytics: parsed?.analytics === true, advertising: parsed?.advertising === true }); } }
        catch { /* Keep optional tracking off when preferences cannot be read. */ }
        setConsentLoaded(true);
      } catch { /* Tracking unavailable: no consent prompt or opt-in. */ }
    })();
    const show = () => { if (available) setVisible(true); };
    window.addEventListener('goodcompany:privacy-settings', show);
    return () => { disposed = true; window.removeEventListener('goodcompany:privacy-settings', show); };
  }, []);
  useEffect(() => {
    if (!consentLoaded) return;
    let disposed = false;
    let initialized = false;
    let initializing = false;
    let revoked = false;
    let sensitive = suspended.current || !publicMetaUrl(location.href, location.origin);
    if (sensitive) suspended.current = true;
    let visitor = '';
    let customer: string | undefined;
    let sessionId = '';
    let config: { enabled: boolean; metaEnabled: boolean; host: string; projectKey: string; pixelId: string; metaOrigin: string };
    let metaStarted = false;
    const suspend = () => {
      sensitive = true; suspended.current = true; metaStarted = false; suspendMetaPixel();
      if (initialized && config?.enabled) { posthog.stopSessionRecording(); posthog.opt_out_capturing(); }
    };
    const revoke = () => {
      revoked = true; metaStarted = false; initialized = false; clearMetaIdentifiers();
      localStorage.removeItem('goodcompany-visitor-v1');
      if (config?.enabled) { posthog.stopSessionRecording(); posthog.opt_out_capturing(); }
      void post('context', { analyticsConsent: false, advertisingConsent: false });
    };
    const post = async (path: string, body: unknown) => {
      const send = async () => {
        try { const response = await fetch(`/api/analytics/${path}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(3000) }); return await response.json(); } catch { return null; }
      };
      // A withdrawal must follow any in-flight opt-in, including across effects.
      if (path !== 'context') return send();
      const pending = contextRequests.current.then(send);
      contextRequests.current = pending; return pending;
    };
    const attribution = () => {
      const params = new URLSearchParams(location.search);
      return { ...Object.fromEntries(['utm_source','utm_medium','utm_campaign','utm_content','utm_term'].map(k => [k, params.get(k)])),
        referrer: document.referrer && new URL(document.referrer).origin !== location.origin ? new URL(document.referrer).origin : undefined, landing_page: `${location.origin}${location.pathname}` };
    };
    const initialize = async () => {
      if (initializing || disposed || initialized || revoked) return;
      initializing = true;
      try {
        config = await (await fetch('/api/analytics/config', { signal: AbortSignal.timeout(3000) })).json();
        if (disposed || (!config.enabled && !config.metaEnabled)) return;
        const analytics = consent.analytics && config.enabled;
        const advertising = consent.advertising && browserMetaAllowed(config) && !sensitive;
        if (browserPrivacyOptOut() || (!consent.analytics && !consent.advertising)) { revoke(); return; }
        // Private DOM is not a consent withdrawal. Never submit its URL/context
        // or replace a previously verified public marketing source snapshot.
        if (sensitive) { suspend(); return; }
        if (!analytics && !advertising) return;
        visitor = localStorage.getItem('goodcompany-visitor-v1') || crypto.randomUUID();
        localStorage.setItem('goodcompany-visitor-v1', visitor);
        let fbp: string | undefined; let fbc: string | undefined;
        const keys = metaIdentifierKeys(config);
        if (advertising && keys) {
          fbp = localStorage.getItem(keys.fbp) || `fb.1.${Date.now()}.${crypto.randomUUID().replaceAll('-', '')}`;
          localStorage.setItem(keys.fbp, fbp);
          const click = new URLSearchParams(location.search).get('fbclid');
          fbc = click && /^[A-Za-z0-9_-]{1,250}$/.test(click) ? `fb.1.${Date.now()}.${click}` : localStorage.getItem(keys.fbc) || undefined;
          if (fbc) localStorage.setItem(keys.fbc, fbc);
          document.cookie = `_fbp=${fbp}; Path=/; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
          if (fbc) document.cookie = `_fbc=${fbc}; Path=/; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
        }
        const result = await post('context', { analyticsConsent: analytics, advertisingConsent: advertising, visitorId: visitor, attribution: analytics ? attribution() : {}, fbp, fbc });
        if (disposed || revoked) return;
        if (browserPrivacyOptOut()) { revoke(); return; }
        if (sensitive) { suspend(); return; }
        if (!result?.saved) { clearMetaIdentifiers(); return; }
        sessionId = result.sessionId; customer = result.customerId || undefined;
        // No auto-captured clicks, forms, network requests, errors or DOM. All
        // captures use the centralized allowlisted server interface.
        if (analytics) {
        posthog.init(config.projectKey, { api_host: config.host, autocapture: false, capture_pageview: false, capture_pageleave: false,
          bootstrap: { distinctID: customer || visitor, isIdentifiedID: Boolean(customer) },
          disable_session_recording: true, enable_recording_console_log: false, person_profiles: 'identified_only',
          persistence: 'localStorage', mask_all_text: true, mask_all_element_attributes: true,
          session_recording: { maskAllInputs: true, maskTextSelector: '*', blockSelector: 'img, svg, canvas, video, input, textarea, .commerce-order, #modal, .petbar, .gallery-grid' },
          before_send: event => {
            if (disposed || sensitive || revoked || browserPrivacyOptOut()) return null;
            if (!event || !['$identify','$feature_flag_called'].includes(event.event)) return null;
            const safe: Record<string, unknown> = {};
            for (const name of ['$anon_distinct_id','$feature_flag','$feature_flag_response','$feature_flag_request_id','distinct_id','$device_id','$user_id']) if (event.properties[name] != null) safe[name] = event.properties[name];
            event.properties = safe; return event;
          } });
        posthog.register({ $ip: null });
        posthog.opt_in_capturing();
        if (customer) posthog.identify(customer);
        }
        initialized = true;
        if (advertising) metaStarted = startMetaPixel(config);
        void window.goodcompanyAnalytics?.track('$pageview');
      } catch { /* Analytics must never interrupt the storefront. */ }
      finally { initializing = false; }
    };
    window.goodcompanyAnalytics = {
      track: async (event, properties = {}) => {
        if (browserPrivacyOptOut()) { revoke(); return; }
        if (!initialized || disposed || sensitive || (!consent.analytics && !consent.advertising)) return;
        if (!publicMetaUrl(location.href, location.origin)) { suspend(); return; }
        const eventId = crypto.randomUUID();
        // Browser and server use the exact same ID for deduplication. Purchases
        // are server-only; no success-page conversion is emitted.
        if (metaStarted && consent.advertising) trackMetaBrowser(config, event, eventId);
        if (event === 'purchase' || event === 'refund') return;
        void post('events', { event, eventId, properties: { ...properties, device_category: innerWidth < 768 ? 'mobile' : 'desktop' } });
      },
      identify: id => { if (browserPrivacyOptOut()) { revoke(); return; } if (sensitive || revoked) return; customer = id; if (initialized && id && consent.analytics && config?.enabled) posthog.identify(id); else if (!initialized) void initialize(); },
      sensitive: () => { if (browserPrivacyOptOut()) revoke(); suspend(); },
      reset: () => {
        customer = undefined; if (config?.enabled && consent.analytics) posthog.reset(true); revoke();
      },
      flag: (name, fallback) => { if (browserPrivacyOptOut()) { revoke(); return fallback; } try { return initialized && consent.analytics && config?.enabled && !sensitive ? posthog.getFeatureFlag(name, { send_event: true }) ?? fallback : fallback; } catch { return fallback; } },
    };
    const unwatch = watchMetaNavigation((next: string) => {
      let stored: Consent | null = null;
      try { stored = JSON.parse(localStorage.getItem(key) || 'null'); } catch {}
      if (browserPrivacyOptOut() || (consent.advertising && stored?.advertising !== true) || (consent.analytics && stored?.analytics !== true)) revoke();
      if (!publicMetaUrl(next, location.origin)) suspend();
    });
    void initialize();
    return () => { disposed = true; unwatch(); if (initialized && config?.enabled && consent.analytics) { posthog.stopSessionRecording(); posthog.opt_out_capturing(); } window.fbq?.('consent', 'revoke'); void sessionId; };
  }, [consent, consentLoaded]);
  const save = (value: Consent) => {
    if ((consent.advertising && !value.advertising) || (consent.analytics && !value.analytics) || (!value.analytics && !value.advertising)) window.goodcompanyAnalytics?.reset();
    try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
    setConsent(value); setVisible(false);
  };
  if (!trackingAvailable) return null;
  return <>{!visible && <button aria-label="Privacy preferences" onClick={() => setVisible(true)} style={{ position: 'fixed', bottom: 8, right: 8, zIndex: 9000, background: '#f8f5ef', color: '#24271f', border: '1px solid #c8c7bb', padding: '4px 8px', fontSize: 11 }}>Privacy</button>}{visible && <aside role="dialog" aria-label="Privacy preferences" style={{ position: 'fixed', bottom: 18, left: 18, right: 18, maxWidth: 520, zIndex: 10000, padding: 20, background: '#f8f5ef', color: '#24271f', border: '1px solid #c8c7bb', boxShadow: '0 6px 24px #0002', borderRadius: 8 }}>
    <strong>Your privacy, with The Companion Piece.</strong><p>Optional analytics helps improve the shop. Advertising measurement is separate. Your photos and artwork are never included.</p>
    <button onClick={() => save({ analytics: false, advertising: false })}>Essential only</button>{' '}
    <button onClick={() => save({ analytics: true, advertising: false })}>Allow analytics</button>{' '}
    <button onClick={() => save({ analytics: false, advertising: true })}>Allow advertising</button>{' '}
    <button onClick={() => save({ analytics: true, advertising: true })}>Allow both</button>
  </aside>}</>;
}