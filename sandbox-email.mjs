import { appEnvironment, stripeReady, assertSupabaseEnvironment } from './environment.mjs';
import { communicationsPolicy, communicationsRpc } from './customer-communications.mjs';
import { confirmationEmailDelivery } from './order-confirmation.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const marker = 'goodcompany-local-sandbox';
const check = value => { if (!value) throw new Error('sandbox_email_evidence_invalid'); };

/** Separate opt-in: never enables Artelo, live money or hosted deployments. */
export function sandboxEmailEnabled(env = process.env) {
  let local = false;
  try { const url = new URL(env.APP_URL); local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash; } catch {}
  return local && !env.VERCEL_ENV && ['development', 'test'].includes(appEnvironment(env))
    && env.SANDBOX_EMAIL_MODE === 'local-sandbox-email' && env.STRIPE_SANDBOX_TEST_MODE === 'true'
    && stripeReady(env) && /^(sk|rk)_test_\S+$/.test(env.STRIPE_SECRET_KEY || '')
    && env.STRIPE_ALLOW_LIVE_PAYMENTS !== 'true' && env.FULFILLMENT_MODE !== 'live'
    && env.PRODUCTION_FULFILLMENT_ENABLED !== 'true' && env.ARTELO_MODE !== 'live'
    && env.ARTELO_PHYSICAL_QA_APPROVED !== 'true' && env.COMMUNICATIONS_MODE === 'sandbox';
}

/** Pure evidence gate; only retrieved Stripe objects are accepted by the caller. */
export function sandboxEmailEvidence(receipt, remote, payment, proof) {
  check(proof.signatureVerified === true && /^[a-f0-9]{64}$/.test(proof.rawHash || ''));
  check(UUID.test(receipt.orderId || '') && UUID.test(receipt.owner || '') && /^cs_test_[a-zA-Z0-9]+$/.test(receipt.id || '')
    && Number.isSafeInteger(receipt.expectedCents) && receipt.expectedCents > 0 && receipt.expectedCents <= 100000 && receipt.currency === 'usd');
  check(remote.id === receipt.id && remote.livemode === false && remote.payment_status === 'paid'
    && remote.amount_total === receipt.expectedCents && remote.currency === receipt.currency
    && remote.client_reference_id === receipt.orderId && remote.metadata?.storefront === marker
    && remote.metadata?.owner === receipt.owner && remote.metadata?.goodcompany_order_id === receipt.orderId
    && remote.metadata?.no_fulfillment === 'true' && /^pi_[a-zA-Z0-9]+$/.test(remote.payment_intent || ''));
  check(payment.id === remote.payment_intent && payment.livemode === false && payment.status === 'succeeded'
    && payment.amount === receipt.expectedCents && payment.amount_received === receipt.expectedCents && payment.currency === receipt.currency
    && payment.metadata?.storefront === marker && payment.metadata?.goodcompany_order_id === receipt.orderId
    && payment.metadata?.no_fulfillment === 'true');
  check(Array.isArray(receipt.items) && receipt.items.length > 0 && receipt.items.length <= 50
    && receipt.items.every(item => UUID.test(item.id || '') && UUID.test(item.artworkId || '') && UUID.test(item.artworkVersionId || '')
      && Number.isSafeInteger(item.quantity) && item.quantity > 0 && item.quantity <= 99
      && Number.isSafeInteger(item.unitPriceCents) && item.unitPriceCents > 0 && typeof item.digitalAddon === 'boolean'));
}

/** Durable enqueue only. No provider request, print job or financial mutation. */
export async function enqueueSandboxEmail({ client, env = process.env, receipt, remote, payment, proof, event }) {
  if (!sandboxEmailEnabled(env)) return { status: 'disabled', reason: 'sandbox_email_disabled' };
  sandboxEmailEvidence(receipt, remote, payment, proof);
  const recipient = remote.customer_details?.email || remote.customer_email;
  if (!env.SANDBOX_CONFIRMATION_EMAIL || env.RESEND_TEST_RECIPIENT !== env.SANDBOX_CONFIRMATION_EMAIL
    || recipient !== env.SANDBOX_CONFIRMATION_EMAIL || !communicationsPolicy(env, recipient, false)) {
    return { status: 'suppressed', reason: 'sandbox_email_recipient_not_approved' };
  }
  if (!client) throw new Error('sandbox_email_client_required');
  assertSupabaseEnvironment(env);
  check(event.livemode === false && ['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)
    && /^evt_[a-zA-Z0-9_]+$/.test(event.id || '') && event.data?.object?.id === receipt.id && event.data.object.livemode === false);
  const items = receipt.items.map(item => Object.fromEntries(['id', 'artworkId', 'artworkVersionId', 'designName', 'productId', 'petName',
    'size', 'frame', 'quantity', 'digitalAddon', 'digitalAddonPriceCents', 'unitPriceCents', 'discountCents', 'linePayableCents']
    .filter(key => item[key] !== undefined).map(key => [key, item[key]])));
  const shipping = remote.collected_information?.shipping_details || remote.shipping_details;
  const address = shipping?.address;
  const emailData = { sandbox: true, orderNumber: `GC-${receipt.orderId.slice(0, 8).toUpperCase()}`,
    createdAt: receipt.createdAt, items, currency: receipt.currency, totalCents: receipt.expectedCents,
    subtotalCents: receipt.subtotalCents, discountCents: receipt.discountCents,
    shippingCents: remote.total_details?.amount_shipping ?? remote.shipping_cost?.amount_total ?? receipt.shippingCents,
    taxCents: remote.total_details?.amount_tax ?? 0, shipments: [],
    shippingAddress: address ? { name: shipping.name, line1: address.line1, line2: address.line2 || null,
      city: address.city, state: address.state, postalCode: address.postal_code, country: address.country } : null };
  check(Number.isFinite(Date.parse(emailData.createdAt)));
  const result = await communicationsRpc(client, 'communications_record_sandbox', {
    order_uuid: receipt.orderId, owner_uuid: receipt.owner, session_id: receipt.id, intent_id: payment.id,
    event_id: event.id, body_hash: proof.rawHash, recipient_email: recipient, snapshot: emailData,
    integration: 'local-sandbox-email', send_live: false, signature_verified: true,
  });
  const job = Array.isArray(result) ? result[0] : result;
  check(UUID.test(job?.id || '') && job.sandbox_order_id === receipt.orderId && job.order_id == null
    && job.livemode === false && job.template_version === 3 && job.kind === 'confirmation');
  return { jobId: job.id, status: job.status, durable: true };
}

/** Read only provider evidence for the UI; never expose a job or recipient. */
export async function sandboxEmailStatus(client, orderId, reference) {
  if (!client || !reference?.jobId) return null;
  const result = await client.from('customer_communication_jobs').select('status,provider_id')
    .eq('id', reference.jobId).eq('sandbox_order_id', orderId).eq('livemode', false).maybeSingle();
  if (result.error) throw new Error('sandbox_email_status_unavailable');
  let delivery = confirmationEmailDelivery(result.data);
  try {
    const actual = await client.from('customer_communication_jobs').select('status,accepted_at,delivered_at')
      .eq('id', reference.jobId).eq('sandbox_order_id', orderId).eq('livemode', false).maybeSingle();
    if (!actual.error && actual.data) delivery = confirmationEmailDelivery(actual.data);
  } catch {}
  return result.data ? { ...result.data, ...delivery } : null;
}

/** Bounded recovery of signed local receipts; enqueue, never send inline. */
export async function runSandboxEmailOnce({ client, stripe, store, env = process.env } = {}) {
  if (!sandboxEmailEnabled(env)) return { disabled: true };
  if (!client || !stripe || !store) throw new Error('sandbox_email_dependencies_required');
  return store(async state => {
    const receipt = Object.values(state.checkouts || {}).find(row => row.status === 'paid' && !row.email?.durable
      && Object.values(state.events || {}).some(e => e.sessionId === row.id && e.signatureVerified === true
        && ['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(e.type)));
    if (!receipt) return { idle: true };
    const [id, evidence] = Object.entries(state.events).find(([, e]) => e.sessionId === receipt.id && e.signatureVerified === true
      && ['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(e.type));
    const remote = await stripe.checkout.sessions.retrieve(receipt.id);
    const payment = await stripe.paymentIntents.retrieve(remote.payment_intent);
    receipt.email = await enqueueSandboxEmail({ client, env, receipt, remote, payment,
      proof: { signatureVerified: true, rawHash: evidence.rawHash }, event: { id, type: evidence.type, livemode: false, data: { object: remote } } });
    return { orderId: receipt.orderId, ...receipt.email };
  });
}