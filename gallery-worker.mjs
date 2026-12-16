import 'dotenv/config';
import { randomUUID, createHash } from 'node:crypto';
import sharp from 'sharp';
import { fileTypeFromBuffer } from 'file-type';
import { db, checked, track } from './gallery.mjs';
import { providerReady, validatePet, validationDecision, generatePetArtwork } from './artwork-provider.mjs';
import { prepareArtwork, PhotoError } from './photo-processing.mjs';
import { templatePrompt } from './artwork-templates.mjs';
import { cleanupDirectUploads } from './direct-photo-upload.mjs';
import { appEnvironment } from './environment.mjs';

async function download(photo, client = db) {
  return Buffer.from(await checked(await client.storage.from('pet-photos').download(photo.processed_storage_path)).arrayBuffer());
}

async function settle(id, result, client = db) {
  // Reserved namespace is written last by trusted runtime code, never a provider.
  checked(await client.rpc('settle_gallery_cost', { work_id: id, billed_cost: result.cost,
    usage: { ...result.usage, _goodcompany_environment: { version: 1, environment: appEnvironment() } } }));
}

async function validateJob(photo, { client = db, record = track } = {}) {
  let providerStarted = false;
  try {
    const bytes = await download(photo, client);
    providerStarted = true;
    const result = await validatePet(bytes);
    await settle(photo.id, result, client);
    const decision = validationDecision(JSON.parse(result.raw));
    checked(await client.from('pet_photos').update({ validation_status: decision.valid ? 'valid' : 'invalid',
      validation_result: decision, warnings: [...photo.warnings, ...decision.warnings], validation_cost: photo.validation_cost + result.cost,
      error_code: decision.issue ? 'photo_quality_issue' : null, error_message: decision.message,
      updated_at: new Date().toISOString() }).eq('id', photo.id));
    if (decision.valid) checked(await client.from('pets').update({ species: decision.species, updated_at: new Date().toISOString() }).eq('id', photo.pet_id));
    else {
      await record(photo.session_id, 'photo_validation_failed');
      const jobs = checked(await client.from('artworks').select('id').eq('pet_photo_id', photo.id).eq('generation_status', 'queued'));
      for (const job of jobs) {
        checked(await client.from('artworks').update({ generation_status: 'failed', error_code: 'photo_validation_failed',
          error_message: decision.message, retry_safe: false, updated_at: new Date().toISOString() })
          .eq('id', job.id).eq('generation_status', 'queued'));
        await settle(job.id, { cost: 0, usage: {} }, client);
        const artwork = { ...job, session_id: photo.session_id };
        await event(record, artwork, 'preview_generation_failed');
        await event(record, artwork, 'generation_failed', { error_code: 'photo_validation_failed' });
      }
    }
  } catch (error) {
    checked(await client.from('pet_photos').update({ validation_status: 'failed', error_code: 'validation_failed',
      error_message: 'Photo validation could not finish. Your photo is saved; please contact customer care before retrying.', updated_at: new Date().toISOString() }).eq('id', photo.id));
    if (!providerStarted) await settle(photo.id, { cost: 0, usage: {} }, client);
    await record(photo.session_id, 'photo_validation_failed');
  }
}

async function referencesFor(template, client) {
  const references = [];
  for (const path of template.reference_paths) {
    if (typeof path !== 'string' || !path || path.startsWith('/') || path.includes('..') || path.includes('://')) {
      throw new PhotoError('Invalid approved reference.', 503, 'template_unavailable');
    }
    const blob = checked(await client.storage.from('artworks').download(path));
    const maximum = 20 * 1024 * 1024;
    if (!blob || !Number.isSafeInteger(blob.size) || blob.size < 1 || blob.size > maximum) {
      throw new PhotoError('Invalid approved reference size.', 413, 'reference_invalid');
    }
    const bytes = Buffer.from(await blob.arrayBuffer());
    if (bytes.length !== blob.size || bytes.length > maximum) {
      throw new PhotoError('Invalid approved reference size.', 413, 'reference_invalid');
    }
    let type;
    try { type = await fileTypeFromBuffer(bytes); } catch { /* Malformed reference. */ }
    if (!type || !['image/png', 'image/jpeg', 'image/webp'].includes(type.mime)) {
      throw new PhotoError('Invalid approved reference format.', 415, 'reference_invalid');
    }
    try {
      const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 64_000_000 });
      const metadata = await image.metadata();
      if (!metadata.width || !metadata.height || (metadata.pages ?? 1) !== 1) throw new Error();
      await image.resize(1, 1).toBuffer();
      const hash = template.reference_hashes?.[references.length];
      if (hash && createHash('sha256').update(bytes).digest('hex') !== hash) throw new Error();
    } catch { throw new PhotoError('Approved reference could not be verified.', 415, 'reference_invalid'); }
    references.push({ bytes, mime: type.mime, format: type.ext });
  }
  return references;
}

// Analytics must never turn a completed immutable asset into a failed job.
async function event(record, artwork, name, metadata = {}) {
  try { await record(artwork.session_id, name, artwork.id, metadata); } catch { /* Best effort. */ }
}

export async function executeArtworkJob(artwork, { client = db, record = track, generate = generatePetArtwork } = {}) {
  let providerStarted = false;
  let providerCompleted = false;
  try {
    // The queue snapshot was approved at insertion. Never consult the latest template.
    if (!artwork.template_id) throw new PhotoError('Approved artwork instructions are required.', 503, 'template_unavailable');
    const template = artwork.generation_parameters;
    templatePrompt(template); // Preflight before any possibly billable request.
    if (template.model !== artwork.generation_model || template.design_id !== artwork.design_id) {
      throw new PhotoError('Approved generation identity does not match.', 503, 'template_unavailable');
    }
    const references = await referencesFor(template, client);
    const photo = checked(await client.from('pet_photos').select('*').eq('id', artwork.pet_photo_id).single());
    const bytes = await download(photo, client);
    await event(record, artwork, 'preview_generation_started');
    providerStarted = true;
    const result = await generate(bytes, artwork.design_id, artwork.generation_model, template, references);
    providerCompleted = true;
    // Persist reconciliation identity while the row is still mutable, before normalization.
    checked(await client.from('artworks').update({ provider_request_id: result.providerRequestId || null })
      .eq('id', artwork.id).eq('generation_status', 'running'));
    await settle(artwork.id, { ...result, usage: { ...result.usage,
      cost_basis: result.costBasis || 'token-rate-estimate' } }, client);
    const assets = await prepareArtwork(result.bytes, { background: template.normalization_background });
    const versionId = randomUUID();
    const base = `${artwork.id}/${versionId}`;
    const paths = { master: `${base}/master.png`, originalGenerated: `${base}/generated`,
      preview: `${base}/preview.webp`, thumbnail: `${base}/thumbnail.webp` };
    for (const [path, contents, contentType] of [
      [paths.originalGenerated, result.bytes, assets.mime], [paths.master, assets.master, 'image/png'],
      [paths.preview, assets.preview, 'image/webp'], [paths.thumbnail, assets.thumbnail, 'image/webp'],
    ]) checked(await client.storage.from('artworks').upload(path, contents, { contentType, upsert: false }));
    checked(await client.rpc('complete_print_artwork', { art_uuid: artwork.id, version_uuid: versionId, billed: result.cost,
      asset: { ...paths, width: assets.width, height: assets.height, mime: 'image/png', profile: 'sRGB',
        hash: assets.hash, bytes: assets.master.length, assetSizes: { generated: result.bytes.length,
          master: assets.master.length, preview: assets.preview.length, thumbnail: assets.thumbnail.length }, crop: assets.cropConfiguration, normalization: assets.normalizationMethod } }));
    // Completion and duration belong to the database trigger; ready rows cannot be updated.
    await event(record, artwork, 'preview_generation_completed');
    await event(record, artwork, 'generation_completed', { design_id: artwork.design_id, template_id: artwork.template_id });
  } catch (error) {
    // Only an explicit rejection proves that an attempted request was not billed.
    const rejected = providerStarted && !providerCompleted && [400, 401, 403, 404, 422, 429].includes(error.status);
    const rateLimited = rejected && error.status === 429 && !['insufficient_quota', 'billing_hard_limit_reached'].includes(error.code);
    const permanentPreflight = ['template_unavailable', 'reference_invalid'].includes(error.code);
    let retrySafe = !providerCompleted && ((!providerStarted && !permanentPreflight) || rateLimited);
    let errorCode = providerCompleted ? 'asset_processing_failed'
      : !providerStarted ? (permanentPreflight ? error.code : 'generation_preflight_failed')
        : rejected ? (rateLimited ? 'provider_rate_limited' : 'provider_rejected') : 'provider_charge_unknown';
    if (!providerStarted || rejected) {
      try { await settle(artwork.id, { cost: 0, usage: {} }, client); }
      catch { retrySafe = false; errorCode = 'provider_charge_unknown'; }
    }
    checked(await client.from('artworks').update({ generation_status: 'failed', retry_safe: retrySafe,
      ...(!providerCompleted && typeof error.requestID === 'string' ? { provider_request_id: error.requestID.slice(0, 200) } : {}),
      error_code: errorCode,
      error_message: retrySafe
        ? "We couldn't create this preview. Your photo is saved; a safe retry will be scheduled."
        : "We couldn't finish this preview. Your photo is saved; this job needs review before retrying.",
      updated_at: new Date().toISOString() }).eq('id', artwork.id).eq('generation_status', 'running'));
    await event(record, artwork, 'preview_generation_failed');
    await event(record, artwork, 'generation_failed', { error_code: errorCode, design_id: artwork.design_id });
  }
}

async function retryDueArtworks(client, now) {
  // No new scheduling column: terminal updated_at + attempt count is a durable backoff.
  for (let attempts = 1; attempts < 3; attempts++) {
    const cutoff = new Date(now - 30_000 * 2 ** (attempts - 1)).toISOString();
    const jobs = checked(await client.from('artworks').select('id,session_id')
      .eq('generation_status', 'failed').eq('retry_safe', true).eq('attempts', attempts)
      .in('error_code', ['provider_rate_limited', 'generation_preflight_failed'])
      .lt('updated_at', cutoff).limit(100));
    for (const job of jobs) {
      // RPC locks/rechecks status, attempts, quotas and SETTLED charges before reserving.
      try { checked(await client.rpc('retry_personalized_artwork', { owner_id: job.session_id, artwork_uuid: job.id })); }
      catch { /* Race, unresolved settlement or quota: keep the durable failed job. */ }
    }
  }
}

let busy = false;
export async function runGalleryWorkerOnce({ client = db, record = track, generate = generatePetArtwork,
  ready = providerReady, cleanup = cleanupDirectUploads, now = Date.now } = {}) {
  if (busy || !client) return;
  busy = true;
  try {
    try { await cleanup(client, checked); } catch { /* Cleanup must not block generation. */ }
    if (!ready()) return;
    const iterationTime = now();
    const cutoff = new Date(iterationTime - 20 * 60 * 1000).toISOString();
    const stale = checked(await client.from('artworks').update({ generation_status: 'failed', retry_safe: false,
      error_code: 'provider_charge_unknown', updated_at: new Date(iterationTime).toISOString(),
      error_message: 'Generation was interrupted. Your photo is saved; this job needs review before retrying.' })
      .eq('generation_status', 'running').lt('updated_at', cutoff).select('id,session_id,design_id'));
    for (const artwork of stale) {
      await event(record, artwork, 'preview_generation_failed');
      await event(record, artwork, 'generation_failed', { error_code: 'provider_charge_unknown' });
    }
    checked(await client.from('pet_photos').update({ validation_status: 'failed', error_code: 'upload_failed',
      error_message: "Your photo couldn't be uploaded. Please try again." }).in('validation_status', ['processing','validating']).lt('updated_at', cutoff));
    const failedPhotos = checked(await client.from('pet_photos').select('id,error_message').in('validation_status', ['failed','invalid']));
    for (const photo of failedPhotos) {
      const abandoned = checked(await client.from('artworks').update({ generation_status: 'failed', retry_safe: false,
        error_code: 'photo_validation_failed', updated_at: new Date(iterationTime).toISOString(),
        error_message: photo.error_message || 'Photo validation failed.' }).eq('pet_photo_id', photo.id).eq('generation_status', 'queued').select('id,session_id'));
      for (const artwork of abandoned) {
        await settle(artwork.id, { cost: 0, usage: {} }, client);
        await event(record, artwork, 'preview_generation_failed');
        await event(record, artwork, 'generation_failed', { error_code: 'photo_validation_failed' });
      }
    }
    await retryDueArtworks(client, iterationTime);
    const photos = checked(await client.rpc('claim_photo'));
    if (photos[0]) await validateJob(photos[0], { client, record });
    const configured = Number(process.env.GENERATION_WORKER_CONCURRENCY ?? 3);
    const concurrency = Number.isFinite(configured) ? Math.max(1, Math.min(3, Math.floor(configured))) : 3;
    const artworks = [];
    for (let slot = 0; slot < concurrency; slot++) {
      // Each database claim enforces the global cap across all worker processes.
      const jobs = checked(await client.rpc('claim_artwork'));
      if (!jobs[0]) break;
      artworks.push(jobs[0]);
    }
    await Promise.all(artworks.map(artwork => executeArtworkJob(artwork, { client, record, generate })
      .catch(() => console.error('Gallery worker could not persist a job outcome; manual review may be required.'))));
  } catch {
    console.error('Gallery worker could not complete a job; details are kept private.');
  } finally { busy = false; }
}

export function startGalleryWorker() {
  if (!db || !providerReady()) return null;
  void runGalleryWorkerOnce();
  return setInterval(() => void runGalleryWorkerOnce(), 3000);
}

if (process.argv[1]?.endsWith('/gallery-worker.mjs') || process.argv[1] === 'gallery-worker.mjs') {
  if (!db || !providerReady()) throw new Error('Configure private storage, provider credentials and confirmed AI pricing before starting the worker.');
  startGalleryWorker();
}