import 'server-only';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import Script from 'next/script';

export const runtime = 'nodejs';
export const metadata = {
  title: 'companion piece · Orders',
  robots: { index: false, follow: false },
  referrer: 'no-referrer' as const,
};

// Like the print page, render only a static HTML shell. All operational data
// stays behind verified bearer authorization in handleCommerceAdmin. Read the
// source here rather than changing the shared storefront/print adapters.
export default async function OrdersAdmin() {
  const html = await readFile(path.join(process.cwd(), 'commerce-admin.html'), 'utf8');
  const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(match => match[1]).join('\n');
  const body = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? '';
  const markup = body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  return <><style dangerouslySetInnerHTML={{ __html: styles }} />
    <div dangerouslySetInnerHTML={{ __html: markup }} />
    <Script src="/commerce-admin.js" strategy="afterInteractive" /></>;
}