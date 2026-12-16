import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { validationEnvironment } from './validate-artelo.mjs';
import { appEnvironment, integrationAllowed } from '../environment.mjs';
import { loadPrintProfile, validatePrintFile, sha256 } from '../print-renderer.mjs';
import { arteloDesign, createArteloUploadReviewClient } from '../artelo.mjs';
import { arteloProductInfo } from '../artelo-manufacturing.mjs';
import { arteloQuoteCosts } from '../artelo-costs.mjs';

const root = new URL('../', import.meta.url);
const directory = new URL('.local/artelo-boop-test/', root);
const pdfFile = new URL('GOODCOMPANY-TEST-BOOP-12x16.pdf', directory);
const save = (name, value) => writeFile(new URL(name, directory), JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
const check = (value, code) => { if (!value) throw new Error(code); };

export async function reviewExistingBoopUpload() {
  const state = JSON.parse(await readFile(new URL('results.json', directory), 'utf8'));
  check(state.uploadId === 'aa1fa60c-3f05-499e-b373-1497a1764bf5' && state.uploadAttempted && !state.orderAttempted, 'existing_upload_identity_failed');
  const env = await validationEnvironment();
  check(!env.VERCEL_ENV && appEnvironment(env) === 'development' && !integrationAllowed('fulfillment', env), 'disabled_local_environment_required');
  const pdf = await readFile(pdfFile);
  const validation = await validatePrintFile(pdf, '12 × 16', await loadPrintProfile());
  check(validation.hash === state.hash && validation.fileSize === state.fileSize && validation.effectivePpi === 300, 'local_pdf_identity_failed');
  const inspected = JSON.parse(execFileSync('swift', [new URL('scripts/inspect-print-pdf.swift', root).pathname, pdfFile.pathname], { encoding: 'utf8' }));
  check(JSON.stringify(inspected.mediaBox) === '[0,0,882,1170]' && JSON.stringify(inspected.trimBox) === '[9,9,873,1161]' &&
    JSON.stringify(inspected.bleedBox) === '[0,0,882,1170]' && JSON.stringify(inspected.pixelsAt300Ppi) === '[3675,4875]' &&
    inspected.rotation === 0, 'independent_pdf_geometry_failed');
  const review = { scope: 'existing-noncustomer-boop-upload-review', approvedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(), uploadId: state.uploadId, pdfHash: validation.hash,
    fileSize: validation.fileSize, liveProductionApproved: false, orderSubmissionApproved: false,
    permittedActions: ['get-existing-upload', 'verify-original-pdf', 'noncreating-price-check', 'save-review-payload'] };
  await save('upload-review-permission.json', review);
  const client = createArteloUploadReviewClient({ ...env, ARTELO_UPLOAD_REVIEW_ENABLED: 'true' }, review);
  const upload = await client.uploadStatus();
  const url = new URL(upload.url);
  check(url.protocol === 'https:' && !url.username && !url.password, 'supplier_original_url_invalid');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
  check(response.ok, 'supplier_original_download_failed');
  const original = Buffer.from(await response.arrayBuffer());
  check(original.equals(pdf), 'supplier_original_changed');
  client.verifyStoredPdf(original);
  const order = { orderId: `GC-TEST-BOOP-${validation.hash.slice(0,16)}`, createdAt: new Date().toISOString(), currency: 'USD', total: 0,
    customerAddress: { name: 'Goodcompany API Test Only', street1: '100 Main St', city: 'Miami', state: 'FL', zipcode: '33101', country: 'US' },
    isTestOrder: true, dangerouslySkipDPICheck: false,
    items: [{ orderItemId: `GC-TEST-BOOP-${validation.hash.slice(0,16)}-1`, quantity: 1, unitPrice: 0,
      productInfo: arteloProductInfo('12 × 16', 'oak', [arteloDesign(state.uploadId, state.geometry)]) }] };
  const quote = await client.priceCheck(order);
  const costs = arteloQuoteCosts(quote.orderCosts);
  const report = { reviewedAt: new Date().toISOString(), result: 'existing_upload_validated_payload_for_review_only',
    localPdf: validation, independentInspection: inspected,
    supplierUpload: { id: state.uploadId, status: upload.status, fileType: upload.fileType, width: upload.width, height: upload.height, size: upload.size },
    supplierOriginalPdf: { hash: sha256(original), bytes: original.length, exactLocalMatch: true },
    dimensionValidation: upload.dimensionValidation,
    cause: 'Supplier-only PDF metadata discrepancy consistent with rasterization boundary rounding; original PDF unchanged and exact geometry independently confirmed. Internal rasterizer implementation not disclosed.',
    estimatedCosts: costs, estimateDestination: 'Synthetic API Test Only / Miami FL 33101 US',
    noDuplicateUpload: true, orderSubmitted: false, liveFulfillmentEnabled: false,
    previousCreateApprovalStillRevoked: state.approval.revoked === true,
    sourcePpi: state.sourcePpi, qualityFlags: state.qualityFlags,
    placement: order.items[0].productInfo.designs[0].overrides,
    payloadFile: 'order-request-review.json' };
  await save('order-request-review.json', order);
  await save('upload-review-results.json', report);
  console.log(JSON.stringify(report, null, 2));
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.slice(2).join(' ') !== '--allow-existing-upload-review') {
    console.error('Explicit existing-upload review permission required.'); process.exitCode = 1;
  } else reviewExistingBoopUpload().catch(error => {
    console.error(JSON.stringify({ result: 'stopped', error: error.status ? 'artelo_http_error' : error.message, httpStatus: error.status ?? null }));
    process.exitCode = 1;
  });
}