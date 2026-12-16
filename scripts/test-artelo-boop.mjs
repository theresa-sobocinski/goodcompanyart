import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import { validationEnvironment } from './validate-artelo.mjs';
import { appEnvironment, assertSupabaseEnvironment, integrationAllowed } from '../environment.mjs';
import { loadPrintProfile, renderPrintFile, validatePrintFile, sha256 } from '../print-renderer.mjs';
import { PRINT_SPEC } from '../print-spec.mjs';
import { arteloProductInfo } from '../artelo-manufacturing.mjs';
import { arteloDesign, createArteloTestOrderClient, validateArteloProcessedDimensions, ArteloError } from '../artelo.mjs';
import { arteloQuoteCosts } from '../artelo-costs.mjs';

const root = new URL('../', import.meta.url);
const directory = new URL('.local/artelo-boop-test/', root);
const filename = 'GOODCOMPANY-TEST-BOOP-12x16.pdf';
const stateFile = new URL('results.json', directory);
const save = async state => writeFile(stateFile, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
const requireValid = (value, code) => { if (!value) throw new Error(code); };

export async function prepareBoopTest() {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    const prior = JSON.parse(await readFile(stateFile, 'utf8'));
    requireValid(!prior.uploadAttempted && !prior.orderAttempted, 'prior_attempt_requires_reconciliation_no_reset');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const original = await readFile(new URL('public/artwork/boop-example-v1.png', root));
  // setup-boop reencodes the reference as PNG for the public sample. Compare
  // decoded pixels, not PNG compression/metadata bytes, to prove provenance.
  const reference = await readFile(new URL('Boop-Reference.png', root));
  const samplePixels = await sharp(original).raw().toBuffer();
  const referencePixels = await sharp(reference).raw().toBuffer();
  requireValid(samplePixels.equals(referencePixels), 'noncustomer_reference_identity_failed');
  const profile = await loadPrintProfile();
  const rendered = await renderPrintFile(original, '12 × 16', profile);
  requireValid(rendered.effectivePpi === 300, 'output_ppi_failed');
  await writeFile(new URL('BOOP-ORIGINAL.png', directory), original, { mode: 0o600 });
  await writeFile(new URL(filename, directory), rendered.bytes, { mode: 0o600 });
  // Proof is extracted from the exact final PDF, not independently rerendered.
  const text = rendered.bytes.toString('latin1');
  const object = rendered.bytes.indexOf('5 0 obj\n');
  const header = text.slice(object).match(/^5 0 obj\n[^\n]+ \/Length (\d+) >>\nstream\n/);
  const jpeg = rendered.bytes.subarray(object + header[0].length, object + header[0].length + Number(header[1]));
  const g = rendered.geometry;
  const insetX = g.left + 75, insetY = g.top + 75;
  const overlay = Buffer.from(`<svg width="${g.canvasWidth}" height="${g.canvasHeight}"><rect x="${g.left}" y="${g.top}" width="${g.trimWidth}" height="${g.trimHeight}" fill="none" stroke="#d62728" stroke-width="5"/><rect x="${insetX}" y="${insetY}" width="${g.trimWidth-150}" height="${g.trimHeight-150}" fill="none" stroke="#1676c5" stroke-width="5" stroke-dasharray="24 16"/></svg>`);
  const proof = await sharp(jpeg).withIccProfile('srgb').composite([{ input: overlay }]).png().toBuffer();
  await sharp(proof).resize({ width: 980 }).png().toFile(new URL('BOOP-SAFE-AREA-PROOF.png', directory).pathname);
  const { bytes, ...metrics } = rendered;
  const state = { preparedAt: new Date().toISOString(), source: 'existing public non-customer Boop reference; no customer data',
    originalHash: sha256(original), originalFileSize: original.length, ...metrics, profile: PRINT_SPEC.profile,
    profileHash: sha256(profile.bytes), profileFileSize: profile.bytes.length,
    configuration: arteloProductInfo('12 × 16', 'oak'),
    technicalValidation: 'passed', composition: { crop: 'none added; original bottom muzzle crop retained',
      safeMarginInches: 0.25, bleedInches: 0.125, notes: 'Both eyes and central nose inside safe area. Original ear/body edge content may be covered by frame lip; exact physical lip unverified.' },
    liveProductionApproved: false, physicalQaApproved: false, uploadAttempted: false, orderAttempted: false };
  await save(state);
  console.log(JSON.stringify(state, null, 2));
  return state;
}

export async function runBoopTest() {
  let state = JSON.parse(await readFile(stateFile, 'utf8'));
  let storage;
  let storagePath;
  try {
    const env = await validationEnvironment();
    requireValid(!env.VERCEL_ENV && appEnvironment(env) === 'development' && !integrationAllowed('fulfillment', env), 'disabled_local_environment_required');
    requireValid(!state.uploadAttempted && !state.orderAttempted, 'prior_attempt_requires_reconciliation_no_retry');
    assertSupabaseEnvironment(env);
    const pdf = await readFile(new URL(filename, directory));
    const profile = await loadPrintProfile();
    const valid = await validatePrintFile(pdf, '12 × 16', profile);
    requireValid(valid.hash === state.hash && valid.effectivePpi === 300, 'pdf_identity_failed');
    requireValid(env.SUPABASE_URL && (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY), 'source_storage_unavailable');
    const id = `GC-TEST-BOOP-${state.hash.slice(0,16)}`;
    storagePath = `goodcompany-api-tests/${id}/${filename}`;
    const approval = { scope: 'one-ignored-noncustomer-boop-api-test', approvedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3600_000).toISOString(), orderId: id, filename, pdfHash: state.hash,
      sourceOrigin: new URL(env.SUPABASE_URL).origin, storagePath,
      isTestOrder: true, dangerouslySkipDPICheck: false, liveProductionApproved: false, physicalQaApproved: false,
      review: 'API import/configuration test only; low_native_detail acknowledged, no physical sharpness/color/frame-lip approval',
      quantity: 1, configuration: state.configuration };
    await writeFile(new URL('test-only-approval.json', directory), JSON.stringify(approval, null, 2) + '\n', { mode: 0o600 });
    state.approval = approval; await save(state);
    const client = createArteloTestOrderClient({ ...env, ARTELO_TEST_ORDER_ENABLED: 'true' }, approval);
    requireValid((await client.authenticate()).success === true, 'artelo_authentication_failed');
    storage = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY,
      { auth: { persistSession: false, autoRefreshToken: false } }).storage.from('artworks');
    const upload = await storage.upload(storagePath, pdf, { contentType: 'application/pdf', upsert: false });
    requireValid(!upload.error, 'test_source_storage_upload_failed');
    const signed = await storage.createSignedUrl(storagePath, 900);
    requireValid(!signed.error && signed.data?.signedUrl, 'test_source_signed_url_failed');
    const fetched = await fetch(signed.data.signedUrl, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
    requireValid(fetched.ok && sha256(Buffer.from(await fetched.arrayBuffer())) === state.hash, 'exact_https_pdf_failed');
    state.uploadAttempted = true; state.uploadStartedAt = new Date().toISOString(); await save(state);
    const result = await client.upload(signed.data.signedUrl, state.hash);
    state.uploadId = result.id; state.uploadStatus = result.status; await save(state);
    let status = await client.uploadStatus(result.id);
    // Bounded GET-only processing checks, never repeat the upload write.
    for (let check = 0; status.status === 'Pending' && check < 30; check++) {
      await pause(2000);
      status = await client.uploadStatus(result.id);
    }
    state.uploadStatus = status.status;
    state.uploadMetadata = Object.fromEntries(['id','status','fileType','width','height','size'].filter(k => status[k] !== undefined).map(k => [k,status[k]]));
    await save(state);
    requireValid(status.status === 'Success', 'upload_not_success_stop_for_reconciliation');
    requireValid(status.id === undefined || status.id === result.id, 'supplier_upload_identity_failed');
    state.dimensionValidation = validateArteloProcessedDimensions(status, state.geometry);
    state.imageId = result.id;
    const order = { orderId: id, createdAt: new Date().toISOString(), currency: 'USD', total: 0,
      customerAddress: { name: 'Goodcompany API Test Only', street1: '100 Main St', city: 'Miami', state: 'FL', zipcode: '33101', country: 'US' },
      isTestOrder: true, dangerouslySkipDPICheck: false,
      items: [{ orderItemId: `${id}-1`, quantity: 1, unitPrice: 0,
        productInfo: arteloProductInfo('12 × 16', 'oak', [arteloDesign(result.id, state.geometry)]) }] };
    const quote = await client.priceCheck(order);
    state.estimatedCosts = arteloQuoteCosts(quote.orderCosts); await save(state);
    await writeFile(new URL('order-request.json', directory), JSON.stringify(order, null, 2) + '\n', { mode: 0o600 });
    state.orderAttempted = true; state.orderStartedAt = new Date().toISOString(); await save(state);
    const created = await client.submit(order);
    state.arteloOrderId = created.id; state.orderStatus = created.status; await save(state);
    requireValid(created.orderId === id && created.status === 'Ignored', 'created_order_not_ignored');
    const confirmed = await client.orderStatus(created.id);
    requireValid(confirmed.id === created.id && confirmed.orderId === id && confirmed.status === 'Ignored', 'retrieved_order_not_ignored');
    state.orderStatus = confirmed.status; state.productionStatus = confirmed.productionStatus;
    state.completedAt = new Date().toISOString(); state.result = 'verified_ignored_test_order';
    state.orderSummary = { id: confirmed.id, orderId: confirmed.orderId, status: confirmed.status, details: confirmed.details,
      orderItems: confirmed.orderItems?.map(({ id, quantity, product, productionStatus }) => ({ id, quantity, product, productionStatus })) };
    await save(state); console.log(JSON.stringify(state, null, 2));
  } catch (error) {
    state.result = 'stopped'; state.stopReason = error instanceof ArteloError ? 'artelo_http_error' : error.message;
    state.httpStatus = error.status ?? null; await save(state);
    console.log(JSON.stringify({ result: state.result, stopReason: state.stopReason, httpStatus: state.httpStatus,
      uploadId: state.uploadId ?? null, arteloOrderId: state.arteloOrderId ?? null }));
    throw new Error('test_stopped_see_results');
  } finally {
    if (storage && storagePath && state.uploadStatus === 'Success') {
      const removed = await storage.remove([storagePath]); state.temporarySourceRemoved = !removed.error; await save(state);
    }
  }
  return state;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const action = process.argv.slice(2);
  const work = action.length === 1 && action[0] === '--prepare' ? prepareBoopTest :
    action.length === 1 && action[0] === '--allow-one-ignored-test-order' ? runBoopTest : null;
  if (!work) { console.error('Explicit prepare or one-test-order permission required.'); process.exitCode = 1; }
  else work().catch(() => { console.error('Stopped; inspect local results. No automatic write retry.'); process.exitCode = 1; });
}