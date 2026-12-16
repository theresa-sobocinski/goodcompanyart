// Entirely synthetic: never load orders, customer photos, or signed artwork URLs.
export const previewKinds = Object.freeze(['confirmation', 'shipping', 'delivery', 'digital']);
export const previewArtworkPath = '/artwork/boop-example-v1.png';
export const previewArtworkFile = new URL('../public/artwork/boop-example-v1.png', import.meta.url);
export const previewSupportEmail = 'hello@thecompanionpiece.com';

export function previewOrigin(value = 'http://127.0.0.1:4344') {
  const url = new URL(value);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)))) {
    throw new Error('preview_origin_invalid');
  }
  return url.origin;
}

export function createPreviewData(kind, { origin = 'http://127.0.0.1:4344' } = {}) {
  if (!previewKinds.includes(kind)) throw new Error('preview_kind_invalid');
  const base = previewOrigin(origin);
  const artworkVersionId = '00000000-0000-4000-8000-000000000501';
  const data = {
    sandbox: true,
    customerName: 'Synthetic Preview Customer',
    orderNumber: 'PREVIEW-ONLY-0001',
    createdAt: '2026-12-13T12:00:00.000Z',
    // Public preview page, not a fake authenticated order or download endpoint.
    orderUrl: new URL(`/${kind}`, base).href,
    readyDigitalVersionIds: ['confirmation','digital'].includes(kind) ? [artworkVersionId] : [],
    digitalDownloads: ['confirmation','digital'].includes(kind) ? [{ artworkVersionId, designName: 'Boop — synthetic preview only', downloadUrl: new URL(`/${kind}`, base).href }] : [],
    items: [{ designName: 'Boop — synthetic preview only', petName: 'Sample Pup (preview only)',
      artworkVersionId,
      size: '12 × 16', frame: 'oak', quantity: 1, digitalAddon: true, digitalAddonPriceCents: 1500,
      linePayableCents: 11400,
      thumbnailUrl: new URL(previewArtworkPath, base).href }],
    subtotalCents: 11400, shippingCents: 1000, discountCents: 0, taxCents: 952, totalCents: 13352,
    shippingAddress: { name: 'Synthetic Preview Customer', street1: '123 Example Street',
      street2: 'Preview only — not a delivery address', city: 'Example City', state: 'CA', zipcode: '00000', country: 'US' },
    shipments: kind === 'shipping' ? [{ carrier: 'Example Carrier (preview only)', trackingNumber: 'PREVIEW-NOT-REAL',
      trackingUrl: 'https://example.com/preview-only-tracking' }] : [],
  };
  if (['confirmation', 'shipping', 'delivery'].includes(kind)) {
    // Read-only layout fixture; never represents a settled customer order.
    data.sandbox = false;
    data.customerName = 'Alex Morgan';
    data.orderNumber = '0001';
    data.items[0].designName = 'The Boop';
    data.items[0].petName = '';
    if (data.digitalDownloads[0]) data.digitalDownloads[0].designName = 'The Boop';
    if (kind === 'shipping') data.shipments = [];
    data.shippingAddress = { name: 'Alex Morgan', street1: '123 Oak Street', city: 'San Francisco', state: 'CA', zipcode: '94103', country: 'US' };
  }
  return data;
}