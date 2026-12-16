import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { deploymentIndexable, SITE_URL, SITE_TITLE, SITE_DESCRIPTION, SHARE_IMAGE } from '../seo.mjs';

export const metadata: Metadata = {
  title: 'companion piece — Your pet, turned into art.',
  description: "Upload a photo, choose your favorite art style, and we'll turn your pet into a framed piece of art.",
  metadataBase: new URL(SITE_URL),
  robots: deploymentIndexable() ? { index: true, follow: true } : { index: false, follow: false, noarchive: true, noimageindex: true },
  openGraph: {
    type: 'website', siteName: 'companion piece', title: SITE_TITLE, description: SITE_DESCRIPTION,
    url: `${SITE_URL}/`, locale: 'en_US',
    images: [{ url: SHARE_IMAGE, alt: 'Personalized pet portraits above a cobalt sofa' }],
  },
  twitter: { card: 'summary_large_image', title: SITE_TITLE, description: SITE_DESCRIPTION, images: [SHARE_IMAGE] },
  verification: process.env.GOOGLE_SITE_VERIFICATION ? { google: process.env.GOOGLE_SITE_VERIFICATION } : undefined,
};
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>
    {process.env.NODE_ENV === 'development' && (
      // Next.js can still show issue badges with devIndicators disabled.
      // Keep development diagnostics in the terminal, not on the storefront.
      <style>{'nextjs-portal { display: none !important; }'}</style>
    )}
    {children}
  </body></html>;
}