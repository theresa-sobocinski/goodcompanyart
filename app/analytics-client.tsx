'use client';
import { useEffect, useState } from 'react';
import posthog from 'posthog-js';

type Consent = { analytics: boolean; advertising: boolean };
type Analytics = { track: (event: string, properties?: Record<string, unknown>) => Promise<void>; identify: (customerId?: string) => void; reset: () => void; sensitive: () => void; flag: (key: string, fallback: boolean | string) => boolean | string };
declare global { interface Window { goodcompanyAnalytics?: Analytics; fbq?: ((...args: unknown[]) => void) & { queue?: unknown[][]; push?: unknown; loaded?: boolean; version?: string; callMethod?: (...args: unknown[]) => void }; } }
const key = 'goodcompany-consent-v1';
const metaNames: Record<string, string> = { '$pageview': 'PageView', product_viewed: 'ViewContent', begin_checkout: 'InitiateCheckout', gallery_viewed: 'PersonalizedGalleryViewed' };

export default function AnalyticsClient() {
  const [visible, setVisible] = useState(false);
  const [consent, setConsent] = useState<Consent>({ analytics: false, advertising: false });
  useEffect(() => {
    try { const saved = localStorage.getItem(key); if (saved) setConsent(JSON.parse(saved)); else setVisible(true); } catch { setVisible(true); }
    const show = () => setVisible(true);
    window.addEventListener('goodcompany:privacy-settings', show);
    return () => window.removeEventListener('goodcompany:privacy-settings', show);
  }, []);
  useEffect(() => {
    let disposed = false;
    let initialized = false;
    let initializing = false;
    let sensitive = Boolean(new URLSearchParams(location.search).get('order') || new URLSearchParams(location.search).get('session_id') || location.pathname.startsWith('/admin'));
    let visitor = '';
    let customer: string | undefined;
    let sessionId = '';
    let config: { enabled: boolean; metaEnabled: boolean; host: string; projectKey: string; pixelId: string };
    const post = async (path: string, body: unknown) => {
      try { const response = await fetch(`/api/analytics/${path}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(3000) }); return await response.json(); } catch { return null; }
    };
    const attribution = () => {
      const params = new URLSearchParams(location.search);
      return { ...Object.fromEntries(['utm_source','utm_medium','utm_campaign','utm_content','utm_term'].map(k => [k, params.get(k)])),
        referrer: document.referrer && new URL(document.referrer).origin !== location.origin ? document.referrer : undefined, landing_page: location.href };
    };
    const initialize = async () => {
      if (initializing || disposed || initialized) return;
      initializing = true;
      try {
        config = await (await fetch('/api/analytics/config', { signal: AbortSignal.timeout(3000) })).json();
        if (disposed || !config.enabled) return;
        if (!consent.analytics || navigator.doNotTrack === '1' || (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl) {
          await post('context', { analyticsConsent: false }); return;
        }
        visitor = localStorage.getItem('goodcompany-visitor-v1') || crypto.randomUUID();
        localStorage.setItem('goodcompany-visitor-v1', visitor);
        let fbp: string | undefined; let fbc: string | undefined;
        if (consent.advertising && config.metaEnabled && !sensitive) {
          fbp = localStorage.getItem('goodcompany-fbp') || `fb.1.${Date.now()}.${crypto.randomUUID().replaceAll('-', '')}`;
          localStorage.setItem('goodcompany-fbp', fbp);
          const click = new URLSearchParams(location.search).get('fbclid');
          fbc = click && /^[A-Za-z0-9_-]{1,250}$/.test(click) ? `fb.1.${Date.now()}.${click}` : localStorage.getItem('goodcompany-fbc') || undefined;
          if (fbc) localStorage.setItem('goodcompany-fbc', fbc);
          document.cookie = `_fbp=${fbp}; Path=/; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
          if (fbc) document.cookie = `_fbc=${fbc}; Path=/; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
        }
        const result = await post('context', { analyticsConsent: true, advertisingConsent: consent.advertising, visitorId: visitor, attribution: attribution(), fbp, fbc });
        if (disposed || !result?.saved) return;
        sessionId = result.sessionId; customer = result.customerId || undefined;
        // No auto-captured clicks, forms, network requests, errors or DOM. All
        // captures use the centralized allowlisted server interface.
        posthog.init(config.projectKey, { api_host: config.host, autocapture: false, capture_pageview: false, capture_pageleave: false,
          bootstrap: { distinctID: customer || visitor, isIdentifiedID: Boolean(customer) },
          disable_session_recording: true, enable_recording_console_log: false, person_profiles: 'identified_only',
          persistence: 'localStorage', mask_all_text: true, mask_all_element_attributes: true,
          session_recording: { maskAllInputs: true, maskTextSelector: '*', blockSelector: 'img, svg, canvas, video, input, textarea, .commerce-order, #modal, .petbar, .gallery-grid' },
          before_send: event => {
            if (!event || !['$identify','$feature_flag_called'].includes(event.event)) return null;
            const safe: Record<string, unknown> = {};
            for (const name of ['$anon_distinct_id','$feature_flag','$feature_flag_response','$feature_flag_request_id','distinct_id','$device_id','$user_id']) if (event.properties[name] != null) safe[name] = event.properties[name];
            event.properties = safe; return event;
          } });
        posthog.register({ $ip: null });
        posthog.opt_in_capturing();
        if (customer) posthog.identify(customer);
        initialized = true;
        // Meta pixel is deliberately loaded only on public, query-free pages.
        // Its library auto-attaches the current URL, so private routes must never load it.
        if (consent.advertising && config.metaEnabled && !sensitive && !location.search) {
          const fbq: NonNullable<Window['fbq']> = (...args: unknown[]) => { if (fbq.callMethod) fbq.callMethod(...args); else fbq.queue?.push(args); };
          if (!window.fbq) {
            fbq.queue = []; fbq.push = fbq; fbq.loaded = true; fbq.version = '2.0'; window.fbq = fbq;
            const script = document.createElement('script'); script.src = 'https://connect.facebook.net/en_US/fbevents.js'; script.async = true; document.head.append(script);
            fbq('init', config.pixelId); fbq('consent', 'grant');
          } else window.fbq('consent', 'grant');
        }
        void window.goodcompanyAnalytics?.track('$pageview');
      } catch { /* Analytics must never interrupt the storefront. */ }
      finally { initializing = false; }
    };
    window.goodcompanyAnalytics = {
      track: async (event, properties = {}) => {
        if (!initialized || disposed || !consent.analytics) return;
        const eventId = crypto.randomUUID();
        // Browser and server use the exact same ID for deduplication. Purchases
        // are server-only; no success-page conversion is emitted.
        if (!sensitive && consent.advertising && metaNames[event] && window.fbq) {
          window.fbq('track' + (['gallery_viewed'].includes(event) ? 'Custom' : ''), metaNames[event], {}, { eventID: eventId });
        }
        void post('events', { event, eventId, properties: { ...properties, device_category: innerWidth < 768 ? 'mobile' : 'desktop' } });
      },
      identify: id => { customer = id; if (initialized && id) posthog.identify(id); else if (!initialized && config?.enabled) void initialize(); },
      sensitive: () => { sensitive = true; posthog.stopSessionRecording(); window.fbq?.('consent', 'revoke'); },
      reset: () => {
        initialized = false; customer = undefined; posthog.reset(true); window.fbq?.('consent', 'revoke');
        localStorage.removeItem('goodcompany-visitor-v1'); localStorage.removeItem('goodcompany-fbp'); localStorage.removeItem('goodcompany-fbc');
        document.cookie = '_fbp=; Path=/; Max-Age=0; SameSite=Lax'; document.cookie = '_fbc=; Path=/; Max-Age=0; SameSite=Lax';
        void post('context', { analyticsConsent: false });
      },
      flag: (name, fallback) => { try { return initialized ? posthog.getFeatureFlag(name, { send_event: true }) ?? fallback : fallback; } catch { return fallback; } },
    };
    void initialize();
    return () => { disposed = true; if (initialized) posthog.opt_out_capturing(); window.fbq?.('consent', 'revoke'); void sessionId; };
  }, [consent]);
  const save = (value: Consent) => {
    window.goodcompanyAnalytics?.reset();
    try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
    setConsent(value); setVisible(false);
  };
  return <>{!visible && <button aria-label="Privacy preferences" onClick={() => setVisible(true)} style={{ position: 'fixed', bottom: 8, right: 8, zIndex: 9000, background: '#f8f5ef', color: '#24271f', border: '1px solid #c8c7bb', padding: '4px 8px', fontSize: 11 }}>Privacy</button>}{visible && <aside role="dialog" aria-label="Privacy preferences" style={{ position: 'fixed', bottom: 18, left: 18, right: 18, maxWidth: 520, zIndex: 10000, padding: 20, background: '#f8f5ef', color: '#24271f', border: '1px solid #c8c7bb', boxShadow: '0 6px 24px #0002', borderRadius: 8 }}>
    <strong>Your privacy, in goodcompany.</strong><p>Optional analytics helps improve the shop. Advertising measurement is separate. Your photos and artwork are never included.</p>
    <button onClick={() => save({ analytics: false, advertising: false })}>Essential only</button>{' '}
    <button onClick={() => save({ analytics: true, advertising: false })}>Allow analytics</button>{' '}
    <button onClick={() => save({ analytics: true, advertising: true })}>Allow both</button>
  </aside>}</>;
}