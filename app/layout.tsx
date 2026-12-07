import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'goodcompany — Your pet, turned into art.',
  description: "Upload a photo, choose your favorite art style, and we'll turn your pet into a framed piece of art.",
};
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}