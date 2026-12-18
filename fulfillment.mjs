import 'dotenv/config';
import { performance } from 'node:perf_hooks';
import sharp from 'sharp';
import { pathToFileURL } from 'node:url';
import { db, checked } from './gallery.mjs';
import { PRINT_SPEC, printGeometry, visibleArea } from './print-spec.mjs';
import { loadPrintProfile, renderPrintFile, sha256, validatePrintFile } from './print-renderer.mjs';
import { upscaleMaster, upscalerConfig, upscaleMethodFor, UpscaleFidelityError, UPSCALE_SCALE } from './print-upscale.mjs';
import { ArteloError, arteloDesign, createArteloClient, validateArteloProcessedDimensions } from './artelo.mjs';
import { arteloMappingMatches, arteloProductInfo } from './artelo-manufacturing.mjs';
import { assertSupabaseEnvironment, integrationAllowed } from './environment.mjs';
import { supplierTrackingConfiguration } from './supplier-lifecycle.mjs';

const bucket = () => db.storage.from('artworks');
const query = (table, column, id) => db.from(table).select('*').eq(column, id);
const one = async (table, column, id) => checked(await query(table, column, id).single());
const now = () => new Date().toISOString();
const later = seconds => new Date(Date.now() + seconds * 1000).toISOString();
const retryDelay = attempts => Math.min(3600, 15 * 2 ** attempts);

class Hold extends Error {}
const gate = (value, code) => { if (!value) throw new Hold(code); };

function estimate(amount, rateName) {
  const rate = process.env[rateName];
  return rate && Number.isFinite(Number(rate)) && Number(rate) >= 0 ? amount * Number(rate) : null;
}

async function asset(path) {
  const result = await bucket().download(path);
  if (result.error && (/not found|does not exist/i.test(result.error.message) || Number(result.error.statusCode) === 404)) {
    throw new Hold('artwork_asset_missing');
  }
  return Buffer.from(await checked(result).arrayBuffer());
}

async function patchLease(table, key, id, token, changes) {
  const result = await db.from(table).update(changes).eq(key, id).eq('lease_token', token).select(key).maybeSingle();
  return Boolean(checked(result));
}

async function supplierMapping(item, variant) {
  return item.supplierProductId ? checked(await query('artelo_variant_mappings', 'product_variant_id', variant.id)
    .eq('supplier_product_id', item.supplierProductId).maybeSingle()) : null;
}

function verifiedSupplierMapping(mapping, geometry, item) {
  const verifiedAt = Date.parse(mapping?.verified_at);
  const lastVerifiedAt = Date.parse(mapping?.last_verified_at);
  const verifiedUntil = Date.parse(mapping?.verified_until);
  const currentTime = Date.now();
  gate(mapping?.verification_status === 'verified' &&
    Number.isFinite(verifiedAt) && Number.isFinite(lastVerifiedAt) && Number.isFinite(verifiedUntil) &&
    verifiedAt <= lastVerifiedAt && lastVerifiedAt <= currentTime && verifiedUntil > currentTime &&
    mapping.product_info?.orientation === 'Vertical' &&
    Number(mapping.print_canvas_width_inches) === geometry.width &&
    Number(mapping.print_canvas_height_inches) === geometry.height, 'supplier_mapping_unverified');
  // Never reinterpret approval of the old matted/no-pin configuration as MVP approval.
  gate(arteloMappingMatches(mapping, item.size, item.frame), 'supplier_configuration_mismatch');
  // Standard frame profile width is not its overlap. Require measured/reviewed
  // overlap in an approved mapping rather than silently treating missing as zero.
  gate(mapping.frame_lip_inches != null && Number.isFinite(Number(mapping.frame_lip_inches)) &&
    Number(mapping.frame_lip_inches) >= 0, 'supplier_overlap_unverified');
  const visible = visibleArea(geometry, mapping);
  gate(visible.width > 0 && visible.height > 0 && visible.safeWidth > 0 && visible.safeHeight > 0, 'supplier_opening_invalid');
}

async function getLine(order, job) {
  const item = order.items.find(item => item.id === job.order_item_id);
  const version = await one('artwork_versions', 'id', job.artwork_version_id);
  const variant = await one('product_variants', 'id', job.product_variant_id);
  gate(item?.artworkVersionId === version.id && item?.artworkId === version.artwork_id &&
    item.masterStoragePath === version.master_storage_path && item.previewStoragePath === version.preview_storage_path &&
    item.variantId === variant.id && item.size === variant.size && item.frame === variant.frame, 'purchased_configuration_mismatch');
  gate(typeof version.master_storage_path === 'string' && version.master_storage_path.length > 0 &&
    ![version.preview_storage_path, version.thumbnail_storage_path].includes(version.master_storage_path),
    'production_master_is_preview');
  const g = printGeometry(item.size);
  gate(Number(item.printWidthInches) === g.width && Number(item.printHeightInches) === g.height &&
    item.aspectRatio === PRINT_SPEC.aspectRatio && item.orientation === PRINT_SPEC.orientation &&
    variant.target_ppi === g.targetPpi && Number(variant.bleed_inches) === g.bleed &&
    Number(variant.safe_margin_inches) === g.safeMargin, 'purchased_geometry_mismatch');
  const mapping = await supplierMapping(item, variant);
  return { item, version, variant, g, mapping };
}

// Include the upscaling method so a print made without upscaling is never reused once it is on.
const upscaleTag = () => upscalerConfig().enabled ? upscaleMethodFor(upscalerConfig()) : 'none';
function cacheKey(version, g, profile) {
  return sha256(JSON.stringify([version.id, version.content_hash, g.width, g.height, g.bleed, g.targetPpi,
    PRINT_SPEC.version, PRINT_SPEC.processingVersion, sha256(profile.bytes),
    ...(upscaleTag() === 'none' ? [] : [upscaleTag()])]));
}

async function verifiedPrint(file, line, profile) {
  gate(file.artwork_version_id === line.version.id && file.cache_key === cacheKey(line.version, line.g, profile) &&
    file.validation_status === 'passed', 'print_file_identity_mismatch');
  // Never send a stretched low-detail file: it must be upscaled or already have enough native detail.
  gate(Boolean(file.validation_results?.upscale) || Number(file.source_ppi) >= PRINT_SPEC.supplierMinPpi, 'print_not_upscaled');
  const pdf = await asset(file.storage_path);
  gate(sha256(pdf) === file.content_hash && pdf.length === Number(file.file_size_bytes), 'print_file_checksum_mismatch');
  try {
    const actual = await validatePrintFile(pdf, line.item.size, profile, supplierFileLimit(line.mapping));
    gate(actual.effectivePpi >= line.g.targetPpi, 'print_resolution_mismatch');
  } catch {
    throw new Hold('print_file_validation_failed');
  }
}

async function prepare(job, profile) {
  const started = performance.now();
  const order = await one('gallery_orders', 'id', job.order_id);
  gate(order.status === 'paid', 'payment_not_verified');
  const line = await getLine(order, job);
  const { version, variant, g, item, mapping } = line;
  const key = cacheKey(version, g, profile);
  let file = checked(await query('print_files', 'cache_key', key).maybeSingle());
  const reused = Boolean(file);
  if (file) {
    await verifiedPrint(file, line, profile);
  } else {
    const master = await asset(version.master_storage_path);
    gate(!version.content_hash || version.content_hash === sha256(master), 'master_checksum_mismatch');
    // Enlarge the exact purchased image 4x so the print has real detail, and hold the order
    // if the enlarged image no longer matches what the customer approved.
    const upscaling = upscalerConfig();
    let upscale = null;
    if (upscaling.enabled) {
      try { upscale = await upscaleMaster(master, upscaling); }
      catch (error) { throw new Hold(error instanceof UpscaleFidelityError ? 'upscale_changed_artwork' : 'print_upscale_failed'); }
    }
    const scale = upscale ? UPSCALE_SCALE : 1;
    if (!upscale) {
      const { width, height } = printGeometry(item.size);
      gate(Math.min(version.width_px / width, version.height_px / height) >= PRINT_SPEC.supplierMinPpi, 'print_upscale_required');
    }
    let print;
    try { print = await renderPrintFile(upscale ? upscale.master : master, item.size, profile); }
    catch { throw new Hold('master_or_print_validation_failed'); }
    gate(print.sourceWidth === version.width_px * scale && print.sourceHeight === version.height_px * scale, 'master_dimensions_mismatch');
    const nativePpi = print.sourcePpi / scale;
    const qualityFlags = [...print.qualityFlags.filter(flag => !upscale && flag !== 'low_native_detail'),
      ...(nativePpi < PRINT_SPEC.supplierMinPpi ? ['low_native_detail'] : []),
      ...(upscale ? ['ai_upscaled_4x', ...(print.sourcePpi < PRINT_SPEC.targetPpi ? ['post_upscale_interpolation'] : [])] : [])];
    gate(print.effectivePpi >= g.targetPpi, 'print_resolution_mismatch');
    gate(print.fileSize <= supplierFileLimit(mapping), 'supplier_file_size_exceeded');
    const storagePath = `${version.artwork_id}/${version.id}/print-ready/${g.width}x${g.height}/${key}-${print.hash}.pdf`;
    const upload = await bucket().upload(storagePath, print.bytes, { contentType: PRINT_SPEC.mimeType, upsert: false });
    if (upload.error) {
      if (!/already exists|duplicate|resource exists/i.test(upload.error.message)) checked(upload);
      gate(sha256(await asset(storagePath)) === print.hash, 'stored_print_checksum_mismatch');
    }
    // Review copy of exactly what goes into the PDF, for the side-by-side check in print admin.
    // Display only: a failure here never blocks the order.
    let reviewImage = null;
    try {
      const jpeg = await sharp(upscale ? upscale.master : master, { limitInputPixels: 64_000_000 })
        .resize({ height: 2400, withoutEnlargement: true }).withIccProfile('srgb').jpeg({ quality: 85 }).toBuffer();
      const path = storagePath.replace(/\.pdf$/, '-review.jpg');
      const saved = await bucket().upload(path, jpeg, { contentType: 'image/jpeg', upsert: true });
      if (!saved.error) reviewImage = path;
    } catch {}
    const insert = await db.from('print_files').insert({
      artwork_version_id: version.id, product_variant_id: variant.id, storage_path: storagePath, cache_key: key,
      trim_width_inches: g.width, trim_height_inches: g.height, trim_width_px: g.trimWidth, trim_height_px: g.trimHeight,
      canvas_width_px: g.canvasWidth, canvas_height_px: g.canvasHeight, bleed_inches: g.bleed, target_ppi: g.targetPpi,
      effective_ppi: print.effectivePpi, source_width_px: print.sourceWidth, source_height_px: print.sourceHeight,
      source_ppi: nativePpi, mime_type: PRINT_SPEC.mimeType, color_profile: PRINT_SPEC.profile,
      file_size_bytes: print.fileSize, content_hash: print.hash, upscale_factor: Math.max(1, g.targetPpi / nativePpi),
      upscale_method: upscale ? `${upscale.method}+${print.upscaleMethod}` : print.upscaleMethod, processing_version: PRINT_SPEC.processingVersion, print_spec_version: PRINT_SPEC.version,
      validation_status: 'passed', validation_results: { decode: true, dimensions: true, bleed: true, flattened: true,
        embeddedIcc: true, transparentPixels: false, qualityFlags, reviewImage,
        ...(upscale ? { upscale: { method: upscale.method, upscaledPixels: [upscale.width, upscale.height],
          upscaledPpi: print.sourcePpi, fidelity: upscale.fidelity } } : {}) },
      processing_cost: estimate((performance.now() - started) / 1000, 'PRINT_PROCESSING_USD_PER_SECOND'),
      storage_cost_monthly: estimate(print.fileSize / 1e9, 'ARTWORK_STORAGE_USD_PER_GB_MONTH'),
    }).select().single();
    file = insert.error?.code === '23505' ? checked(await query('print_files', 'cache_key', key).single()) : checked(insert);
  }
  if (mapping) gate(Number(mapping.print_canvas_width_inches) === g.width && Number(mapping.print_canvas_height_inches) === g.height,
    'supplier_canvas_mismatch');
  const visibility = mapping ? visibleArea(g, mapping) : null;
  return {
    status: 'review', print_file_id: file.id, reused_print: reused,
    processing_cost: reused ? 0 : file.processing_cost,
    validation_results: { geometry: g, visibleArea: visibility, technical: file.validation_results,
      visualReview: ['identity', 'native_detail', 'safe_area', 'borders', 'mockups', 'watermarks'],
      flags: [...file.validation_results.qualityFlags, ...(!mapping ? ['supplier_mapping_missing'] : []),
        ...(!version.content_hash ? ['legacy_provenance_missing'] : [])] },
  };
}

async function runJob(job, profile) {
  let changes;
  try { changes = await prepare(job, profile); }
  catch (error) {
    const held = error instanceof Hold;
    changes = { status: held ? 'held' : job.attempt_count >= 5 ? 'failed' : 'queued',
      error_message: held ? error.message : 'temporary_print_processing_error',
      validation_results: { technical: { passed: false, error: held ? error.message : 'temporary_print_processing_error' } },
      next_attempt_at: later(retryDelay(job.attempt_count)) };
  }
  await patchLease('print_preparation_jobs', 'id', job.id, job.lease_token,
    { ...changes, lease_token: null, lease_until: null });
}

function supplierFileLimit(mapping) {
  const limit = mapping?.max_file_bytes == null ? PRINT_SPEC.maxBytes : Number(mapping.max_file_bytes);
  gate(Number.isSafeInteger(limit) && limit > 0, 'supplier_file_limit_invalid');
  return Math.min(limit, PRINT_SPEC.maxBytes);
}

async function supplierImage(client, file, integration) {
  const identity = { print_file_id: file.id, supplier_integration: integration };
  const scope = query => query.eq('print_file_id', file.id).eq('supplier_integration', integration);
  const records = () => db.from('print_supplier_uploads');
  checked(await records().upsert(identity, { onConflict: 'print_file_id,supplier_integration', ignoreDuplicates: true }));
  const upload = checked(await scope(records().select('*')).single());
  const status = async id => {
    const result = await client.uploadStatus(id);
    gate(result.status !== 'Success' || result.id === id, 'supplier_upload_identity_mismatch');
    return result;
  };
  if (upload.supplier_artwork_id) return status(upload.supplier_artwork_id);
  if (upload.started_at) {
    gate(Date.now() - Date.parse(upload.started_at) < 120_000, 'supplier_upload_requires_reconciliation');
    return { status: 'Pending' };
  }
  const signed = checked(await bucket().createSignedUrl(file.storage_path, 900));
  gate(new URL(signed.signedUrl).protocol === 'https:', 'supplier_url_requires_https');
  const started = now();
  const claim = checked(await scope(records().update({ started_at: started }))
    .is('started_at', null).is('supplier_artwork_id', null).select('print_file_id').maybeSingle());
  if (!claim) return { status: 'Pending' };
  let result;
  try { result = await client.upload(signed.signedUrl, `goodcompany-${file.id}.pdf`); }
  catch (error) {
    // A definite rejection can be retried. A timeout or 5xx may have created an upload.
    if (error instanceof ArteloError && error.status < 500) {
      checked(await scope(records().update({ started_at: null })).eq('started_at', started).is('supplier_artwork_id', null));
    }
    throw error;
  }
  gate(typeof result.id === 'string' && result.id, 'supplier_upload_response_invalid');
  const saved = checked(await scope(records().update({ supplier_artwork_id: result.id }))
    .eq('started_at', started).is('supplier_artwork_id', null).select('print_file_id').maybeSingle());
  if (saved) checked(await db.from('print_files').update({ supplier_artwork_id: result.id }).eq('id', file.id));
  // Creation returns only an ID/status, not processed dimensions or file type.
  // Read the authoritative upload even if creation reports immediate success.
  return saved ? status(result.id) : { status: 'Pending' };
}

async function submitFulfillment(row, client, profile, integration) {
  gate(integrationAllowed('fulfillment') && row.livemode === true, 'supplier_environment_disabled');
  gate(!row.supplier_integration || row.supplier_integration === integration, 'supplier_integration_mismatch');
  if (row.supplier_order_id) return client.orderStatus(row.supplier_order_id);
  const order = await one('gallery_orders', 'id', row.order_id);
  gate(order.status === 'paid' && row.shipping_address?.street1 && row.shipping_address?.zipcode &&
    row.shipping_address?.name && row.shipping_address?.city && row.shipping_address?.state &&
    row.shipping_address?.country === 'US', 'verified_shipping_address_missing');
  const jobs = checked(await query('print_preparation_jobs', 'order_id', order.id));
  gate(jobs.length > 0 && jobs.length === order.items.length &&
    new Set(jobs.map(job => job.order_item_id)).size === jobs.length, 'order_line_count_mismatch');
  const items = [];
  // Validate every line before exposing a file or creating a supplier order.
  const lines = [];
  for (const job of jobs) {
    gate(job.status === 'ready' && job.print_file_id, 'print_review_incomplete');
    const line = await getLine(order, job);
    verifiedSupplierMapping(line.mapping, line.g, line.item);
    const file = await one('print_files', 'id', job.print_file_id);
    await verifiedPrint(file, line, profile);
    lines.push({ job, line, file });
  }
  for (const { job, line: { item, variant, g }, file } of lines) {
    // Verification can expire or be revoked after checkout or print review.
    const mapping = await supplierMapping(item, variant);
    verifiedSupplierMapping(mapping, g, item);
    const upload = await supplierImage(client, file, integration);
    if (upload.status === 'Pending') return null;
    gate(upload.status === 'Success' && upload.id, 'supplier_rejected_print');
    gate(upload.fileType === 'PDF' && upload.size === Number(file.file_size_bytes), 'supplier_upload_file_mismatch');
    try { validateArteloProcessedDimensions(upload, g); }
    catch { throw new Hold('supplier_processed_dimensions_failed'); }
    checked(await db.from('print_preparation_jobs').update({ supplier_artwork_id: upload.id }).eq('id', job.id));
    items.push({ orderItemId: job.order_item_id, quantity: item.quantity,
      unitPrice: item.linePayableCents / item.quantity / 100,
      productInfo: arteloProductInfo(item.size, item.frame, [arteloDesign(upload.id, g)]) });
  }
  // Upload processing may have taken time. Re-read all approvals before manufacturing.
  for (const { line: { item, variant, g } } of lines) {
    verifiedSupplierMapping(await supplierMapping(item, variant), g, item);
  }
  const fresh = await one('print_fulfillments', 'order_id', order.id);
  gate(!fresh.manual_hold && fresh.lease_token === row.lease_token && Date.parse(fresh.lease_until) > Date.now(), 'fulfillment_claim_lost');
  // Persist the attempt before sending, so a crash after Artelo accepts can be reconciled.
  const saved = await patchLease('print_fulfillments', 'order_id', order.id, row.lease_token, { attempt_count: row.attempt_count + 1, submission_started: true, supplier_integration: integration });
  gate(saved, 'fulfillment_claim_lost');
  return client.submit({ orderId: order.id, createdAt: order.created_at, currency: 'USD',
    total: order.settled_amount_cents / 100, customerAddress: row.shipping_address,
    isTestOrder: !row.livemode, dangerouslySkipDPICheck: false, items }, row.submission_started);
}

async function runSupplier(row, client, profile, integration) {
  // Once independently enabled, the status worker owns updates for submitted
  // orders. Avoid two polling sources racing and regressing shipment state.
  if (row.supplier_order_id && supplierTrackingConfiguration().enabled) {
    await patchLease('print_fulfillments','order_id',row.order_id,row.lease_token,
      {next_attempt_at:later(3600),lease_token:null,lease_until:null});
    return;
  }
  let changes;
  try {
    const result = await submitFulfillment(row, client, profile, integration);
    if (!result) {
      const age = Date.now() - Math.max(...checked(await query('print_preparation_jobs', 'order_id', row.order_id)).map(job => Date.parse(job.completed_at)));
      changes = age > 48 * 3600_000
        ? { status: 'held', error_message: 'supplier_upload_timeout' }
        : { next_attempt_at: later(30) };
    } else {
      gate(result.id && result.orderId === row.order_id && result.status, 'supplier_order_response_invalid');
      changes = { supplier_order_id: result.id, supplier_status: result.status, error_message: null,
        status: result.status === 'PendingFulfillmentAction' ? 'supplier_review' : 'submitted',
        next_attempt_at: later(3600) };
    }
  } catch (error) {
    const retryable = !(error instanceof Hold) &&
      (!(error instanceof ArteloError) || error.status >= 500 || [400, 409, 429].includes(error.status));
    const attempts = row.attempt_count + 1;
    changes = { attempt_count: attempts,
      status: retryable && (attempts < 5 || row.supplier_order_id) ? row.status : 'held',
      error_message: error instanceof Hold || error instanceof ArteloError ? error.message : 'temporary_supplier_error',
      next_attempt_at: later(Math.max(error.retryAfter || 0, retryDelay(attempts))) };
  }
  const updated = await patchLease('print_fulfillments', 'order_id', row.order_id, row.lease_token,
    { ...changes, lease_token: null, lease_until: null });
  if (updated && (changes.status !== undefined || changes.error_message)) {
    checked(await db.from('print_fulfillment_audit').insert({ order_id: row.order_id, actor: 'worker',
      action: changes.status || 'supplier_retry', reason: changes.error_message || changes.supplier_status }));
  }
}

let retentionCheckedAt = 0;
async function cleanAbandonedAssets() {
  const days = Number(process.env.ARTWORK_ABANDONED_GRACE_DAYS);
  if (!Number.isInteger(days) || days < 1 || Date.now() - retentionCheckedAt < 3600_000) return;
  retentionCheckedAt = Date.now();
  const candidates = checked(await db.rpc('abandoned_print_assets', { grace_days: days }));
  for (const name of ['artworks', 'pet-photos']) {
    const paths = candidates.filter(item => item.bucket === name).map(item => item.path);
    if (paths.length) checked(await db.storage.from(name).remove(paths));
  }
}

let running = false;
export async function runPrintWorkerOnce() {
  if (!db || running) return;
  assertSupabaseEnvironment();
  running = true;
  try {
    const profile = await loadPrintProfile();
    const [job] = checked(await db.rpc('claim_print_job'));
    if (job) await runJob(job, profile);
    await cleanAbandonedAssets().catch(() => console.error('Abandoned artwork cleanup failed.'));
    const mode = process.env.ARTELO_MODE;
    const integration = process.env.ARTELO_INTEGRATION_ID;
    // Offline print preparation is allowed; never claim supplier rows in dev/test/preview.
    if (!integrationAllowed('fulfillment') || !integration || !process.env.ARTELO_API_KEY ||
      process.env.ARTELO_API_PDF_CONFIRMED !== 'true') return;
    const [row] = checked(await db.rpc('claim_print_fulfillment', { supplier_mode: mode }));
    if (row) await runSupplier(row, createArteloClient(process.env.ARTELO_API_KEY), profile, integration);
  } finally { running = false; }
}

export function startPrintWorker() {
  const tick = () => runPrintWorkerOnce().catch(error => console.error(`Print worker failed (${error instanceof ArteloError ? error.message : error.name}).`));
  void tick();
  return setInterval(tick, 5000);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!db) throw new Error('Configure Supabase before starting the print worker.');
  await loadPrintProfile();
  startPrintWorker();
}
