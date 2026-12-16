import { createHmac, timingSafeEqual } from 'node:crypto';

const EMAIL = /^[^\s@<>\x00-\x1f]+@[^\s@<>\x00-\x1f]+\.[^\s@<>\x00-\x1f]+$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export const NEWSLETTER_SUCCESS = "You've been added to the newsletter.";

function sendPage(response, status, title, copy) {
  // Only fixed, internal strings are rendered here. Never interpolate user input.
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
  response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title></head><body style="margin:0;background:#f4f3f0;color:#151515;font-family:Arial,sans-serif"><main style="max-width:560px;margin:80px auto;padding:32px"><h1>companion piece</h1><h2>${title}</h2><p>${copy}</p><p><a href="/" style="color:#151515">Return to the shop</a></p></main></body></html>`);
}

export async function handleNewsletterRequest(request, response, requestUrl, { readBody, sendJson, client, rateLimit, env = process.env }) {
  if (!['/api/newsletter/subscribe', '/api/newsletter/unsubscribe'].includes(requestUrl.pathname)) return false;

  if (requestUrl.pathname === '/api/newsletter/subscribe') {
    if (request.method !== 'POST') { sendJson(response, 405, { error: 'method_not_allowed' }); return true; }
    if (!client) { sendJson(response, 503, { error: 'newsletter_unavailable' }); return true; }
    const origin = new URL(env.APP_URL || `http://localhost:${env.PORT || 4242}`).origin;
    if (request.headers.origin !== origin) { sendJson(response, 403, { error: 'invalid_origin' }); return true; }
    let body;
    try { body = JSON.parse((await readBody(request, 4096)).toString('utf8')); }
    catch (error) { sendJson(response, error.statusCode === 413 ? 413 : 400, { error: 'invalid_request' }); return true; }
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (email.length > 254 || !EMAIL.test(email)) { sendJson(response, 400, { error: 'valid_email_required' }); return true; }

    if (rateLimit) {
      try {
        await rateLimit(`newsletter:ip:${request.socket?.remoteAddress || 'unknown'}`, 20, 60);
        await rateLimit(`newsletter:email:${email}`, 5, 3600);
      } catch (error) {
        sendJson(response, error.statusCode === 429 ? 429 : 503, { error: error.statusCode === 429 ? 'too_many_requests' : 'newsletter_unavailable' });
        return true;
      }
    }
    // The service-only RPC atomically deduplicates and records explicit signup consent.
    // No email provider or confirmation link is needed for single opt-in.
    const result = await client.rpc('newsletter_subscribe', { subscriber_email: email });
    if (result.error) { sendJson(response, 503, { error: 'newsletter_unavailable' }); return true; }
    sendJson(response, 200, { status: 'subscribed', message: NEWSLETTER_SUCCESS });
    return true;
  }

  if (request.method !== 'GET') { sendJson(response, 405, { error: 'method_not_allowed' }); return true; }
  if (!client || !env.SESSION_HMAC_SECRET || env.SESSION_HMAC_SECRET.length < 32) { sendPage(response, 503, 'Newsletter unavailable', 'Please try again later.'); return true; }
  const id = requestUrl.searchParams.get('id') || '';
  const token = requestUrl.searchParams.get('token') || '';
  if (!UUID.test(id) || !/^[A-Za-z0-9_-]{43}$/.test(token)) { sendPage(response, 400, 'Invalid link', 'This newsletter link is invalid.'); return true; }
  const expected = createHmac('sha256', env.SESSION_HMAC_SECRET).update(`goodcompany-newsletter:unsubscribe:${id}`).digest('base64url');
  if (!timingSafeEqual(Buffer.from(token), Buffer.from(expected))) { sendPage(response, 400, 'Invalid link', 'This newsletter link is invalid.'); return true; }
  const result = await client.from('newsletter_subscribers').update({ status: 'unsubscribed', unsubscribed_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', id);
  if (result.error) { sendPage(response, 503, 'Newsletter unavailable', 'Please try again later.'); return true; }
  sendPage(response, 200, 'Unsubscribed', "You won't receive future companion piece newsletters.");
  return true;
}