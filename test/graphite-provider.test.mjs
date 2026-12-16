import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import OpenAI from 'openai';
import { graphiteTemplate, GRAPHITE_MASTER_PROMPT, GRAPHITE_STYLE_ID } from '../graphite-template.mjs';
import { sketchbookTemplate, SKETCHBOOK_MASTER_PROMPT } from '../sketchbook-template.mjs';
import { templatePrompt } from '../artwork-templates.mjs';
import { generatePetArtwork } from '../artwork-provider.mjs';
import { provisionGraphite } from '../scripts/setup-graphite.mjs';

const reference = await sharp({ create: { width: 60, height: 80, channels: 3, background: '#FFFFFF' } }).png().toBuffer();
const subject = await sharp({ create: { width: 80, height: 80, channels: 3, background: '#bfa272' } }).jpeg().toBuffer();
const template = graphiteTemplate({ referencePath: 'templates/graphite/reference.png',
  referenceHash: createHash('sha256').update(reference).digest('hex'), samplePath: 'templates/graphite/sample.png', estimatedCost: 1 });

test('Graphite v2 has its exclusive prompt, style-first identity, medium Sunburst and off-white paper', () => {
  assert.equal(GRAPHITE_STYLE_ID, 'graphite');
  assert.equal(template.design_id, 'sketchbook-0');
  assert.equal(template.quality, 'medium');
  assert.equal(template.model, 'gpt-image-2.6-sunburst');
  assert.equal(template.normalization_background, '#FAF9F5');
  assert.equal(template.prompt_version, 'graphite-pencil-v2');
  assert.equal(template.reference_version, 'graphite-reference-v2');
  const prompt = templatePrompt(template);
  assert.ok(prompt.includes(GRAPHITE_MASTER_PROMPT));
  assert.match(prompt, /Image A \(Image 1\) is the STYLE REFERENCE ONLY/);
  assert.match(prompt, /Image B \(Image 2\) is the CUSTOMER PET/);
  assert.match(prompt, /happy, affectionate, approachable/);
  assert.match(prompt, /No melancholic or somber expressions/);
  assert.doesNotMatch(prompt, /distinctive fur colors|wax-crayon/);
  for (const override of [{ reference_hashes: [] }, { reference_paths: [] }, { quality: 'low' },
    { input_order: undefined }, { generation_prompt: '' }, { normalization_background: null }]) {
    assert.throws(() => templatePrompt({ ...template, ...override }), { code: 'template_unavailable' });
  }
  const study = sketchbookTemplate({ designId: 'sketchbook-1', referencePath: template.reference_paths[0],
    referenceHash: template.reference_hashes[0], referenceVersion: 'study-v1', samplePath: template.sample_path, estimatedCost: 1 });
  assert.ok(templatePrompt(study).includes(SKETCHBOOK_MASTER_PROMPT));
  assert.doesNotMatch(templatePrompt(study), /professional, hand-rendered graphite portrait/);
  assert.equal(study.input_order, 'style-first');
  assert.equal(study.normalization_background, '#FAF9F5');
});

test('Graphite actual multipart edit sends fixed graphite style first, customer photo second', async t => {
  const keys = ['IMAGE_TEXT_INPUT_USD_PER_MILLION', 'IMAGE_INPUT_USD_PER_MILLION', 'IMAGE_OUTPUT_USD_PER_MILLION'];
  const previous = keys.map(key => process.env[key]);
  keys.forEach(key => { process.env[key] = '1'; });
  t.after(() => keys.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; }));
  let calls = 0;
  const client = new OpenAI({ apiKey: 'offline-only', maxRetries: 0, fetch: async (url, options) => {
    if (String(url).startsWith('data:')) return new Response('');
    calls++;
    const request = new Request(url, options), form = await request.formData();
    assert.equal(request.method, 'POST');
    assert.equal(new URL(url).pathname, '/v1/images/edits');
    for (const [key, value] of Object.entries({ model: template.model, quality: 'medium', size: '1024x1536',
      output_format: 'png', n: '1', background: 'opaque' })) assert.equal(form.get(key), value);
    const images = form.getAll('image[]');
    assert.equal(images.length, 2);
    assert.deepEqual(Buffer.from(await images[0].arrayBuffer()), reference);
    assert.deepEqual(Buffer.from(await images[1].arrayBuffer()), subject);
    assert.ok(form.get('prompt').replace(/\r\n/g, '\n').includes(GRAPHITE_MASTER_PROMPT));
    return new Response(JSON.stringify({ data: [{ b64_json: reference.toString('base64') }],
      usage: { input_tokens_details: { text_tokens: 1, image_tokens: 2 }, output_tokens: 3 } }),
      { headers: { 'content-type': 'application/json' } });
  } });
  await generatePetArtwork(subject, template.design_id, template.model, template,
    [{ bytes: reference, mime: 'image/png', format: 'png' }], { client, ready: () => true });
  assert.equal(calls, 1);
});

test('Graphite setup is read-only by default with immutable reference checksum', async () => {
  const result = await provisionGraphite({ referenceBytes: reference, estimatedCost: 1 });
  assert.equal(result.dryRun, true);
  assert.equal(result.template.active, false);
  assert.equal(result.template.approved, false);
  assert.deepEqual(result.template.reference_hashes, template.reference_hashes);
  assert.match(result.template.reference_paths[0], /sketchbook-0\/graphite-reference-v2/);
  assert.equal(result.finalTemplate.quality, 'high');
  assert.equal(result.finalTemplate.prompt_version, 'graphite-pencil-v2-final');
  assert.equal(result.finalTemplate.active, false);
  assert.equal(result.finalTemplate.generation_prompt, result.template.generation_prompt);
  assert.deepEqual(result.finalTemplate.reference_hashes, result.template.reference_hashes);
  assert.equal(templatePrompt(result.finalTemplate), templatePrompt(result.template));
});