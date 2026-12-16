import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import OpenAI from 'openai';
import { bathTemplate, BATH_MASTER_PROMPT, BATH_DESIGN_ID, BATH_PROMPT_VERSION } from '../bath-template.mjs';
import { templatePrompt } from '../artwork-templates.mjs';
import { generatePetArtwork } from '../artwork-provider.mjs';
import { provisionBath } from '../scripts/setup-bath.mjs';

const reference = await sharp({ create: { width: 60, height: 80, channels: 3, background: '#FAF9F5' } }).png().toBuffer();
const subject = await sharp({ create: { width: 80, height: 80, channels: 3, background: '#aaaaaa' } }).jpeg().toBuffer();
const input = { referencePath: 'templates/bath/reference.png', referenceHash: createHash('sha256').update(reference).digest('hex'), samplePath: 'templates/bath/sample.png', estimatedCost: 1 };

test('Bath preserves the complete scene prompt and versioned Medium/High Sunburst configurations', () => {
  assert.equal(BATH_DESIGN_ID, 'lifestyle-0');
  assert.equal(BATH_PROMPT_VERSION, 'lifestyle-bath-v1');
  assert.ok(BATH_MASTER_PROMPT.length > 1000, 'Use the complete user Bath prompt, not a short scene summary');
  for (const purpose of ['preview', 'final']) {
    const config = bathTemplate({ ...input, purpose });
    assert.equal(config.design_id, BATH_DESIGN_ID);
    assert.equal(config.style_id, 'lifestyle');
    assert.equal(config.model, 'gpt-image-2.6-sunburst');
    assert.equal(config.quality, purpose === 'final' ? 'high' : 'medium');
    assert.equal(config.prompt_version, `lifestyle-bath-v1${purpose === 'final' ? '-final' : ''}`);
    assert.equal(config.reference_version, 'lifestyle-bath-reference-v1');
    assert.equal(config.generation_prompt, BATH_MASTER_PROMPT);
    assert.equal(config.input_order, 'style-first');
    assert.equal(config.target_ratio, '3:4');
    assert.equal(config.size, '1024x1536');
    assert.equal(config.output_format, 'png');
    assert.equal(config.normalization_background, '#FAF9F5');
    assert.equal(config.active, false);
    assert.equal(config.approved, false);
    const prompt = templatePrompt(config);
    assert.ok(prompt.includes(BATH_MASTER_PROMPT), 'Do not truncate or rewrite the supplied master prompt');
    assert.match(prompt, /Image A \(Image 1\) is the STYLE REFERENCE ONLY/);
    assert.match(prompt, /Image B \(Image 2\) is the CUSTOMER PET/);
    for (const pattern of [
      /(?:navy|deep|dark|rich)[\s\S]{0,40}blue|blue[\s\S]{0,40}(?:navy|deep|dark|rich)/i,
      /ivory|cream/i, /white/i, /silver/i,
      /curtain[\s\S]{0,240}(?:top[\s\S]{0,50}bottom|full[- ]height)|(?:top[\s\S]{0,50}bottom|full[- ]height)[\s\S]{0,240}curtain/i,
      /head[\s\S]{0,160}40\s*(?:%\s*)?[-–—to]+\s*45\s*%|40\s*(?:%\s*)?[-–—to]+\s*45\s*%[\s\S]{0,160}head/i,
      /(?:face|eyes)[\s\S]{0,100}(?:visible|unobscured|unobstructed)|(?:visible|unobscured|unobstructed)[\s\S]{0,100}(?:face|eyes)/i,
      /(?:no|not|never|avoid|without)[\s\S]{0,80}brass/i,
      /dogs?/i, /cats?/i, /(?:identity|likeness)/i, /(?:markings|coat)/i,
      /(?:bath\s*tub|tub)/i, /bubbles|foam|suds/i, /impasto/i,
      /(?:no|not|never|avoid|without)[\s\S]{0,160}(?:extra|additional|multiple)[\s\S]{0,40}(?:pets|animals|limbs)/i,
      /(?:no|not|never|avoid|without)[\s\S]{0,120}text/i,
      /(?:no|not|never|avoid|without)[\s\S]{0,160}watermarks?/i,
      /(?:no|not|never|avoid|without)[\s\S]{0,160}frames?/i,
    ]) assert.match(BATH_MASTER_PROMPT, pattern);
    assert.match(prompt, /full[- ]bleed|edge[- ]to[- ]edge/i);
    assert.match(prompt, /(?:one|single)[\s\S]{0,80}(?:pet|animal|artwork|image|painting)/i);
    assert.doesNotMatch(prompt, /(?:whole subject|important features)[\s\S]{0,80}central 80|No scenery, interior, props|No furniture or props/i);
    assert.doesNotMatch(prompt, /Use (?:a clean |uniform )?(?:pure white|#FFFFFF)|(?:uniform|solid|plain)[\s\S]{0,30}#FAF9F5/i,
      '#FAF9F5 is technical normalization padding, not a replacement for the painted bathroom scene');
    for (const override of [{ reference_hashes: [] }, { reference_paths: [] }, { quality: 'low' },
      { generation_prompt: '' }, { normalization_background: '#FFFFFF' }]) {
      assert.throws(() => templatePrompt({ ...config, ...override }), { code: 'template_unavailable' });
    }
  }
});

test('Bath multipart sends the exact fixed style first and customer second for Medium and High', async t => {
  const keys = ['IMAGE_TEXT_INPUT_USD_PER_MILLION', 'IMAGE_INPUT_USD_PER_MILLION', 'IMAGE_OUTPUT_USD_PER_MILLION'];
  const previous = keys.map(key => process.env[key]);
  keys.forEach(key => { process.env[key] = '1'; });
  t.after(() => keys.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; }));
  for (const purpose of ['preview', 'final']) {
    const config = bathTemplate({ ...input, purpose });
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

test('Bath provisioning defaults to dry-run with immutable checksum-pinned preview and final assets', async () => {
  const originalReference = Buffer.from(reference);
  const result = await provisionBath({ referenceBytes: reference, estimatedCost: 1 });
  assert.equal(result.dryRun, true);
  for (const config of [result.template, result.finalTemplate]) {
    assert.equal(config.design_id, 'lifestyle-0');
    assert.equal(config.style_id, 'lifestyle');
    assert.equal(config.active, false);
    assert.equal(config.approved, false);
    assert.equal(config.normalization_background, '#FAF9F5');
    assert.deepEqual(config.reference_hashes, [input.referenceHash]);
    assert.deepEqual(config.reference_paths, [`templates/lifestyle-0/lifestyle-bath-reference-v1/${input.referenceHash}/reference.png`]);
    assert.match(config.sample_path, /templates\/lifestyle-0\/lifestyle-bath-reference-v1\/[a-f0-9]{64}\/sample\.png$/);
  }
  assert.equal(result.template.quality, 'medium');
  assert.equal(result.finalTemplate.quality, 'high');
  assert.equal(result.finalTemplate.prompt_version, 'lifestyle-bath-v1-final');
  assert.deepEqual(result.finalTemplate.reference_paths, result.template.reference_paths);
  assert.equal(result.finalTemplate.sample_path, result.template.sample_path);
  const repeated = await provisionBath({ referenceBytes: reference, estimatedCost: 1 });
  assert.deepEqual(repeated, result);
  assert.deepEqual(reference, originalReference, 'Dry-run must not mutate supplied reference bytes');
  await assert.rejects(provisionBath({ referenceBytes: reference, estimatedCost: 1, activate: true }), /requires approval/);
});