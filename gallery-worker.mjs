import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { db, checked, config, track } from './gallery.mjs';
import { providerReady, validatePet, validationDecision, generatePetArtwork } from './artwork-provider.mjs';
import { prepareArtwork } from './photo-processing.mjs';

async function download(photo) {
  return Buffer.from(await checked(await db.storage.from('pet-photos').download(photo.processed_storage_path)).arrayBuffer());
}

async function settle(id, result) {
  checked(await db.rpc('settle_gallery_cost', { work_id: id, billed_cost: result.cost, usage: result.usage }));
}

async function validateJob(photo) {
  let providerStarted = false;
  try {
    const bytes = await download(photo);
    providerStarted = true;
    const result = await validatePet(bytes);
    await settle(photo.id, result);
    const decision = validationDecision(JSON.parse(result.raw));
    checked(await db.from('pet_photos').update({ validation_status: decision.valid ? 'valid' : 'invalid',
      validation_result: decision, warnings: [...photo.warnings, ...decision.warnings], validation_cost: photo.validation_cost + result.cost,
      error_code: decision.issue ? 'photo_quality_issue' : null, error_message: decision.message,
      updated_at: new Date().toISOString() }).eq('id', photo.id));
    if (decision.valid) checked(await db.from('pets').update({ species: decision.species, updated_at: new Date().toISOString() }).eq('id', photo.pet_id));
    else {
      await track(photo.session_id, 'photo_validation_failed');
      const jobs = checked(await db.from('artworks').select('id').eq('pet_photo_id', photo.id).eq('generation_status', 'queued'));
      for (const job of jobs) {
        checked(await db.from('artworks').update({ generation_status: 'failed', error_message: decision.message, retry_safe: false }).eq('id', job.id));
        await settle(job.id, { cost: 0, usage: {} });
      }
    }
  } catch (error) {
    checked(await db.from('pet_photos').update({ validation_status: 'failed', error_code: 'validation_failed',
      error_message: 'Photo validation could not finish. Your photo is saved; please contact customer care before retrying.', updated_at: new Date().toISOString() }).eq('id', photo.id));
    if (!providerStarted) await settle(photo.id, { cost: 0, usage: {} });
    await track(photo.session_id, 'photo_validation_failed');
  }
}

async function artworkJob(artwork) {
  let providerStarted = false;
  let providerCompleted = false;
  try {
    const photo = checked(await db.from('pet_photos').select('*').eq('id', artwork.pet_photo_id).single());
    const bytes = await download(photo);
    await track(artwork.session_id, 'preview_generation_started', artwork.id);
    providerStarted = true;
    const result = await generatePetArtwork(bytes, artwork.design_id, artwork.generation_model);
    providerCompleted = true;
    await settle(artwork.id, result);
    const assets = await prepareArtwork(result.bytes);
    const versionId = randomUUID();
    const base = `${artwork.id}/${versionId}`;
    const paths = { master: `${base}/master.png`, originalGenerated: `${base}/generated`,
      preview: `${base}/preview.webp`, thumbnail: `${base}/thumbnail.webp` };
    for (const [path, contents, contentType] of [
      [paths.originalGenerated, result.bytes, assets.mime], [paths.master, assets.master, 'image/png'],
      [paths.preview, assets.preview, 'image/webp'], [paths.thumbnail, assets.thumbnail, 'image/webp'],
    ]) checked(await db.storage.from('artworks').upload(path, contents, { contentType, upsert: false }));
    checked(await db.rpc('complete_print_artwork', { art_uuid: artwork.id, version_uuid: versionId, billed: result.cost,
      asset: { ...paths, width: assets.width, height: assets.height, mime: 'image/png', profile: 'sRGB',
        hash: assets.hash, bytes: assets.master.length, assetSizes: { generated: result.bytes.length,
          master: assets.master.length, preview: assets.preview.length, thumbnail: assets.thumbnail.length }, crop: assets.cropConfiguration, normalization: assets.normalizationMethod } }));
    await track(artwork.session_id, 'preview_generation_completed', artwork.id);
  } catch (error) {
    const rejected = [400,401,403,422,429].includes(error.status);
    checked(await db.from('artworks').update({ generation_status: 'failed', retry_safe: !providerStarted || rejected,
      error_message: providerStarted && !providerCompleted && !rejected
        ? "We couldn't create this preview. Your photo is saved. A provider timeout needs review before retrying."
        : "We couldn't create this preview. Try again without losing your uploaded photo.",
      updated_at: new Date().toISOString() }).eq('id', artwork.id));
    if (!providerStarted || rejected) await settle(artwork.id, { cost: 0, usage: {} });
    await track(artwork.session_id, 'preview_generation_failed', artwork.id);
  }
}

let busy = false;
export async function runGalleryWorkerOnce() {
  if (busy || !db || !providerReady()) return;
  busy = true;
  try {
    const cutoff = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    checked(await db.from('artworks').update({ generation_status: 'failed', retry_safe: false,
      error_message: 'Generation was interrupted. Your photo is saved; this job needs review before retrying.' }).eq('generation_status', 'running').lt('updated_at', cutoff));
    checked(await db.from('pet_photos').update({ validation_status: 'failed', error_code: 'upload_failed',
      error_message: "Your photo couldn't be uploaded. Please try again." }).in('validation_status', ['processing','validating']).lt('updated_at', cutoff));
    const failedPhotos = checked(await db.from('pet_photos').select('id,error_message').in('validation_status', ['failed','invalid']));
    for (const photo of failedPhotos) {
      const abandoned = checked(await db.from('artworks').update({ generation_status: 'failed', retry_safe: false,
        error_message: photo.error_message || 'Photo validation failed.' }).eq('pet_photo_id', photo.id).eq('generation_status', 'queued').select('id'));
      for (const artwork of abandoned) await settle(artwork.id, { cost: 0, usage: {} });
    }
    const photos = checked(await db.rpc('claim_photo'));
    if (photos[0]) await validateJob(photos[0]);
    const artworks = checked(await db.rpc('claim_artwork'));
    if (artworks[0]) await artworkJob(artworks[0]);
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