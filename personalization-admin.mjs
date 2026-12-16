import { db, UUID } from './gallery.mjs';
import { printAdminUser } from './print-admin.mjs';
import { PhotoError } from './photo-processing.mjs';
import sharp from 'sharp';
import { fileTypeFromBuffer } from 'file-type';
import { createHash } from 'node:crypto';
import { templatePrompt } from './artwork-templates.mjs';

const ROOT = '/api/admin/personalization';
const JOB_FIELDS = 'id,session_id,design_id,template_id,prompt_version,generation_model,generation_status,attempts,retry_safe,error_code,provider_request_id,generation_cost,request_key,regeneration_index,created_at,updated_at,completed_at,processing_duration_ms';
const TEMPLATE_FIELDS = 'id,design_id,style_id,prompt_version,reference_version,generation_prompt,input_order,reference_hashes,output_format,normalization_background,base_prompt,design_prompt,composition,palette,positioning,background,negative_constraints,sample_path,reference_paths,target_ratio,model,quality,size,estimated_cost,active,featured,display_order,approved_at,created_at';
const SETTINGS_FIELDS = 'initial_design_ids,initial_previews,additional_previews,regenerations,daily_requests,concurrency,session_budget,daily_budget,max_attempts';
const ECONOMICS_FIELDS = 'session_id,purchases,revenue_cents,requests,successes,failures,regenerations,accounted_cost,spent_cost,unresolved_reservations,explicit_usd_cost_cents';
const VERSION_FIELDS = 'id,artwork_id,photo_id,product_id,template_id,prompt_version,generation_parameters,generation_model,generation_cost,width_px,height_px,mime_type,color_profile,asset_sizes,file_size_bytes,content_hash,crop_configuration,normalization_method,created_at,preview_storage_path,master_storage_path';
const ERROR_CODES = new Set(['photo_validation_failed', 'template_unavailable', 'reference_invalid',
  'generation_preflight_failed', 'provider_rate_limited', 'provider_rejected', 'provider_charge_unknown', 'asset_processing_failed']);
const INSTRUCTIONS = ['base_prompt', 'design_prompt', 'composition', 'palette', 'positioning', 'background', 'negative_constraints'];
// API safety ceilings supplement the database's lower-bound constraints.
const INTEGER_BOUNDS = { initial_previews: [0, 3], additional_previews: [0, 100], regenerations: [0, 100],
  daily_requests: [0, 1000], concurrency: [1, 32], max_attempts: [1, 3], display_order: [-100000, 100000] };

function fail(message, code = 400) { throw new PhotoError(message, code); }
function result(value, code = 503) {
  if (value.error) fail(code === 409 ? 'This action is unavailable in the current state.' : 'Personalization administration is temporarily unavailable.', code);
  return value.data;
}
function pick(value, fields) {
  return Object.fromEntries(fields.split(',').filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
}
function safeJob(row) {
  const job = pick(row, JOB_FIELDS);
  job.error_code = ERROR_CODES.has(row.error_code) ? row.error_code : (row.error_code ? 'generation_failed' : null);
  job.error_message = row.generation_status === 'failed'
    ? (job.error_code === 'provider_charge_unknown' ? 'Provider reconciliation required.' : 'Generation failed; review required.') : null;
  return job;
}
function object(input, allowed) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.keys(input).length ||
      Object.keys(input).some(key => !allowed.includes(key))) fail('Invalid or unknown personalization fields.');
  return input;
}
async function body(request, readBody, allowed) {
  let input;
  try {
    const raw = await readBody(request);
    if (Buffer.byteLength(raw) > 65536) fail('Personalization request is too large.', 413);
    input = JSON.parse(raw);
  } catch (error) {
    if (error instanceof PhotoError) throw error;
    fail('Invalid personalization request.');
  }
  return object(input, allowed);
}
function integer(key, value) {
  const [min, max] = INTEGER_BOUNDS[key];
  if (!Number.isInteger(value) || value < min || value > max) fail(`Invalid ${key}.`);
}
function budget(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1000) fail('Invalid personalization budget or estimated cost.');
}
function text(value, maximum = 200) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maximum && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value);
}
function path(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 && value.includes('/') &&
    !/[\x00-\x1f\x7f\\?#%]/.test(value) && !/(^\/|(^|\/)\.\.?($|\/)|:|base64)/i.test(value);
}
function sameOrigin(request) {
  try {
    const app = new URL(process.env.APP_URL);
    if (!['http:', 'https:'].includes(app.protocol) || app.username || app.password ||
        request.headers.origin !== app.origin || request.headers['sec-fetch-site'] === 'cross-site') throw new Error();
  } catch { fail('Same-origin administration request required.', 403); }
}
async function design(client, id) {
  if (!text(id, 100)) fail('Invalid design ID.');
  const row = result(await client.from('designs').select('id,style_id').eq('id', id).maybeSingle());
  if (!row) fail('Design ID does not exist.');
  return row;
}
async function artwork(client, id) {
  if (!UUID.test(id || '')) fail('Personalized artwork not found.', 404);
  const row = result(await client.from('artworks').select(JOB_FIELDS).eq('id', id).maybeSingle());
  if (!row?.template_id) fail('Personalized artwork not found.', 404);
  return row;
}
async function preview(client, storagePath) {
  if (!path(storagePath)) return null;
  return result(await client.storage.from('artworks').createSignedUrl(storagePath, 300)).signedUrl;
}
async function overview(client) {
  const jobs = result(await client.from('artworks').select(JOB_FIELDS).not('template_id', 'is', null)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(100));
  const settings = result(await client.from('personalization_settings').select(SETTINGS_FIELDS).eq('singleton', true).single());
  const templates = result(await client.from('artwork_templates').select(TEMPLATE_FIELDS)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(100));
  // The private economics view has no timestamp. Select the most recent sessions
  // first rather than pretending a UUID sort represents chronological recency.
  const sessions = result(await client.from('guest_sessions').select('id,created_at')
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(100));
  const economics = sessions.length ? result(await client.from('personalization_session_economics').select(ECONOMICS_FIELDS)
    .in('session_id', sessions.map(row => row.id)).limit(100)) : [];
  const bySession = new Map(economics.map(row => [row.session_id, pick(row, ECONOMICS_FIELDS)]));
  return { jobs: jobs.map(safeJob), settings: pick(settings, SETTINGS_FIELDS),
    templates: templates.map(row => pick(row, TEMPLATE_FIELDS)),
    economics: sessions.map(row => bySession.get(row.id)).filter(Boolean) };
}
async function inspect(client, id) {
  const row = await artwork(client, id);
  const versions = result(await client.from('artwork_versions').select(VERSION_FIELDS).eq('artwork_id', id)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(100));
  const safeVersions = [];
  for (const version of versions) {
    const { preview_storage_path, master_storage_path, ...metadata } = pick(version, VERSION_FIELDS);
    const { generation_parameters, ...safeMetadata } = metadata;
    // Sign only retained version previews. Neither raw photos nor master files
    // are needed for this basic inspector; provenance metadata remains available.
    safeVersions.push({ ...safeMetadata, reference_version: generation_parameters?.reference_version || null,
      preview: await preview(client, preview_storage_path) });
  }
  return { artwork: safeJob(row), versions: safeVersions };
}
async function action(client, kind, input) {
  const row = await artwork(client, input.artworkUUID);
  if (kind === 'retry') {
    if (row.generation_status !== 'failed' || row.retry_safe !== true || row.error_code === 'provider_charge_unknown') {
      fail('This artwork is not safe to retry.', 409);
    }
    // The locked RPC additionally enforces settled reservations, max attempts,
    // current quotas and valid photos. Never settle/release money in this API.
    const retried = result(await client.rpc('retry_personalized_artwork', {
      owner_id: row.session_id, artwork_uuid: row.id,
    }), 409);
    return { artwork: safeJob(retried) };
  }
  const updated = Date.parse(row.updated_at);
  if (row.generation_status !== 'running' || !Number.isFinite(updated) || updated >= Date.now() - 20 * 60 * 1000) {
    fail('Only running artwork stale for more than 20 minutes can be recovered.', 409);
  }
  // Recovery is reconciliation, NOT cancellation/requeue. Its locked RPC marks
  // unknown charges non-retryable and leaves every reservation untouched.
  const recovered = result(await client.rpc('recover_personalized_artwork', { artwork_uuid: row.id }), 409);
  return { artwork: safeJob(recovered), reconciliation_required: true };
}
async function settingsUpdate(client, input) {
  for (const [key, value] of Object.entries(input)) {
    if (key in INTEGER_BOUNDS) integer(key, value);
    else if (key.endsWith('_budget')) budget(value);
    else if (!Array.isArray(value) || value.length > 3 || new Set(value).size !== value.length ||
      value.some(id => !text(id, 100))) fail('Invalid initial design IDs.');
  }
  for (const id of input.initial_design_ids || []) await design(client, id);
  return { settings: pick(result(await client.from('personalization_settings').update(input)
    .eq('singleton', true).select(SETTINGS_FIELDS).single(), 409), SETTINGS_FIELDS) };
}
function lifecycle(input) {
  for (const key of ['active', 'featured']) {
    if (Object.hasOwn(input, key) && typeof input[key] !== 'boolean') fail(`Invalid ${key}.`);
  }
  if (Object.hasOwn(input, 'display_order')) integer('display_order', input.display_order);
}
export async function createArtworkTemplate(client, input) {
  for (const key of [...INSTRUCTIONS, 'design_id', 'prompt_version', 'model', 'quality', 'size']) {
    if (!text(input[key], INSTRUCTIONS.includes(key) ? 8000 : 200)) fail(`Explicit ${key} is required.`);
  }
  if (input.target_ratio !== '3:4' || typeof input.approved !== 'boolean') fail('Explicit target ratio and approval are required.');
  if (!Array.isArray(input.reference_paths) || input.reference_paths.length > 20 ||
      input.reference_paths.some(value => !path(value)) ||
      (input.sample_path != null && !path(input.sample_path))) fail('Invalid private template reference paths.');
  budget(input.estimated_cost);
  lifecycle(input);
  if (input.active && !input.approved) fail('Active templates require explicit approval.');
  if (input.approved && (!input.sample_path || !input.reference_paths.length)) fail('Approved templates require sample and reference artwork.');
  if (!['low','medium','high','auto'].includes(input.quality) || !['1024x1024','1024x1536','1536x1024','auto'].includes(input.size)) fail('Unsupported image generation settings.');
  if (input.reference_version != null && !text(input.reference_version, 200)) fail('Invalid reference version.');
  if (input.input_order != null && !['customer-first', 'style-first'].includes(input.input_order)) fail('Invalid input order.');
  if (input.generation_prompt != null && !text(input.generation_prompt, 16000)) fail('Invalid generation prompt.');
  if (input.output_format != null && input.output_format !== 'png') fail('PNG artwork output is required.');
  if (input.normalization_background != null && !/^#[a-fA-F0-9]{6}$/.test(input.normalization_background)) fail('Invalid normalization background.');
  if (input.reference_hashes != null && (!Array.isArray(input.reference_hashes) ||
    input.reference_hashes.length !== input.reference_paths.length || input.reference_hashes.some(hash => !/^[a-f0-9]{64}$/.test(hash)))) fail('Invalid reference checksums.');
  if (input.input_order === 'style-first' || input.generation_prompt != null) {
    try { templatePrompt(input); } catch { fail('Complete versioned reference configuration is required.'); }
  }
  if (input.approved) {
    for (const key of new Set([input.sample_path, ...input.reference_paths])) {
      const blob = result(await client.storage.from('artworks').download(key), 409);
      if (!blob?.size || blob.size > 20 * 1024 * 1024) fail('Approved reference artwork is missing or too large.', 409);
      const bytes = Buffer.from(await blob.arrayBuffer());
      if (bytes.length !== blob.size) fail('Approved reference size does not match.', 409);
      const index = input.reference_paths.indexOf(key);
      if (index >= 0 && input.reference_hashes?.[index] &&
        createHash('sha256').update(bytes).digest('hex') !== input.reference_hashes[index]) fail('Approved reference checksum does not match.', 409);
      const type = await fileTypeFromBuffer(bytes);
      if (!type || !['image/jpeg','image/png','image/webp'].includes(type.mime)) fail('Approved references must be browser-compatible artwork images.', 409);
      try {
        const metadata = await sharp(bytes, { failOn: 'warning', limitInputPixels: 64000000 }).metadata();
        if (!metadata.width || !metadata.height || (metadata.pages ?? 1) !== 1) throw new Error();
        await sharp(bytes, { failOn: 'warning', limitInputPixels: 64000000 }).resize(1, 1).toBuffer();
      } catch { fail('Approved reference artwork could not be decoded.', 409); }
    }
  }
  const inherited = await design(client, input.design_id);
  const { approved, ...values } = input;
  const template = result(await client.from('artwork_templates').insert({ ...values,
    style_id: inherited.style_id, approved_at: approved ? new Date().toISOString() : null,
  }).select(TEMPLATE_FIELDS).single(), 409);
  return { template: pick(template, TEMPLATE_FIELDS) };
}
async function updateTemplate(client, id, input) {
  if (!UUID.test(id)) fail('Template not found.', 404);
  lifecycle(input);
  const current = result(await client.from('artwork_templates').select('id,approved_at').eq('id', id).maybeSingle());
  if (!current) fail('Template not found.', 404);
  if (input.active && (!current.approved_at || Date.parse(current.approved_at) > Date.now() || !Number.isFinite(Date.parse(current.approved_at)))) {
    fail('Active templates require prior approval.', 409);
  }
  return { template: pick(result(await client.from('artwork_templates').update(input).eq('id', id)
    .select(TEMPLATE_FIELDS).single(), 409), TEMPLATE_FIELDS) };
}

// client is a dependency seam for isolated mocks; production uses the same db
// and admin allowlist as print administration. No public/guest-session fallback.
export async function handlePersonalizationAdmin(request, response, url, { readBody, sendJson, client = db }) {
  if (url.pathname !== ROOT && !url.pathname.startsWith(`${ROOT}/`)) return false;
  try {
    await printAdminUser(client, request.headers.authorization, process.env.PRINT_ADMIN_USER_IDS || '');
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) sameOrigin(request);
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    let payload;
    let status = 200;
    if (request.method === 'GET' && url.pathname === ROOT) payload = await overview(client);
    else if (request.method === 'GET' && /^\/api\/admin\/personalization\/artworks\/[^/]+\/attempts$/.test(url.pathname)) {
      const id = url.pathname.split('/').at(-2);
      await artwork(client, id);
      const fields = 'attempt,template_id,prompt_version,reference_version,model,status,provider_request_id,error_code,estimated_cost,accounted_cost,charge_status,provider_usage,started_at,completed_at';
      payload = { attempts: result(await client.from('artwork_generation_attempts').select(fields).eq('art_id', id)
        .order('attempt', { ascending: true }).limit(100)).map(row => pick(row, fields)) };
    } else if (request.method === 'GET' && url.pathname.startsWith(`${ROOT}/artworks/`)) {
      payload = await inspect(client, url.pathname.slice(`${ROOT}/artworks/`.length));
    } else if (request.method === 'POST' && [`${ROOT}/retry`, `${ROOT}/recover`].includes(url.pathname)) {
      payload = await action(client, url.pathname.split('/').at(-1), await body(request, readBody, ['artworkUUID']));
    } else if (request.method === 'PUT' && url.pathname === `${ROOT}/settings`) {
      payload = await settingsUpdate(client, await body(request, readBody, SETTINGS_FIELDS.split(',')));
    } else if (request.method === 'POST' && url.pathname === `${ROOT}/templates`) {
      payload = await createArtworkTemplate(client, await body(request, readBody, [...INSTRUCTIONS, 'design_id', 'prompt_version',
        'reference_version', 'generation_prompt', 'input_order', 'reference_hashes', 'output_format', 'normalization_background',
        'model', 'quality', 'size', 'target_ratio', 'estimated_cost', 'reference_paths', 'sample_path',
        'approved', 'active', 'featured', 'display_order']));
      status = 201;
    } else if (request.method === 'PUT' && url.pathname.startsWith(`${ROOT}/templates/`)) {
      payload = await updateTemplate(client, url.pathname.slice(`${ROOT}/templates/`.length),
        await body(request, readBody, ['active', 'featured', 'display_order']));
    } else fail('Personalization administration route or method not found.', 404);
    // No unsuitable order audit records or prompt-bearing analytics events.
    // Recovery's existing RPC emits generation_reconciliation_required atomically.
    sendJson(response, status, payload);
    return true;
  } catch (error) {
    if (error instanceof PhotoError) throw error;
    fail('Personalization administration is temporarily unavailable.', 503);
  }
}