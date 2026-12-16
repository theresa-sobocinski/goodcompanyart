import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHmac } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { handleNewsletterRequest, NEWSLETTER_SUCCESS } from '../newsletter.mjs';

function capture() {
  return { status: 200, body: '', writeHead(status) { this.status = status; }, end(body = '') { this.body = body; } };
}
async function subscribe({ body = { email: 'Person@Example.com ' }, client = { rpc: async () => ({ error: null }) }, origin = 'https://shop.example.test', rateLimit, readBody } = {}) {
  const response = capture();
  await handleNewsletterRequest({ method: 'POST', headers: { origin }, socket: { remoteAddress: 'fixture' } }, response,
    new URL('https://shop.example.test/api/newsletter/subscribe'), {
      readBody: readBody || (async () => Buffer.from(JSON.stringify(body))),
      sendJson: (res, status, data) => { res.status = status; res.body = JSON.stringify(data); },
      client, rateLimit, env: { APP_URL: 'https://shop.example.test' },
    });
  return response;
}

test('newsletter signup saves normalized email immediately without Resend or confirmation', async () => {
  const calls = [];
  const response = await subscribe({ client: { rpc: async (name, params) => { calls.push({ name, params }); return { error: null }; } } });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body), { status: 'subscribed', message: NEWSLETTER_SUCCESS });
  assert.deepEqual(calls, [{ name: 'newsletter_subscribe', params: { subscriber_email: 'person@example.com' } }]);
});

test('newsletter errors never report successful storage', async () => {
  assert.equal((await subscribe({ client: null })).status, 503);
  assert.equal((await subscribe({ client: { rpc: async () => ({ error: { message: 'private database detail' } }) } })).status, 503);
  for (const email of ['', 'invalid', 'person\n@example.com', 'a'.repeat(255) + '@example.com', null]) {
    assert.equal((await subscribe({ body: { email } })).status, 400);
  }
  assert.equal((await subscribe({ origin: 'https://evil.example' })).status, 403);
  assert.equal((await subscribe({ origin: undefined, body: {} })).status, 400);
  assert.equal((await subscribe({ origin: '' })).status, 403);
  assert.equal((await subscribe({ readBody: async () => { throw Object.assign(new Error(), { statusCode: 413 }); } })).status, 413);
});

test('newsletter throttles address and requester before saving', async () => {
  const limits = [];
  await subscribe({ rateLimit: async (...args) => { limits.push(args); } });
  assert.deepEqual(limits, [['newsletter:ip:fixture', 20, 60], ['newsletter:email:person@example.com', 5, 3600]]);
  let writes = 0;
  const response = await subscribe({ rateLimit: async () => { throw Object.assign(new Error(), { statusCode: 429 }); }, client: { rpc: async () => { writes++; } } });
  assert.equal(response.status, 429);
  assert.equal(writes, 0);
});

test('newsletter database deduplicates active signups and records renewed consent', async () => {
  const pg = new PGlite();
  try {
    await pg.exec('create role anon; create role authenticated; create role service_role;');
    for (const name of ['202612120001_newsletter.sql', '202612120002_newsletter_single_opt_in.sql']) {
      await pg.exec(await readFile(new URL('../supabase/migrations/' + name, import.meta.url), 'utf8'));
    }
    const signup = () => pg.query("select newsletter_subscribe('person@example.com')");
    const row = async () => (await pg.query('select * from newsletter_subscribers')).rows[0];
    await signup();
    const first = await row();
    assert.equal(first.status, 'active');
    assert.equal(first.source, 'storefront-footer');
    assert.ok(first.consented_at && first.subscribed_at);
    assert.equal(first.confirmation_sent_at, null);
    await signup();
    assert.deepEqual(await row(), first);
    await pg.query("update newsletter_subscribers set status='unsubscribed',unsubscribed_at=now(),consented_at='2020-01-01'");
    await signup();
    const renewed = await row();
    assert.equal(renewed.id, first.id);
    assert.equal(renewed.status, 'active');
    assert.equal(renewed.unsubscribed_at, null);
    assert.ok(new Date(renewed.consented_at).getFullYear() > 2020);
    assert.equal((await pg.query('select count(*)::int n from newsletter_subscribers')).rows[0].n, 1);
    await assert.rejects(pg.query("select newsletter_subscribe('invalid')"), /newsletter_email_invalid/);
    const access = (await pg.query("select relrowsecurity from pg_class where relname='newsletter_subscribers'")).rows[0];
    assert.equal(access.relrowsecurity, true);
    await pg.exec('set role anon;');
    await assert.rejects(pg.query('select * from newsletter_subscribers'), /permission denied/);
    await assert.rejects(signup(), /permission denied/);
  } finally { await pg.close(); }
});

test('signed unsubscribe remains available; email confirmation endpoint is removed', async () => {
  const id = '11111111-1111-4111-8111-111111111111', secret = 'x'.repeat(32);
  const token = createHmac('sha256', secret).update(`goodcompany-newsletter:unsubscribe:${id}`).digest('base64url');
  let updated;
  const deps = { client: { from: () => ({ update: values => { updated = values; return { eq: async () => ({ error: null }) }; } }) }, env: { SESSION_HMAC_SECRET: secret } };
  const response = capture();
  await handleNewsletterRequest({ method: 'GET' }, response, new URL(`https://shop.example.test/api/newsletter/unsubscribe?id=${id}&token=${token}`), deps);
  assert.equal(updated.status, 'unsubscribed');
  assert.equal(response.status, 200);
  assert.match(response.body, /<h1>companion piece<\/h1>/);
  assert.doesNotMatch(response.body, /goodcompany/i);
  assert.equal(await handleNewsletterRequest({ method: 'GET' }, capture(), new URL('https://shop.example.test/api/newsletter/confirm'), deps), false);
});