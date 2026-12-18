import { db, checked, UUID } from './gallery.mjs';
import { PhotoError } from './photo-processing.mjs';
import { orderLifecycle, supplierTrackingConfiguration } from './supplier-lifecycle.mjs';

function unauthorized() {
  return new PhotoError('Print administration access required.', 403);
}

export async function printAdminUser(client, header, allowed = process.env.PRINT_ADMIN_USER_IDS || '') {
  const token = /^Bearer ([A-Za-z0-9._-]+)$/.exec(header || '')?.[1];
  const admins = allowed.split(',').map(id => id.trim().toLowerCase()).filter(id => UUID.test(id));
  if (!client || !token || !admins.length) throw unauthorized();
  const { data, error } = await client.auth.getUser(token);
  if (error || !admins.includes(data?.user?.id?.toLowerCase())) throw unauthorized();
  return data.user.id;
}

async function link(bucket, path, download = false) {
  if (!path) return null;
  const { data, error } = await db.storage.from(bucket).createSignedUrl(path, 300, { download });
  return error ? null : data.signedUrl;
}

async function inspection(id) {
  const fulfillment = checked(await db.from('print_fulfillments').select(
    'order_id,status,error_message,manual_hold,supplier_order_id,supplier_status,attempt_count,created_at,shipping_address').eq('order_id', id).maybeSingle());
  if (!fulfillment) throw new PhotoError('Paid fulfillment not found.', 404);
  const jobs = checked(await db.from('print_preparation_jobs').select(
    'id,order_item_id,artwork_version_id,product_variant_id,print_file_id,status,attempt_count,error_message,validation_results,processing_cost,reused_print,supplier_artwork_id')
    .eq('order_id', id).order('created_at'));
  const audit = checked(await db.from('print_fulfillment_audit').select('created_at,actor,action,reason,job_id')
    .eq('order_id', id).order('created_at', { ascending: false }).limit(100));
  // Sign one line at a time to bound Storage request concurrency on larger bags.
  const lines = [];
  for (const job of jobs) {
    const version = checked(await db.from('artwork_versions').select('*').eq('id', job.artwork_version_id).single());
    const photo = checked(await db.from('pet_photos').select('original_storage_path').eq('id', version.photo_id).single());
    const file = job.print_file_id ? checked(await db.from('print_files').select('*').eq('id', job.print_file_id).single()) : null;
    const links = await Promise.all([link('pet-photos', photo.original_storage_path),
      link('artworks', version.original_generated_storage_path), link('artworks', version.master_storage_path),
      link('artworks', version.preview_storage_path), link('artworks', file?.storage_path), link('artworks', file?.storage_path, true),
      link('artworks', file?.validation_results?.reviewImage)]);
    const [original, generated, master, preview, pdf, downloadPdf, printImage] = links;
    lines.push({ ...job, assets: { original, generated, master, preview, pdf, downloadPdf, printImage },
      artwork: { width: version.width_px, height: version.height_px, crop: version.crop_configuration,
        normalization: version.normalization_method, model: version.generation_model, profile: version.color_profile,
        generationCost: version.generation_cost, assetSizes: version.asset_sizes },
      print: file && { sourcePpi: file.source_ppi, effectivePpi: file.effective_ppi, profile: file.color_profile,
        canvas: [file.canvas_width_px, file.canvas_height_px], trim: [file.trim_width_px, file.trim_height_px],
        bytes: file.file_size_bytes, upscaling: file.upscale_factor, storageCostMonthly: file.storage_cost_monthly,
        processingVersion: file.processing_version, specVersion: file.print_spec_version,
        upscale: file.validation_results?.upscale || null, qualityFlags: file.validation_results?.qualityFlags || [] } });
  }
  const [order, payment, progress, shipments] = await Promise.all([
    db.from('gallery_orders').select('id,status,items,created_at').eq('id', id).maybeSingle().then(checked),
    db.from('payments').select('status').eq('order_id', id).maybeSingle().then(checked),
    db.from('supplier_order_progress').select('snapshot,last_checked_at,last_error').eq('order_id', id).maybeSingle().then(checked),
    db.from('shipments').select('carrier,tracking_number,tracking_url,status,shipped_at,delivered_at').eq('order_id', id).limit(20).then(checked),
  ]);
  const lifecycle = orderLifecycle({ order, payment, fulfillment, jobs, progress, tracking: supplierTrackingConfiguration() });
  for (const line of lines) {
    const item = order?.items?.find(entry => entry.id === line.order_item_id);
    line.item = item ? { size: item.size, frame: item.frame, name: item.productName || item.name || null } : null;
  }
  return { fulfillment: { ...fulfillment, customer: fulfillment.shipping_address?.name || null, shipping_address: undefined,
    created_at: order?.created_at || fulfillment.created_at }, lines, audit,
    progress: { steps: lifecycle.steps, warnings: lifecycle.warnings, status: lifecycle.status,
      lastCheckedAt: lifecycle.lastCheckedAt ?? progress?.last_checked_at ?? null, shipments } };
}

export async function handlePrintAdmin(request, response, url, { readBody, sendJson }) {
  if (!url.pathname.startsWith('/api/admin/print')) return false;
  const actor = await printAdminUser(db, request.headers.authorization);
  if (request.method === 'GET' && url.pathname === '/api/admin/print') {
    const rows = checked(await db.from('print_fulfillments').select(
      'order_id,status,manual_hold,supplier_status,supplier_order_id,error_message,created_at,shipping_address')
      .order('created_at', { ascending: false }).limit(100));
    const ids = rows.map(row => row.order_id);
    const [jobs, orders] = ids.length ? await Promise.all([
      db.from('print_preparation_jobs').select('order_id,status,error_message').in('order_id', ids).then(checked),
      db.from('gallery_orders').select('id,items,created_at').in('id', ids).then(checked),
    ]) : [[], []];
    const list = [];
    for (const row of rows) {
      const lines = jobs.filter(job => job.order_id === row.order_id);
      const order = orders.find(item => item.id === row.order_id);
      const items = (order?.items || []).map(item => ({ size: item.size, frame: item.frame, name: item.productName || item.name || null }));
      const stage = row.manual_hold || row.status === 'held' ? 'on_hold'
        : row.supplier_status === 'Delivered' ? 'delivered'
        : row.supplier_status === 'Shipped' ? 'shipped'
        : row.supplier_order_id || ['submitted', 'supplier_review'].includes(row.status) ? 'sent'
        : lines.some(job => job.status === 'review') ? 'needs_approval'
        : lines.some(job => ['held', 'failed'].includes(job.status)) ? 'problem' : 'preparing';
      list.push({ order_id: row.order_id, created_at: order?.created_at || row.created_at, stage,
        customer: row.shipping_address?.name || null, items, supplier_status: row.supplier_status,
        problem: row.error_message || lines.find(job => job.error_message)?.error_message || null,
        thumbnail: stage === 'needs_approval' ? await link('artworks', order?.items?.[0]?.previewStoragePath) : null });
    }
    sendJson(response, 200, { list });
    return true;
  }
  const id = url.pathname.split('/').at(-1);
  if (!UUID.test(id)) throw new PhotoError('Paid fulfillment not found.', 404);
  if (request.method === 'GET') {
    sendJson(response, 200, await inspection(id));
    return true;
  }
  if (request.method === 'POST') {
    let input;
    try { input = JSON.parse(await readBody(request)); } catch { throw new PhotoError('Invalid review action.', 400); }
    if (!['approve', 'retry', 'hold', 'release', 'retry-supplier'].includes(input?.action) ||
        (['approve', 'retry'].includes(input.action) && !UUID.test(input.jobId || '')) ||
        typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 1000) {
      throw new PhotoError('Choose an action and enter a reason.', 400);
    }
    const result = await db.rpc('print_admin_action', { order_uuid: id, job_uuid: input.jobId || null,
      admin_actor: actor, action: input.action, justification: input.reason.trim() });
    if (result.error) throw new PhotoError('This action is unavailable for the current review state or supplier mapping.', 409);
    sendJson(response, 200, { ok: true });
    return true;
  }
  throw new PhotoError('Method not allowed.', 405);
}
