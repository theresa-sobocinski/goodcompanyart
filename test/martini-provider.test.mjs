import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import OpenAI from 'openai';
import { martiniTemplate, MARTINI_MASTER_PROMPT, MARTINI_DESIGN_ID } from '../martini-template.mjs';
import { portraitTemplate } from '../portrait-template.mjs';
import { templatePrompt } from '../artwork-templates.mjs';
import { generatePetArtwork } from '../artwork-provider.mjs';
import { provisionMartini } from '../scripts/setup-martini.mjs';

const reference = await sharp({ create: { width: 60, height: 80, channels: 3, background: '#FAF9F5' } }).png().toBuffer();
const subject = await sharp({ create: { width: 80, height: 80, channels: 3, background: '#aaaaaa' } }).jpeg().toBuffer();
const input = { referencePath: 'templates/martini/reference.png', referenceHash: createHash('sha256').update(reference).digest('hex'), samplePath: 'templates/martini/sample.png', estimatedCost: 1 };

test('Martini preserves the complete lifestyle scene prompt with versioned Medium/High Sunburst configurations', () => {
  assert.equal(MARTINI_DESIGN_ID, 'oil-0');
  assert.ok(MARTINI_MASTER_PROMPT.length > 1000, 'Use the complete user prompt, not a short scene summary');
  for (const purpose of ['preview', 'final']) {
    const config = martiniTemplate({ ...input, purpose });
    assert.equal(config.design_id, MARTINI_DESIGN_ID);
    assert.equal(config.model, 'gpt-image-2.6-sunburst');
    assert.equal(config.quality, purpose === 'final' ? 'high' : 'medium');
    assert.equal(config.prompt_version, `lifestyle-martini-v1${purpose === 'final' ? '-final' : ''}`);
    assert.equal(config.reference_version, 'lifestyle-martini-reference-v1');
    assert.equal(config.generation_prompt, MARTINI_MASTER_PROMPT);
    assert.equal(config.input_order, 'style-first');
    assert.equal(config.target_ratio, '3:4');
    assert.equal(config.size, '1024x1536');
    assert.equal(config.output_format, 'png');
    assert.equal(config.normalization_background, '#FAF9F5');
    assert.equal(config.active, false);
    assert.equal(config.approved, false);
    const prompt = templatePrompt(config);
    assert.ok(prompt.includes(MARTINI_MASTER_PROMPT), 'Do not truncate or rewrite the supplied master prompt');
    assert.match(prompt, /Image A \(Image 1\) is the STYLE REFERENCE ONLY/);
    assert.match(prompt, /Image B \(Image 2\) is the CUSTOMER PET/);
    for (const pattern of [/centrally|cent(?:er|re)d/i, /lower[- ]half|lower half/i,
      /chin[\s\S]{0,180}(?:rest|table)|(?:rest|table)[\s\S]{0,180}chin/i,
      /round[\s\S]{0,80}(?:ivory|table)/i, /ivory[\s\S]{0,80}table/i,
      /V[-– ]shaped/i, /(?:base|foot)[\s\S]{0,180}(?:touch|contact)[\s\S]{0,100}(?:head|crown)|(?:head|crown)[\s\S]{0,180}(?:touch|contact)[\s\S]{0,100}(?:base|foot)/i,
      /pale[\s\S]{0,80}(?:cocktail|liquid|drink)/i, /impasto/i]) assert.match(MARTINI_MASTER_PROMPT, pattern);
    assert.doesNotMatch(prompt, /Use (?:a clean |uniform )?(?:pure white|#FFFFFF)|No scenery, interior, props|No furniture or props/i);
    for (const override of [{ reference_hashes: [] }, { reference_paths: [] }, { quality: 'low' },
      { generation_prompt: '' }, { normalization_background: '#FFFFFF' }]) {
      assert.throws(() => templatePrompt({ ...config, ...override }), { code: 'template_unavailable' });
    }
  }
  const portrait = portraitTemplate(input);
  assert.equal(portrait.design_id, 'oil-2');
  assert.equal(portrait.normalization_background, '#FFFFFF');
  assert.doesNotMatch(portrait.generation_prompt, /martini|cocktail/i);
});

test('Martini multipart sends the exact style reference first and customer second for Medium and High', async t => {
  const keys = ['IMAGE_TEXT_INPUT_USD_PER_MILLION', 'IMAGE_INPUT_USD_PER_MILLION', 'IMAGE_OUTPUT_USD_PER_MILLION'];
  const previous = keys.map(key => process.env[key]);
  keys.forEach(key => { process.env[key] = '1'; });
  t.after(() => keys.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; }));
  for (const purpose of ['preview', 'final']) {
    const config = martiniTemplate({ ...input, purpose });
    let calls = 0;
    const client = new OpenAI({ apiKey: 'offline-only', maxRetries: 0, fetch: async (url, options) => {
      if (String(url).startsWith('data:')) return new Response('');
      calls++;
      assert.equal(new URL(url).pathname, '/v1/images/edits');
      const form = await new Request(url, options).formData();
      for (const [key, value] of Object.entries({ model: 'gpt-image-2.6-sunburst', quality: purpose === 'final' ? 'high' : 'medium', size: '1024x1536', output_format: 'png', n: '1' })) assert.equal(form.get(key), value);
      const images = form.getAll('image[]');
      assert.equal(images.length, 2);
      assert.deepEqual(Buffer.from(await images[0].arrayBuffer()), reference);
      assert.deepEqual(Buffer.from(await images[1].arrayBuffer()), subject);
      assert.equal(form.get('prompt').replace(/\r\n/g, '\n'), templatePrompt(config));
      return new Response(JSON.stringify({ data: [{ b64_json: reference.toString('base64') }],
        usage: { input_tokens_details: { text_tokens: 1, image_tokens: 2 }, output_tokens: 3 } }), { headers: { 'content-type': 'application/json' } });
    } });
    await generatePetArtwork(subject, config.design_id, config.model, config,
      [{ bytes: reference, mime: 'image/png', format: 'png' }], { client, ready: () => true });
    assert.equal(calls, 1);
  }
});

test('Martini provisioning defaults to dry-run with immutable checksum-pinned preview and final assets', async () => {
  const result = await provisionMartini({ referenceBytes: reference, estimatedCost: 1 });
  assert.equal(result.dryRun, true);
  for (const config of [result.template, result.finalTemplate]) {
    assert.equal(config.design_id, 'oil-0');
    assert.equal(config.active, false);
    assert.equal(config.approved, false);
    assert.equal(config.normalization_background, '#FAF9F5');
    assert.deepEqual(config.reference_hashes, [input.referenceHash]);
    assert.match(config.reference_paths[0], new RegExp(`templates/oil-0/lifestyle-martini-reference-v1/${input.referenceHash}/reference\\.png$`));
    assert.match(config.sample_path, /templates\/oil-0\/lifestyle-martini-reference-v1\/[a-f0-9]{64}\/sample\.png$/);
  }
  assert.equal(result.template.quality, 'medium');
  assert.equal(result.finalTemplate.quality, 'high');
  assert.equal(result.finalTemplate.prompt_version, 'lifestyle-martini-v1-final');
  assert.deepEqual(result.finalTemplate.reference_paths, result.template.reference_paths);
  assert.equal(result.finalTemplate.sample_path, result.template.sample_path);
  const repeated = await provisionMartini({ referenceBytes: reference, estimatedCost: 1 });
  assert.deepEqual(repeated.template, result.template);
  await assert.rejects(provisionMartini({ referenceBytes: reference, estimatedCost: 1, activate: true }), /requires approval/);
});