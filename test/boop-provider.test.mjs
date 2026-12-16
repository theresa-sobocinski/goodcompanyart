import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import OpenAI from 'openai';
import { boopTemplate, BOOP_MASTER_PROMPT } from '../boop-template.mjs';
import { peekTemplate } from '../peek-template.mjs';
import { inkTemplate } from '../ink-template.mjs';
import { rougeTemplate } from '../rouge-template.mjs';
import { templatePrompt } from '../artwork-templates.mjs';
import { generatePetArtwork } from '../artwork-provider.mjs';
import { provisionBoop } from '../scripts/setup-boop.mjs';

const reference = await sharp({ create: { width: 60, height: 80, channels: 3, background: '#FFFFFF' } }).png().toBuffer();
const subject = await sharp({ create: { width: 80, height: 80, channels: 3, background: '#aaaaaa' } }).jpeg().toBuffer();
const input = { referencePath: 'templates/boop/reference.png', referenceHash: createHash('sha256').update(reference).digest('hex'), samplePath: 'templates/boop/sample.png', estimatedCost: 1 };
const template = boopTemplate(input);

test('Boop preserves the full master, deliberate nose-first crop, pure white and separate Medium/High configurations', () => {
  assert.equal(template.design_id, 'character-1');
  assert.equal(template.model, 'gpt-image-2.6-sunburst');
  assert.equal(template.quality, 'medium');
  assert.equal(template.target_ratio, '3:4');
  assert.equal(template.normalization_background, '#FFFFFF');
  const prompt = templatePrompt(template);
  assert.ok(prompt.includes(BOOP_MASTER_PROMPT));
  for (const text of ['45–60%', '20–25%', 'Both eyes must remain clearly visible', 'No cream, beige, yellow, or gray', "Do not transfer the Dalmatian's spots", 'No visible camera lens or fisheye border']) assert.ok(prompt.includes(text), text);
  assert.match(prompt, /Image A \(Image 1\) is the STYLE REFERENCE ONLY/);
  assert.match(prompt, /Image B \(Image 2\) is the CUSTOMER PET/);
  assert.doesNotMatch(prompt, /whole subject safely inside|central 80 percent|sculptural piece of colorful furniture/);
  const final = boopTemplate({ ...input, purpose: 'final' });
  assert.equal(final.quality, 'high');
  assert.equal(final.prompt_version, 'character-boop-v1-final');
  assert.equal(final.generation_prompt, BOOP_MASTER_PROMPT);
  assert.equal(final.active, false);
  for (const override of [{ reference_hashes: [] }, { reference_paths: [] }, { quality: 'low' }, { generation_prompt: '' }, { design_id: 'oil-0' }, { reference_version: 'wrong' }]) {
    assert.throws(() => templatePrompt({ ...template, ...override }), { code: 'template_unavailable' });
  }
  for (const factory of [peekTemplate, inkTemplate, rougeTemplate]) assert.doesNotMatch(templatePrompt(factory(input)), /nose-first wide-angle perspective/);
});

test('Boop actual multipart always sends the exact fixed Image A then customer Image B', async t => {
  const keys = ['IMAGE_TEXT_INPUT_USD_PER_MILLION', 'IMAGE_INPUT_USD_PER_MILLION', 'IMAGE_OUTPUT_USD_PER_MILLION'];
  const previous = keys.map(key => process.env[key]);
  keys.forEach(key => { process.env[key] = '1'; });
  t.after(() => keys.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; }));
  let calls = 0;
  const client = new OpenAI({ apiKey: 'offline-only', maxRetries: 0, fetch: async (url, options) => {
    if (String(url).startsWith('data:')) return new Response('');
    calls++;
    const form = await new Request(url, options).formData();
    assert.equal(new URL(url).pathname, '/v1/images/edits');
    for (const [key, value] of Object.entries({ model: template.model, quality: 'medium', size: '1024x1536', output_format: 'png', n: '1' })) assert.equal(form.get(key), value);
    const images = form.getAll('image[]');
    assert.equal(images.length, 2);
    assert.deepEqual(Buffer.from(await images[0].arrayBuffer()), reference);
    assert.deepEqual(Buffer.from(await images[1].arrayBuffer()), subject);
    assert.ok(form.get('prompt').replace(/\r\n/g, '\n').includes(BOOP_MASTER_PROMPT));
    return new Response(JSON.stringify({ data: [{ b64_json: reference.toString('base64') }],
      usage: { input_tokens_details: { text_tokens: 1, image_tokens: 2 }, output_tokens: 3 } }), { headers: { 'content-type': 'application/json' } });
  } });
  await generatePetArtwork(subject, template.design_id, template.model, template,
    [{ bytes: reference, mime: 'image/png', format: 'png' }], { client, ready: () => true });
  assert.equal(calls, 1);
});

test('Boop setup is dry by default and pins the supplied reference checksum', async () => {
  const result = await provisionBoop({ referenceBytes: reference, estimatedCost: 1 });
  assert.equal(result.dryRun, true);
  assert.equal(result.template.active, false);
  assert.equal(result.template.approved, false);
  assert.deepEqual(result.template.reference_hashes, [input.referenceHash]);
  assert.match(result.template.reference_paths[0], /character-boop-reference-v1/);
  assert.equal(result.finalTemplate.quality, 'high');
  assert.equal(result.finalTemplate.active, false);
  await assert.rejects(provisionBoop({ referenceBytes: reference, estimatedCost: 1, activate: true }), /requires approval/);
});