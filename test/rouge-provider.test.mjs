import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import OpenAI from 'openai';
import { rougeTemplate, ROUGE_MASTER_PROMPT } from '../rouge-template.mjs';
import { templatePrompt } from '../artwork-templates.mjs';
import { generatePetArtwork } from '../artwork-provider.mjs';
import { provisionRouge } from '../scripts/setup-rouge.mjs';

const reference = await sharp({ create: { width: 60, height: 80, channels: 3, background: '#FFFFFF' } }).png().toBuffer();
const subject = await sharp({ create: { width: 80, height: 80, channels: 3, background: '#ad9870' } }).jpeg().toBuffer();
const input = { referencePath: 'rouge/ref.png', referenceHash: createHash('sha256').update(reference).digest('hex'), samplePath: 'rouge/sample.png', estimatedCost: 1 };
const template = rougeTemplate(input);

test('Rouge preserves full three-study master prompt, required colors, A/B roles and medium/high qualities', () => {
  assert.equal(template.design_id, 'sketchbook-2');
  assert.equal(template.model, 'gpt-image-2.6-sunburst');
  assert.equal(template.quality, 'medium');
  assert.equal(template.target_ratio, '3:4');
  assert.equal(template.normalization_background, '#FFFFFF');
  const prompt = templatePrompt(template);
  assert.ok(prompt.includes(ROUGE_MASTER_PROMPT));
  for (const text of ['#F55D35', '#154A98', '#858F54', '80% red, 15% blue, and 5% olive green', 'exactly three', 'Image B (Image 2) is the CUSTOMER PET']) assert.ok(prompt.includes(text));
  const final = rougeTemplate({ ...input, purpose: 'final' });
  assert.equal(final.quality, 'high');
  assert.equal(final.active, false);
  assert.equal(templatePrompt(final), prompt);
  for (const overrides of [{ design_id: 'oil-0' }, { prompt_version: 'wrong' }, { reference_version: 'wrong' }, { quality: 'low' }, { reference_hashes: [] }, { reference_paths: [] }]) assert.throws(() => templatePrompt({ ...template, ...overrides }));
});

test('Rouge SDK multipart includes fixed reference first and customer pet second', async t => {
  const keys = ['IMAGE_TEXT_INPUT_USD_PER_MILLION', 'IMAGE_INPUT_USD_PER_MILLION', 'IMAGE_OUTPUT_USD_PER_MILLION'];
  const previous = keys.map(key => process.env[key]); keys.forEach(key => { process.env[key] = '1'; });
  t.after(() => keys.forEach((key, i) => previous[i] === undefined ? delete process.env[key] : process.env[key] = previous[i]));
  let calls = 0;
  const client = new OpenAI({ apiKey: 'offline-only', maxRetries: 0, fetch: async (url, options) => {
    if (String(url).startsWith('data:')) return new Response('');
    calls++;
    assert.equal(new URL(url).pathname, '/v1/images/edits');
    const form = await new Request(url, options).formData();
    for (const [key, value] of Object.entries({ model: template.model, quality: 'medium', size: '1024x1536', output_format: 'png', n: '1' })) assert.equal(form.get(key), value);
    const images = form.getAll('image[]'); assert.equal(images.length, 2);
    assert.deepEqual(Buffer.from(await images[0].arrayBuffer()), reference);
    assert.deepEqual(Buffer.from(await images[1].arrayBuffer()), subject);
    assert.ok(form.get('prompt').replace(/\r\n/g, '\n').includes(ROUGE_MASTER_PROMPT));
    return new Response(JSON.stringify({ data: [{ b64_json: reference.toString('base64') }], usage: { input_tokens_details: { text_tokens: 1, image_tokens: 2 }, output_tokens: 3 } }), { headers: { 'content-type': 'application/json' } });
  } });
  await generatePetArtwork(subject, template.design_id, template.model, template, [{ bytes: reference, mime: 'image/png', format: 'png' }], { client, ready: () => true });
  assert.equal(calls, 1);
});

test('Rouge setup is read-only by default and checksum-pins the reference', async () => {
  const result = await provisionRouge({ referenceBytes: reference, estimatedCost: 1 });
  assert.equal(result.dryRun, true);
  assert.equal(result.template.active, false);
  assert.deepEqual(result.template.reference_hashes, template.reference_hashes);
  assert.equal(result.finalTemplate.quality, 'high');
  assert.equal(result.finalTemplate.active, false);
});
