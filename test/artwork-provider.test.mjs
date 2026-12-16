import test from 'node:test';
import assert from 'node:assert/strict';
import { validationDecision, QUALITY_MESSAGES, PHOTO_VALIDATION_PROMPT } from '../artwork-provider.mjs';
import { PET_SUBJECT_SELECTION } from '../artwork-templates.mjs';
const good = { pet_count: 1, recognizable_pet: true, face_visible: true, blur: 'none', species: 'dog', warnings: [] };
test('material quality failures block generation with required copy', () => {
  assert.equal(validationDecision({ ...good, pet_count: 0 }).message, QUALITY_MESSAGES.no_pet);
  assert.equal(validationDecision({ ...good, recognizable_pet: false }).message, QUALITY_MESSAGES.no_pet);
  assert.equal(validationDecision({ ...good, blur: 'severe' }).message, QUALITY_MESSAGES.blurry);
  assert.equal(validationDecision({ ...good, face_visible: false }).valid, false);
});
test('multiple pets are accepted with a nonblocking single-subject notice', () => {
  for (const pet_count of [2, 3, 5]) {
    const result = validationDecision({ ...good, pet_count });
    assert.equal(result.valid, true);
    assert.equal(result.issue, null);
    assert.equal(result.message, null);
    assert.deepEqual(result.warnings, [QUALITY_MESSAGES.multiple_pets]);
  }
  assert.deepEqual(validationDecision(good).warnings, []);
});
test('multiple pets do not bypass quality checks for the selected subject', () => {
  for (const [override, issue] of [[{ recognizable_pet: false }, 'no_pet'],
    [{ face_visible: false }, 'hidden_subject'], [{ blur: 'severe' }, 'blurry']]) {
    const result = validationDecision({ ...good, pet_count: 2, ...override });
    assert.equal(result.valid, false);
    assert.equal(result.issue, issue);
    assert.ok(!result.warnings.includes(QUALITY_MESSAGES.multiple_pets));
  }
});
test('validation assesses only the subject selected using the generation rule', () => {
  assert.ok(PHOTO_VALIDATION_PROMPT.includes(PET_SUBJECT_SELECTION));
  assert.match(PHOTO_VALIDATION_PROMPT, /Count all recognizable pets/);
  assert.match(PHOTO_VALIDATION_PROMPT, /selected pet only/);
  assert.match(PHOTO_VALIDATION_PROMPT, /Multiple pets are acceptable/);
});
test('minor quality issues are warnings, not blockers', () => {
  const result = validationDecision({ ...good, blur: 'minor', warnings: ['Lighting is uneven.'] });
  assert.equal(result.valid, true);
  assert.equal(result.warnings.length, 2);
});
test('invalid provider output fails closed', () => {
  assert.throws(() => validationDecision({ ...good, pet_count: 'one' }));
});