import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import OpenAI from 'openai';
import { bellyTemplate, BELLY_MASTER_PROMPT } from '../belly-template.mjs';
import { boopTemplate } from '../boop-template.mjs';
import { portraitTemplate } from '../portrait-template.mjs';
import { templatePrompt } from '../artwork-templates.mjs';
import { generatePetArtwork } from '../artwork-provider.mjs';
import { provisionBelly } from '../scripts/setup-belly.mjs';

const reference = await sharp({ create: { width: 60, height: 80, channels: 3, background: '#FFFFFF' } }).png().toBuffer();
const subject = await sharp({ create: { width: 80, height: 80, channels: 3, background: '#aaaaaa' } }).jpeg().toBuffer();
const input = { referencePath: 'templates/belly/reference.png', referenceHash: createHash('sha256').update(reference).digest('hex'), samplePath: 'templates/belly/sample.png', estimatedCost: 1 };

test('Belly preserves the complete master, anatomy, pure-white scope and separate Medium/High configurations', () => {
  const template = bellyTemplate(input), prompt = templatePrompt(template);
  assert.equal(template.design_id, 'character-0');
  assert.equal(template.model, 'gpt-image-2.6-sunburst');
  assert.equal(template.quality, 'medium');
  assert.equal(template.target_ratio, '3:4');
  assert.equal(template.normalization_background, '#FFFFFF');
  assert.ok(prompt.includes(BELLY_MASTER_PROMPT));
  for (const text of ['Both eyes must remain clearly visible', 'Both front paws', 'Both hind legs', 'head toward the upper left', 'No additional or malformed limbs', "Do not transfer the reference Dalmatian's spots", 'No cream, beige, gray, or yellow']) assert.ok(prompt.includes(text), text);
  assert.match(prompt, /Image A \(Image 1\) is the STYLE REFERENCE ONLY/);
  assert.doesNotMatch(prompt, /nose-first wide-angle|head-and-upper-chest composition|central 80 percent/);
  const final = bellyTemplate({ ...input, purpose: 'final' });
  assert.equal(final.quality, 'high');
  assert.equal(final.prompt_version, 'character-belly-v1-final');
  assert.equal(final.generation_prompt, BELLY_MASTER_PROMPT);
  assert.equal(final.active, false);
  for (const override of [{ reference_hashes: [] }, { reference_paths: [] }, { quality: 'low' }, { generation_prompt: '' }, { design_id: 'oil-0' }, { reference_version: 'wrong' }]) assert.throws(() => templatePrompt({ ...template, ...override }), { code: 'template_unavailable' });
  for (const factory of [boopTemplate, portraitTemplate]) assert.doesNotMatch(templatePrompt(factory(input)), /two raised hind paws|relaxed dog asking for belly rubs/);
});

test('Belly SDK sends the exact fixed reference first and customer second for Medium preview and High final', async t => {
  const keys = ['IMAGE_TEXT_INPUT_USD_PER_MILLION', 'IMAGE_INPUT_USD_PER_MILLION', 'IMAGE_OUTPUT_USD_PER_MILLION'];
  const previous = keys.map(key => process.env[key]);
  keys.forEach(key => { process.env[key] = '1'; });
  t.after(() => keys.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; }));
  for (const purpose of ['preview', 'final']) {
    const config = bellyTemplate({ ...input, purpose });
    let calls = 0;
    const client = new OpenAI({ apiKey: 'offline-only', maxRetries: 0, fetch: async (url, options) => {
      if (String(url).startsWith('data:')) return new Response('');
      calls++;
      const form = await new Request(url, options).formData();
      assert.equal(new URL(url).pathname, '/v1/images/edits');
      for (const [key, value] of Object.entries({ model: config.model, quality: config.quality, size: '1024x1536', output_format: 'png', n: '1' })) assert.equal(form.get(key), value);
      const images = form.getAll('image[]');
      assert.equal(images.length, 2);
      assert.deepEqual(Buffer.from(await images[0].arrayBuffer()), reference);
      assert.deepEqual(Buffer.from(await images[1].arrayBuffer()), subject);
      assert.ok(form.get('prompt').replace(/\r\n/g, '\n').includes(BELLY_MASTER_PROMPT));
      return new Response(JSON.stringify({ data: [{ b64_json: reference.toString('base64') }], usage: { input_tokens_details: { text_tokens: 1, image_tokens: 2 }, output_tokens: 3 } }), { headers: { 'content-type': 'application/json' } });
    } });
    await generatePetArtwork(subject, config.design_id, config.model, config, [{ bytes: reference, mime: 'image/png', format: 'png' }], { client, ready: () => true });
    assert.equal(calls, 1);
  }
});

test('Belly setup defaults to no mutations and checksum-pins the reference', async () => {
  const result = await provisionBelly({ referenceBytes: reference, estimatedCost: 1 });
  assert.equal(result.dryRun, true);
  assert.equal(result.template.active, false);
  assert.equal(result.template.approved, false);
  assert.deepEqual(result.template.reference_hashes, [input.referenceHash]);
  assert.match(result.template.reference_paths[0], /character-belly-reference-v1/);
  assert.equal(result.finalTemplate.quality, 'high');
  assert.equal(result.finalTemplate.active, false);
  await assert.rejects(provisionBelly({ referenceBytes: reference, estimatedCost: 1, activate: true }), /requires approval/);
});