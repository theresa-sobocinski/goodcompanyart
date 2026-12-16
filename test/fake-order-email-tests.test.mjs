import test from 'node:test';
import assert from 'node:assert/strict';
import { emailTestRunFile, fakeEmailEnvironment, fakeEmailJob } from '../scripts/test-fake-order-emails.mjs';
import { sendCommunication } from '../customer-communications.mjs';

const env = { APP_ENV: 'development', STRIPE_SECRET_KEY: 'sk_test_fixture', RESEND_API_KEY: 'fixture', RESEND_DOMAIN_VERIFIED: 'true' };
test('explicit copy-review runs preserve original frozen sends and reject arbitrary paths', () => {
  const original = emailTestRunFile(['--check']);
  const send = emailTestRunFile(['--send-next-fake-order', '--run=20261215-copy-review']);
  const check = emailTestRunFile(['--check', '--run=20261215-copy-review']);
  assert.notEqual(send.href, original.href);
  assert.equal(send.href, check.href);
  assert.match(send.pathname, /fake-order-email-review-20261215-copy-review\.json$/);
  for (const args of [[], ['--send-all'], ['--check', '--run=../existing'], ['--check', '--run='], ['--check', '--run=a', '--run=b']]) {
    assert.throws(() => emailTestRunFile(args));
  }
});
test('fake-order mail refuses live or hosted execution and does not change source settings', () => {
  for (const unsafe of [{ APP_ENV: 'production' }, { RESEND_ALLOW_PRODUCTION_SEND: 'true' },
    { STRIPE_ALLOW_LIVE_PAYMENTS: 'true' }, { PRODUCTION_FULFILLMENT_ENABLED: 'true' },
    { ARTELO_MODE: 'live' }, { FULFILLMENT_MODE: 'live' }, { VERCEL_ENV: 'production' }, { STRIPE_SECRET_KEY: 'sk_live_fixture' }])
    assert.throws(() => fakeEmailEnvironment({ ...env, ...unsafe }));
  const isolated = fakeEmailEnvironment(env);
  assert.equal(isolated.RESEND_TEST_RECIPIENT, 'goodcompanyorders@gmail.com');
  assert.equal(isolated.RESEND_ALLOW_PRODUCTION_SEND, 'false');
  assert.equal(env.COMMUNICATIONS_MODE, undefined);
});
test('all four existing branded templates send only fictional fixed-inbox payloads', async () => {
  const isolated = fakeEmailEnvironment(env);
  for (const kind of ['confirmation', 'shipping', 'delivery', 'digital']) {
    const job = await fakeEmailJob(kind, isolated, 'fixed-test-run');
    assert.equal(job.template_version, 4);
    if (kind === 'confirmation' || kind === 'digital') {
      assert.doesNotMatch(job.request_payload.text, /test|sample|synthetic|fictional|sandbox|preview/i);
      assert.doesNotMatch(job.request_payload.html, /synthetic|fictional|sandbox|preview only|public test sample/i);
      assert.match(job.request_payload.text, kind === 'confirmation' ? /Download artwork/ : /Download The Boop/);
      assert.match(job.request_payload.text, /view and save your artwork/);
      assert.doesNotMatch(job.request_payload.text, /purchased|private links|expire/);
      assert.equal(job.livemode, false);
    } else if (kind === 'shipping') {
      for (const body of [job.request_payload.html, job.request_payload.text]) {
        assert.doesNotMatch(body, /synthetic|fictional|sandbox|preview only|FAKE-EMAIL|Sample Pup|Example Carrier|PREVIEW-NOT-REAL/i);
        assert.match(body, /Order #0001/);
        assert.match(body, /The Boop/);
        assert.match(body, /Your artwork is framed, packed and headed to its new home/);
        assert.match(body, /see it in person/);
        assert.doesNotMatch(body, /Track your order|View shipping details/);
      }
      assert.equal(job.livemode, false);
      assert.match(job.provider_request_key, /^fake-inbox-test:/);
    } else if (kind === 'delivery') {
      for (const body of [job.request_payload.html, job.request_payload.text]) {
        assert.doesNotMatch(body, /synthetic|fictional|sandbox|preview only|FAKE-EMAIL|Sample Pup|test only/i);
        assert.match(body, /Order #0001/);
        assert.match(body, /The Boop/);
        assert.match(body.toLowerCase(), /your order has arrived\./);
        assert.match(body, /a special place on your wall/);
        assert.match(body.toLowerCase(), /something not quite right\?/);
        assert.match(body.toLowerCase(), /reply to this email/);
        assert.doesNotMatch(body, /View delivery details/);
      }
      assert.equal(job.livemode, false);
      assert.match(job.provider_request_key, /^fake-inbox-test:/);
    }
    assert.doesNotMatch(job.request_payload.html, /localhost|127\.0\.0\.1|example\.com|#confirmation=/);
    if (kind === 'confirmation' || kind === 'digital') {
      assert.match(job.request_payload.html, /boop-example-v1\.png/);
    }
    if (kind === 'confirmation') {
      for (const body of [job.request_payload.html, job.request_payload.text]) {
        assert.doesNotMatch(body, /View (?:your )?order|Your private order link|this button opens/);
        assert.match(body, /Thank you, Alex/);
        assert.match(body, /Order #0001/);
        assert.match(body, /Total paid/);
        assert.ok(body.includes('$133.52'));
        assert.doesNotMatch(body, /Discounts/);
        assert.match(body, /123 Oak Street/);
      }
      assert.match(job.request_payload.html, /background-color:#f5f5f3;color:#171717;padding:16px 0/);
      assert.match(job.provider_request_key, /^fake-inbox-test:/);
    }
    let calls = 0;
    const result = await sendCommunication(job, { env: isolated, fetch: async (url, options) => {
      calls++;
      assert.equal(url, 'https://api.resend.com/emails');
      assert.deepEqual(JSON.parse(options.body).to, ['goodcompanyorders@gmail.com']);
      assert.equal(options.headers['idempotency-key'], job.provider_request_key);
      return new Response(JSON.stringify({ id: '11111111-2222-4333-8444-555555555555' }), { status: 200 });
    } });
    assert.equal(result.outcome, 'accepted');
    assert.equal(calls, 1);
  }
});