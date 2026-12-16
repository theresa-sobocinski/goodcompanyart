import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { confirmationLink } from './order-confirmation.mjs';
import { renderTransactionalEmail, subjects } from './emails/transactional.mjs';
import { emailThumbnailUrl, emailDigitalDownloadUrl } from './email-assets.mjs';
import { trackingUrl } from './supplier-lifecycle.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const EMAIL = /^[^\s@<>\x00-\x1f]+@[^\s@<>\x00-\x1f]+\.[^\s@<>\x00-\x1f]+$/;
const EVENTS = new Set(['email.sent', 'email.delivered', 'email.bounced', 'email.failed', 'email.complained', 'email.suppressed', 'email.delivery_delayed']);
const validEmail = value => typeof value === 'string' && value.length <= 254 && EMAIL.test(value);
const list = value => String(value || '').split(',').map(v => v.trim().toLowerCase()).filter(Boolean);
const legacySubjects = { ...subjects, confirmation: 'Your Goodcompany order is confirmed!' };
export const communicationSender = (env, version = 4) => {
  if (version >= 4 && env.RESEND_FROM_NAME && env.RESEND_FROM_NAME !== 'The Companion Piece') throw new Error('communications_sender_invalid');
  return `${version < 4 ? 'Goodcompany' : env.RESEND_FROM_NAME || 'The Companion Piece'} <${env.RESEND_FROM_EMAIL}>`;
};
export const escapeEmailHtml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Configuration approvals are explicit deployment attestations, not DNS verification. */
export function communicationsPolicy(env = process.env, recipient, livemode = false) {
  if (!['sandbox', 'production'].includes(env.COMMUNICATIONS_MODE)) return false;
  if (!validEmail(recipient) || !validEmail(env.RESEND_FROM_EMAIL) || !env.RESEND_API_KEY || env.RESEND_DOMAIN_VERIFIED !== 'true') return false;
  const domain = env.RESEND_FROM_EMAIL.split('@')[1].toLowerCase();
  const deployedProduction = env.APP_ENV === 'production' && (!env.VERCEL_ENV || env.VERCEL_ENV === 'production');
  if (env.COMMUNICATIONS_MODE === 'production') return deployedProduction && env.RESEND_ALLOW_PRODUCTION_SEND === 'true' && livemode
    && env.RESEND_FROM_EMAIL === 'orders@thecompanionpiece.com' && env.RESEND_REPLY_TO_EMAIL === 'hello@thecompanionpiece.com'
    && env.RESEND_REPLY_TO_VERIFIED === 'true' && env.RESEND_WEBHOOK_SECRET?.startsWith('whsec_')
    && env.APP_ORIGIN === 'https://thecompanionpiece.com' && Number.isFinite(Date.parse(env.COMMUNICATIONS_PRODUCTION_NOT_BEFORE));
  // Explicit root-domain test exception: never changes live-mode eligibility or
  // redirects a recipient. Only the owner's fixed inbox can receive real tests.
  const isolatedRootTest = env.RESEND_ROOT_DOMAIN_TEST_APPROVED === 'true'
    && env.RESEND_FROM_EMAIL === 'orders@thecompanionpiece.com'
    && env.RESEND_TEST_RECIPIENT === 'goodcompanyorders@gmail.com'
    && recipient.toLowerCase() === 'goodcompanyorders@gmail.com';
  return !deployedProduction && env.APP_ENV !== 'production' && env.VERCEL_ENV !== 'production' && !livemode
    && env.RESEND_SANDBOX_ALLOWLIST_VERIFIED === 'true' && list(env.RESEND_SANDBOX_RECIPIENTS).includes(recipient.toLowerCase())
    && (!env.RESEND_TEST_RECIPIENT || (validEmail(env.RESEND_TEST_RECIPIENT) && recipient.toLowerCase() === env.RESEND_TEST_RECIPIENT.toLowerCase()))
    && (isolatedRootTest || (list(env.RESEND_NONPRODUCTION_DOMAINS).includes(domain)
    && Boolean(env.RESEND_PRODUCTION_DOMAIN) && domain !== env.RESEND_PRODUCTION_DOMAIN.toLowerCase()
    && !domain.endsWith(`.${env.RESEND_PRODUCTION_DOMAIN.toLowerCase()}`)));
}

/** Versioned, deterministic payload. Never rebuild a persisted provider request. */
export async function buildTransactionalCommunication(job, env = process.env) {
  if (![3, 4].includes(job.template_version)) return buildCommunication(job, env, { secureConfirmation: true });
  const orderId = job.order_id ?? job.sandbox_order_id;
  if (!subjects[job.kind] || !UUID.test(orderId || '') || !UUID.test(job.id || '')
    || !validEmail(env.RESEND_REPLY_TO_EMAIL) || !validEmail(env.COMMERCE_SUPPORT_EMAIL || env.RESEND_REPLY_TO_EMAIL)) throw new Error('communications_template_invalid');
  const snapshot = job.email_data;
  if (!snapshot || !Array.isArray(snapshot.items) || !snapshot.items.length || !Number.isFinite(Date.parse(snapshot.createdAt))) throw new Error('communications_snapshot_invalid');
  const readyIds = job.template_version === 4 ? snapshot.readyDigitalVersionIds : [];
  if (job.template_version === 4 && (!Array.isArray(readyIds) || readyIds.some(id => !UUID.test(id)))) throw new Error('communications_prepare_required');
  const purchased = snapshot.items.filter(item => item.digitalAddon === true && Number.isSafeInteger(item.digitalAddonPriceCents) && item.digitalAddonPriceCents > 0);
  if (readyIds.some(id => !purchased.some(item => item.artworkVersionId === id))) throw new Error('communications_digital_not_purchased');
  const items = job.kind === 'digital' ? purchased.filter(item => job.template_version === 3 || readyIds.includes(item.artworkVersionId)) : snapshot.items;
  if (!items.length) throw new Error('communications_digital_not_purchased');
  const data = { ...snapshot, customerName: snapshot.customerName || snapshot.shippingAddress?.name,
    items: items.map(item => ({ ...item, thumbnailUrl: emailThumbnailUrl(job, item, env) })),
    orderUrl: confirmationLink(orderId, job.id, job.created_at, env),
    digitalDownloads: purchased.filter(item => readyIds.includes(item.artworkVersionId)).map(item => ({ ...item, downloadUrl: emailDigitalDownloadUrl(job, item, env) })),
    shipments: (snapshot.shipments || []).map(shipment => ({ carrier: shipment.carrier, trackingNumber: shipment.trackingNumber, trackingUrl: trackingUrl(shipment.trackingUrl), estimatedArrival: shipment.estimatedArrival })) };
  if (job.kind === 'shipping' && (!data.shipments.length || data.shipments.some(shipment => !shipment.trackingNumber || (job.template_version === 4 && (!shipment.carrier || !shipment.trackingUrl))))) throw new Error('communications_shipping_not_ready');
  const rendered = await renderTransactionalEmail({ kind: job.kind, data, supportEmail: env.COMMERCE_SUPPORT_EMAIL || env.RESEND_REPLY_TO_EMAIL });
  return { from: communicationSender(env, job.template_version), to: [job.recipient], reply_to: env.RESEND_REPLY_TO_EMAIL,
    subject: (job.template_version === 3 ? legacySubjects : subjects)[job.kind], ...rendered };
}

export function buildCommunication(job, env = process.env, { secureConfirmation = false } = {}) {
  const businessAlert = job.template_version === 2 && job.kind === 'operations'
    && typeof job.source_key === 'string' && job.source_key.startsWith('business-alert:')
    && job.order_id == null && job.source_job_id == null;
  if (job.template_version !== 1 && !businessAlert) throw new Error('communications_template_unsupported');
  const messages = {
    confirmation: ['Your Goodcompany order is confirmed', 'Your payment has been received. Artwork review and production timing will be confirmed separately.'],
    refund: ['Your Goodcompany refund', `A refund of $${(job.amount_cents / 100).toFixed(2)} has succeeded. Your bank determines when it appears on your statement.`],
    shipping: ['Your Goodcompany order has shipped', 'Your print supplier reports that your order has shipped.'],
    delivery: ['Your Goodcompany delivery update', 'Your print supplier reports that your order has been delivered.'],
    cancellation: ['Your Goodcompany order cancellation', 'Your print supplier reports that your order was canceled. This does not confirm a refund; refunds are communicated separately.'],
    operations: ['Goodcompany operations review required', 'A transactional communication needs operator review. Inspect the service-only communications queue. No automatic customer resend has been authorized.'],
  };
  // Version 1 remains byte-for-byte compatible with already persisted requests.
  const message = businessAlert
    ? ['Goodcompany business operations review required', 'A critical business operation needs operator review. Inspect the service-only operations dashboard for the current incident and its status. No automatic payment, refund, supplier submission, or customer resend has been authorized.']
    : messages[job.kind];
  if (!message || (job.kind === 'refund' && (!Number.isInteger(job.amount_cents) || job.amount_cents <= 0))) throw new Error('communications_job_invalid');
  let link = '';
  if (job.kind !== 'operations') {
    if (!UUID.test(job.order_id)) throw new Error('communications_order_invalid');
    const origin = new URL(env.APP_ORIGIN);
    if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash
      || (origin.protocol !== 'https:' && !(env.COMMUNICATIONS_MODE === 'sandbox' && origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname)))) throw new Error('communications_origin_invalid');
    // Existing route calls getOrder after guest cookie/account ownership checks.
    // This is an opaque identifier, not an access token. A different device must sign in.
    link = new URL(`/api/orders/${job.order_id}`, origin).href;
    if (secureConfirmation && job.kind === 'confirmation') link = confirmationLink(job.order_id, job.id, job.created_at, env);
  }
  const [subject, copy] = message;
  if (secureConfirmation && job.kind === 'confirmation') {
    return { from: `Goodcompany <${env.RESEND_FROM_EMAIL}>`, to: [job.recipient], subject,
      html: `<div style="background:#f4f3f0;color:#151515;padding:32px;font-family:Georgia,serif"><h1>Goodcompany</h1><h2>${escapeEmailHtml(subject)}</h2><p>${escapeEmailHtml(copy)}</p><p><a href="${escapeEmailHtml(link)}">View your order</a></p><p>This private link expires after 30 days. Do not forward it.</p></div>`,
      text: `Goodcompany\n\n${copy}\n\nView your order: ${link}\n\nThis private link expires after 30 days. Do not forward it.` };
  }
  const text = `Goodcompany\n\n${copy}${link ? `\n\nView your order (existing session or account required): ${link}` : ''}`;
  const html = `<div style="background:#f4f3f0;color:#151515;padding:32px;font-family:Georgia,serif"><h1 style="color:#151515">Goodcompany</h1><h2>${escapeEmailHtml(subject)}</h2><p>${escapeEmailHtml(copy)}</p>${link ? `<p style="color:#676763"><a style="color:#151515" href="${escapeEmailHtml(link)}">View your order</a> (existing session or account required)</p>` : ''}</div>`;
  return { from: `Goodcompany <${env.RESEND_FROM_EMAIL}>`, to: [job.recipient], subject, html, text };
}

export async function communicationsRpc(client, name, params = {}) {
  const result = await client.rpc(name, params);
  if (result.error) throw new Error('communications_storage_failed');
  return result.data;
}

/** Call only with the persisted payload returned by communications_begin_send. */
export async function sendCommunication(job, { env = process.env, fetch: request = globalThis.fetch, now = Date.now() } = {}) {
  if (!communicationsPolicy(env, job.recipient, job.livemode)) return { outcome: 'review', failure: 'sending_not_approved' };
  if (env.RESEND_ROOT_DOMAIN_TEST_APPROVED === 'true' && job.template_version !== 4)
    return { outcome: 'review', failure: 'branded_test_template_required' };
  if (job.livemode && (job.template_version !== 4 || Date.parse(job.created_at) < Date.parse(env.COMMUNICATIONS_PRODUCTION_NOT_BEFORE)
    || !Number.isFinite(Date.parse(job.created_at)))) return { outcome: 'review', failure: 'production_job_not_eligible' };
  if ([3, 4].includes(job.template_version) && env.COMMUNICATIONS_MODE === 'sandbox'
    && (!validEmail(env.RESEND_TEST_RECIPIENT) || job.recipient.toLowerCase() !== env.RESEND_TEST_RECIPIENT.toLowerCase())) return { outcome: 'review', failure: 'test_recipient_not_approved' };
  if (!Number.isFinite(Date.parse(job.first_attempt_at)) || now - Date.parse(job.first_attempt_at) >= 23 * 3600_000) return { outcome: 'review', failure: 'idempotency_window_expired' };
  if (!job.request_payload || !job.provider_request_key) return { outcome: 'review', failure: 'request_not_persisted' };
  if (job.request_payload.from !== communicationSender(env, job.template_version) || job.request_payload.to?.length !== 1
    || job.request_payload.to[0] !== job.recipient) return { outcome: 'review', failure: 'request_configuration_changed' };
  try {
    // Payload-format revision, not a database template mutation. Persisted v1
    // bodies retain the exact legacy request; only newly built bodies get links.
    const secureConfirmation = job.kind === 'confirmation' && typeof job.request_payload.text === 'string'
      && job.request_payload.text.includes('#confirmation=');
    const expected = [3, 4].includes(job.template_version) ? job.request_payload : buildCommunication(job, env, { secureConfirmation });
    // V3 rendering is frozen at begin_send; changing renderer versions must not
    // change a retry's bytes. Identity and recipient remain fenced below.
    if ([3, 4].includes(job.template_version) && (!subjects[job.kind] || expected.subject !== (job.template_version === 3 ? legacySubjects : subjects)[job.kind]
      || expected.reply_to !== env.RESEND_REPLY_TO_EMAIL || !validEmail(expected.reply_to)
      || typeof expected.html !== 'string' || typeof expected.text !== 'string')) return { outcome: 'review', failure: 'request_configuration_changed' };
    if (JSON.stringify(job.request_payload) !== JSON.stringify(expected)) {
      // Postgres JSONB may reorder keys; compare each fixed provider field.
      if (Object.keys(job.request_payload).length !== Object.keys(expected).length
        || Object.keys(expected).some(key => JSON.stringify(expected[key]) !== JSON.stringify(job.request_payload[key]))) return { outcome: 'review', failure: 'request_configuration_changed' };
    }
  } catch { return { outcome: 'review', failure: 'request_configuration_changed' }; }
  try {
    const response = await request('https://api.resend.com/emails', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json', 'idempotency-key': job.provider_request_key },
      body: JSON.stringify(job.request_payload),
    });
    if (!response.ok) return { outcome: response.status === 429 || response.status >= 500 ? 'retry' : 'failed', failure: `resend_http_${response.status}` };
    const data = await response.json();
    if (!UUID.test(data.id || '')) return { outcome: 'retry', failure: 'resend_response_ambiguous' };
    return { outcome: 'accepted', providerId: data.id };
  } catch { return { outcome: 'retry', failure: 'resend_transport_ambiguous' }; }
}

export function verifyResendWebhook(rawBody, headers, secret, now = Date.now()) {
  const header = name => typeof headers.get === 'function' ? headers.get(name) : headers[name];
  const id = header('svix-id'), stamp = header('svix-timestamp'), signatures = header('svix-signature');
  if (!Buffer.isBuffer(rawBody) || rawBody.length > 262144 || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(id)
    || typeof stamp !== 'string' || !/^\d{1,12}$/.test(stamp) || Math.abs(now / 1000 - Number(stamp)) > 300
    || typeof signatures !== 'string' || signatures.length > 4096 || typeof secret !== 'string' || !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)) throw new Error('invalid_webhook');
  const key = Buffer.from(secret.slice(6), 'base64');
  if (key.length < 16) throw new Error('invalid_webhook');
  const expected = createHmac('sha256', key).update(`${id}.${stamp}.`).update(rawBody).digest();
  const valid = signatures.split(' ').some(signature => {
    if (!/^v1,[A-Za-z0-9+/]{43}=$/.test(signature)) return false;
    const supplied = Buffer.from(signature.slice(3), 'base64');
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  });
  if (!valid) throw new Error('invalid_webhook');
  const event = JSON.parse(rawBody.toString('utf8'));
  if (!event || typeof event.type !== 'string') throw new Error('invalid_webhook');
  return { id, hash: createHash('sha256').update(rawBody).digest('hex'), event };
}

export async function handleCommunicationsWebhook(request, response, url, { readBody, sendJson, client, env = process.env }) {
  if (url.pathname !== '/api/resend/webhook') return false;
  if (request.method !== 'POST') { sendJson(response, 405, { error: 'method_not_allowed' }); return true; }
  if (!client || !env.RESEND_WEBHOOK_SECRET) { sendJson(response, 503, { error: 'communications_unavailable' }); return true; }
  let verified;
  try { verified = verifyResendWebhook(await readBody(request, 262144), request.headers, env.RESEND_WEBHOOK_SECRET); }
  catch { sendJson(response, 400, { error: 'invalid_webhook' }); return true; }
  const { id, hash, event } = verified;
  if (!EVENTS.has(event.type)) { sendJson(response, 200, { received: true, ignored: true }); return true; }
  if (!UUID.test(event.data?.email_id || '') || !Number.isFinite(Date.parse(event.created_at))) { sendJson(response, 400, { error: 'invalid_webhook' }); return true; }
  try {
    await communicationsRpc(client, 'communications_receive_event', { event_id: id, body_hash: hash, email_id: event.data.email_id, event_kind: event.type, event_at: event.created_at });
    sendJson(response, 200, { received: true });
  } catch { sendJson(response, 503, { error: 'communications_unavailable' }); }
  return true;
}