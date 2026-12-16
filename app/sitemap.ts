import type { MetadataRoute } from 'next';
import { sitemapEntries } from '../seo.mjs';

export const dynamic = 'force-dynamic';
export default function sitemap(): MetadataRoute.Sitemap {
  return sitemapEntries();
}