import 'server-only';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import Script from 'next/script';

export const runtime = 'nodejs';
export const metadata = {
  title: 'companion piece business overview',
  robots: { index: false, follow: false },
  referrer: 'no-referrer' as const,
};

// Static shell only. Every operational read/write uses the verified admin API.
export default async function AdminOverview() {
  const html = await readFile(path.join(process.cwd(), 'operations-admin.html'), 'utf8');
  const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(match => match[1]).join('\n');
  const body = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? '';
  const markup = body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  return <><style dangerouslySetInnerHTML={{ __html: styles }} />
    <div dangerouslySetInnerHTML={{ __html: markup }} />
    <Script src="/operations-admin.js" strategy="afterInteractive" /></>;
}