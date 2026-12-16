import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import OpenAI from 'openai';
import { inkTemplate, INK_MASTER_PROMPT, INK_PROMPT_VERSION, INK_REFERENCE_VERSION } from '../ink-template.mjs';
import { graphiteTemplate } from '../graphite-template.mjs';
import { templatePrompt } from '../artwork-templates.mjs';
import { generatePetArtwork } from '../artwork-provider.mjs';
import { provisionInk } from '../scripts/setup-ink.mjs';

const reference = await sharp({ create: { width: 60, height: 60, channels: 3, background: '#F7F7F7' } }).png().toBuffer();
const subject = await sharp({ create: { width: 80, height: 100, channels: 3, background: '#806040' } }).jpeg().toBuffer();
const template = inkTemplate({ referencePath: 'templates/ink/reference.png',
  referenceHash: createHash('sha256').update(reference).digest('hex'), samplePath: 'templates/ink/sample.png', estimatedCost: 1 });

test('The Ink is a versioned medium style-first portrait with a white paper palette', () => {
  assert.equal(template.design_id, 'sketchbook-0');
  assert.equal(template.prompt_version, INK_PROMPT_VERSION);
  assert.equal(template.reference_version, INK_REFERENCE_VERSION);
  assert.equal(template.quality, 'medium');
  assert.equal(template.model, 'gpt-image-2.6-sunburst');
  assert.equal(template.size, '1024x1536');
  assert.equal(template.target_ratio, '3:4');
  assert.equal(template.normalization_background, '#F7F7F7');
  assert.equal(template.input_order, 'style-first');
  const prompt = templatePrompt(template);
  assert.ok(prompt.includes(INK_MASTER_PROMPT));
  assert.match(prompt, /Image A \(Image 1\) is the STYLE REFERENCE ONLY/);
  assert.match(prompt, /Image B \(Image 2\) is the CUSTOMER PET/);
  assert.match(prompt, /both eyes, nose, and mouth legible/);
  assert.match(INK_MASTER_PROMPT, /#53545A/);
  assert.match(INK_MASTER_PROMPT, /#A4A5A8/);
  assert.match(INK_MASTER_PROMPT, /No beige or cream backgrounds/);
  const final = inkTemplate({ referencePath: template.reference_paths[0], referenceHash: template.reference_hashes[0], samplePath: template.sample_path, estimatedCost: 1, purpose: 'final' });
  assert.equal(final.quality, 'high');
  assert.equal(final.active, false);
  assert.equal(templatePrompt(final), prompt);
  for (const override of [{ reference_hashes: [] }, { reference_paths: [] }, { quality: 'low' },
    { normalization_background: '#C78D25' }, { prompt_version: 'wrong-reference-version' }, { reference_version: 'wrong' }]) {
    assert.throws(() => templatePrompt({ ...template, ...override }), { code: 'template_unavailable' });
  }
  const old = graphiteTemplate({ referencePath: 'old/ref.png', referenceHash: createHash('sha256').update('old').digest('hex'), samplePath: 'old/sample.png', estimatedCost: 1 });
  assert.ok(templatePrompt(old).includes('Traditional fine-art graphite pencil rendering.'));
});

test('Ink sends its fixed style image first and the customer photo second to Sunburst', async t => {
  const keys = ['IMAGE_TEXT_INPUT_USD_PER_MILLION', 'IMAGE_INPUT_USD_PER_MILLION', 'IMAGE_OUTPUT_USD_PER_MILLION'];
  const previous = keys.map(key => process.env[key]); keys.forEach(key => { process.env[key] = '1'; });
  t.after(() => keys.forEach((key, index) => previous[index] === undefined ? delete process.env[key] : process.env[key] = previous[index]));
  let calls = 0;
  const client = new OpenAI({ apiKey: 'offline-only', maxRetries: 0, fetch: async (url, options) => {
    if (String(url).startsWith('data:')) return new Response('');
    calls++;
    const request = new Request(url, options), form = await request.formData();
    assert.equal(new URL(url).pathname, '/v1/images/edits');
    for (const [key, value] of Object.entries({ model: template.model, quality: 'medium', size: '1024x1536', output_format: 'png', n: '1' })) assert.equal(form.get(key), value);
    const images = form.getAll('image[]');
    assert.equal(images.length, 2);
    assert.deepEqual(Buffer.from(await images[0].arrayBuffer()), reference);
    assert.deepEqual(Buffer.from(await images[1].arrayBuffer()), subject);
    assert.ok(form.get('prompt').replace(/\r\n/g, '\n').includes(INK_MASTER_PROMPT));
    return new Response(JSON.stringify({ data: [{ b64_json: reference.toString('base64') }], usage: { input_tokens_details: { text_tokens: 1, image_tokens: 2 }, output_tokens: 3 } }), { headers: { 'content-type': 'application/json' } });
  } });
  await generatePetArtwork(subject, template.design_id, template.model, template,
    [{ bytes: reference, mime: 'image/png', format: 'png' }], { client, ready: () => true });
  assert.equal(calls, 1);
});

test('Ink setup is dry-run by default, checks the fixed reference and keeps High inactive', async () => {
  const result = await provisionInk({ referenceBytes: reference, estimatedCost: 1 });
  assert.equal(result.dryRun, true);
  assert.equal(result.template.active, false);
  assert.equal(result.template.approved, false);
  assert.match(result.template.reference_paths[0], /sketchbook-0\/ink-wash-reference-v1/);
  assert.equal(result.template.reference_hashes[0], createHash('sha256').update(reference).digest('hex'));
  assert.equal(result.sampleWidth / result.sampleHeight, 3 / 4);
  assert.equal(result.finalTemplate.quality, 'high');
  assert.equal(result.finalTemplate.active, false);
});
