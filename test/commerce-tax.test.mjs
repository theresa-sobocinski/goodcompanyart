import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyTaxSetup } from '../commerce.mjs';

// Synthetic canonical-code response: these tests do not choose a tax code.
const productCode = 'fixture-approved-code';
function fixture(settings = { status: 'active', livemode: false }, registrations = [{ livemode: false }], code = productCode) {
  return { tax: { settings: { retrieve: async () => settings }, registrations: { list: async input => {
    assert.deepEqual(input, { status: 'active', limit: 100 }); return { data: registrations };
  } } }, taxCodes: { retrieve: async input => { assert.equal(input, productCode); return { id: code }; } } };
}
test('tax setup reads active sandbox settings, registrations and canonical product classification', async () => {
  await verifyTaxSetup(fixture(), productCode, false);
});
test('tax setup fails closed for absent registrations, pending settings, environment mismatch and invalid code', async () => {
  for (const stripe of [fixture(undefined, []), fixture({ status: 'pending', livemode: false }),
    fixture({ status: 'active', livemode: true }), fixture(undefined, [{ livemode: true }]), fixture(undefined, undefined, 'different')]) {
    await assert.rejects(verifyTaxSetup(stripe, productCode, false), error => error.statusCode === 503);
  }
});