// Only public, non-personalized content belongs in search metadata.
export const SITE_URL = 'https://thecompanionpiece.com';
export const SITE_TITLE = 'companion piece — Your pet, turned into art.';
export const SITE_DESCRIPTION = "Upload a photo, choose your favorite art style, and we'll turn your pet into a framed piece of art.";
export const SHARE_IMAGE = '/artwork/desktop-dog-no-mat-v1.webp';
export const NOINDEX = 'noindex, nofollow, noarchive, nosnippet, noimageindex';
export const PRIVATE_PATHS = ['/api/', '/admin', '/account', '/checkout', '/orders', '/preview', '/uploads', '/index.html'];
const marketingKeys = new Set(['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'utm_id', 'fbclid', 'gclid', 'msclkid']);

export function deploymentIndexable(env = process.env) {
  if (env.PRELAUNCH_MODE === 'true' || env.SEO_INDEXING_ENABLED === 'false') return false;
  // Vercel deployment scope, not payment/database mode, controls preview indexing.
  return env.VERCEL_ENV ? env.VERCEL_ENV === 'production' : env.APP_ENV === 'production';
}

export function privateSearchParams(params) {
  return [...params.keys()].some(key => !marketingKeys.has(key));
}

export function indexingHeaders(url, env = process.env) {
  const canonicalHost = ['thecompanionpiece.com', 'www.thecompanionpiece.com'].includes(url.hostname);
  const privatePage = url.pathname !== '/' && url.pathname !== '/robots.txt' && url.pathname !== '/sitemap.xml'
    && !url.pathname.startsWith('/artwork/');
  if (!deploymentIndexable(env) || !canonicalHost || privatePage || privateSearchParams(url.searchParams)) {
    return { 'x-robots-tag': NOINDEX, 'cache-control': 'private, no-store' };
  }
  return {};
}

export function robotsPolicy(env = process.env) {
  return deploymentIndexable(env)
    ? { rules: { userAgent: '*', allow: '/', disallow: PRIVATE_PATHS }, sitemap: `${SITE_URL}/sitemap.xml` }
    : { rules: { userAgent: '*', disallow: '/' } };
}

export function robotsText(env = process.env) {
  const policy = robotsPolicy(env);
  return `User-agent: *\n${policy.rules.allow ? 'Allow: /\n' : ''}${[].concat(policy.rules.disallow).map(value => `Disallow: ${value}\n`).join('')}${policy.sitemap ? `Sitemap: ${policy.sitemap}\n` : ''}`;
}

export function sitemapEntries(env = process.env) {
  // Query-driven product/collection views are not independent canonical pages.
  return deploymentIndexable(env) ? [{ url: `${SITE_URL}/` }] : [];
}

export function sitemapText(env = process.env) {
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${sitemapEntries(env).map(entry => `<url><loc>${entry.url}</loc></url>`).join('')}</urlset>`;
}

export const organizationData = {
  '@context': 'https://schema.org', '@type': 'Organization', '@id': `${SITE_URL}/#organization`,
  name: 'companion piece', url: `${SITE_URL}/`, image: `${SITE_URL}${SHARE_IMAGE}`,
};
export const jsonLd = value => JSON.stringify(value).replace(/</g, '\\u003c');

export function legacySeoHead(env = process.env) {
  return `<meta name="description" content="${SITE_DESCRIPTION.replace(/"/g, '&quot;')}"><link rel="canonical" href="${SITE_URL}/"><meta name="robots" content="${deploymentIndexable(env) ? 'index, follow' : NOINDEX}"><meta property="og:type" content="website"><meta property="og:site_name" content="companion piece"><meta property="og:title" content="${SITE_TITLE}"><meta property="og:description" content="${SITE_DESCRIPTION}"><meta property="og:url" content="${SITE_URL}/"><meta property="og:image" content="${SITE_URL}${SHARE_IMAGE}"><meta property="og:image:alt" content="Personalized pet portraits above a cobalt sofa"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${SITE_TITLE}"><meta name="twitter:description" content="${SITE_DESCRIPTION}"><meta name="twitter:image" content="${SITE_URL}${SHARE_IMAGE}">`;
}

// Visible when scripting is disabled; replaced by the real storefront on startup.
export const publicFallback = `<section class="section"><h1>Your pet, framed.</h1><p>Personalized fine art prints, framed and ready to hang.</p><p>${SITE_DESCRIPTION}</p><h2>How it works</h2><p>Upload a photo, choose your artwork and frame. Preview before you buy.</p><noscript><p>Enable JavaScript to personalize your artwork and shop.</p></noscript></section>`;