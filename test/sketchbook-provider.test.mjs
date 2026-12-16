import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import OpenAI from 'openai';
import sharp from 'sharp';
import { generatePetArtwork } from '../artwork-provider.mjs';
import { templatePrompt } from '../artwork-templates.mjs';
import { sketchbookTemplate, SKETCHBOOK_MASTER_PROMPT } from '../sketchbook-template.mjs';
import { prepareArtwork } from '../photo-processing.mjs';
import { provisionSketchbook } from '../scripts/setup-sketchbook.mjs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderPrintFile, validatePrintFile } from '../print-renderer.mjs';

const reference = await sharp({ create: { width: 60, height: 80, channels: 3, background: '#FAF9F5' } }).png().toBuffer();
const subject = await sharp({ create: { width: 128, height: 128, channels: 3, background: '#bfa272' } }).jpeg().toBuffer();
const template = sketchbookTemplate({ designId: 'sketchbook-1', referencePath: 'templates/study/v1/reference.png',
  referenceHash: createHash('sha256').update(reference).digest('hex'), referenceVersion: 'study-v1',
  samplePath: 'templates/study/v1/sample.png', estimatedCost: 0.2 });
const refs = [{ bytes: reference, mime: 'image/png', format: 'png' }];
const usage = { input_tokens: 30, input_tokens_details: { text_tokens: 10, image_tokens: 20 }, output_tokens: 40 };
const result = { usage, data: [{ b64_json: reference.toString('base64') }] };

function pricing(t) {
  const fields = ['IMAGE_TEXT_INPUT_USD_PER_MILLION', 'IMAGE_INPUT_USD_PER_MILLION', 'IMAGE_OUTPUT_USD_PER_MILLION'];
  const previous = fields.map(key => process.env[key]);
  fields.forEach(key => { process.env[key] = '10'; });
  t.after(() => fields.forEach((key, index) => {
    if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index];
  }));
}

test('Sketchbook uses the complete master prompt, A style / B subject, and no conflicting legacy fur instruction', () => {
  const prompt = templatePrompt(template);
  assert.ok(prompt.includes(SKETCHBOOK_MASTER_PROMPT));
  assert.match(prompt, /Image A \(Image 1\).*STYLE REFERENCE ONLY/);
  assert.match(prompt, /Image B \(Image 2\).*sole identity reference/);
  assert.doesNotMatch(prompt, /distinctive fur colors/);
  for (const text of ['wax-crayon', '#FAF9F5', 'No cross-hatching', 'No fine pencil lines', '3:4 portrait composition']) assert.ok(prompt.includes(text));
  for (const changes of [{ reference_paths: [] }, { reference_hashes: [] }, { reference_version: '' },
    { generation_prompt: '' }, { quality: 'low' }, { output_format: 'jpeg' }, { input_order: 'invalid' }]) {
    assert.throws(() => templatePrompt({ ...template, ...changes }), { code: 'template_unavailable' });
  }
});

test('real SDK sends POST /v1/images/edits multipart with exactly A style then B photo, pinned model, high PNG and n=1', async t => {
  pricing(t);
  let calls = 0;
  const client = new OpenAI({ apiKey: 'offline-test-only', maxRetries: 0, fetch: async (url, options) => {
    // The SDK probes custom fetch support with data:, before API transport.
    if (String(url).startsWith('data:')) return new Response('');
    calls++;
    const request = new Request(url, options);
    assert.equal(new URL(request.url).pathname, '/v1/images/edits');
    assert.equal(request.method, 'POST');
    const form = await request.formData();
    assert.equal(form.get('model'), 'gpt-image-2.6-sunburst');
    assert.equal(form.get('quality'), 'medium');
    assert.equal(form.get('size'), '1024x1536');
    assert.equal(form.get('output_format'), 'png');
    assert.equal(form.get('n'), '1');
    const images = form.getAll('image[]');
    assert.equal(images.length, 2);
    assert.deepEqual(Buffer.from(await images[0].arrayBuffer()), reference);
    assert.deepEqual(Buffer.from(await images[1].arrayBuffer()), subject);
    assert.equal(images[0].type, 'image/png');
    assert.equal(images[1].type, 'image/jpeg');
    assert.ok(form.get('prompt').replace(/\r\n/g, '\n').includes(SKETCHBOOK_MASTER_PROMPT));
    return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'req-offline' } });
  } });
  const generated = await generatePetArtwork(subject, template.design_id, template.model, template, refs, { client, ready: () => true });
  assert.equal(calls, 1);
  assert.deepEqual(generated.bytes, reference);
  assert.deepEqual(generated.usage, usage);
  assert.equal(generated.cost, 0.0007);
  assert.equal(generated.providerRequestId, 'req-offline');
});

test('model/config changes never substitute the pinned snapshot and missing references never use text-only generation', async t => {
  pricing(t);
  let calls = 0;
  const client = { images: { edit: async () => { calls++; return result; } } };
  for (const [design, model, references] of [[template.design_id, 'wrong-model', refs], ['wrong-design', template.model, refs], [template.design_id, template.model, []]]) {
    await assert.rejects(generatePetArtwork(subject, design, model, template, references, { client, ready: () => true }), { code: 'template_unavailable' });
  }
  assert.equal(calls, 0);
  const previous = process.env.SKETCHBOOK_IMAGE_MODEL;
  process.env.SKETCHBOOK_IMAGE_MODEL = 'future-explicit-model';
  t.after(() => { if (previous === undefined) delete process.env.SKETCHBOOK_IMAGE_MODEL; else process.env.SKETCHBOOK_IMAGE_MODEL = previous; });
  assert.equal(sketchbookTemplate({}).model, 'future-explicit-model');
  await generatePetArtwork(subject, template.design_id, template.model, template, refs, { client, ready: () => true });
  assert.equal(calls, 1);
});

test('API rejection/timeout/rate limit propagates once without SDK fallback or hidden retries', async t => {
  pricing(t);
  for (const status of [400, 404, 429, 503]) {
    let calls = 0;
    const client = new OpenAI({ apiKey: 'offline-test-only', maxRetries: 0, fetch: async url => {
      if (String(url).startsWith('data:')) return new Response('');
      calls++;
      return new Response(JSON.stringify({ error: { message: 'offline failure', type: 'invalid_request_error', code: 'test_error' } }),
        { status, headers: { 'content-type': 'application/json', 'x-request-id': 'req-error' } });
    } });
    await assert.rejects(generatePetArtwork(subject, template.design_id, template.model, template, refs, { client, ready: () => true }), error => error.status === status);
    assert.equal(calls, 1);
  }
  await assert.rejects(generatePetArtwork(subject, template.design_id, template.model, template, refs,
    { client: { images: { edit: async () => { throw new Error('timeout'); } } }, ready: () => true }), /timeout/);
});

test('normalization adds #FAF9F5 paper without clipping/stretching any source pixels; previews stay 3:4 opaque', async () => {
  const source = await sharp({ create: { width: 40, height: 60, channels: 3, background: '#FAF9F5' } })
    .composite([{ input: await sharp({ create: { width: 4, height: 4, channels: 3, background: 'black' } }).png().toBuffer(), left: 0, top: 0 }]).png().toBuffer();
  const normalized = await prepareArtwork(source, { background: '#FAF9F5' });
  assert.equal(normalized.width / normalized.height, 3/4);
  assert.equal(normalized.normalizationMethod, 'canvas-background-extension');
  const crop = normalized.cropConfiguration;
  const originalPixels = await sharp(source).removeAlpha().raw().toBuffer();
  const preserved = await sharp(normalized.master).extract({ left: crop.left, top: crop.top, width: 40, height: 60 }).removeAlpha().raw().toBuffer();
  assert.deepEqual(preserved, originalPixels);
  assert.deepEqual([...await sharp(normalized.master).extract({ left: 0, top: 0, width: 1, height: 1 }).removeAlpha().raw().toBuffer()], [250,249,245]);
  for (const bytes of [normalized.master, normalized.preview, normalized.thumbnail]) {
    const meta = await sharp(bytes).metadata();
    assert.equal(meta.width/meta.height, 3/4);
    assert.ok(!meta.hasAlpha || (await sharp(bytes).stats()).isOpaque);
  }
});

test('setup defaults to dry-run with versioned content-addressed private keys and no invented approvals', async () => {
  const plan = await provisionSketchbook({ referenceBytes: reference, sampleBytes: reference, estimatedCost: 0.2 });
  assert.equal(plan.dryRun, true);
  assert.equal(plan.template.active, false);
  assert.equal(plan.template.approved, false);
  assert.match(plan.template.reference_paths[0], /^templates\/sketchbook-1\/study-v1\/[a-f0-9]{64}\/reference.png$/);
  assert.equal(plan.template.reference_hashes[0], createHash('sha256').update(reference).digest('hex'));
  await assert.rejects(provisionSketchbook({ referenceBytes: reference, sampleBytes: reference, estimatedCost: 0.2, activate: true }), /explicit approval/);
  await assert.rejects(provisionSketchbook({ referenceBytes: reference, sampleBytes: reference }), /estimated generation cost/);
});

test('normalized Sketchbook master enters the unchanged Artelo print PDF renderer with correct geometry', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sketchbook-print-'));
  try {
    // Technical fixture only. Production still requires its approved Adobe RGB profile.
    const tagged = await sharp(reference).withIccProfile('p3').png().toBuffer();
    const profile = { path: join(directory, 'fixture.icc'), bytes: (await sharp(tagged).metadata()).icc };
    await writeFile(profile.path, profile.bytes);
    const artwork = await prepareArtwork(reference, { background: '#FAF9F5' });
    const printed = await renderPrintFile(artwork.master, '9 × 12', profile);
    assert.equal(printed.effectivePpi, 300);
    assert.deepEqual([printed.width, printed.height], [2775,3675]);
    assert.equal((await validatePrintFile(printed.bytes, '9 × 12', profile)).hash, printed.hash);
    assert.ok(printed.qualityFlags.includes('low_native_detail'));
  } finally { await rm(directory, { recursive: true, force: true }); }
});