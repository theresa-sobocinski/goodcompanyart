import type { ReactNode } from 'react';
import AdminAuth from './admin-auth';
export const metadata = { robots: { index: false, follow: false }, referrer: 'no-referrer' as const };
export default function AdminLayout({ children }: { children: ReactNode }) {
  return <><AdminAuth />{children}</>;
}