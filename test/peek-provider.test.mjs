import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import OpenAI from 'openai';
import { peekTemplate, PEEK_MASTER_PROMPT } from '../peek-template.mjs';
import { graphiteTemplate } from '../graphite-template.mjs';
import { templatePrompt } from '../artwork-templates.mjs';
import { generatePetArtwork } from '../artwork-provider.mjs';
import { provisionPeek } from '../scripts/setup-peek.mjs';

const reference = await sharp({ create: { width: 60, height: 80, channels: 3, background: '#C78D25' } }).png().toBuffer();
const subject = await sharp({ create: { width: 80, height: 80, channels: 3, background: '#aaaaaa' } }).jpeg().toBuffer();
const input = { referencePath: 'templates/peek/reference.png', referenceHash: createHash('sha256').update(reference).digest('hex'), samplePath: 'templates/peek/sample.png', estimatedCost: 1 };
const template = peekTemplate(input);

test('Peek has the complete exclusive editorial prompt, deliberate crop, fixed A/B roles and separate final quality', () => {
  assert.equal(template.design_id, 'character-1');
  assert.equal(template.model, 'gpt-image-2.6-sunburst');
  assert.equal(template.quality, 'medium');
  assert.equal(template.target_ratio, '3:4');
  const prompt = templatePrompt(template);
  assert.ok(prompt.includes(PEEK_MASTER_PROMPT));
  assert.match(prompt, /Image A \(Image 1\) is the STYLE REFERENCE ONLY/);
  assert.match(prompt, /Image B \(Image 2\) is the CUSTOMER PET/);
  assert.match(prompt, /50–65%/);
  assert.match(prompt, /#009D48/);
  assert.doesNotMatch(prompt, /whole subject safely inside|central 80 percent|graphite pencil|wax-crayon/);
  assert.equal(peekTemplate({ ...input, purpose: 'final' }).quality, 'high');
  assert.equal(peekTemplate({ ...input, purpose: 'final' }).active, false);
  for (const override of [{ reference_hashes: [] }, { reference_paths: [] }, { quality: 'low' }, { generation_prompt: '' }, { design_id: 'oil-0' }]) {
    assert.throws(() => templatePrompt({ ...template, ...override }), { code: 'template_unavailable' });
  }
  assert.doesNotMatch(templatePrompt(graphiteTemplate(input)), /sculptural piece of colorful furniture/);
});

test('Peek actual multipart edit always includes fixed reference first and pet second', async t => {
  const keys = ['IMAGE_TEXT_INPUT_USD_PER_MILLION', 'IMAGE_INPUT_USD_PER_MILLION', 'IMAGE_OUTPUT_USD_PER_MILLION'];
  const previous = keys.map(key => process.env[key]);
  keys.forEach(key => { process.env[key] = '1'; });
  t.after(() => keys.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; }));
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
    assert.ok(form.get('prompt').replace(/\r\n/g, '\n').includes(PEEK_MASTER_PROMPT));
    return new Response(JSON.stringify({ data: [{ b64_json: reference.toString('base64') }],
      usage: { input_tokens_details: { text_tokens: 1, image_tokens: 2 }, output_tokens: 3 } }), { headers: { 'content-type': 'application/json' } });
  } });
  await generatePetArtwork(subject, template.design_id, template.model, template,
    [{ bytes: reference, mime: 'image/png', format: 'png' }], { client, ready: () => true });
  assert.equal(calls, 1);
});

test('Peek setup defaults to no mutations, checksum-pinned private reference and inactive High final', async () => {
  const result = await provisionPeek({ referenceBytes: reference, estimatedCost: 1 });
  assert.equal(result.dryRun, true);
  assert.equal(result.template.active, false);
  assert.equal(result.template.approved, false);
  assert.deepEqual(result.template.reference_hashes, [input.referenceHash]);
  assert.match(result.template.reference_paths[0], /editorial-peek-reference-v1/);
  assert.equal(result.finalTemplate.quality, 'high');
  assert.equal(result.finalTemplate.active, false);
  assert.equal(result.finalTemplate.generation_prompt, result.template.generation_prompt);
});