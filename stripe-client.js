let checkoutBusy = false;
let returnHandled = false;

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
  const button = document.getElementById('goCheckout');
  if (button) button.disabled = true;
  try {
    await gallery.ready;
    if (gallery.savingBlocked?.()) throw new Error('Retry saving your bag before checkout.');
    await gallery.flushCart();
    const body = gallery.checkoutBody();
    await gallery.track('begin_checkout');
    // Backend snapshots retained artwork, quantities, prices and discounts.
    // A retry without a cart change reuses this checkout UUID.
    const result = await checkoutApi('/api/create-checkout-session', body);
    if (typeof result.url !== 'string' || !result.url.startsWith('https://checkout.stripe.com/')) {
      throw new Error('Stripe returned an invalid Checkout URL.');
    }
    window.location.assign(result.url);
  } catch (error) {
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
  if (!['success', 'cancel'].includes(outcome)) return;
  returnHandled = true;
  const gallery = window.goodcompanyGallery;
  const cleanReturnUrl = () => {
    params.delete('checkout'); params.delete('session_id');
    const query = params.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
  };
  if (outcome === 'cancel') {
    await gallery.track('checkout_abandoned');
    store.toast('Checkout canceled. Your bag is ready.');
    cleanReturnUrl();
    return;
  }
  const sessionId = params.get('session_id');
  if (!sessionId) { store.toast('We could not verify this payment. Your bag is saved.'); return; }
  let attempts = 0;
  const poll = async () => {
    attempts++;
    let recorded = false;
    try {
      const result = await checkoutApi(`/api/checkout-session?session_id=${encodeURIComponent(sessionId)}`);
      recorded = ['paid', 'fulfilled', 'processing', 'completed'].includes(result.orderStatus);
      if (recorded) {
        // The current server order status, not the return URL, confirms fulfillment.
        // Only server/webhook processing may remove purchased selections.
        await gallery.refreshCart();
        store.toast('Payment confirmed. Your order is recorded.');
        cleanReturnUrl();
      } else if (result.paymentStatus === 'paid') {
        store.toast('Payment confirmed. Your order is still being recorded.');
      } else {
        store.toast('Payment is still processing. Your bag is saved.');
      }
    } catch {
      recorded = false;
      store.toast('We could not verify this payment yet. Your bag is saved.');
    }
    if (!recorded && attempts < 10) setTimeout(() => void poll(), 2000);
  };
  await poll();
}

window.goodcompanyStripe = { startCheckout, handleCheckoutReturn };
// No gallery -> Stripe -> gallery readiness cycle; support either script order.
if (window.goodcompanyGallery?.ready) {
  window.goodcompanyStripe.ready = window.goodcompanyGallery.ready.then(() => handleCheckoutReturn());
} else {
  window.goodcompanyStripe.ready = Promise.resolve();
}
