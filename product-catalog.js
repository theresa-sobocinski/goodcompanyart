/* Shared by the browser storefront and the Node print worker. */
((root) => {
  const sizes = Object.freeze({
    '9 × 12': Object.freeze({ width: 9, height: 12, price: 69 }),
    '12 × 16': Object.freeze({ width: 12, height: 16, price: 89 }),
    '18 × 24': Object.freeze({ width: 18, height: 24, price: 139 }),
  });
  root.goodcompanyPrintSizes = sizes;
  const frameOptions = Object.freeze(Object.fromEntries([
    ['oak', 'Natural oak', 'Oak', 'Natural', 'oak', 'natural'],
    ['black', 'Black oak', 'Oak', 'Black', 'oak', 'black'],
    ['white', 'White oak', 'Oak', 'White', 'oak', 'white'],
    ['dark', 'Dark oak', 'Oak', 'Dark', 'oak', 'dark'],
    ['metal-white', 'White metal', 'Metal', 'White', 'metal', 'white'],
    ['metal-black', 'Black metal', 'Metal', 'Black', 'metal', 'black'],
    ['metal-silver', 'Silver metal', 'Metal', 'Silver', 'metal', 'silver'],
    ['metal-gold', 'Gold metal', 'Metal', 'Gold', 'metal', 'gold'],
  ].map(([key, label, group, shortLabel, material, finish]) => [key,
    Object.freeze({ key, label, group, shortLabel, material, finish, tier: 'standard', supplierMappingVerified: false })])));
  const dimensions = Object.freeze({ aspectRatio: '3:4', orientation: 'portrait', targetPpi: 300,
    bleed: 0.125, safeMargin: 0.25 });
  const catalogSizes = Object.freeze(Object.fromEntries(Object.entries(sizes).map(([label, spec]) =>
    [label, Object.freeze({ key: `${spec.width}x${spec.height}`, label, width: spec.width, height: spec.height,
      ...dimensions })])));
  const frameLabels = Object.freeze(Object.fromEntries(Object.entries(frameOptions).map(([key, frame]) => [key, frame.label])));
  const designNames = Object.freeze({ 'character-0': 'The Belly', 'character-1': 'The Boop',
    'oil-0': 'The Martini', 'oil-2': 'The Portrait', 'lifestyle-0': 'The Bath',
    'sketchbook-0': 'The Ink', 'sketchbook-1': 'The Study', 'sketchbook-2': 'The Rouge' });
  const frameGroups = Object.freeze(['Oak', 'Metal'].map(name => Object.freeze({ name,
    items: Object.freeze(Object.values(frameOptions).filter(frame => frame.group === name)
      .map(frame => Object.freeze([frame.key, frame.shortLabel]))) })));
  const variants = Object.freeze(Object.entries(sizes).flatMap(([size, spec]) =>
    Object.keys(frameOptions).map(frame => Object.freeze({ size, sizeKey: catalogSizes[size].key, frame,
      priceCents: spec.price * 100, currency: 'usd', available: false, priceVerified: false,
      purchasingVerified: false, supplierMappingVerified: false }))));
  root.goodcompanyCatalog = Object.freeze({ defaultSize: '12x16', defaultFrame: 'oak', currency: 'usd',
    dimensions, sizes: catalogSizes, frameOptions, frameLabels, frameGroups, designNames, variants,
    source: 'offline-marketing', purchasingVerified: false, supplierMappingVerified: false,
    settings: Object.freeze({ galleryThreePriceCents: null, duoTwoPriceCents: null,
      digitalAddonPriceCents: null, standardShippingCents: null, freeShippingThresholdCents: null }),
    marketing: Object.freeze({ fromPriceCents: sizes['12 × 16'].price * 100, galleryDiscountCents: 0 }) });
})(globalThis);
