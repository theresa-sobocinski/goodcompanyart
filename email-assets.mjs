import { createHmac, timingSafeEqual } from 'node:crypto';
import sharp from 'sharp';
import { confirmationCredential, confirmationToken, confirmationLink } from './order-confirmation.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const LIFETIME = 30 * 86400;
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 300 * 1024;
const HEADERS = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff' };
class Missing extends Error {}
const requireValue = value => { if (!value) throw new Missing(); };

function secret(env) {
  if (typeof env.SESSION_HMAC_SECRET !== 'string' || env.SESSION_HMAC_SECRET.length < 32) throw new Error('assets_unavailable');
  return env.SESSION_HMAC_SECRET;
}
function expiry(job) {
  const issued = Math.floor(Date.parse(job?.created_at) / 1000);
  if (!Number.isSafeInteger(issued) || issued < 0) throw new Error('assets_unavailable');
  return issued + LIFETIME;
}
function signature(jobId, versionId, expires, env) {
  return createHmac('sha256', secret(env))
    .update(`goodcompany:email-thumbnail:${jobId.toLowerCase()}:${versionId.toLowerCase()}:${expires}`).digest();
}

/** Capability contains only immutable UUIDs and a stable job creation expiry. */
export function emailThumbnailUrl(job, item, env = process.env) {
  if (!UUID.test(job?.id || '') || !UUID.test(item?.artworkVersionId || '')) throw new Error('assets_identity_invalid');
  const origin = new URL(env.APP_ORIGIN || env.APP_URL);
  if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash
    || (origin.protocol !== 'https:' && !(env.COMMUNICATIONS_MODE === 'sandbox' && origin.protocol === 'http:'
      && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)))) throw new Error('assets_origin_invalid');
  const expires = expiry(job);
  const url = new URL(`/api/email-artwork/${job.id.toLowerCase()}/${item.artworkVersionId.toLowerCase()}`, origin);
  url.searchParams.set('expires', String(expires));
  url.searchParams.set('signature', signature(job.id, item.artworkVersionId, expires, env).toString('base64url'));
  return url.href;
}

/** The order page exchanges the fragment credential, then fetches the existing
 * header-authenticated digital endpoint. Never put a credential in a query or
 * an unauthenticated direct download URL. The page must handle digitalVersion.
 */
export function emailDigitalDownloadUrl(job, item, env = process.env) {
  const versionId = item?.artworkVersionId;
  if (!UUID.test(versionId || '') || !UUID.test(job?.order_id || '')
    || (job.template_version === 4 && !job.email_data?.readyDigitalVersionIds?.includes(versionId))) {
    throw new Error('assets_identity_invalid');
  }
  const url = new URL(confirmationLink(job.order_id, job.id, job.created_at, env));
  const fragment = new URLSearchParams(url.hash.slice(1));
  fragment.set('digitalVersion', versionId.toLowerCase());
  url.hash = fragment.toString();
  return url.href;
}

export function verifyEmailThumbnailToken(jobId, artworkVersionId, expires, token, env = process.env, now = Date.now()) {
  try {
    if (!UUID.test(jobId || '') || !UUID.test(artworkVersionId || '') || !/^\d{1,12}$/.test(String(expires))
      || !Number.isSafeInteger(Number(expires)) || !Number.isFinite(now) || Number(expires) <= now / 1000
      || Number(expires) > now / 1000 + LIFETIME + 60 || !/^[A-Za-z0-9_-]{43}$/.test(token || '')) return false;
    const expected = signature(jobId, artworkVersionId, expires, env);
    const supplied = Buffer.from(token, 'base64url');
    return supplied.toString('base64url') === token && supplied.length === expected.length && timingSafeEqual(supplied, expected);
  } catch { return false; }
}

async function one(client, table, fields, filters) {
  let query = client.from(table).select(fields);
  for (const [key, value] of Object.entries(filters)) query = query.eq(key, value);
  const result = await query.maybeSingle();
  if (result.error) throw new Error('assets_unavailable');
  requireValue(result.data);
  return result.data;
}

async function download(client, storagePath) {
  requireValue(typeof storagePath === 'string' && storagePath.length > 0);
  const { data, error } = await client.storage.from('artworks').download(storagePath);
  if (error) {
    if (Number(error.statusCode ?? error.status) === 404) throw new Missing();
    throw new Error('assets_unavailable');
  }
  requireValue(data);
  // Supabase returns a Blob. Bound it before allocating a second copy.
  requireValue(Number.isSafeInteger(data.size) && data.size > 0 && data.size <= MAX_BYTES);
  const bytes = Buffer.from(await data.arrayBuffer());
  requireValue(bytes.length > 0 && bytes.length <= MAX_BYTES);
  return bytes;
}

/** Service-role client only. Never redirect to storage or return private paths. */
export async function handleEmailAssets(request, response, url, { client, env = process.env, sendJson, rateLimit } = {}) {
  const thumbnail = /^\/api\/email-artwork\/([^/]+)\/([^/]+)$/.exec(url.pathname);
  const digital = /^\/api\/orders\/([^/]+)\/digital\/([^/]+)$/.exec(url.pathname);
  if (!thumbnail && !digital) return false;
  try {
    requireValue(request.method === 'GET');
    const [, identity, versionId] = thumbnail || digital;
    requireValue(UUID.test(identity) && UUID.test(versionId));
    secret(env);
    let jobId, token;
    if (thumbnail) {
      requireValue(url.searchParams.getAll('expires').length === 1 && url.searchParams.getAll('signature').length === 1
        && [...url.searchParams.keys()].every(key => ['expires', 'signature'].includes(key)));
      requireValue(verifyEmailThumbnailToken(identity, versionId, url.searchParams.get('expires'), url.searchParams.get('signature'), env));
      jobId = identity;
    } else {
      token = confirmationCredential(request, identity, env);
      requireValue(token);
      jobId = token.split('.')[2];
    }
    if (!client) throw new Error('assets_unavailable');
    if (rateLimit) {
      const permitted = await rateLimit(`email-assets:${request.socket?.remoteAddress || 'unknown'}`, 60, 60);
      if (permitted === false) throw new Error('assets_unavailable');
    }
    const job = await one(client, 'customer_communication_jobs', 'id,order_id,sandbox_order_id,created_at', { id: jobId });
    requireValue(job.id?.toLowerCase() === jobId.toLowerCase());
    if (thumbnail) {
      requireValue(String(expiry(job)) === url.searchParams.get('expires'));
      await one(client, 'communication_job_versions', 'job_id,artwork_version_id', { job_id: job.id, artwork_version_id: versionId });
    } else {
      requireValue((job.order_id ?? job.sandbox_order_id)?.toLowerCase() === identity.toLowerCase()
        && confirmationToken(identity, job.id, job.created_at, env) === token);
    }
    let order;
    if (job.sandbox_order_id) {
      requireValue(thumbnail && !job.order_id && env.COMMUNICATIONS_MODE === 'sandbox' && env.APP_ENV !== 'production' && !env.VERCEL_ENV);
      order = await one(client, 'sandbox_email_orders', 'id,items,signature_verified,livemode,integration_key', { id: job.sandbox_order_id });
      requireValue(order.signature_verified === true && order.livemode === false && order.integration_key === 'local-sandbox-email');
    } else {
      order = await one(client, 'gallery_orders', 'id,items', { id: job.order_id });
      const payment = await one(client, 'payments', 'status', { order_id: order.id });
      requireValue(payment.status === 'paid');
    }
    const purchased = Array.isArray(order.items) && order.items.find(item => item.artworkVersionId?.toLowerCase() === versionId.toLowerCase()
      && (thumbnail || (item.digitalAddon === true && Number.isSafeInteger(item.digitalAddonPriceCents) && item.digitalAddonPriceCents > 0)));
    requireValue(purchased);
    const available = await one(client, 'artwork_version_availability', 'available', { artwork_version_id: versionId });
    requireValue(available.available === true);
    const version = await one(client, 'artwork_versions', thumbnail ? 'preview_storage_path'
      : 'master_storage_path,preview_storage_path,thumbnail_storage_path', { id: versionId });
    if (digital) {
      // A retained preview is not a deliverable master, even when the order is
      // paid. Fail closed on corrupt/legacy aliases before touching storage.
      requireValue(typeof version.master_storage_path === 'string' && version.master_storage_path.trim()
        && version.master_storage_path !== version.preview_storage_path
        && version.master_storage_path !== version.thumbnail_storage_path
        && version.master_storage_path !== purchased.previewStoragePath);
    }
    let bytes = await download(client, thumbnail ? version.preview_storage_path : version.master_storage_path);
    let contentType, disposition;
    if (thumbnail) {
      // Only scale the original preview: no framing, mat, canvas or crop.
      bytes = await sharp(bytes, { limitInputPixels: 100_000_000 }).rotate()
        .resize({ width: 320, height: 480, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
      requireValue(bytes.length <= MAX_THUMBNAIL_BYTES);
      contentType = 'image/jpeg';
    } else {
      const metadata = await sharp(bytes, { limitInputPixels: 100_000_000 }).metadata();
      const formats = { png: ['image/png', 'png'], jpeg: ['image/jpeg', 'jpg'], webp: ['image/webp', 'webp'] };
      requireValue(Object.hasOwn(formats, metadata.format));
      const [type, extension] = formats[metadata.format];
      contentType = type;
      // Preserve legacy attachments; new durable-email links use the product name.
      const durable = await one(client, 'customer_communication_jobs', 'template_version', { id: job.id });
      disposition = `attachment; filename="${durable.template_version >= 4 ? 'Companion Piece' : 'goodcompany-artwork'}.${extension}"`;
    }
    response.writeHead(200, { ...HEADERS, 'content-type': contentType, 'content-length': String(bytes.length),
      ...(disposition ? { 'content-disposition': disposition } : {}) });
    response.end(bytes);
  } catch (error) {
    const status = error instanceof Missing || error?.statusCode === 404 ? 404 : 503;
    // Deliberately do not forward or log database/storage/decoder errors.
    // Write directly so injected JSON helpers cannot weaken privacy headers.
    response.writeHead(status, { ...HEADERS, 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ error: status === 404 ? 'Not found.' : 'Temporarily unavailable.' }));
  }
  return true;
}