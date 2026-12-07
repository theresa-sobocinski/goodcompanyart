'use client';
import { useEffect } from 'react';
import AnalyticsClient from './analytics-client';

let loading: Promise<void> | undefined;
function loadScripts(sources: string[]) {
  return sources.reduce((previous, src) => previous.then(() => new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Storefront asset unavailable.'));
    document.body.appendChild(script);
  })), Promise.resolve());
}
export default function StorefrontClient({ admin = false }: { admin?: boolean }) {
  useEffect(() => {
    loading ??= loadScripts(admin ? ['/print-admin.js'] :
      ['/product-catalog.js', '/storefront.js', '/stripe-client.js', '/lucide.js', '/gallery-client.js']);
    void loading.catch(() => {
      const status = document.getElementById('toast');
      if (status) status.textContent = 'Unable to load the storefront. Please refresh.';
    });
  }, [admin]);
  return admin ? null : <AnalyticsClient />;
}