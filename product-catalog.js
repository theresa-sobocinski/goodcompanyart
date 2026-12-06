/* Shared by the browser storefront and the Node print worker. */
((root) => {
  const sizes = Object.freeze({
    '9 × 12': Object.freeze({ width: 9, height: 12, price: 69 }),
    '12 × 16': Object.freeze({ width: 12, height: 16, price: 89 }),
    '18 × 24': Object.freeze({ width: 18, height: 24, price: 149 }),
  });
  root.goodcompanyPrintSizes = sizes;
})(globalThis);
