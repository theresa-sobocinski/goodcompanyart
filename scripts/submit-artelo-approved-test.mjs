import { open, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { validationEnvironment } from './validate-artelo.mjs';
import { appEnvironment, integrationAllowed } from '../environment.mjs';
import { arteloDesign, validateArteloProcessedDimensions } from '../artelo.mjs';
import { arteloProductInfo } from '../artelo-manufacturing.mjs';
import { loadPrintProfile, sha256, validatePrintFile } from '../print-renderer.mjs';

export const TEST_REFERENCE = 'GOODCOMPANY-TEST-001';
export const UPLOAD_ID = 'aa1fa60c-3f05-499e-b373-1497a1764bf5';
const PDF_HASH = '146bf4b351d7a94bdfc25de8904851893753301b50395c8483b4f59530512eb7';
const directory = new URL('../.local/artelo-boop-test/', import.meta.url);
const address = { name: 'Goodcompany API Test Only', street1: '100 Main St', city: 'Miami', state: 'FL', zipcode: '33101', country: 'US' };
const product = () => arteloProductInfo('12 × 16', 'oak', [arteloDesign(UPLOAD_ID, { canvasWidth: 3675, canvasHeight: 4875 })]);
const check = (value, reason) => { if (!value) throw new Error(reason); };
const save = (name, value) => writeFile(new URL(name, directory), JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });

export function validateApprovedTestPayload(payload) {
  // Validate the actual serialized wire body, not merely an upstream flag.
  const order = JSON.parse(payload);
  check(Object.hasOwn(order, 'isTestOrder') && order.isTestOrder === true, 'explicit_test_flag_required');
  check(order.dangerouslySkipDPICheck === false && order.orderId === TEST_REFERENCE && order.currency === 'USD' && order.total === 0,
    'exact_approved_test_order_required');
  check(JSON.stringify(order.customerAddress) === JSON.stringify(address) && order.items?.length === 1 &&
    order.items[0].quantity === 1 && order.items[0].unitPrice === 0 && order.items[0].orderItemId === `${TEST_REFERENCE}-1` &&
    JSON.stringify(order.items[0].productInfo) === JSON.stringify(product()), 'exact_approved_configuration_required');
  check(Object.keys(order).every(key => ['orderId', 'createdAt', 'currency', 'total', 'customerAddress', 'isTestOrder',
    'dangerouslySkipDPICheck', 'items'].includes(key)) && Number.isFinite(Date.parse(order.createdAt)), 'unexpected_order_fields');
  return order;
}

export function createApprovedExistingUploadTestClient(env, approval, persistAttempt, request = globalThis.fetch) {
  let attempted = false;
  let duplicateChecked = false;
  let verified = false;
  let returnedId;
  const guard = () => check(!env.VERCEL_ENV && appEnvironment(env) === 'development' && !integrationAllowed('fulfillment', env) &&
    env.ARTELO_API_KEY && env.ARTELO_APPROVED_EXISTING_TEST_ENABLED === 'true' &&
    approval?.scope === 'one-existing-upload-ignored-test-order' && approval.orderId === TEST_REFERENCE &&
    approval.uploadId === UPLOAD_ID && approval.pdfHash === PDF_HASH && approval.isTestOrder === true &&
    approval.dangerouslySkipDPICheck === false && approval.liveProductionApproved === false && approval.revoked !== true &&
    Number.isFinite(Date.parse(approval.expiresAt)) && Date.parse(approval.expiresAt) > Date.now(), 'local_test_approval_required');
  const call = async (path, body) => {
    guard();
    const response = await request(`https://www.artelo.com/api/open${path}`, { method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${env.ARTELO_API_KEY}`, 'content-type': 'application/json' },
      body, redirect: 'error', signal: AbortSignal.timeout(30_000) });
    check(response.ok, `artelo_http_${response.status}`);
    return response.json();
  };
  return Object.freeze({
    async findReference() {
      duplicateChecked = false;
      const result = await call(`/orders/get?limit=100&name=${encodeURIComponent(TEST_REFERENCE)}`);
      check(Array.isArray(result) && result.length < 100, 'duplicate_lookup_incomplete');
      const matches = result.filter(order => order.orderId === TEST_REFERENCE);
      duplicateChecked = matches.length === 0;
      return matches;
    },
    async verifyUpload(pdf) {
      verified = false;
      check(Buffer.isBuffer(pdf) && sha256(pdf) === PDF_HASH, 'local_pdf_hash_failed');
      const upload = await call(`/uploads/files/get-by-id?id=${UPLOAD_ID}`);
      check(upload.fileType === 'PDF' && upload.size === pdf.length && (upload.id === undefined || upload.id === UPLOAD_ID), 'upload_identity_failed');
      const dimensions = validateArteloProcessedDimensions(upload, { canvasWidth: 3675, canvasHeight: 4875 });
      const url = new URL(upload.url);
      check(url.protocol === 'https:' && !url.username && !url.password, 'upload_original_url_invalid');
      const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
      check(response.ok, 'original_download_failed');
      check(Buffer.from(await response.arrayBuffer()).equals(pdf), 'supplier_original_pdf_changed');
      verified = true;
      return { id: UPLOAD_ID, status: upload.status, fileType: upload.fileType, size: upload.size, dimensions, originalExact: true };
    },
    async submit(order) {
      guard();
      check(!attempted && duplicateChecked && verified, 'submission_already_attempted_or_unverified');
      const body = JSON.stringify(order);
      validateApprovedTestPayload(body);
      attempted = true; // One process, one attempt, including ambiguous failures.
      await persistAttempt({ orderId: TEST_REFERENCE, uploadId: UPLOAD_ID, body, bodyHash: sha256(Buffer.from(body)),
        explicitIsTestOrder: JSON.parse(body).isTestOrder, dangerouslySkipDPICheck: JSON.parse(body).dangerouslySkipDPICheck,
        attemptedAt: new Date().toISOString(), retryAllowed: false });
      // Permission is rechecked after durable recording and just before the wire.
      guard();
      validateApprovedTestPayload(body);
      const result = await call('/orders/create', body);
      check(/^[a-f0-9-]{36}$/i.test(result?.id || ''), 'created_order_id_invalid');
      returnedId = result.id;
      return result;
    },
    orderStatus(id) {
      check(id === returnedId && /^[a-f0-9-]{36}$/i.test(id || ''), 'returned_order_id_required');
      return call(`/orders/get-by-id?orderId=${encodeURIComponent(id)}`);
    },
  });
}

export async function submitApprovedExistingTest() {
  // Never delete or overwrite this file to retry. The provider also requires a
  // unique orderId within the integration; duplicate verification is GET-only.
  try {
    await readFile(new URL('approved-submission-attempt.json', directory));
    throw new Error('durable_attempt_exists_no_resubmission');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const env = await validationEnvironment();
  const pdf = await readFile(new URL('GOODCOMPANY-TEST-BOOP-12x16.pdf', directory));
  const validation = await validatePrintFile(pdf, '12 × 16', await loadPrintProfile());
  check(validation.hash === PDF_HASH && validation.fileSize === 4720525 && validation.effectivePpi === 300, 'strict_local_pdf_failed');
  const approval = { scope: 'one-existing-upload-ignored-test-order', approvedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(), orderId: TEST_REFERENCE, uploadId: UPLOAD_ID, pdfHash: PDF_HASH,
    isTestOrder: true, dangerouslySkipDPICheck: false, liveProductionApproved: false,
    authorization: 'Owner explicitly approved exactly one API test order, existing upload, synthetic Miami address; no live order or DPI bypass.' };
  await save('approved-existing-test-permission.json', approval);
  const client = createApprovedExistingUploadTestClient({ ...env, ARTELO_APPROVED_EXISTING_TEST_ENABLED: 'true' }, approval, async attempt => {
    const file = await open(new URL('approved-submission-attempt.json', directory), 'wx', 0o600);
    try { await file.writeFile(JSON.stringify(attempt, null, 2) + '\n'); await file.sync(); } finally { await file.close(); }
  });
  const prior = await client.findReference();
  check(prior.length === 0, 'existing_order_no_create');
  const upload = await client.verifyUpload(pdf);
  const order = { orderId: TEST_REFERENCE, createdAt: new Date().toISOString(), currency: 'USD', total: 0,
    customerAddress: address, isTestOrder: true, dangerouslySkipDPICheck: false,
    items: [{ orderItemId: `${TEST_REFERENCE}-1`, quantity: 1, unitPrice: 0, productInfo: product() }] };
  validateApprovedTestPayload(JSON.stringify(order));
  await save('approved-outgoing-order.json', order);
  const created = await client.submit(order);
  await save('approved-create-response.json', created);
  const retrieved = await client.orderStatus(created.id);
  await save('approved-retrieved-order.json', retrieved);
  const matches = await client.findReference();
  const item = retrieved.orderItems?.[0];
  const expected = product();
  const configurationMatched = retrieved.orderItems?.length === 1 && item.quantity === 1 && item.orderItemId === `${TEST_REFERENCE}-1` &&
    Object.entries(expected).filter(([key]) => key !== 'designs').every(([key, value]) => item.product?.[key] === value);
  const report = { recordedAt: new Date().toISOString(), reference: TEST_REFERENCE, arteloOrderId: created.id,
    createStatus: created.status, retrievedStatus: retrieved.status, productionStatus: retrieved.productionStatus,
    shippingStatus: retrieved.shippingStatus, shipments: retrieved.shipments,
    ignoredVerified: created.status === 'Ignored' && retrieved.status === 'Ignored',
    configurationMatched, retrievedItemProduct: item?.product, upload, localPdf: validation,
    outgoingTestFlagVerified: true, outgoingDpiSkip: false,
    noShippingInitiated: retrieved.shippingStatus === 'Shipping Pending' && retrieved.shipments?.length === 0,
    noManufacturingInitiated: retrieved.status === 'Ignored' && retrieved.productionStatus === 'Ignored',
    billingEvidence: { testOrderContract: 'Artelo documents isTestOrder=true as not billed, manufactured or shipped.', details: retrieved.details,
      independentLedgerVerified: false },
    duplicatePrevention: { priorExactMatches: prior.length, finalExactMatches: matches.length,
      soleOrderIdMatches: matches.length === 1 && matches[0].id === created.id, durableAttempt: true,
      exclusiveCreate: true, automaticRetries: 0, stableProviderUniqueReference: TEST_REFERENCE },
    noDuplicateUpload: true, customerEmailProvided: false, customerEmailsSentByApplication: false,
    liveFulfillmentEnabled: integrationAllowed('fulfillment', env), deployed: false, pushed: false,
    artworkAssociation: 'Exact uploaded PDF verified before submission and its imageId/placement explicitly recorded in outgoing productInfo; inspect saved order/dashboard for returned design evidence.' };
  await save('approved-test-results.json', report);
  check(report.ignoredVerified && report.configurationMatched && report.noShippingInitiated && report.noManufacturingInitiated &&
    report.duplicatePrevention.soleOrderIdMatches, 'post_submission_verification_failed_see_saved_results');
  console.log(JSON.stringify(report, null, 2));
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.slice(2).join(' ') !== '--allow-exactly-one-ignored-test-order') {
    console.error('Explicit one-order permission required.'); process.exitCode = 1;
  } else submitApprovedExistingTest().catch(error => {
    console.error(JSON.stringify({ result: 'stopped_no_retry', error: /^(artelo_http_\d+|[a-z_]+)$/.test(error.message) ? error.message : 'request_or_validation_failed' }));
    process.exitCode = 1;
  });
}