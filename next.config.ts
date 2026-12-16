import type { NextConfig } from 'next';

const config: NextConfig = {
  devIndicators: false,
  serverExternalPackages: ['sharp', 'heic-convert', 'heic-decode', 'file-type'],
  outputFileTracingIncludes: {
    '/*': ['./index.html', './print-admin.html', './gallery.css', './gallery-client.js', './desktop-dog.webp',
      './Dachshund-Nose-Boop-Reference.png',
      './daschund-reference-martini.png',
      './Dachschund-After.png',
      './Dashschund-After-Charc.png',
      './dashschund-portrait.png',
      './Belly-Up Black and Tan Dachshund.png',
      './Dachshund-Bubble Bath-Portrait.png',
      './martini-boop-reference.png',
      './operations-admin.html', './operations-admin.js',
      './stripe-client.js', './print-admin.js', './commerce-admin.js', './commerce-admin.html', './product-catalog.js', './node_modules/lucide/dist/umd/lucide.min.js',
      './node_modules/heic2any/dist/heic2any.min.js'],
  },
  outputFileTracingExcludes: { '/*': ['./.env', './.env.*', './.local/**', './.projects/**', './.agents/**', './test/**'] },
  async headers() {
    return [{ source: '/:path*', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=()' },
      { key: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self' 'unsafe-inline' https://connect.facebook.net https://us-assets.i.posthog.com https://eu-assets.i.posthog.com; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.supabase.co https://www.facebook.com; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://us.i.posthog.com https://eu.i.posthog.com https://us-assets.i.posthog.com https://eu-assets.i.posthog.com https://www.facebook.com https://connect.facebook.net; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'" },
    ] }, { source: '/heic-worker.js', headers: [
      { key: 'Content-Security-Policy', value: "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'none'" },
    ] }];
  },
};
export default config;