import test from 'node:test';
import assert from 'node:assert/strict';
import { initialDesigns, templatePrompt, personalizationCatalog } from '../artwork-templates.mjs';

const settings = { initial_previews: 3, initial_design_ids: ['classic-a','abstract-a','editorial-a'] };
const templates = ['classic','abstract','editorial'].flatMap(style => [
  { designId: `${style}-a`, styleId: style, featured: true },
  { designId: `${style}-b`, styleId: style, featured: false },
]);
test('initial previews use three distinct approved styles and prioritize the product', () => {
  assert.deepEqual(initialDesigns(settings, templates), settings.initial_design_ids);
  assert.deepEqual(initialDesigns(settings, templates, 'editorial-b'), ['editorial-b','classic-a','abstract-a']);
  assert.throws(() => initialDesigns(settings, templates, 'unapproved'), /not approved/);
  assert.throws(() => initialDesigns(settings, templates.slice(0, 2)), /not ready/);
  assert.throws(() => initialDesigns({ ...settings, initial_previews: 0 }, templates), /not ready/);
});
test('immutable template prompt separates customer identity from style references', () => {
  const template = { base_prompt: 'Approved base', design_prompt: 'Approved design', target_ratio: '3:4',
    composition: 'Seated', palette: 'Approved palette', positioning: 'Central', background: 'Plain',
    negative_constraints: 'No props', model: 'configured-image-model', quality: 'high', size: '1024x1536',
    reference_paths: ['approved/reference.png'] };
  const prompt = templatePrompt(template);
  assert.match(prompt, /sole identity reference/);
  assert.match(prompt, /STYLE REFERENCES ONLY/);
  assert.match(prompt, /distinctive fur colors/);
  assert.match(prompt, /No unintended text/);
  assert.match(prompt, /Approved base\nApproved design/);
  assert.throws(() => templatePrompt({ ...template, reference_paths: [] }), /reference images/);
  assert.throws(() => templatePrompt({ ...template, quality: 'invented' }), /instructions/);
  assert.throws(() => templatePrompt({ ...template, target_ratio: '1:1' }), /instructions/);
});
test('public personalization catalog never exposes prompts, original photos or reference paths', async () => {
  const rows = { personalization_settings: settings,
    artwork_templates: [{ design_id: 'classic-a', style_id: 'classic', sample_path: 'approved/sample.png',
      reference_paths: ['private/reference.png'], base_prompt: 'SECRET PROMPT', featured: true }],
    designs: [{ id: 'classic-a', name: 'Approved name', metadata: { description: 'Approved description', secret: 'hidden' } }],
    art_styles: [{ id: 'classic', name: 'The Classic' }], themes: [{ id: 'home', name: 'At Home' }],
    design_themes: [{ design_id: 'classic-a', theme_id: 'home' }] };
  const client = { from(table) {
    const query = { select() { return this; }, eq() { return this; }, not() { return this; }, order() { return this; }, single() { return this; },
      then(resolve) { resolve({ data: rows[table], error: null }); } };
    return query;
  } };
  const signed = [];
  const catalog = await personalizationCatalog(client, result => result.data, async (bucket, path) => { signed.push([bucket,path]); return 'sample-signed-url'; });
  assert.equal(catalog.templates[0].name, 'Approved name');
  assert.deepEqual(catalog.templates[0].themes, rows.themes);
  assert.deepEqual(signed, [['artworks','approved/sample.png']]);
  assert.doesNotMatch(JSON.stringify(catalog.templates), /SECRET|private|reference_paths|base_prompt|hidden/);
});