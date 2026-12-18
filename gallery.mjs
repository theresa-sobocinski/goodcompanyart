import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { processPhoto, PhotoError, MAX_PHOTO_BYTES } from './photo-processing.mjs';
import { providerReady } from './artwork-provider.mjs';
import { getCart, mutateCart, claimCart } from './cart.mjs';
import { assertSupabaseEnvironment } from './environment.mjs';
import { personalizationCatalog, initialDesigns } from './artwork-templates.mjs';
import { beginDirectUpload, finishDirectUpload } from './direct-photo-upload.mjs';
import { queueAnalytics } from './analytics.mjs';

export const EVENTS = new Set(['photo_upload_started','photo_upload_completed','photo_upload_failed',
  'photo_validation_failed','preview_generation_started','preview_generation_completed','preview_generation_failed',
  'gallery_viewed','artwork_favorited','personalized_artwork_added_to_cart','additional_pet_added',
  'generation_requested','generation_completed','generation_failed','generation_cache_hit',
  'additional_preview_requested','artwork_regenerated','product_viewed','generation_limit_reached',
  'size_selected','frame_selected','bundle_builder_opened','upsell_clicked','checkout_failed']);
export const DESIGN_IDS = new Set(['oil','character','sketchbook'].flatMap(style => Array.from({ length: 6 }, (_, index) => `${style}-${index}`)));
export const config = {
  promptVersion: process.env.ARTWORK_PROMPT_VERSION || 'pet-portrait-v2',
  model: process.env.IMAGE_GENERATION_MODEL || 'gpt-image-1',
  maxCost: Number(process.env.GENERATION_MAX_COST_USD || 1),
  validationReserve: Number(process.env.VALIDATION_MAX_COST_USD || 0.02),
  dailyBudget: Number(process.env.GENERATION_DAILY_BUDGET_USD || 25),
  dailyQuota: Number(process.env.GENERATION_DAILY_SESSION_QUOTA || 6),
  lifetimeQuota: Number(process.env.GENERATION_SESSION_QUOTA || 12),
};
assertSupabaseEnvironment();
const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseSecret = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
export const db = supabaseUrl && supabaseSecret
  ? createClient(supabaseUrl, supabaseSecret, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function requireGallery() {
  if (!db || !process.env.SESSION_HMAC_SECRET || process.env.SESSION_HMAC_SECRET.length < 32) {
    throw new PhotoError('Private photo storage is not configured yet.', 503, 'upload_failed');
  }
}

export function checked(result) {
  if (result.error) {
    const message = result.error.message || '';
    if (/generation_limit|photo_limit|retry_unavailable|preview_limit|regeneration_limit|daily_request_limit|session_budget_limit|daily_budget_limit/.test(message)) {
      throw new PhotoError('Generation limit reached. Your uploaded photo and existing artwork are saved.', 429, 'generation_limit_reached');
    }
    if (/template_unavailable/.test(message)) throw new PhotoError('This artwork design is not approved for personalization yet.', 409, 'template_unavailable');
    if (/idempotency_conflict/.test(message)) throw new PhotoError('This request belongs to a different selection.', 409, 'idempotency_conflict');
    if (/photo_unavailable/.test(message)) throw new PhotoError('This photo is not ready for artwork.', 409);
    throw new PhotoError('Your request could not be saved. Please try again.', 503, 'upload_failed');
  }
  return result.data;
}

export function cookieToken(header = '') {
  const token = header.split(';').map(part => part.trim()).find(part => part.startsWith('gc_session='))?.slice(11);
  return /^[a-f0-9]{64}$/.test(token || '') ? token : null;
}

export async function rateLimit(key, limit, seconds = 3600) {
  const hash = createHmac('sha256', process.env.SESSION_HMAC_SECRET).update(key).digest('hex');
  const permitted = checked(await db.rpc('gallery_rate_limit', { key_hash: hash, max_requests: limit, window_seconds: seconds }));
  if (!permitted) throw new PhotoError('Too many requests. Please try again later.', 429, 'generation_limit_reached');
}

export async function guestSession(request, response, create = false) {
  requireGallery();
  const token = cookieToken(request.headers.cookie);
  if (token) {
    const session = checked(await db.from('guest_sessions').select('*').eq('token_hash', createHash('sha256').update(token).digest('hex')).gt('expires_at', new Date().toISOString()).maybeSingle());
    if (session) {
      const expires = new Date(Date.now() + 15552000000).toISOString();
      checked(await db.from('guest_sessions').update({ expires_at: expires }).eq('id', session.id));
      const secure = new URL(process.env.APP_URL || 'http://localhost:4242').protocol === 'https:';
      response.setHeader('Set-Cookie', `gc_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=15552000${secure ? '; Secure' : ''}`);
      return session;
    }
  }
  if (!create) throw new PhotoError('Your private gallery session has expired. Upload a photo to start a new gallery.', 401, 'session_expired');
  await rateLimit(`session:${request.socket.remoteAddress}`, 30);
  const newToken = randomBytes(32).toString('hex');
  const session = checked(await db.from('guest_sessions').insert({ token_hash: createHash('sha256').update(newToken).digest('hex') }).select().single());
  const secure = new URL(process.env.APP_URL || 'http://localhost:4242').protocol === 'https:';
  response.setHeader('Set-Cookie', `gc_session=${newToken}; HttpOnly; SameSite=Lax; Path=/; Max-Age=15552000${secure ? '; Secure' : ''}`);
  return session;
}

export async function signed(bucket, storagePath) {
  if (!storagePath) return null;
  const result = await db.storage.from(bucket).createSignedUrl(storagePath, 300);
  // A missing individual preview must not prevent restoration of the whole gallery.
  return result.error ? null : result.data?.signedUrl || null;
}

async function galleryOwners(session) {
  if (!session.customer_id) return [session.id];
  const sessions = checked(await db.from('guest_sessions').select('id').eq('customer_id', session.customer_id));
  return [...new Set([session.id, ...sessions.map(item => item.id)])];
}

export async function ownedPhoto(sessionId, photoId, owners = [sessionId]) {
  if (!UUID.test(photoId || '')) throw new PhotoError('Photo not found.', 404);
  const query = db.from('pet_photos').select('*').eq('id', photoId);
  const photo = checked(await (owners.length === 1 ? query.eq('session_id', sessionId) : query.in('session_id', owners)).maybeSingle());
  if (!photo) throw new PhotoError('Photo not found.', 404);
  return photo;
}

export async function ownedArtwork(sessionId, artworkId, owners = [sessionId]) {
  if (!UUID.test(artworkId || '')) throw new PhotoError('Artwork not found.', 404);
  const query = db.from('artworks').select('*').eq('id', artworkId);
  const artwork = checked(await (owners.length === 1 ? query.eq('session_id', sessionId) : query.in('session_id', owners)).maybeSingle());
  if (!artwork) throw new PhotoError('Artwork not found.', 404);
  return artwork;
}

export async function track(sessionId, eventName, artworkId = null, metadata = {}) {
  // Optional analytics is never a prerequisite for upload, generation or carts.
  // These events have transactional database triggers, not best-effort hooks.
  if (['generation_completed','generation_failed','photo_upload_completed','personalized_artwork_added_to_cart'].includes(eventName)) return;
  await queueAnalytics(db, sessionId, eventName, metadata,
    artworkId && ['generation_requested','generation_cache_hit','artwork_regenerated'].includes(eventName) ? `${eventName}:${artworkId}` : null);
}

export async function gallerySnapshot(session) {
  const owners = await galleryOwners(session);
  const scope = query => owners.length === 1 ? query.eq('session_id', session.id) : query.in('session_id', owners);
  // Independent reads run together: one slow round trip each used to add up to a multi-second wait.
  const [petsResult, photosResult, artworksResult, favoritesResult, catalog, persistentCart] = await Promise.all([
    scope(db.from('pets').select('id,name,species,created_at')).order('created_at'),
    scope(db.from('pet_photos').select('id,pet_id,thumbnail_storage_path,validation_status,warnings,error_code,error_message,created_at')).order('created_at'),
    scope(db.from('artworks').select('id,pet_id,pet_photo_id,design_id,prompt_version,preview_storage_path,print_source,generation_status,error_message,retry_safe,attempts,template_id,regeneration_index,created_at')).order('created_at'),
    scope(db.from('favorites').select('artwork_id')),
    personalizationCatalog(db, checked, signed),
    getCart(db, session),
  ]);
  const pets = checked(petsResult), photos = checked(photosResult), artworks = checked(artworksResult), favorites = checked(favoritesResult);
  const favoriteIds = new Set(favorites.map(item => item.artwork_id));
  // Sign every private image link at the same time.
  const [signedPhotos, signedArtworks] = await Promise.all([
    Promise.all(photos.map(async ({ thumbnail_storage_path, ...photo }) => ({ ...photo, thumbnailUrl: await signed('pet-photos', thumbnail_storage_path) }))),
    Promise.all(artworks.map(async ({ preview_storage_path, print_source, ...artwork }) => {
      const [previewUrl, thumbnailUrl] = await Promise.all([signed('artworks', preview_storage_path), signed('artworks', print_source?.thumbnail)]);
      return { ...artwork, artworkVersionId: print_source?.versionId ?? null, previewUrl, thumbnailUrl, favorite: favoriteIds.has(artwork.id) };
    })),
  ]);
  return {
    analyticsIdentity: { sessionId: session.id, customerId: session.customer_id || null },
    templates: catalog.templates, personalization: { initialPreviews: catalog.settings.initial_previews,
      additionalPreviews: catalog.settings.additional_previews, regenerations: catalog.settings.regenerations,
      maxAttempts: catalog.settings.max_attempts, maxPhotoBytes: MAX_PHOTO_BYTES, directUploads: true,
      generationReady: providerReady() && catalog.templates.length > 0 },
    pets, activePetId: session.active_pet_id, persistentCart,
    photos: signedPhotos,
    artworks: signedArtworks,
  };
}

export async function uploadPhoto(session, bytes, name) {
  const processed = await processPhoto(bytes);
  const info = { width: processed.width, height: processed.height, processedWidth: processed.processedWidth,
    processedHeight: processed.processedHeight, mimeType: processed.mimeType, fileSize: processed.fileSize, warnings: processed.warnings };
  const photo = checked(await db.rpc('reserve_photo', { owner_id: session.id, photo_hash: processed.hash,
    pet_name: String(name || '').trim().slice(0, 80), info, validation_reserve: config.validationReserve, daily_budget: config.dailyBudget }).single());
  if (photo.validation_status === 'failed' && !photo.original_storage_path) {
    checked(await db.from('pet_photos').update({ validation_status: 'processing', error_message: null,
      updated_at: new Date().toISOString() }).eq('id', photo.id).eq('validation_status', 'failed'));
    photo.validation_status = 'processing';
  }
  if (photo.validation_status !== 'processing') return photo;
  const base = `${photo.pet_id}/${photo.id}`;
  const paths = { original_storage_path: `${base}/original`, processed_storage_path: `${base}/processed.jpg`, thumbnail_storage_path: `${base}/thumbnail.webp` };
  try {
    // Independent files: upload together instead of one after another.
    await Promise.all([['original_storage_path', processed.originalUpload, processed.mimeType], ['processed_storage_path', processed.processed, 'image/jpeg'], ['thumbnail_storage_path', processed.thumbnail, 'image/webp']].map(async ([field, contents, mime]) => {
      const result = await db.storage.from('pet-photos').upload(paths[field], contents, { contentType: mime, upsert: false });
      if (result.error && !/already exists|duplicate/i.test(result.error.message)) checked(result);
    }));
    checked(await db.from('pet_photos').update({ ...paths, validation_status: 'queued', updated_at: new Date().toISOString() }).eq('id', photo.id).eq('validation_status', 'processing'));
    const [, , pets] = await Promise.all([
      db.from('guest_sessions').update({ active_pet_id: photo.pet_id }).eq('id', session.id).then(checked),
      track(session.id, 'photo_upload_completed'),
      db.from('pets').select('id').eq('session_id', session.id).then(checked),
    ]);
    if (pets.length > 1) await track(session.id, 'additional_pet_added');
    return { ...photo, ...paths, validation_status: 'queued' };
  } catch (error) {
    checked(await db.from('pet_photos').update({ validation_status: 'failed', error_message: "Your photo couldn't be uploaded. Please try again." }).eq('id', photo.id).eq('validation_status', 'processing'));
    throw error;
  }
}

export async function queueArtwork(sessionId, photoId, designId, requestId = null, regenerate = false) {
  if (typeof designId !== 'string' || !designId || designId.length > 120) throw new PhotoError('Design not found.', 404);
  if (requestId && !UUID.test(requestId)) throw new PhotoError('Invalid generation request.', 400);
  let artwork;
  try {
    artwork = checked(await db.rpc('queue_personalized_artwork', { owner_id: sessionId,
      photo_uuid: photoId, design: designId, request_uuid: requestId, regenerate }).single());
  } catch (error) {
    if (error.code === 'generation_limit_reached') await track(sessionId, 'generation_limit_reached').catch(() => {});
    throw error;
  }
  await track(sessionId, 'generation_requested', artwork.id, { design_id: designId }).catch(() => {});
  if (artwork.generation_status === 'ready') await track(sessionId, 'generation_cache_hit', artwork.id).catch(() => {});
  return artwork;
}

function publicArtworkJob(artwork) {
  return Object.fromEntries(['id','pet_id','pet_photo_id','design_id','template_id','prompt_version',
    'generation_model','generation_status','attempts','retry_safe','error_message','regeneration_index',
    'created_at','completed_at'].filter(key => Object.hasOwn(artwork, key)).map(key => [key, artwork[key]]));
}

export async function handleGalleryRequest(request, response, url, { readBody, sendJson }) {
  if (!url.pathname.startsWith('/api/gallery')) return false;
  const origin = new URL(process.env.APP_URL || 'http://localhost:4242').origin;
  if (request.method !== 'GET' && request.headers.origin !== origin) throw new PhotoError('Request must come from this storefront.', 403);
  const session = await guestSession(request, response, request.method === 'GET' && url.pathname === '/api/gallery');
  if (request.method === 'GET' && url.pathname === '/api/gallery') {
    sendJson(response, 200, await gallerySnapshot(session)); return true;
  }
  if (request.method === 'GET' && url.pathname === '/api/gallery/cart') {
    sendJson(response, 200, await getCart(db, session)); return true;
  }
  await rateLimit(`api:${session.id}`, 120, 60);
  if (request.method === 'POST' && url.pathname === '/api/gallery/logout') {
    // Revoke this browser credential without deleting the customer's gallery.
    checked(await db.from('guest_sessions').update({ token_hash: createHash('sha256').update(randomBytes(32)).digest('hex') }).eq('id', session.id));
    const replacement = await guestSession({ ...request, headers: { ...request.headers, cookie: '' } }, response, true);
    sendJson(response, 200, { cart: await getCart(db, replacement) }); return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/gallery/photos') {
    await rateLimit(`upload:${request.socket.remoteAddress}`, 12);
    await track(session.id, 'photo_upload_started');
    try {
      const bytes = await readBody(request, MAX_PHOTO_BYTES);
      const photo = await uploadPhoto(session, bytes, url.searchParams.get('name'));
      sendJson(response, 201, { photoId: photo.id, petId: photo.pet_id, status: photo.validation_status });
    } catch (error) {
      await track(session.id, 'photo_upload_failed'); throw error;
    }
    return true;
  }
  let body;
  try { body = JSON.parse((await readBody(request)).toString()); }
  catch { throw new PhotoError('Invalid request.', 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new PhotoError('Invalid request.', 400);
  if (request.method === 'POST' && url.pathname === '/api/gallery/uploads') {
    await rateLimit(`upload:${request.socket.remoteAddress}`, 12);
    await track(session.id, 'photo_upload_started');
    sendJson(response, 201, await beginDirectUpload(db, session, body, { maxBytes: MAX_PHOTO_BYTES, checked })); return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/gallery/uploads/complete') {
    try {
      const photo = await finishDirectUpload(db, session, body.uploadId, { maxBytes: MAX_PHOTO_BYTES, uploadPhoto, checked });
      sendJson(response, 201, { photoId: photo.id, petId: photo.pet_id, status: photo.validation_status });
    } catch (error) { await track(session.id, 'photo_upload_failed'); throw error; }
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/gallery/generate') {
    await ownedPhoto(session.id, body.photoId, await galleryOwners(session));
    const catalog = body.initial ? await personalizationCatalog(db, checked, signed) : null;
    const designs = body.initial ? initialDesigns(catalog.settings, catalog.templates, body.designId) : [body.designId];
    const artworks = [];
    const errors = [];
    for (const design of designs) {
      try { artworks.push(await queueArtwork(session.id, body.photoId, design, body.initial ? null : body.requestId)); }
      catch (error) { if (!body.initial) throw error; errors.push({ designId: design, message: error.message }); }
    }
    if (!body.initial) await track(session.id, 'additional_preview_requested');
    if (!artworks.length && errors.length) throw new PhotoError(errors[0].message, 429, 'generation_limit_reached');
    sendJson(response, 202, { artworks: artworks.map(publicArtworkJob), errors }); return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/gallery/regenerate') {
    const original = await ownedArtwork(session.id, body.artworkId, await galleryOwners(session));
    if (original.generation_status !== 'ready' || !UUID.test(body.requestId || '')) throw new PhotoError('Select completed artwork before regenerating.', 409);
    const artwork = await queueArtwork(session.id, original.pet_photo_id, original.design_id, body.requestId, true);
    await track(session.id, 'artwork_regenerated', artwork.id);
    sendJson(response, 202, { artwork: publicArtworkJob(artwork) }); return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/gallery/retry') {
    const original = await ownedArtwork(session.id, body.artworkId, await galleryOwners(session));
    const artwork = checked(await db.rpc('retry_artwork', { owner_id: original.session_id, artwork_uuid: body.artworkId, max_cost: config.maxCost, daily_budget: config.dailyBudget }).single());
    sendJson(response, 202, { artwork: publicArtworkJob(artwork) }); return true;
  }
  if (request.method === 'PUT' && url.pathname === '/api/gallery/cart') {
    const cart = await mutateCart(db, session, body);
    if (body.type === 'add') await track(session.id, 'personalized_artwork_added_to_cart', body.item?.artworkId || null).catch(() => {});
    sendJson(response, 200, cart); return true;
  }
  if (request.method === 'PUT' && url.pathname === '/api/gallery/active-pet') {
    const owners = await galleryOwners(session);
    const query = db.from('pets').select('id').eq('id', body.petId);
    const pet = checked(await (owners.length === 1 ? query.eq('session_id', session.id) : query.in('session_id', owners)).maybeSingle());
    if (!pet) throw new PhotoError('Pet not found.', 404);
    checked(await db.from('guest_sessions').update({ active_pet_id: pet.id }).eq('id', session.id));
    sendJson(response, 200, { saved: true }); return true;
  }
  if (request.method === 'PUT' && url.pathname === '/api/gallery/favorite') {
    const artwork = await ownedArtwork(session.id, body.artworkId, await galleryOwners(session));
    if (body.favorite) {
      checked(await db.from('favorites').upsert({ session_id: artwork.session_id, artwork_id: body.artworkId }));
      await track(session.id, 'artwork_favorited', body.artworkId);
    } else checked(await db.from('favorites').delete().eq('session_id', artwork.session_id).eq('artwork_id', body.artworkId));
    sendJson(response, 200, { saved: true }); return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/gallery/claim') {
    const token = request.headers.authorization?.replace(/^Bearer /, '');
    if (!token) throw new PhotoError('Verified sign-in required.', 401);
    const result = await db.auth.getUser(token);
    if (result.error || !result.data?.user) throw new PhotoError('Your sign-in has expired. Sign in again.', 401, 'authentication_required');
    const user = result.data.user;
    if (!user.email_confirmed_at) throw new PhotoError('Verify your email before linking this gallery.', 403);
    let owner = session;
    if (session.customer_id && session.customer_id !== user.id) {
      checked(await db.from('guest_sessions').update({ token_hash: createHash('sha256').update(randomBytes(32)).digest('hex') }).eq('id', session.id));
      owner = await guestSession({ ...request, headers: { ...request.headers, cookie: '' } }, response, true);
    }
    const cart = await claimCart(db, owner, user.id);
    sendJson(response, 200, { linked: true, cart }); return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/gallery/events') {
    if (!['cart_restored','cart_viewed','begin_checkout','checkout_abandoned','gallery_viewed','product_viewed','size_selected','frame_selected','bundle_builder_opened','upsell_clicked','checkout_failed'].includes(body.event)) throw new PhotoError('Invalid event.', 400);
    await track(session.id, body.event);
    sendJson(response, 202, { recorded: true }); return true;
  }
  throw new PhotoError('Not found.', 404);
}