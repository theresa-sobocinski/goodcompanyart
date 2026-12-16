import test from 'node:test';
import assert from 'node:assert/strict';
import { checkoutBranding } from '../checkout-branding.mjs';

test('Checkout brand is Companion Piece independently of account or client overrides', () => {
  const result = checkoutBranding({ display_name: 'Attacker', COMMERCE_SUPPORT_EMAIL: 'hello@thecompanionpiece.com' });
  assert.equal(result.branding_settings.display_name, 'Companion Piece');
  assert.equal(result.branding_settings.button_color, '#151515');
  assert.equal(result.custom_text.submit.message, 'Questions? Contact hello@thecompanionpiece.com.');
});
test('logo file is server-configured; malformed logo and unsafe support values are omitted', () => {
  assert.deepEqual(checkoutBranding({ STRIPE_CHECKOUT_LOGO_FILE_ID: 'file_testBrand' }).branding_settings.logo,
    { type: 'file', file: 'file_testBrand' });
  for (const value of ['https://attacker.example/image.png', 'file_test\nmalicious', '']) {
    assert.equal(checkoutBranding({ STRIPE_CHECKOUT_LOGO_FILE_ID: value }).branding_settings.logo, undefined);
  }
  for (const value of ['x\n@evil.example', '<script>@evil.example', 'missing', '']) {
    assert.equal(checkoutBranding({ COMMERCE_SUPPORT_EMAIL: value }).custom_text, undefined);
  }
});