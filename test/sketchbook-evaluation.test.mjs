import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { SKETCHBOOK_BREEDS, validateBreedManifest, evaluateSketchbook } from '../scripts/evaluate-sketchbook.mjs';
import { sketchbookTemplate } from '../sketchbook-template.mjs';

function fixture() {
  const manifest = { templateId: randomUUID(), cases: SKETCHBOOK_BREEDS.map(breed => ({ breed,
    photoId: randomUUID(), sessionId: randomUUID(), requestId: randomUUID() })) };
  const template = { ...sketchbookTemplate({ designId: 'sketchbook-1', referencePath: 'private/reference.png',
    referenceHash: 'a'.repeat(64), referenceVersion: 'study-v1', estimatedCost: 0.2 }),
    id: manifest.templateId, approved_at: new Date().toISOString(), active: true };
  const calls = [];
  const receipts = new Map();
  const photos = manifest.cases.map(item => ({ id: item.photoId, session_id: item.sessionId, validation_status: 'valid' }));
  const client = { from(table) {
    let id;
    const builder = { select() { return this; }, eq(key, value) { if (key === 'id') id = value; return this; },
      not() { return this; }, order() { return this; }, limit() { return this; }, single() { return this; },
      then(resolve) { resolve({ data: table === 'pet_photos' ? photos.find(photo => photo.id === id)
        : id ? template : [{ id: template.id }] }); } };
    return builder;
  }, async rpc(name, args) {
    calls.push(args); assert.equal(name, 'queue_personalized_artwork'); assert.equal(args.regenerate, false);
    if (!receipts.has(args.request_uuid)) receipts.set(args.request_uuid, { id: randomUUID(), template_id: template.id, generation_status: 'ready' });
    return { data: receipts.get(args.request_uuid) };
  } };
  return { manifest, template, calls, photos, client };
}
test('breed acceptance manifest requires six distinct validated photos, not six labels on one dog', () => {
  const { manifest } = fixture();
  assert.equal(validateBreedManifest(manifest), manifest);
  assert.throws(() => validateBreedManifest({ ...manifest, cases: manifest.cases.slice(0, 5) }));
  assert.throws(() => validateBreedManifest({ ...manifest, cases: manifest.cases.map(item => ({ ...item, photoId: manifest.cases[0].photoId })) }));
});
test('breed evaluation is non-billable by default; explicit queue reuses stable request receipts and never requests regeneration', async () => {
  const { client, manifest, calls } = fixture();
  const plan = await evaluateSketchbook(client, manifest);
  assert.equal(plan.cases.length, 6); assert.equal(calls.length, 0);
  const first = await evaluateSketchbook(client, manifest, { queue: true });
  const second = await evaluateSketchbook(client, manifest, { queue: true });
  assert.deepEqual(second, first);
  assert.ok(first.cases.every(item => item.requiresVisualReview));
});
test('invalid breed photo blocks the entire batch before any queue or cost reservation', async () => {
  const { client, manifest, photos, calls } = fixture();
  photos[5].validation_status = 'invalid';
  await assert.rejects(evaluateSketchbook(client, manifest, { queue: true }), /successfully validated/);
  assert.equal(calls.length, 0);
});