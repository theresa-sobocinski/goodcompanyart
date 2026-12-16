import 'server-only';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { publicFallback } from '../../seo.mjs';

// Each pattern has a small, known boundary; never match through embedded assets.
export function transformStorefrontScript(source: string) {
  const replaceExpected = (pattern: RegExp, replacement: string, count = 1) => {
    const matches = [...source.matchAll(pattern)];
    if (matches.length !== count) throw new Error('Storefront catalog source changed.');
    source = source.replace(pattern, () => replacement);
  };
  replaceExpected(/"hero"\s*:\s*"data:image\/jpeg;base64,[^"]+"/g, '"hero":"/artwork/desktop-dog-no-mat-v1.webp"');
  // The gallery renderer owns first paint. Avoid a hidden demo render that
  // downloads full-size samples before responsive display URLs are attached.
  replaceExpected(/window\.goodcompanyStore=\{state,products,render,renderCart,toast\};render\(\);/g,
    'window.goodcompanyStore={state,products,render,renderCart,toast};');
  replaceExpected(/const frameLabels=\{[^{};\r\n]*\};(?=const frameGroups=)/g,
    'const frameLabels=globalThis.goodcompanyCatalog.frameLabels;');
  replaceExpected(/const frameGroups=\[\{name:'Oak',items:\[\[[^;\r\n]*?\]\]\}\];(?=const frameImages=)/g,
    'const frameGroups=globalThis.goodcompanyCatalog.frameGroups;');
  replaceExpected(/<span>From \$89<\/span>/g,
    '<span>${globalThis.goodcompanyCatalog.marketing.fromPriceCents == null ? "Pricing unavailable" : "From " + money(globalThis.goodcompanyCatalog.marketing.fromPriceCents / 100)}</span>', 2);
  replaceExpected(/"What sizes are available\? 9 × 12 in\. for \$69, 12 × 16 in\. for \$89, and 18 × 24 in\. for \$1[34]9\. Prices are shown in USD\."/g,
    '`What sizes are available? ${Object.entries(sizePrices).map(([size, price]) => size + " in. for " + money(price)).join(", ")}. Prices are shown in USD.`');
  replaceExpected(/Math\.floor\(x\/3\)\*48/g,
    'Math.floor(x/3)*(globalThis.goodcompanyCatalog.marketing.galleryDiscountCents/100)');
  const bundlePattern = /Pick any three 12 × 16 (framed artworks|artworks from the same pet) for \$219\./g;
  if ([...source.matchAll(bundlePattern)].length !== 2) throw new Error('Storefront bundle source changed.');
  source = source.replace(bundlePattern, (_match, description) =>
    'Pick any three 12 × 16 ' + description + '${globalThis.goodcompanyCatalog.settings.galleryThreePriceCents == null ? ". Bundle pricing unavailable." : " for " + money(globalThis.goodcompanyCatalog.settings.galleryThreePriceCents / 100) + "."}');
  return source;
}

// Preserve the existing marketing assets and markup as the migration source.
export async function storefrontSource(admin = false) {
  const html = admin
    ? await readFile(path.join(process.cwd(), 'print-admin.html'), 'utf8')
    : await readFile(path.join(process.cwd(), 'index.html'), 'utf8');
  const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(match => match[1]).join('\n');
  const body = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? '';
  const markup = body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace('<main id="app"></main>', `<main id="app">${publicFallback}</main>`);
  const embedded = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(match => !/\bsrc=/.test(match[1])).map(match => match[2]).join('\n');
  const script = admin ? embedded : transformStorefrontScript(embedded);
  return { styles, markup, script };
}