import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { db, checked, UUID } from './gallery.mjs';
import { PRINT_DIMENSIONS } from './photo-processing.mjs';

export async function renderPrintFile(bytes, size, requirements) {
  const dimensions = PRINT_DIMENSIONS[size];
  if (!dimensions) throw new Error('Unsupported print size.');
  if (!requirements?.approved || requirements.mime_type !== 'image/jpeg' || requirements.color_space !== 'srgb' || requirements.ppi !== 300 ||
    !['max_file_bytes','max_width_px','max_height_px'].every(key => Number.isFinite(requirements[key]) && requirements[key] > 0)) {
    throw new Error('Verified Artelo JPEG/sRGB/300 PPI file requirements are required.');
  }
  const metadata = await sharp(bytes).metadata();
  if (metadata.width < dimensions[0] || metadata.height < dimensions[1]) {
    throw new Error('The master needs an approved high-resolution source before print preparation. No automatic enlargement is allowed.');
  }
  if (Math.abs(metadata.width / metadata.height - 0.75) > 0.001) throw new Error('The approved source must have a 3:4 composition.');
  const result = await sharp(bytes).autoOrient().resize(...dimensions, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }).toColourspace('srgb').withIccProfile('srgb')
    .withMetadata({ density: 300 }).jpeg({ quality: 98, chromaSubsampling: '4:4:4' }).toBuffer();
  const output = await sharp(result).metadata();
  if (output.width !== dimensions[0] || output.height !== dimensions[1] || output.density !== 300 || result.length > requirements.max_file_bytes ||
    dimensions[0] > requirements.max_width_px || dimensions[1] > requirements.max_height_px) throw new Error('Print file does not pass the configured Artelo requirements.');
  return { bytes: result, width: output.width, height: output.height };
}

export async function preparePaidPrint(orderId, artworkId, size, approvedSourcePath, orderLineId) {
  if (!db || !UUID.test(orderId) || !UUID.test(artworkId)) throw new Error('A configured database and valid order/artwork IDs are required.');
  const order = checked(await db.from('gallery_orders').select('*').eq('id', orderId).eq('status', 'paid').single());
  const candidates = order.items.filter(item => item.artworkId === artworkId && item.size === size && (!orderLineId || item.id === orderLineId));
  if (new Set(candidates.map(item => item.artworkVersionId || item.artworkId)).size > 1) throw new Error('Select the exact purchased order-line ID; multiple artwork versions match this size.');
  const purchased = candidates[0];
  if (!purchased) throw new Error('This artwork and size were not purchased in this order.');
  function assetQuery() {
    const query = db.from('fulfillment_assets').select('*').eq('order_id', orderId).eq('artwork_id', artworkId).eq('print_size', size);
    return purchased.artworkVersionId ? query.eq('artwork_version_id', purchased.artworkVersionId) : query.is('artwork_version_id', null);
  }
  const existing = checked(await assetQuery().maybeSingle());
  if (existing) return existing;
  const artwork = purchased.artworkVersionId
    ? checked(await db.from('artwork_versions').select('*').eq('id', purchased.artworkVersionId).eq('artwork_id', artworkId).single())
    : checked(await db.from('artworks').select('*').eq('id', artworkId).eq('session_id', order.session_id).eq('generation_status', 'ready').single());
  const bytes = approvedSourcePath ? await readFile(approvedSourcePath)
    : Buffer.from(await checked(await db.storage.from('artworks').download(artwork.master_storage_path)).arrayBuffer());
  const requirements = JSON.parse(process.env.ARTELO_FILE_REQUIREMENTS_JSON || '{}');
  const print = await renderPrintFile(bytes, size, requirements);
  const storagePath = `print-ready/${order.id}/${purchased.artworkVersionId || artworkId}-${print.width}x${print.height}.jpg`;
  const uploaded = await db.storage.from('artworks').upload(storagePath, print.bytes, { contentType: 'image/jpeg', upsert: false });
  if (uploaded.error) {
    if (!/already exists|duplicate|resource exists/i.test(uploaded.error.message)) checked(uploaded);
    const stored = Buffer.from(await checked(await db.storage.from('artworks').download(storagePath)).arrayBuffer());
    if (!stored.equals(print.bytes)) throw new Error('The existing fulfillment file differs. Manual review is required; no asset was overwritten.');
  }
  const result = await db.from('fulfillment_assets').insert({ order_id: orderId, artwork_id: artworkId,
    artwork_version_id: purchased.artworkVersionId || null, print_size: size,
    storage_path: storagePath, width_px: print.width, height_px: print.height }).select().single();
  if (result.error?.code === '23505') return checked(await assetQuery().single());
  return checked(result);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [orderId, artworkId, size, source, orderLineId] = process.argv.slice(2);
  await preparePaidPrint(orderId, artworkId, size, source, orderLineId);
  console.log('Private print-ready file prepared. Manual Artelo composition and order review is still required.');
}