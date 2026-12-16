import type { Metadata } from 'next';
import { storefrontSource } from '../lib/server/storefront';
import StorefrontClient from './storefront-client';
import { SITE_URL, organizationData, jsonLd } from '../seo.mjs';

export const metadata: Metadata = { alternates: { canonical: `${SITE_URL}/` } };

export default async function Storefront() {
  const { styles, markup } = await storefrontSource();
  return <><style dangerouslySetInnerHTML={{ __html: `${styles}\n#storefront-shell[data-ready="false"] #app{visibility:hidden}` }} />
    <noscript><style>{'#storefront-shell[data-ready="false"] #app{visibility:visible}'}</style></noscript>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(organizationData) }} />
    <link rel="stylesheet" href="/gallery.css" />
    {['/product-catalog.js', '/storefront.js', '/stripe-client.js', '/lucide.js', '/gallery-client.js'].map(src =>
      <link key={src} rel="preload" href={src} as="script" />)}
    <div id="storefront-shell" data-ready="false"><div dangerouslySetInnerHTML={{ __html: markup }} /><StorefrontClient /></div></>;
}