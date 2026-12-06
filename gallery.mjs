import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { processPhoto, PhotoError, MAX_PHOTO_BYTES } from './photo-processing.mjs';
import { providerReady } from './artwork-provider.mjs';
import { getCart, mutateCart, claimCart } from './cart.mjs';

export const EVENTS = new Set(['photo_upload_started','photo_upload_completed','photo_upload_failed',
  'photo_validation_failed','preview_generation_started','preview_generation_completed','preview_generation_failed',
  'gallery_viewed','artwork_favorited','personalized_artwork_added_to_cart','additional_pet_added']);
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
export const db = process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY
  ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function requireGallery() {
  if (!db || !process.env.SESSION_HMAC_SECRET || process.env.SESSION_HMAC_SECRET.length < 32) {
    throw new PhotoError('Private photo storage is not configured yet.', 503, 'upload_failed');
  }
}

export function checked(result) {
  if (result.error) {
    const message = result.error.message || '';
    if (/generation_limit|photo_limit|retry_unavailable/.test(message)) {
      throw new PhotoError('Generation limit reached. Your uploaded photo and existing artwork are saved.', 429, 'generation_limit_reached');
    }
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
  return checked(await db.storage.from(bucket).createSignedUrl(storagePath, 300)).signedUrl;
}

export async function ownedPhoto(sessionId, photoId) {
  if (!UUID.test(photoId || '')) throw new PhotoError('Photo not found.', 404);
  const photo = checked(await db.from('pet_photos').select('*').eq('id', photoId).eq('session_id', sessionId).maybeSingle());
  if (!photo) throw new PhotoError('Photo not found.', 404);
  return photo;
}

export async function ownedArtwork(sessionId, artworkId) {
  if (!UUID.test(artworkId || '')) throw new PhotoError('Artwork not found.', 404);
  const artwork = checked(await db.from('artworks').select('*').eq('id', artworkId).eq('session_id', sessionId).maybeSingle());
  if (!artwork) throw new PhotoError('Artwork not found.', 404);
  return artwork;
}

export async function track(sessionId, eventName, artworkId = null) {
  if (!EVENTS.has(eventName)) return;
  checked(await db.from('analytics_events').insert({ session_id: sessionId, event_name: eventName, artwork_id: artworkId }));
}

export async function gallerySnapshot(session) {
  const pets = checked(await db.from('pets').select('id,name,species,created_at').eq('session_id', session.id).order('created_at'));
  const photos = checked(await db.from('pet_photos').select('id,pet_id,thumbnail_storage_path,validation_status,warnings,error_code,error_message,created_at').eq('session_id', session.id).order('created_at'));
  const artworks = checked(await db.from('artworks').select('id,pet_id,pet_photo_id,design_id,preview_storage_path,print_source,generation_status,error_message,retry_safe,attempts').eq('session_id', session.id).order('created_at'));
  const favorites = checked(await db.from('favorites').select('artwork_id').eq('session_id', session.id));
  return {
    pets, activePetId: session.active_pet_id, persistentCart: await getCart(db, session),
    photos: await Promise.all(photos.map(async ({ thumbnail_storage_path, ...photo }) => ({ ...photo, thumbnailUrl: await signed('pet-photos', thumbnail_storage_path) }))),
    artworks: await Promise.all(artworks.map(async ({ preview_storage_path, print_source, ...artwork }) => ({ ...artwork, artworkVersionId: print_source?.versionId ?? null,
      previewUrl: await signed('artworks', preview_storage_path), thumbnailUrl: await signed('artworks', print_source?.thumbnail), favorite: favorites.some(item => item.artwork_id === artwork.id) }))),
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
    for (const [field, contents, mime] of [['original_storage_path', processed.originalUpload, processed.mimeType], ['processed_storage_path', processed.processed, 'image/jpeg'], ['thumbnail_storage_path', processed.thumbnail, 'image/webp']]) {
      const result = await db.storage.from('pet-photos').upload(paths[field], contents, { contentType: mime, upsert: false });
      if (result.error && !/already exists|duplicate/i.test(result.error.message)) checked(result);
    }
    checked(await db.from('pet_photos').update({ ...paths, validation_status: 'queued', updated_at: new Date().toISOString() }).eq('id', photo.id).eq('validation_status', 'processing'));
    checked(await db.from('guest_sessions').update({ active_pet_id: photo.pet_id }).eq('id', session.id));
    await track(session.id, 'photo_upload_completed');
    if (checked(await db.from('pets').select('id').eq('session_id', session.id)).length > 1) await track(session.id, 'additional_pet_added');
    return { ...photo, ...paths, validation_status: 'queued' };
  } catch (error) {
    checked(await db.from('pet_photos').update({ validation_status: 'failed', error_message: "Your photo couldn't be uploaded. Please try again." }).eq('id', photo.id).eq('validation_status', 'processing'));
    throw error;
  }
}

export async function queueArtwork(sessionId, photoId, designId) {
  if (!DESIGN_IDS.has(designId)) throw new PhotoError('Design not found.', 404);
  return checked(await db.rpc('queue_artwork', { owner_id: sessionId, photo_uuid: photoId, design: designId,
    version: config.promptVersion, model: config.model, max_cost: config.maxCost, daily_budget: config.dailyBudget,
    daily_quota: config.dailyQuota, lifetime_quota: config.lifetimeQuota }).single());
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
    if (!providerReady()) throw new PhotoError('Photo validation and artwork generation are not configured yet.', 503, 'upload_failed');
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
  if (request.method === 'POST' && url.pathname === '/api/gallery/generate') {
    await ownedPhoto(session.id, body.photoId);
    const designs = body.initial ? (body.designId ? [body.designId] : ['oil-0','character-0','sketchbook-0']) : [body.designId];
    const artworks = [];
    for (const design of designs) artworks.push(await queueArtwork(session.id, body.photoId, design));
    sendJson(response, 202, { artworks }); return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/gallery/retry') {
    await ownedArtwork(session.id, body.artworkId);
    const artwork = checked(await db.rpc('retry_artwork', { owner_id: session.id, artwork_uuid: body.artworkId, max_cost: config.maxCost, daily_budget: config.dailyBudget }).single());
    sendJson(response, 202, { artwork }); return true;
  }
  if (request.method === 'PUT' && url.pathname === '/api/gallery/cart') {
    sendJson(response, 200, await mutateCart(db, session, body)); return true;
  }
  if (request.method === 'PUT' && url.pathname === '/api/gallery/active-pet') {
    const pet = checked(await db.from('pets').select('id').eq('id', body.petId).eq('session_id', session.id).maybeSingle());
    if (!pet) throw new PhotoError('Pet not found.', 404);
    checked(await db.from('guest_sessions').update({ active_pet_id: pet.id }).eq('id', session.id));
    sendJson(response, 200, { saved: true }); return true;
  }
  if (request.method === 'PUT' && url.pathname === '/api/gallery/favorite') {
    await ownedArtwork(session.id, body.artworkId);
    if (body.favorite) {
      checked(await db.from('favorites').upsert({ session_id: session.id, artwork_id: body.artworkId }));
      await track(session.id, 'artwork_favorited', body.artworkId);
    } else checked(await db.from('favorites').delete().eq('session_id', session.id).eq('artwork_id', body.artworkId));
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
    if (['cart_restored','cart_viewed','begin_checkout','checkout_abandoned'].includes(body.event)) {
      checked(await db.rpc('cart_analytics', { owner_id: session.id, event: body.event }));
    } else {
      if (!['gallery_viewed','personalized_artwork_added_to_cart'].includes(body.event)) throw new PhotoError('Invalid event.', 400);
      if (body.artworkId) await ownedArtwork(session.id, body.artworkId);
      await track(session.id, body.event, body.artworkId || null);
    }
    sendJson(response, 202, { recorded: true }); return true;
  }
  throw new PhotoError('Not found.', 404);
}