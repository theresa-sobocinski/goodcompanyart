import { createHash } from 'node:crypto';
import { appEnvironment, EnvironmentError, integrationAllowed } from './environment.mjs';
import { supplierTrackingConfiguration } from './supplier-lifecycle.mjs';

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

export function createArteloClient(key, request = networkFetch) {
  if (!integrationAllowed('artelo') && !injectedTestAllowed(request)) return createMockArteloClient();
  async function call(path, payload) {
    // Recheck every call, including uploads and reconciliation, even for direct imports.
    if (!integrationAllowed('artelo') && !injectedTestAllowed(request)) throw new EnvironmentError();
    if (!key) throw new EnvironmentError();
    const response = await request(apiBase + path, {
      method: payload ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: payload ? JSON.stringify(payload) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new ArteloError(response.status, Number(response.headers.get('retry-after')) || 0,
      response.headers.get('x-request-id'));
    return response.json();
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
