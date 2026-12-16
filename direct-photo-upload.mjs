import { randomUUID } from 'node:crypto';
import { PhotoError, MAX_PHOTO_BYTES } from './photo-processing.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const BUCKET = 'pet-photos';
// Supabase upload capabilities last two hours. Never clean up while one is live.
const RECEIPT_LIFETIME_MS = 2 * 60 * 60 * 1000 + 60 * 1000;

function limit(maxBytes = MAX_PHOTO_BYTES) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_PHOTO_BYTES) {
    throw new TypeError('maxBytes must be between 1 and 20971520.');
  }
  return maxBytes;
}

function owner(session) {
  if (!UUID.test(session?.id || '')) throw new PhotoError('Your gallery session has expired.', 401, 'session_expired');
  return session.id;
}

function trustedReceipt(receipt, sessionId, uploadId) {
  if (!receipt || receipt.id !== uploadId || receipt.session_id !== sessionId ||
      receipt.path !== `quarantine/${sessionId}/${uploadId}/source`) {
    throw new PhotoError('Upload not found.', 404, 'upload_failed');
  }
  return receipt;
}

async function savedPhoto(db, receipt, checked) {
  const photo = checked(await db.from('pet_photos').select('*')
    .eq('id', receipt.photo_id).eq('session_id', receipt.session_id).maybeSingle());
  if (!photo) throw new PhotoError('Photo not found.', 404, 'upload_failed');
  return photo;
}

/** input: { size, mimeType, petName? } (name is also accepted). No design is required. */
export async function beginDirectUpload(db, session, input, { maxBytes, checked }) {
  const sessionId = owner(session);
  const maximum = limit(maxBytes);
  if (!input || !Number.isSafeInteger(input.size) || input.size < 1 || input.size > maximum) {
    throw new PhotoError('Choose a photo under 20 MB.', 413, 'upload_failed');
  }
  if (!MIME_TYPES.has(input.mimeType)) {
    throw new PhotoError('Choose a JPG, PNG, WebP, HEIC or HEIF photo.', 415, 'unsupported_format');
  }
  // Private storage and byte validation are independent of paid AI generation.
  const uploadId = randomUUID();
  const path = `quarantine/${sessionId}/${uploadId}/source`;
  const capability = checked(await db.storage.from(BUCKET).createSignedUploadUrl(path, { upsert: false }));
  // Persist only the trusted path, never the capability URL or token.
  checked(await db.from('photo_upload_receipts').insert({
    id: uploadId, session_id: sessionId, path, status: 'pending', declared_size: input.size,
    mime_type: input.mimeType, pet_name: String(input.petName ?? input.name ?? '').trim().slice(0, 80),
    expires_at: new Date(Date.now() + RECEIPT_LIFETIME_MS).toISOString(),
  }));
  return { uploadId, path, token: capability.token, uploadUrl: capability.signedUrl, maxBytes: maximum };
}

/** Returns the saved pet_photos row, matching uploadPhoto; replay is owner-scoped. */
export async function finishDirectUpload(db, session, uploadId, { maxBytes, uploadPhoto, checked }) {
  const sessionId = owner(session);
  const maximum = limit(maxBytes);
  if (!UUID.test(uploadId || '')) throw new PhotoError('Upload not found.', 404, 'upload_failed');
  const claim = await db.rpc('claim_photo_upload', { owner_id: sessionId, upload_uuid: uploadId }).single();
  if (claim.error) {
    const message = claim.error.message || '';
    if (/upload_unavailable/.test(message)) throw new PhotoError('Upload not found.', 404, 'upload_failed');
    if (/upload_expired/.test(message)) throw new PhotoError('Upload has expired. Choose your photo again.', 410, 'upload_failed');
    if (/upload_processing/.test(message)) throw new PhotoError('This upload is already being processed.', 409, 'upload_failed');
    if (/upload_failed/.test(message)) throw new PhotoError('This upload failed. Choose your photo again.', 409, 'upload_failed');
  }
  const receipt = trustedReceipt(checked(claim), sessionId, uploadId);
  if (receipt.status === 'completed') return savedPhoto(db, receipt, checked);
  if (receipt.status !== 'processing' || !receipt.lease_until) {
    throw new PhotoError('This upload cannot be processed.', 409, 'upload_failed');
  }
  const storage = db.storage.from(BUCKET);
  // The lease is a fencing token: an old request cannot complete a newer claim.
  const update = values => db.from('photo_upload_receipts').update({ ...values, updated_at: new Date().toISOString() })
    .eq('id', uploadId).eq('session_id', sessionId).eq('status', 'processing').eq('lease_until', receipt.lease_until);
  let removed = false;
  try {
    const blob = checked(await storage.download(receipt.path));
    if (!blob || !Number.isSafeInteger(blob.size) || blob.size < 1 || blob.size > maximum || blob.size !== receipt.declared_size) {
      throw new PhotoError('The uploaded photo size does not match. Choose your photo again.', 413, 'upload_failed');
    }
    const bytes = Buffer.from(await blob.arrayBuffer());
    if (bytes.length !== receipt.declared_size || bytes.length > maximum) {
      throw new PhotoError('The uploaded photo size does not match. Choose your photo again.', 413, 'upload_failed');
    }
    // uploadPhoto owns byte-sniffing, decoding, normalization, deduplication and validation.
    const photo = await uploadPhoto(session, bytes, receipt.pet_name);
    if (!UUID.test(photo?.id || '')) throw new PhotoError('Your photo could not be saved.', 503, 'upload_failed');
    const owned = await savedPhoto(db, { ...receipt, photo_id: photo.id }, checked);
    const current = checked(await update({ photo_id: owned.id }).select('id').maybeSingle());
    if (!current) throw new PhotoError('This upload claim has expired.', 409, 'upload_failed');
    checked(await storage.remove([receipt.path]));
    removed = true;
    const completed = checked(await update({ status: 'completed', photo_id: owned.id, lease_until: null }).select('id').maybeSingle());
    if (!completed) throw new PhotoError('This upload claim has expired.', 409, 'upload_failed');
    return owned;
  } catch (error) {
    // Failure stays terminal, with the receipt retained for retryable storage cleanup.
    // A cleanup failure must not hide the original validation error.
    let failed = false;
    try {
      failed = Boolean(checked(await update({ status: 'failed', lease_until: null }).select('id').maybeSingle()));
    } catch { /* Do not delete bytes without confirming we still own the claim. */ }
    if (!removed && failed) {
      try { checked(await storage.remove([receipt.path])); } catch { /* expiry sweep retries */ }
    }
    throw error;
  }
}

/** Bounded service-role sweep; returns the number of removed receipts. */
export async function cleanupDirectUploads(client, checked) {
  // Fence crashed processors before deleting their staging bytes. A missing
  // migration fails closed: never fall back to deleting live processing rows.
  checked(await client.rpc('recover_expired_photo_uploads'));
  const now = new Date().toISOString();
  const receipts = checked(await client.from('photo_upload_receipts').select('id,session_id,path,status,expires_at')
    .in('status', ['pending', 'failed']).lt('expires_at', now).order('expires_at').limit(100));
  let removed = 0;
  for (const receipt of receipts) {
    trustedReceipt(receipt, receipt.session_id, receipt.id);
    // claim_photo_upload cannot claim an expired row, so no live processor can race this sweep.
    checked(await client.storage.from(BUCKET).remove([receipt.path]));
    const deleted = checked(await client.from('photo_upload_receipts').delete().eq('id', receipt.id)
      .in('status', ['pending', 'failed']).lt('expires_at', now).select('id'));
    removed += deleted.length;
  }
  return removed;
}