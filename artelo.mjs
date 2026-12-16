import { createHash } from 'node:crypto';
import { appEnvironment, EnvironmentError, integrationAllowed } from './environment.mjs';
import { supplierTrackingConfiguration } from './supplier-lifecycle.mjs';
import { arteloProductInfo } from './artelo-manufacturing.mjs';

const apiBase = 'https://www.artelo.com/api/open';
const networkFetch = globalThis.fetch;

function injectedTestAllowed(request) {
  return request !== networkFetch && !process.env.VERCEL_ENV &&
    (appEnvironment() === 'test' || (!process.env.APP_ENV && Boolean(process.env.NODE_TEST_CONTEXT)));
}

export function createMockArteloClient() {
  const id = (kind, value) => `mock-artelo-${kind}-${createHash('sha256').update(String(value)).digest('hex').slice(0, 24)}`;
  const orders = new Map();
  return {
    mock: true,
    async upload(url, name) { return { id: id('upload', JSON.stringify([url, name])), status: 'Success', mock: true }; },
    async uploadStatus(uploadId) {
      if (!/^mock-artelo-upload-[a-f0-9]{24}$/.test(uploadId)) throw new EnvironmentError();
      return { id: uploadId, status: 'Success', mock: true };
    },
    async orderStatus(orderId) {
      if (!orders.has(orderId)) throw new EnvironmentError();
      return { ...orders.get(orderId) };
    },
    async submit(order) {
      const result = { id: id('order', order.orderId), orderId: order.orderId, status: 'Received', mock: true, isTestOrder: true };
      orders.set(result.id, result);
      return { ...result };
    },
  };
}

export class ArteloError extends Error {
  constructor(status, retryAfter, requestId) {
    super(`artelo_http_${status}`);
    this.status = status;
    this.retryAfter = retryAfter;
    this.requestId = requestId;
  }
}

async function arteloRequest(key, path, payload, request) {
  if (!key) throw new EnvironmentError();
  const response = await request(apiBase + path, {
    method: payload === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new ArteloError(response.status, Number(response.headers.get('retry-after')) || 0,
    response.headers.get('x-request-id'));
  return response.json();
}

// Separate local-only permission for real, non-mutating API validation. It does
// not grant manufacturing permission and exposes no arbitrary path/order/upload API.
export function createArteloValidationClient(env = process.env, request = networkFetch) {
  const allowed = () => !env.VERCEL_ENV && appEnvironment(env) === 'development' &&
    env.ARTELO_READ_ONLY_VALIDATION_ENABLED === 'true' && Boolean(env.ARTELO_API_KEY);
  const call = (path, payload) => {
    if (!allowed()) throw new EnvironmentError();
    return arteloRequest(env.ARTELO_API_KEY, path, payload, request);
  };
  return Object.freeze({
    authenticate: () => call('/authentication/check'),
    catalog: () => call('/catalog/get'),
    productCosts: options => call('/catalog/get-costs', options),
    // Documented estimate only: does not create even a test order.
    priceCheck: estimate => call('/orders/price-check', estimate),
  });
}

export function createArteloClient(key, request = networkFetch) {
  if (!integrationAllowed('artelo') && !injectedTestAllowed(request)) return createMockArteloClient();
  async function call(path, payload) {
    // Recheck every call, including uploads and reconciliation, even for direct imports.
    if (!integrationAllowed('artelo') && !injectedTestAllowed(request)) throw new EnvironmentError();
    return arteloRequest(key, path, payload, request);
  }

  return {
    upload: (url, name) => call('/uploads/files/create', { imageUrl: url, name }),
    uploadStatus: id => call(`/uploads/files/get-by-id?id=${encodeURIComponent(id)}`),
    orderStatus: id => call(`/orders/get-by-id?orderId=${encodeURIComponent(id)}`),
    async submit(order, reconcile) {
      if (reconcile) {
        const candidates = await call(`/orders/get?limit=10&name=${encodeURIComponent(order.orderId)}`);
        if (!Array.isArray(candidates)) throw new Error('artelo_unexpected_order_list');
        const existing = candidates.find(candidate => candidate.orderId === order.orderId);
        if (existing) return existing;
      }
      // Artelo enforces uniqueness for the orderId on this integration. Retries keep it.
      return call('/orders/create', order);
    },
  };
}

export function arteloDesign(imageId, geometry) {
  return { imageId, overrides: { x: 0, y: 0, rotation: 0, width: geometry.canvasWidth, height: geometry.canvasHeight } };
}

// Supplier-only metadata comparison. PDF import raster boundaries can round by
// one pixel although the stored PDF/page/image is unchanged. Never use this for
// local masters or validatePrintFile(), and never change placement dimensions.
export function validateArteloProcessedDimensions(upload, geometry) {
  const expected = { width: geometry?.canvasWidth, height: geometry?.canvasHeight };
  if (upload?.status !== 'Success' || !['PDF', 'PNG', 'JPG', 'JPEG', 'TIFF'].includes(upload.fileType) ||
      ![upload.width, upload.height, expected.width, expected.height].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error('supplier_processed_dimensions_invalid');
  }
  const tolerance = upload.fileType === 'PDF' ? 1 : 0;
  const delta = { width: upload.width - expected.width, height: upload.height - expected.height };
  if (Math.abs(delta.width) > tolerance || Math.abs(delta.height) > tolerance) {
    throw new Error('supplier_processed_dimensions_failed');
  }
  return { expected, actual: { width: upload.width, height: upload.height }, delta,
    tolerance, exact: delta.width === 0 && delta.height === 0,
    reason: tolerance ? 'artelo_pdf_rasterization_boundary_rounding' : 'exact_raster_dimensions' };
}

// Existing-upload review permission has no upload, submit, or production methods.
// It cannot revive a revoked create-order approval from a previous run.
export function createArteloUploadReviewClient(env, review, request = networkFetch) {
  let processed;
  let originalVerified = false;
  const guard = () => {
    if (env.VERCEL_ENV || appEnvironment(env) !== 'development' || integrationAllowed('fulfillment', env) ||
        !env.ARTELO_API_KEY || env.ARTELO_UPLOAD_REVIEW_ENABLED !== 'true' ||
        review?.scope !== 'existing-noncustomer-boop-upload-review' || review.liveProductionApproved !== false ||
        review.orderSubmissionApproved !== false || review.revoked === true ||
        !/^[a-f0-9-]{36}$/i.test(review.uploadId || '') || !/^[a-f0-9]{64}$/.test(review.pdfHash || '') ||
        !Number.isSafeInteger(review.fileSize) || review.fileSize <= 0 ||
        !Number.isFinite(Date.parse(review.expiresAt)) || Date.parse(review.expiresAt) <= Date.now()) throw new EnvironmentError();
  };
  const call = (path, payload) => { guard(); return arteloRequest(env.ARTELO_API_KEY, path, payload, request); };
  return Object.freeze({
    async uploadStatus() {
      processed = undefined;
      originalVerified = false;
      const result = await call(`/uploads/files/get-by-id?id=${encodeURIComponent(review.uploadId)}`);
      if ((result.id !== undefined && result.id !== review.uploadId) || result.fileType !== 'PDF' || result.size !== review.fileSize) {
        throw new Error('supplier_pdf_identity_failed');
      }
      processed = validateArteloProcessedDimensions(result, { canvasWidth: 3675, canvasHeight: 4875 });
      return { ...result, dimensionValidation: processed };
    },
    verifyStoredPdf(bytes) {
      guard();
      originalVerified = false;
      if (!processed || !Buffer.isBuffer(bytes) || bytes.length !== review.fileSize ||
          createHash('sha256').update(bytes).digest('hex') !== review.pdfHash) throw new Error('supplier_original_pdf_checksum_failed');
      originalVerified = true;
    },
    priceCheck(order) {
      guard();
      const expected = arteloProductInfo('12 × 16', 'oak', [arteloDesign(review.uploadId, { canvasWidth: 3675, canvasHeight: 4875 })]);
      if (!processed || !originalVerified || order?.orderId !== `GC-TEST-BOOP-${review.pdfHash.slice(0,16)}` ||
          order.isTestOrder !== true || order.dangerouslySkipDPICheck !== false || order.currency !== 'USD' || order.total !== 0 ||
          order.items?.length !== 1 || order.items[0].quantity !== 1 || order.items[0].unitPrice !== 0 ||
          JSON.stringify(order.items[0].productInfo) !== JSON.stringify(expected)) throw new EnvironmentError();
      return call('/orders/price-check', order);
    },
  });
}

// One explicitly approved, non-customer local API test. This does not use or
// relax the paid/live worker gates, and exposes no production action endpoints.
export function createArteloTestOrderClient(env, approval, request = networkFetch) {
  let uploadAttempted = false;
  let orderAttempted = false;
  let imageId;
  let verifiedImageId;
  const guard = () => {
    if (env.VERCEL_ENV || appEnvironment(env) !== 'development' ||
        integrationAllowed('fulfillment', env) || !env.ARTELO_API_KEY ||
        env.ARTELO_TEST_ORDER_ENABLED !== 'true' ||
        approval?.scope !== 'one-ignored-noncustomer-boop-api-test' ||
        approval.revoked === true ||
        approval.liveProductionApproved !== false || approval.physicalQaApproved !== false ||
        approval.isTestOrder !== true || approval.dangerouslySkipDPICheck !== false ||
        approval.filename !== 'GOODCOMPANY-TEST-BOOP-12x16.pdf' ||
        !/^[a-f0-9]{64}$/.test(approval.pdfHash || '') ||
        !/^GC-TEST-BOOP-[a-f0-9]{16}$/.test(approval.orderId || '') ||
        Date.parse(approval.expiresAt) <= Date.now() || !Number.isFinite(Date.parse(approval.expiresAt))) throw new EnvironmentError();
  };
  const call = (path, payload) => { guard(); return arteloRequest(env.ARTELO_API_KEY, path, payload, request); };
  return Object.freeze({
    authenticate: () => call('/authentication/check'),
    async upload(url, hash) {
      guard();
      const source = new URL(url);
      if (uploadAttempted || hash !== approval.pdfHash || source.protocol !== 'https:' ||
          source.origin !== approval.sourceOrigin || !source.pathname.includes(approval.storagePath)) throw new EnvironmentError();
      uploadAttempted = true; // Never blindly repeat an ambiguous write.
      const result = await call('/uploads/files/create', { imageUrl: url, name: approval.filename });
      if (!/^[a-f0-9-]{36}$/i.test(result?.id || '')) throw new Error('invalid_test_upload_id');
      imageId = result.id;
      return result;
    },
    async uploadStatus(id) {
      if (!imageId || id !== imageId) throw new EnvironmentError();
      verifiedImageId = undefined;
      const result = await call(`/uploads/files/get-by-id?id=${encodeURIComponent(id)}`);
      if (result?.status === 'Success' && (result.id === undefined || result.id === id)) {
        validateArteloProcessedDimensions(result, { canvasWidth: 3675, canvasHeight: 4875 });
        verifiedImageId = id;
      }
      return result;
    },
    priceCheck(order) { validateOrder(order); return call('/orders/price-check', order); },
    async submit(order) {
      validateOrder(order);
      if (orderAttempted) throw new EnvironmentError();
      orderAttempted = true;
      return call('/orders/create', order);
    },
    orderStatus: id => { if (!/^[a-f0-9-]{36}$/i.test(id || '')) throw new EnvironmentError(); return call(`/orders/get-by-id?orderId=${encodeURIComponent(id)}`); },
  });
  function validateOrder(order) {
    guard();
    const item = order?.items?.[0];
    const expected = arteloProductInfo('12 × 16', 'oak', [arteloDesign(imageId, { canvasWidth: 3675, canvasHeight: 4875 })]);
    if (!verifiedImageId || order?.orderId !== approval.orderId || order.isTestOrder !== true ||
        order.dangerouslySkipDPICheck !== false || order.currency !== 'USD' || order.total !== 0 ||
        order.items?.length !== 1 || item.quantity !== 1 || item.unitPrice !== 0 ||
        JSON.stringify(item.productInfo) !== JSON.stringify(expected)) throw new EnvironmentError();
  }
}

// Deliberately has no upload/create/send-to-production/cancel methods.
export function createArteloStatusClient(env=process.env, request=networkFetch) {
  return { async orderStatus(id) {
    if (!supplierTrackingConfiguration(env).enabled || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new EnvironmentError();
    const response = await request(apiBase+'/orders/get-by-id?orderId='+encodeURIComponent(id),{
      method:'GET',headers:{authorization:`Bearer ${env.ARTELO_API_KEY}`},redirect:'error',signal:AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new ArteloError(response.status,Number(response.headers.get('retry-after')) || 0,response.headers.get('x-request-id'));
    return response.json();
  } };
}
