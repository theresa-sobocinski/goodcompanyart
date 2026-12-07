let checkoutBusy = false;
let returnHandled = false;
let orderGeneration = 0;
let orderTimer;
const orderUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const orderText = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const orderMoney = cents => Number.isSafeInteger(cents) && cents >= 0 ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100) : 'Pending';
const orderLabel = value => typeof value === 'string' ? value.replace(/_/g, ' ') : 'Pending';

function cancelOrderView() {
  orderGeneration++;
  clearTimeout(orderTimer);
}

function renderOrder(gallery, order, message, { retry = false, error = false } = {}) {
  const id = orderUuid.test(order?.id || '') ? order.id : null;
  const paid = order?.paymentStatus === 'paid';
  const imageUrl = value => {
    if (typeof value !== 'string') return '';
    if (/^data:image\/(png|jpeg|webp);base64,/i.test(value)) return value;
    try { const url = new URL(value, location.origin); return url.protocol === 'https:' || (url.origin === location.origin && url.protocol === location.protocol) ? url.href : ''; } catch { return ''; }
  };
  const items = Array.isArray(order?.items) ? order.items : [];
  const shipping = order?.shippingAddress;
  const address = shipping?.address || shipping;
  const addressLines = address && typeof address === 'object' ? [shipping.name, address.line1, address.line2, address.city, address.state, address.postalCode || address.postal_code, address.country].filter(value => typeof value === 'string' && value.trim()) : [];
  const support = typeof order?.supportEmail === 'string' && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(order.supportEmail) ? order.supportEmail : null;
  gallery.showOrder(`<section class="section commerce-order" aria-labelledby="orderTitle"><div class="crumb"><button class="link" data-home>Home</button> / Order status</div><h1 id="orderTitle">${paid ? 'Payment confirmed' : 'Your order status'}</h1><p role="${error ? 'alert' : 'status'}" aria-live="polite">${orderText(message)}</p>${order ? `<h2>${order.orderNumber ? `Order ${orderText(order.orderNumber)}` : 'Order details'}</h2><dl class="commerce-order-status"><div><dt>Payment</dt><dd>${orderText(orderLabel(order.paymentStatus))}</dd></div><div><dt>Fulfillment</dt><dd>${orderText(orderLabel(order.fulfillmentStatus))}</dd></div></dl><p class="small">Payment confirmation is not a shipment confirmation. Fulfillment and address eligibility are verified by the server.</p><div class="commerce-order-items">${items.map(item => {
    const src = imageUrl(item.previewUrl);
    const dimensions = [item.printWidthInches, item.printHeightInches].every(value => typeof value === 'number' && Number.isFinite(value) && value > 0) ? `${item.printWidthInches} × ${item.printHeightInches} inches` : null;
    return `<article class="commerce-order-item">${src ? `<img src="${orderText(src)}" alt="${orderText(item.designName || 'Purchased artwork')} preview">` : '<div class="cart-preview-missing">Preview unavailable</div>'}<div><h3>${orderText(item.designName || 'Purchased artwork')}</h3><p>${orderText(item.petName || 'Your pet')} · ${orderText(item.frame)} · ${orderText(item.size)}</p>${dimensions ? `<p class="small">Print: ${orderText(dimensions)}</p>` : ''}<p>Quantity: ${Number.isSafeInteger(item.quantity) && item.quantity > 0 ? item.quantity : 'Pending'} · Unit price: ${orderMoney(item.unitPriceCents)}</p><p>Line total: ${orderMoney(item.linePayableCents)}</p></div></article>`;
  }).join('')}</div><div class="commerce-order-grid"><div class="commerce-totals">${[['Subtotal', order.subtotalCents], ['Discount', order.discountCents], ['Shipping', order.shippingCents], ['Tax', order.taxCents], ['Total', order.totalCents]].map(([label, value]) => `<div class="totalrow"><span>${label}</span><strong>${label === 'Discount' && Number.isSafeInteger(value) && value > 0 ? '−' : ''}${orderMoney(value)}</strong></div>`).join('')}</div><div><h3>Shipping destination</h3>${addressLines.length ? `<address>${addressLines.map(orderText).join('<br>')}</address>` : '<p>Shipping address pending verification.</p>'}<p>Production estimate: ${orderText(order.productionEstimate || 'Not yet provided')}</p><p>Delivery estimate: ${orderText(order.deliveryEstimate || 'Not yet provided')}</p></div></div>` : ''}${id ? `<p><a class="link" data-order-link href="/?order=${encodeURIComponent(id)}">Return to this order</a></p><p class="small">Save this link. Access requires this browser’s authorized guest cookie or your linked account; the link alone does not grant access.</p>` : ''}${support ? `<p>Need help? <a class="link" href="mailto:${orderText(encodeURIComponent(support))}">${orderText(support)}</a></p>` : '<p class="small">Support contact details have not yet been provided.</p>'}${retry ? '<button class="outline" data-order-retry>Retry order status</button>' : ''}<button class="outline" data-gallery>Return to my gallery</button></section>`);
}

async function checkoutApi(path, body) {
  const response = await fetch(path, { method: body ? 'POST' : 'GET', credentials: 'same-origin',
    headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let result;
  try { result = await response.json(); }
  catch {
    const error = new Error('Unable to complete checkout. Please try again.');
    error.status = response.status;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(result.error || 'Unable to complete checkout.');
    error.status = response.status; error.code = result.code;
    throw error;
  }
  return result;
}

async function startCheckout(store = window.goodcompanyStore) {
  const gallery = window.goodcompanyGallery;
  if (!store || !gallery || checkoutBusy) return;
  checkoutBusy = true;
  const generation = gallery.ownerGeneration();
  const button = document.getElementById('goCheckout');
  if (button) button.disabled = true;
  try {
    await gallery.ready;
    if (gallery.savingBlocked?.()) throw new Error('Retry saving your bag before checkout.');
    await gallery.flushCart();
    if (generation !== gallery.ownerGeneration()) throw new Error('Your account changed. Review your bag before checkout.');
    const body = gallery.checkoutBody();
    await gallery.track('begin_checkout');
    if (generation !== gallery.ownerGeneration()) throw new Error('Your account changed. Review your bag before checkout.');
    // Backend snapshots retained artwork, quantities, prices and discounts.
    // A retry without a cart change reuses this checkout UUID.
    const result = await checkoutApi('/api/create-checkout-session', body);
    if (generation !== gallery.ownerGeneration()) throw new Error('Your account changed. Review your bag before checkout.');
    if (typeof result.url !== 'string' || !result.url.startsWith('https://checkout.stripe.com/')) {
      throw new Error('Stripe returned an invalid Checkout URL.');
    }
    window.location.assign(result.url);
  } catch (error) {
    void gallery.track('checkout_failed');
    if (error.code === 'revision_conflict') await gallery.refreshCart().catch(() => {});
    store.toast(error.message || 'Unable to start checkout.');
  } finally {
    checkoutBusy = false;
    store.renderCart();
  }
}

async function handleCheckoutReturn(store = window.goodcompanyStore) {
  if (returnHandled || !store || !window.goodcompanyGallery) return;
  const params = new URLSearchParams(window.location.search);
  const outcome = params.get('checkout');
  const requestedOrder = params.get('order');
  if (!['success', 'cancel'].includes(outcome) && !requestedOrder) return;
  returnHandled = true;
  const gallery = window.goodcompanyGallery;
  const generation = ++orderGeneration;
  const owner = gallery.ownerGeneration();
  const active = () => generation === orderGeneration && owner === gallery.ownerGeneration();
  const cleanReturnUrl = () => {
    params.delete('checkout'); params.delete('session_id');
    const query = params.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  };
  if (outcome === 'cancel' && !requestedOrder) {
    await gallery.track('checkout_abandoned');
    if (!active()) return;
    store.toast('Checkout canceled. Your bag is ready.');
    cleanReturnUrl();
    return;
  }
  const sessionId = params.get('session_id');
  if (requestedOrder && !orderUuid.test(requestedOrder)) { renderOrder(gallery, null, 'This order link is invalid. Open the original order link or use your authorized account.', { error: true }); return; }
  if (!requestedOrder && !sessionId) { renderOrder(gallery, null, 'We could not verify this payment. Your bag is saved.', { error: true }); return; }
  let lastOrder = null;
  let attempts = 0;
  const poll = async () => {
    if (!active()) return;
    attempts++;
    let recorded = false;
    let terminal = false;
    try {
      const result = await checkoutApi(requestedOrder ? `/api/orders/${encodeURIComponent(requestedOrder)}` : `/api/checkout-session?session_id=${encodeURIComponent(sessionId)}`);
      if (!active()) return;
      if (result.sandbox === true) {
        const paid = result.webhookConfirmed === true && result.paymentStatus === 'paid';
        gallery.showOrder(`<section class="section"><h1>${paid ? 'Test payment confirmed' : 'Test payment status'}</h1><p role="status">${paid ? 'Stripe sandbox payment and signed webhook confirmed.' : 'Waiting for Stripe’s signed webhook to confirm this test payment.'}</p><p>No real money, print order, or shipment. Your test bag is kept for further testing.</p><button class="outline" data-gallery>Return to my gallery</button></section>`);
        if (paid || ['failed', 'expired'].includes(result.paymentStatus)) { cleanReturnUrl(); return; }
        if (attempts < 10) orderTimer = setTimeout(() => void poll(), 3000);
        return;
      }
      const order = result.order || (requestedOrder && orderUuid.test(result.id || '') ? result : null);
      lastOrder = order || lastOrder;
      const paymentStatus = order?.paymentStatus || result.paymentStatus;
      terminal = ['failed', 'unpaid_failed', 'canceled', 'expired', 'refunded', 'partially_refunded', 'disputed'].includes(paymentStatus) || ['failed', 'canceled', 'expired', 'refunded', 'disputed'].includes(result.orderStatus);
      recorded = !terminal && (order ? order.paymentStatus === 'paid' : ['paid', 'fulfilled', 'processing', 'completed'].includes(result.orderStatus));
      let message;
      if (recorded) {
        // Only the server/webhook removes purchased quantities, never this page.
        await gallery.refreshCart().catch(() => {});
        if (!active()) return;
        store.toast('Payment confirmed. Your order is recorded.');
        message = 'Payment confirmed. Your order is recorded. Check the fulfillment status below for progress.';
        if (orderUuid.test(order?.id || '')) params.set('order', order.id);
        cleanReturnUrl();
      } else if (terminal) {
        message = `Payment status: ${orderLabel(paymentStatus || result.orderStatus)}. Your bag has not been changed by this page.`;
      } else if (paymentStatus === 'paid') {
        store.toast('Payment confirmed. Your order is still being recorded.');
        message = 'Payment confirmed. Your order is still being recorded. Your bag is saved.';
      } else {
        store.toast('Payment is still processing. Your bag is saved.');
        message = 'Payment is still processing. Your bag is saved. We are waiting for server confirmation.';
      }
      renderOrder(gallery, lastOrder, message, { retry: !recorded && !terminal && attempts >= 10 });
    } catch (error) {
      if (!active()) return;
      recorded = false;
      terminal = [401, 403, 404].includes(error.status);
      store.toast('We could not verify this payment yet. Your bag is saved.');
      // Do not retain a prior snapshot if authorization is denied.
      renderOrder(gallery, terminal ? null : lastOrder, terminal ? 'This order is unavailable to this browser. Use the original authorized guest browser or sign in to the linked account.' : 'We could not load your order yet. Your bag is saved.', { error: true, retry: !terminal && attempts >= 10 });
    }
    if (active() && !recorded && !terminal && attempts < 10) orderTimer = setTimeout(() => void poll(), 2000);
  };
  renderOrder(gallery, null, 'Loading your authorized order…');
  await poll();
}

document.addEventListener('click', event => {
  if (!event.target.closest('[data-order-retry]')) return;
  cancelOrderView(); returnHandled = false;
  void handleCheckoutReturn();
});

window.goodcompanyStripe = { startCheckout, handleCheckoutReturn, cancelOrderView };
// No gallery -> Stripe -> gallery readiness cycle; support either script order.
if (window.goodcompanyGallery?.ready) {
  window.goodcompanyStripe.ready = window.goodcompanyGallery.ready.then(() => handleCheckoutReturn());
} else {
  window.goodcompanyStripe.ready = Promise.resolve();
}
