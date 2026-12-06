import test from 'node:test';
import assert from 'node:assert/strict';
import { validationDecision, QUALITY_MESSAGES } from '../artwork-provider.mjs';
const good = { pet_count: 1, recognizable_pet: true, face_visible: true, blur: 'none', species: 'dog', warnings: [] };
test('material quality failures block generation with required copy', () => {
  assert.equal(validationDecision({ ...good, pet_count: 2 }).message, QUALITY_MESSAGES.multiple_pets);
  assert.equal(validationDecision({ ...good, recognizable_pet: false }).message, QUALITY_MESSAGES.no_pet);
  assert.equal(validationDecision({ ...good, blur: 'severe' }).message, QUALITY_MESSAGES.blurry);
  assert.equal(validationDecision({ ...good, face_visible: false }).valid, false);
});
test('minor quality issues are warnings, not blockers', () => {
  const result = validationDecision({ ...good, blur: 'minor', warnings: ['Lighting is uneven.'] });
  assert.equal(result.valid, true);
  assert.equal(result.warnings.length, 2);
});
test('invalid provider output fails closed', () => {
  assert.throws(() => validationDecision({ ...good, pet_count: 'one' }));
});