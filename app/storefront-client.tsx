'use client';
import { useEffect } from 'react';
import AnalyticsClient from './analytics-client';

let loading: Promise<void> | undefined;
function loadScripts(sources: string[]) {
  // Ordered classic scripts can download together without racing their globals.
  return Promise.all(sources.map(src => new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.async = false;
    script.src = src;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Storefront asset unavailable.'));
    document.body.appendChild(script);
  }))).then(() => undefined);
}
export default function StorefrontClient({ admin = false }: { admin?: boolean }) {
  useEffect(() => {
    loading ??= loadScripts(admin ? ['/print-admin.js'] :
      ['/product-catalog.js', '/storefront.js', '/stripe-client.js', '/lucide.js', '/gallery-client.js']);
    // The gallery initializes safe browsing immediately; private data and bag
    // restoration continue independently, with purchase controls still gated.
    void loading.then(() => {
      const shell = document.getElementById('storefront-shell');
      if (shell) shell.dataset.ready = 'true';
    }).catch(() => {
      const shell = document.getElementById('storefront-shell');
      if (shell) shell.dataset.ready = 'true';
      const status = document.getElementById('toast');
      if (status) status.textContent = 'Unable to load the storefront. Please refresh.';
    });
  }, [admin]);
  return admin ? null : <AnalyticsClient />;
}