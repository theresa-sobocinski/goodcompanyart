import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { assertSupabaseEnvironment } from '../environment.mjs';
import { templatePrompt } from '../artwork-templates.mjs';

export const SKETCHBOOK_BREEDS = ['golden retriever', 'schnauzer', 'dachshund', 'poodle', 'French bulldog', 'Dalmatian'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function validateBreedManifest(manifest) {
  if (!manifest || !uuid.test(manifest.templateId) || !Array.isArray(manifest.cases) || manifest.cases.length !== 6 ||
    !SKETCHBOOK_BREEDS.every(breed => manifest.cases.filter(item => item.breed === breed).length === 1) ||
    new Set(manifest.cases.map(item => item.photoId)).size !== 6 ||
    manifest.cases.some(item => ![item.photoId, item.sessionId, item.requestId].every(value => uuid.test(value || '')))) {
    throw new Error('Provide six distinct private pet photos, one per required breed, with valid template/session/photo/request UUIDs.');
  }
  return manifest;
}
function checked(result) {
  if (result.error) throw new Error('Private evaluation query failed; inspect server configuration.');
  return result.data;
}
export async function evaluateSketchbook(client, input, { queue = false } = {}) {
  const manifest = validateBreedManifest(input);
  const template = checked(await client.from('artwork_templates').select('*').eq('id', manifest.templateId).single());
  templatePrompt(template);
  if (template.input_order !== 'style-first' || !template.active || !template.approved_at) throw new Error('An active, reviewed style-first template is required.');
  const latest = checked(await client.from('artwork_templates').select('id').eq('design_id', template.design_id).eq('active', true)
    .not('approved_at', 'is', null).order('approved_at', { ascending: false }).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1));
  if (latest[0]?.id !== template.id) throw new Error('Evaluation template must be the current approved version.');
  // Complete preflight across all six cases before queuing any billable work.
  for (const item of manifest.cases) {
    const photo = checked(await client.from('pet_photos').select('id,session_id,validation_status').eq('id', item.photoId).single());
    if (photo.session_id !== item.sessionId || photo.validation_status !== 'valid') throw new Error('Each test pet photo must be owned and successfully validated.');
  }
  const report = [];
  for (const item of manifest.cases) {
    const artwork = queue ? checked(await client.rpc('queue_personalized_artwork', {
      owner_id: item.sessionId, photo_uuid: item.photoId, design: template.design_id,
      request_uuid: item.requestId, regenerate: false,
    })) : null;
    report.push({ breed: item.breed, artworkId: artwork?.id || null, status: artwork?.generation_status || 'not-queued',
      templateId: artwork?.template_id || template.id,
      requiresVisualReview: true });
  }
  return { mode: queue ? 'queued-with-cache-reuse' : 'preflight-only', promptVersion: template.prompt_version,
    referenceVersion: template.reference_version, model: template.model, cases: report };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [manifestFile, option] = process.argv.slice(2);
  if (!manifestFile || (option && option !== '--queue') || process.argv.length > 4) throw new Error('Usage: evaluate-sketchbook.mjs manifest.json [--queue]');
  assertSupabaseEnvironment();
  const client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } });
  const report = await evaluateSketchbook(client, JSON.parse(await readFile(manifestFile, 'utf8')), { queue: option === '--queue' });
  console.log(JSON.stringify(report, null, 2));
}