import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sandboxArteloEnabled } from './sandbox-policy.mjs';
import { defaultSandboxStore } from './sandbox-commerce.mjs';
import { renderPrintFile, validatePrintFile, loadPrintProfile, sha256 } from './print-renderer.mjs';
import { arteloDesign, validateArteloProcessedDimensions } from './artelo.mjs';
import { arteloProductInfo } from './artelo-manufacturing.mjs';
import { printGeometry } from './print-spec.mjs';
import { upscaleMaster, upscalerConfig, UpscaleFidelityError, UPSCALE_SCALE } from './print-upscale.mjs';

const check = (value, code) => { if (!value) throw new Error(code); };
const timestamp = () => new Date().toISOString();
const safeError = error => /^[a-z_]+(?:_\d+)?$/.test(error.message) ? error.message : 'sandbox_processing_failed';

export function createSandboxArteloClient(env, request = globalThis.fetch) {
  const guard = () => check(sandboxArteloEnabled(env) && env.ARTELO_API_KEY, 'sandbox_supplier_disabled');
  const call = async (pathname, payload) => {
    guard();
    const body = payload === undefined ? undefined : JSON.stringify(payload);
    if (pathname === '/orders/create') {
      const outgoing = JSON.parse(body);
      check(Object.hasOwn(outgoing, 'isTestOrder') && outgoing.isTestOrder === true && outgoing.dangerouslySkipDPICheck === false,
        'sandbox_explicit_test_flag_required');
      check(/^GC-SBX-[a-f0-9]{32}$/.test(outgoing.orderId) && outgoing.total === 0 && outgoing.currency === 'USD' &&
        outgoing.items?.length > 0 && outgoing.items.every(item => Number.isInteger(item.quantity) && item.quantity > 0 && item.quantity <= 99 &&
          item.unitPrice === 0 && item.productInfo?.includeMats === false && item.productInfo?.orientation === 'Vertical'), 'sandbox_order_payload_invalid');
    }
    const response = await request(`https://www.artelo.com/api/open${pathname}`, { method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${env.ARTELO_API_KEY}`, 'content-type': 'application/json' }, body,
      redirect: 'error', signal: AbortSignal.timeout(30_000) });
    check(response.ok, `sandbox_artelo_http_${response.status}`);
    return response.json();
  };
  return Object.freeze({
    upload: (url, name) => { const parsed = new URL(url); check(parsed.protocol === 'https:' && !parsed.username && !parsed.password, 'sandbox_upload_url_invalid'); return call('/uploads/files/create', { imageUrl: url, name }); },
    uploadStatus: id => { check(/^[a-f0-9-]{36}$/i.test(id || ''), 'sandbox_upload_id_invalid'); return call(`/uploads/files/get-by-id?id=${encodeURIComponent(id)}`); },
    async find(reference) {
      check(/^GC-SBX-[a-f0-9]{32}$/.test(reference), 'sandbox_reference_invalid');
      const result = await call(`/orders/get?limit=100&name=${encodeURIComponent(reference)}`);
      check(Array.isArray(result) && result.length < 100, 'sandbox_order_lookup_incomplete');
      return result.filter(order => order.orderId === reference);
    },
    submit: order => call('/orders/create', order),
    orderStatus: id => { check(/^[a-f0-9-]{36}$/i.test(id || ''), 'sandbox_order_id_invalid'); return call(`/orders/get-by-id?orderId=${encodeURIComponent(id)}`); },
  });
}

async function download(bucket, storagePath) {
  const result = await bucket.download(storagePath);
  check(!result.error && result.data, 'sandbox_asset_missing');
  return Buffer.from(await result.data.arrayBuffer());
}

export async function runSandboxFulfillmentOnce({ client, env = process.env, store = defaultSandboxStore,
  request = globalThis.fetch, profile, outputDirectory = path.join(process.cwd(), '.local', 'stripe-sandbox-orders') } = {}) {
  if (!sandboxArteloEnabled(env) || !env.ARTELO_API_KEY) return { disabled: true };
  check(client, 'sandbox_storage_unavailable');
  const token = randomUUID();
  const job = await store(state => {
    const row = Object.values(state.orders || {}).find(row => ['queued', 'processing'].includes(row.status) &&
      (!row.nextAttemptAt || Date.parse(row.nextAttemptAt) <= Date.now()) && (!row.leaseUntil || Date.parse(row.leaseUntil) <= Date.now()));
    if (!row) return null;
    check(row.livemode === false && row.isTestOrder === true && row.signatureVerified === true && /^[a-f0-9]{64}$/.test(row.webhookHash || '') && /^pi_[A-Za-z0-9]+$/.test(row.paymentIntentId || ''), 'sandbox_unverified_payment');
    row.leaseToken = token; row.leaseUntil = new Date(Date.now() + 300_000).toISOString(); row.status = 'processing';
    return structuredClone(row);
  });
  if (!job) return { idle: true };
  const update = changes => store(state => {
    const row = state.orders[job.id];
    check(row?.leaseToken === token && Date.parse(row.leaseUntil) > Date.now(), 'sandbox_lease_lost');
    check(sandboxArteloEnabled(env), 'sandbox_supplier_disabled');
    Object.assign(row, changes);
    Object.assign(job, structuredClone(changes));
  });
  const artelo = createSandboxArteloClient(env, request);
  const reference = `GC-SBX-${job.id.replaceAll('-', '')}`;
  try {
    const color = profile || await loadPrintProfile(env.ARTELO_ADOBE_RGB_ICC_PATH);
    const bucket = client.storage.from('artworks');
    const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
    check(uuid.test(job.id) && uuid.test(job.owner) && job.items?.length > 0 && job.items.length <= 50 &&
      job.items.every(item => uuid.test(item.id) && uuid.test(item.artworkId) && uuid.test(item.artworkVersionId) &&
        Number.isInteger(item.quantity) && item.quantity > 0 && item.quantity <= 99) && job.shippingAddress?.country === 'US' &&
      ['name', 'street1', 'city', 'state', 'zipcode'].every(key => typeof job.shippingAddress[key] === 'string' && job.shippingAddress[key].trim()), 'sandbox_order_snapshot_invalid');
    // Validate all purchased personalized masters before exposing any print to Artelo.
    const prepared = [];
    for (const item of job.items) {
      const art = await client.from('artworks').select('id,session_id').eq('id', item.artworkId).eq('session_id', job.owner).single();
      const v = await client.from('artwork_versions').select('*').eq('id', item.artworkVersionId).eq('artwork_id', item.artworkId).single();
      check(!art.error && art.data && !v.error && v.data && v.data.master_storage_path === item.masterStoragePath &&
        v.data.content_hash === item.masterHash && v.data.width_px === item.width && v.data.height_px === item.height,
        'sandbox_purchased_artwork_mismatch');
      const master = await download(bucket, item.masterStoragePath);
      check(sha256(master) === item.masterHash, 'sandbox_master_checksum_failed');
      // Same print-time upscaling as live orders: exact purchased image, 4x, held if it drifts from the preview.
      const upscaling = upscalerConfig(env);
      let upscale = null;
      if (upscaling.enabled) {
        try { upscale = await upscaleMaster(master, upscaling); }
        catch (error) { throw new Error(error instanceof UpscaleFidelityError ? 'sandbox_upscale_changed_artwork' : 'sandbox_upscale_failed'); }
      }
      const scale = upscale ? UPSCALE_SCALE : 1;
      const print = await renderPrintFile(upscale ? upscale.master : master, item.size, color);
      check(print.sourceWidth === item.width * scale && print.sourceHeight === item.height * scale, 'sandbox_master_dimensions_failed');
      const exact = await validatePrintFile(print.bytes, item.size, color);
      check(exact.hash === print.hash && exact.fileSize === print.fileSize && exact.effectivePpi === 300, 'sandbox_print_validation_failed');
      // Also validate the precise central no-mat/pins/assembly/standard frame configuration.
      arteloProductInfo(item.size, item.frame, []);
      const existing = job.files.find(file => file.itemId === item.id);
      check(!existing || (existing.hash === print.hash && existing.artworkVersionId === item.artworkVersionId), 'sandbox_print_snapshot_changed');
      const file = existing || { itemId: item.id, artworkVersionId: item.artworkVersionId, hash: print.hash, fileSize: print.fileSize,
        geometry: print.geometry, sourcePpi: print.sourcePpi / scale, qualityFlags: upscale ? ['ai_upscaled_4x'] : print.qualityFlags,
        ...(upscale ? { upscale: { method: upscale.method, upscaledPixels: [upscale.width, upscale.height], upscaledPpi: print.sourcePpi, fidelity: upscale.fidelity } } : {}),
        storagePath: `goodcompany-sandbox-orders/${job.id}/${item.id}/${print.hash}.pdf`, validation: exact };
      prepared.push({ item, print, file });
    }
    await mkdir(path.join(outputDirectory, job.id), { recursive: true, mode: 0o700 });
    const files = prepared.map(row => row.file);
    await update({ files, reference });
    for (const { item, print, file } of prepared) {
      await writeFile(path.join(outputDirectory, job.id, `${item.id}.pdf`), print.bytes, { mode: 0o600 });
      if (!file.uploadId) {
        check(!file.uploadStartedAt, 'sandbox_upload_ambiguous_no_retry');
        const stored = await bucket.upload(file.storagePath, print.bytes, { contentType: 'application/pdf', upsert: false });
        if (stored.error) check(/already exists|duplicate|resource exists/i.test(stored.error.message), 'sandbox_pdf_storage_failed');
        check((await download(bucket, file.storagePath)).equals(print.bytes), 'sandbox_stored_pdf_checksum_failed');
        const signed = await bucket.createSignedUrl(file.storagePath, 900);
        check(!signed.error && signed.data?.signedUrl, 'sandbox_signed_source_failed');
        file.uploadStartedAt = timestamp(); await update({ files });
        const uploaded = await artelo.upload(signed.data.signedUrl, `GOODCOMPANY-SANDBOX-${job.id}-${item.id}.pdf`);
        check(/^[a-f0-9-]{36}$/i.test(uploaded.id || ''), 'sandbox_upload_response_invalid');
        file.uploadId = uploaded.id; await update({ files });
      }
      const uploaded = await artelo.uploadStatus(file.uploadId);
      if (uploaded.status === 'Pending') {
        await update({ status: 'queued', files, nextAttemptAt: new Date(Date.now() + 30_000).toISOString(), leaseUntil: null, leaseToken: null });
        return { pending: true, orderId: job.id };
      }
      check(uploaded.fileType === 'PDF' && uploaded.size === file.fileSize && (uploaded.id === undefined || uploaded.id === file.uploadId), 'sandbox_supplier_pdf_identity_failed');
      file.supplierDimensions = validateArteloProcessedDimensions(uploaded, printGeometry(item.size));
      const url = new URL(uploaded.url);
      check(url.protocol === 'https:' && !url.username && !url.password, 'sandbox_supplier_original_invalid');
      const original = await request(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
      check(original.ok && Buffer.from(await original.arrayBuffer()).equals(print.bytes), 'sandbox_supplier_original_checksum_failed');
      file.supplierValidated = true; await update({ files });
    }
    const matches = await artelo.find(reference);
    check(matches.length <= 1, 'sandbox_duplicate_supplier_orders');
    let result = matches[0];
    if (!result) {
      check(!job.orderStartedAt, 'sandbox_order_ambiguous_no_retry');
      const address = Object.fromEntries(['name', 'street1', 'street2', 'city', 'state', 'zipcode', 'country'].filter(key => job.shippingAddress[key]).map(key => [key, job.shippingAddress[key]]));
      const payload = { orderId: reference, createdAt: job.createdAt, currency: 'USD', total: 0, customerAddress: address,
        isTestOrder: true, dangerouslySkipDPICheck: false,
        items: prepared.map(({ item, file }) => ({ orderItemId: item.id, quantity: item.quantity, unitPrice: 0,
          productInfo: arteloProductInfo(item.size, item.frame, [arteloDesign(file.uploadId, file.geometry)]) })) };
      // Persist the exact outgoing body before the single, never-retried create.
      check(JSON.parse(JSON.stringify(payload)).isTestOrder === true, 'sandbox_explicit_test_flag_required');
      await update({ orderStartedAt: timestamp(), outgoingPayload: payload, outgoingHash: sha256(JSON.stringify(payload)) });
      result = await artelo.submit(payload);
      check(/^[a-f0-9-]{36}$/i.test(result.id || ''), 'sandbox_order_response_invalid');
      await update({ arteloOrderId: result.id });
    }
    const verified = await artelo.orderStatus(result.id);
    check(verified.id === result.id && verified.orderId === reference && verified.status === 'Ignored' && verified.productionStatus === 'Ignored' &&
      verified.shippingStatus === 'Shipping Pending' && verified.shipments?.length === 0, 'sandbox_order_not_ignored');
    check(verified.orderItems?.length === prepared.length && prepared.every(({ item }) => {
      const row = verified.orderItems.find(row => row.orderItemId === item.id);
      const expected = arteloProductInfo(item.size, item.frame, []);
      return row?.quantity === item.quantity && Object.entries(expected).filter(([key]) => key !== 'designs').every(([key, value]) => row.product?.[key] === value);
    }), 'sandbox_supplier_configuration_mismatch');
    await update({ arteloOrderId: result.id, status: 'ignored', verifiedAt: timestamp(), supplierStatus: verified.status,
      supplierProductionStatus: verified.productionStatus, supplierShippingStatus: verified.shippingStatus,
      dashboardUrl: `https://www.artelo.com/app/orders/${result.id}`, error: null });
    const email = { status: 'disabled', reason: 'legacy_email_replaced_by_durable_outbox' };
    await update({ email, leaseUntil: null, leaseToken: null });
    return { orderId: job.id, arteloOrderId: result.id, status: 'ignored' };
  } catch (error) {
    try { await update({ status: 'held', error: safeError(error), leaseUntil: null, leaseToken: null }); } catch {}
    return { orderId: job.id, held: true, error: safeError(error) };
  }
}
