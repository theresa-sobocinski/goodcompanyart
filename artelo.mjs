const apiBase = 'https://www.artelo.com/api/open';

export class ArteloError extends Error {
  constructor(status, retryAfter, requestId) {
    super(`artelo_http_${status}`);
    this.status = status;
    this.retryAfter = retryAfter;
    this.requestId = requestId;
  }
}

export function createArteloClient(key, request = fetch) {
  async function call(path, payload) {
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
