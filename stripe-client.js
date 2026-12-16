let checkoutBusy = false;
let returnHandled = false;
let orderGeneration = 0;
let orderTimer;
const orderUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const orderText = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const orderMoney = cents => Number.isSafeInteger(cents) && cents >= 0 ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100) : 'Pending';
const orderLabel = value => typeof value === 'string' ? value.replace(/_/g, ' ') : 'Pending';
const orderConfirmationToken = () => new URLSearchParams(location.hash.slice(1)).get('confirmation');

function emailDeliveryMessage(status) {
  if (status === 'delivered') return 'Delivery confirmed: your confirmation email has been delivered.';
  if (['accepted', 'sent'].includes(status)) return 'Your confirmation email was accepted by our email provider. Delivery is not yet confirmed.';
  if (['queued', 'running'].includes(status)) return 'Your confirmation email is pending. Your payment is confirmed; you do not need to pay again.';
  if (status === 'retry') return 'We’re retrying your confirmation email. Your payment is confirmed; you do not need to pay again.';
  if (['review', 'failed', 'bounced', 'complained', 'suppressed', 'disabled'].includes(status)) return 'We’re unable to confirm email delivery. Your payment is confirmed and your order is saved. You do not need to pay again; contact support if you need help.';
  return null;
}

function cancelOrderView() {
  orderGeneration++;
  clearTimeout(orderTimer);
}

function renderOrder(gallery, order, message, { error = false, sandbox = false } = {}) {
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
  const text = value => typeof value === 'string' ? value.trim() : '';
  const locality = address ? [text(address.city), [text(address.state), text(address.postalCode || address.postal_code)].filter(Boolean).join(' ')].filter(Boolean).join(', ') : '';
  let country = text(address?.country);
  try { if (/^[A-Z]{2}$/.test(country)) country = new Intl.DisplayNames(['en'], { type: 'region' }).of(country); } catch {}
  const addressLines = address && typeof address === 'object' ? [text(shipping.name), text(address.line1), text(address.line2), locality, country].filter(Boolean) : [];
  const support = typeof order?.supportEmail === 'string' && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(order.supportEmail) ? order.supportEmail : null;
  sandbox = sandbox || order?.sandbox === true;
  const status = order?.fulfillmentStatus;
  const stage = !paid || sandbox ? 0 : ['shipped', 'delivered'].includes(status) ? 3 : status === 'in_production' ? 2 : ['preparing', 'ready', 'submitting', 'submitted', 'supplier_review'].includes(status) ? 1 : 0;
  const icon = path => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  const check = icon('<path d="m5 12 4 4 10-10"/>');
  const icons = [check, icon('<rect x="4" y="3" width="16" height="18" rx="1"/><path d="m4 16 5-5 4 4 3-3 4 4"/><circle cx="15" cy="8" r="1"/>'), icon('<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 5v10l9 5 9-5V8M12 13v10M7 6l9 5"/>'), icon('<path d="M3 5h11v12H3zM14 9h4l3 4v4h-7"/><circle cx="7" cy="18" r="2"/><circle cx="18" cy="18" r="2"/>')];
  const date = Number.isFinite(Date.parse(order?.createdAt)) ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(order.createdAt)) : null;
  const emailSent = ['sent', 'delivered'].includes(order?.confirmationEmailStatus) && typeof order?.email === 'string' && order.email.trim();
  const frames = window.goodcompanyCatalog?.frameLabels || { oak: 'Natural oak', black: 'Black oak', white: 'White oak', dark: 'Dark oak', 'metal-white': 'White metal', 'metal-black': 'Black metal', 'metal-silver': 'Silver metal', 'metal-gold': 'Gold metal' };
  const held = paid && ['awaiting_review', 'held', 'failed', 'canceled'].includes(status);
  gallery.showOrder(`<section class="section commerce-order" aria-labelledby="orderTitle">${sandbox ? '<p class="commerce-test-note" role="note"><strong>Test order</strong> — Stripe sandbox payment. No real charge, manufacturing or shipping. Your test bag is retained.</p>' : ''}<div class="commerce-confirmation-layout"><div class="commerce-confirmation-details"><header class="commerce-confirmation-heading">${paid ? `<span class="commerce-success">${check}</span>` : ''}<div><h1 id="orderTitle">${paid ? 'Thank you for your order!' : 'Your order confirmation'}</h1><p>${paid ? sandbox ? 'Your test payment is confirmed. This order will not enter production or ship.' : "Your personalized artwork is being prepared. We'll email you with updates as your order moves to production and ships." : orderText(message)}</p>${id ? `<p class="commerce-order-meta">${order?.orderNumber ? `<span>Order #${orderText(order.orderNumber)}</span>` : ''}${date ? `<span>Placed ${orderText(date)}</span>` : ''}</p>` : ''}</div></header>${paid ? `<ol class="commerce-progress" aria-label="Order progress">${['Order confirmed', 'Preparing artwork', 'In production', 'Shipped'].map((label, index) => `<li class="${index <= stage ? 'is-complete' : ''}" ${index === stage ? 'aria-current="step"' : ''}><span class="commerce-progress-icon">${index <= stage ? check : icons[index]}</span><span>${label}</span><span class="sr-only">${index < stage ? 'Completed' : index === stage ? 'Current stage' : 'Not yet confirmed'}</span></li>`).join('')}</ol>` : ''}${held ? '<p class="commerce-confirmation-notice" role="status">Your payment is confirmed. Your order needs attention before it can move forward; our team will review it. You do not need to pay again.</p>' : ''}${paid && error ? `<p class="commerce-confirmation-notice" role="status">${orderText(message)}</p>` : ''}${emailSent ? `<section class="commerce-email-notice">${icon('<rect x="3" y="5" width="18" height="14" rx="1"/><path d="m3 6 9 7 9-7"/>')}<div><h2>We've sent you a confirmation email</h2><p>Your receipt and order details have been sent to ${orderText(order.email)}.</p></div></section>` : ''}${paid && order?.confirmationEmailStatus === 'failed' ? '<p class="commerce-confirmation-notice" role="status">Your payment is confirmed, but we couldn’t send your confirmation email. Your order is saved.</p>' : ''}${order ? `<section class="commerce-shipping">${icon('<path d="M20 10c0 6-8 11-8 11S4 16 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>')}<div><h2>Shipping address</h2>${addressLines.length ? `<address>${addressLines.map(orderText).join('<br>')}</address>` : '<p>Your shipping address is being confirmed.</p>'}${support ? `<p class="small">Need to update your address? <a class="link" href="mailto:${orderText(support)}">Contact us</a></p>` : ''}</div></section>` : ''}<button class="primary commerce-continue" data-order-continue>Continue shopping</button></div>${order ? `<aside class="commerce-order-summary" aria-labelledby="orderSummaryTitle"><h2 id="orderSummaryTitle">Order summary</h2><div class="commerce-order-items">${items.map(item => {
    const src = imageUrl(item.previewUrl);
    const frameClass = Object.hasOwn(frames, item.frame) ? item.frame : 'commerce-neutral';
    return `<article class="commerce-order-item">${src ? `<div class="commerce-order-thumbnail"><div class="frame ${frameClass}"><img src="${orderText(src)}" alt="${orderText(item.designName || 'Purchased artwork')} personalized artwork"></div></div>` : '<div class="cart-preview-missing">Preview unavailable</div>'}<div><div class="commerce-order-item-heading"><h3>${orderText(item.designName || 'Personalized artwork')}</h3><span>${orderMoney(item.linePayableCents)}</span></div><p>${orderText(item.size)} in · ${orderText(frames[item.frame] || item.frameFinish || item.frame)}</p><p>Qty: ${Number.isSafeInteger(item.quantity) && item.quantity > 0 ? item.quantity : 'Pending'}</p>${item.digitalAddon ? '<p class="commerce-digital-addon">Digital artwork included</p>' : ''}${item.quantity > 1 && Number.isSafeInteger(item.unitPriceCents) ? `<p class="small">${orderMoney(item.unitPriceCents)} each</p>` : ''}</div></article>`;
  }).join('')}</div><div class="commerce-totals">${[['Subtotal', order.subtotalCents], ...(order.discountCents > 0 ? [['Discount', order.discountCents]] : []), ['Shipping', order.shippingCents], ['Tax', order.taxCents], ['Total', order.totalCents]].map(([label, value]) => `<div class="totalrow"><span>${label}</span><strong>${label === 'Discount' ? '−' : ''}${orderMoney(value)}</strong></div>`).join('')}</div></aside>` : ''}</div></section>`);
  const deliveryMessage = paid && emailDeliveryMessage(order?.confirmationEmailDeliveryStatus);
  if (deliveryMessage) document.querySelector('.commerce-confirmation-heading')?.insertAdjacentHTML('afterend',
    `<p class="commerce-email-status" role="status">${orderText(deliveryMessage)}</p>`);
  if (paid && !sandbox && ['disabled', 'suppressed', 'failed', 'bounced', 'complained', 'review'].includes(order?.confirmationEmailDeliveryStatus)) {
    const introduction = document.querySelector('.commerce-confirmation-heading h1 + p');
    if (introduction) introduction.textContent = 'Your payment is confirmed and your order is saved. Check your order progress below.';
  }
  const rows = document.querySelectorAll('.commerce-order-item');
  items.forEach((item, index) => {
    if (!paid || !id || item.digitalAddon !== true || !Number.isSafeInteger(item.digitalAddonPriceCents)
      || item.digitalAddonPriceCents <= 0 || !orderUuid.test(item.artworkVersionId || '') || sandbox) return;
    const markup = item.digitalReady === true && orderConfirmationToken()
      ? `<button type="button" data-order-download="${orderText(item.artworkVersionId)}" data-order-id="${orderText(id)}">Download digital artwork</button><p class="commerce-download-status" role="status"></p>`
      : `<p class="commerce-digital-access">${orderConfirmationToken() ? 'Your digital artwork is not available yet. Check your order link again later.' : 'Open the secure order link in your confirmation email to access your digital artwork.'}</p>`;
    rows[index]?.querySelector('.commerce-digital-addon')?.insertAdjacentHTML('afterend', markup);
  });
  // Fragment-only selector contains no storage path and does not auto-download.
  const selectedDigital = new URLSearchParams(location.hash.slice(1)).get('digitalVersion');
  if (orderUuid.test(selectedDigital || '')) {
    const selected = Array.from(document.querySelectorAll('[data-order-download]')).find(button => button.dataset.orderDownload.toLowerCase() === selectedDigital.toLowerCase());
    selected?.scrollIntoView({ block: 'center' });
    selected?.focus({ preventScroll: true });
  }
}

async function downloadOrderArtwork(button) {
  const orderId = button.dataset.orderId, versionId = button.dataset.orderDownload;
  const token = orderConfirmationToken();
  if (button.disabled || !token || !orderUuid.test(orderId || '') || !orderUuid.test(versionId || '')) return;
  const generation = orderGeneration;
  const notice = button.parentElement.querySelector('.commerce-download-status');
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.textContent = 'Preparing your download…';
  if (notice) notice.textContent = 'Preparing your download…';
  let objectUrl;
  let failed = false;
  try {
    const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/digital/${encodeURIComponent(versionId)}`, {
      credentials: 'same-origin', cache: 'no-store', headers: { 'x-order-confirmation-token': token } });
    if (!response.ok) throw new Error('download_unavailable');
    const blob = await response.blob();
    const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[blob.type];
    if (!blob.size || !extension) throw new Error('download_unavailable');
    if (generation !== orderGeneration || !button.isConnected) return;
    objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl; link.download = `companion-piece-artwork.${extension}`;
    document.body.append(link); link.click(); link.remove();
    if (notice) notice.textContent = 'Your download is ready.';
  } catch {
    failed = true;
    if (notice && button.isConnected) notice.textContent = 'Your download is temporarily unavailable. Your payment is confirmed; reopen your secure email link or contact support.';
  } finally {
    if (objectUrl) setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    button.disabled = false;
    button.removeAttribute('aria-busy');
    button.textContent = failed ? 'Try download again' : 'Download digital artwork';
  }
}

async function checkoutApi(path, body, token) {
  const response = await fetch(path, { method: body ? 'POST' : 'GET', credentials: 'same-origin',
    headers: { 'content-type': 'application/json', ...(token ? { 'x-order-confirmation-token': token } : {}) }, body: body ? JSON.stringify(body) : undefined });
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
  const confirmation = new URLSearchParams(window.location.hash.slice(1)).get('confirmation');
  if (!['success', 'cancel'].includes(outcome) && !requestedOrder) return;
  returnHandled = true;
  const gallery = window.goodcompanyGallery;
  window.goodcompanyAnalytics?.sensitive();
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
      const result = await checkoutApi(requestedOrder ? `/api/orders/${encodeURIComponent(requestedOrder)}` : `/api/checkout-session?session_id=${encodeURIComponent(sessionId)}`, undefined, requestedOrder ? confirmation : null);
      if (!active()) return;
      const order = result.order || (requestedOrder && orderUuid.test(result.id || '') ? result : null);
      lastOrder = order || lastOrder;
      const paymentStatus = order?.paymentStatus || result.paymentStatus;
      terminal = ['failed', 'unpaid_failed', 'canceled', 'expired', 'refunded', 'partially_refunded', 'disputed'].includes(paymentStatus) || ['failed', 'canceled', 'expired', 'refunded', 'disputed'].includes(result.orderStatus);
      recorded = !terminal && (order ? order.paymentStatus === 'paid' : ['paid', 'fulfilled', 'processing', 'completed'].includes(result.orderStatus));
      let message;
      if (recorded) {
        // Only the server/webhook removes purchased quantities, never this page.
        if (result.sandbox !== true && order?.sandbox !== true) await gallery.refreshCart().catch(() => {});
        if (!active()) return;
        if (attempts === 1) store.toast('Payment confirmed. Your order is recorded.');
        message = 'Payment confirmed. Your order is recorded. Check the fulfillment status below for progress.';
        // Retain the owned Checkout return until the signed webhook records the
        // payment, so a refresh cannot lose independently verified Stripe proof.
        if (result.paymentRecorded !== false && (result.sandbox !== true || result.webhookConfirmed !== false)) {
          if (orderUuid.test(order?.id || '')) params.set('order', order.id);
          cleanReturnUrl();
        }
      } else if (terminal) {
        message = `Payment status: ${orderLabel(paymentStatus || result.orderStatus)}. Your bag has not been changed by this page.`;
      } else if (paymentStatus === 'paid') {
        store.toast('Payment confirmed. Your order is still being recorded.');
        message = 'Payment confirmed. Your order is still being recorded. Your bag is saved.';
      } else {
        store.toast('Payment is still processing. Your bag is saved.');
        message = 'Payment is still processing. Your bag is saved. We are waiting for server confirmation.';
      }
      renderOrder(gallery, lastOrder, message, { sandbox: result.sandbox === true });
    } catch (error) {
      if (!active()) return;
      recorded = false;
      terminal = [401, 403, 404].includes(error.status);
      const previouslyPaid = lastOrder?.paymentStatus === 'paid';
      // Do not retain a prior snapshot if authorization is denied.
      renderOrder(gallery, terminal ? null : lastOrder, terminal ? 'This order is unavailable. Open the confirmation email link or use your authorized checkout browser.' : previouslyPaid ? 'Your payment is confirmed. Order updates are temporarily unavailable; your order is saved.' : 'We could not load your order yet. Your bag is saved. Refresh this page to check again.', { error: true });
    }
    if (active() && !terminal && attempts < (recorded ? 30 : 10) && !['shipped', 'delivered', 'awaiting_review', 'failed', 'canceled'].includes(lastOrder?.fulfillmentStatus)) orderTimer = setTimeout(() => void poll(), recorded ? 5000 : 2000);
  };
  renderOrder(gallery, null, 'Loading your authorized order…');
  await poll();
}

document.addEventListener('click', event => {
  const download = event.target.closest('[data-order-download]');
  if (download) { void downloadOrderArtwork(download); return; }
  if (event.target.closest('[data-order-continue]')) {
    cancelOrderView();
    window.location.assign('/?collection=All');
    return;
  }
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
