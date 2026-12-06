import { db, checked, UUID } from './gallery.mjs';
import { PhotoError } from './photo-processing.mjs';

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
    'order_id,status,error_message,manual_hold,supplier_order_id,supplier_status,attempt_count').eq('order_id', id).maybeSingle());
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
      link('artworks', version.preview_storage_path), link('artworks', file?.storage_path), link('artworks', file?.storage_path, true)]);
    const [original, generated, master, preview, pdf, downloadPdf] = links;
    lines.push({ ...job, assets: { original, generated, master, preview, pdf, downloadPdf },
      artwork: { width: version.width_px, height: version.height_px, crop: version.crop_configuration,
        normalization: version.normalization_method, model: version.generation_model, profile: version.color_profile,
        generationCost: version.generation_cost, assetSizes: version.asset_sizes },
      print: file && { sourcePpi: file.source_ppi, effectivePpi: file.effective_ppi, profile: file.color_profile,
        canvas: [file.canvas_width_px, file.canvas_height_px], trim: [file.trim_width_px, file.trim_height_px],
        bytes: file.file_size_bytes, upscaling: file.upscale_factor, storageCostMonthly: file.storage_cost_monthly,
        processingVersion: file.processing_version, specVersion: file.print_spec_version } });
  }
  return { fulfillment, lines, audit };
}

export async function handlePrintAdmin(request, response, url, { readBody, sendJson }) {
  if (!url.pathname.startsWith('/api/admin/print')) return false;
  const actor = await printAdminUser(db, request.headers.authorization);
  if (request.method === 'GET' && url.pathname === '/api/admin/print') {
    const list = checked(await db.from('print_fulfillments').select(
      'order_id,status,manual_hold,supplier_status,error_message,created_at').order('created_at', { ascending: false }).limit(100));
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
