import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { renderTransactionalEmail, subjects } from '../emails/transactional.mjs';
import { createPreviewData, previewKinds, previewArtworkFile, previewArtworkPath, previewSupportEmail } from '../emails/preview-data.mjs';
import { startEmailPreviewServer } from '../scripts/preview-emails.mjs';
import { runSendTestEmailCli } from '../scripts/send-test-email.mjs';

for (const kind of previewKinds) {
  test(`${kind}: subject, synthetic details, plain text, responsive layout and public thumbnail`, async () => {
    const data = createPreviewData(kind, { origin: 'https://preview.example.test' });
    const { html, text } = await renderTransactionalEmail({ kind, data, supportEmail: previewSupportEmail });
    for (const value of ['The Companion Piece', subjects[kind], data.orderNumber, 'Boop', '12 × 16', 'Natural oak', ['confirmation', 'shipping', 'delivery'].includes(kind) ? 'Quantity: 1' : 'Qty 1', ...(['shipping', 'delivery'].includes(kind) ? ['Framed & ready to hang'] : [kind === 'confirmation' ? 'Digital copy included' : 'Digital artwork included']), previewSupportEmail, ...(['confirmation', 'shipping', 'delivery'].includes(kind) ? [] : ['Sandbox test only'])]) {
      if (value === 'Framed & ready to hang') { assert.ok(html.includes('Framed &amp; ready to hang')); assert.ok(text.includes(value)); continue; }
      assert.ok(html.includes(value), value);
      // React Email's plain-text renderer uppercases heading text.
      assert.ok(text.toLowerCase().includes(value.toLowerCase()), value);
    }
    assert.match(html, /max-width:600px/);
    assert.match(html, /max-width:100%/);
    assert.match(html, /height:auto/);
    assert.ok(html.includes(`https://preview.example.test${previewArtworkPath}`));
    assert.doesNotMatch(text, /<\/?(?:html|img|table|div)\b/);
    for (const body of [html, text, JSON.stringify(data)]) {
      assert.doesNotMatch(body, /confirmation=|token=|\/api\/|storage\/v1|supabase|Bearer |sk_live_|re_[A-Za-z0-9]{20}/);
    }
    for (const body of [html, text]) assert.doesNotMatch(body, /Goodcompany/);
    if (kind === 'confirmation') {
      for (const value of ['December 13, 2026', 'Subtotal', '$114.00', 'Shipping', '$10.00', 'Tax', '$9.52', 'Total paid', '$133.52', 'Alex Morgan', '123 Oak Street', 'Order summary', 'A little something for now.', 'Need a hand?']) {
        assert.ok(text.toLowerCase().includes(value.toLowerCase()), value);
      }
      for (const body of [html, text]) assert.doesNotMatch(body, /Discounts|View (?:your )?order|Your private order link|this button opens|preview only|synthetic|sandbox|PREVIEW-ONLY/i);
    }
    if (kind === 'shipping') {
      for (const body of [html, text]) {
        assert.doesNotMatch(body, /test only|sandbox|preview only|PREVIEW-ONLY|synthetic/i);
        assert.doesNotMatch(body, /Track your order|Estimated delivery/);
        for (const label of ['Confirmed', 'Shipped', 'Delivered', 'Shipping to', "What's on the way"]) assert.ok(body.replaceAll('&#x27;', "'").toLowerCase().includes(label.toLowerCase()), label);
      }
    }
    if (['confirmation', 'digital'].includes(kind)) {
      assert.ok(text.toLowerCase().includes(kind === 'confirmation' ? 'download artwork' : 'download your artwork'));
      if (kind === 'digital') {
        assert.ok(text.includes('Download Boop'));
        assert.ok(text.includes('expire after 30 days'));
      }
      assert.equal(data.digitalDownloads.length, 1);
      assert.equal(data.digitalDownloads[0].downloadUrl, `https://preview.example.test/${kind}`);
    } else assert.deepEqual(data.digitalDownloads, []);
    if (kind === 'delivery') {
      for (const value of ['Your order has arrived.', "It's home, Alex", 'a special place on your wall', "What's arrived", 'Delivered to', 'Something not quite right?', 'Reply to this email']) assert.ok(text.toLowerCase().includes(value.toLowerCase()), value);
      for (const body of [html, text]) {
        assert.doesNotMatch(body, /test only|sandbox|preview only|PREVIEW-ONLY|synthetic/i);
        assert.doesNotMatch(body, /View delivery details|Estimated delivery/);
      }
    }
  });
}

test('preview kinds and subjects explicitly cover all four current templates', () => {
  assert.deepEqual(previewKinds, ['confirmation', 'shipping', 'delivery', 'digital']);
  assert.deepEqual(subjects, { confirmation: 'Your order with The Companion Piece is confirmed!',
    shipping: 'Your artwork is on its way!', delivery: 'Your artwork has arrived!', digital: 'Your digital artwork is ready!' });
  assert.equal(previewSupportEmail, 'hello@thecompanionpiece.com');
});

test('confirmation shows discounts only when a positive discount was actually supplied', async () => {
  for (const discountCents of [0, undefined, null, 500]) {
    const data = createPreviewData('confirmation');
    data.discountCents = discountCents;
    data.totalCents = 13352 - (discountCents || 0);
    const { html, text } = await renderTransactionalEmail({ kind: 'confirmation', data, supportEmail: previewSupportEmail });
    for (const body of [html, text]) {
      if (discountCents === 500) {
        assert.match(body, /Discounts/);
        assert.ok(body.includes('-$5.00'));
      }
      else assert.doesNotMatch(body, /Discounts/);
    }
  }
});

test('confirmation downloads require a positive integer purchased add-on and a matching ready version', async () => {
  for (const change of [{ digitalAddon: false }, { digitalAddon: undefined }, { digitalAddonPriceCents: 0 },
    { digitalAddonPriceCents: null }, { digitalAddonPriceCents: '1500' }, { digitalAddonPriceCents: -1 },
    { digitalAddonPriceCents: 1.5 }, { digitalAddonPriceCents: Number.MAX_SAFE_INTEGER + 1 },
    { artworkVersionId: undefined }]) {
    const data = createPreviewData('confirmation');
    Object.assign(data.items[0], change);
    const rendered = await renderTransactionalEmail({ kind: 'confirmation', data, supportEmail: previewSupportEmail });
    for (const body of [rendered.html, rendered.text]) {
      assert.doesNotMatch(body, /Download artwork|A little something for now/i);
      assert.ok(!body.includes(data.digitalDownloads[0].downloadUrl), 'stale or unpurchased URL must not render');
    }
  }
  for (const readyDigitalVersionIds of [[], undefined, ['00000000-0000-4000-8000-000000000502']]) {
    const data = createPreviewData('confirmation');
    data.readyDigitalVersionIds = readyDigitalVersionIds;
    const rendered = await renderTransactionalEmail({ kind: 'confirmation', data, supportEmail: previewSupportEmail });
    for (const body of [rendered.html, rendered.text]) assert.doesNotMatch(body, /Download artwork|A little something for now/i);
  }
  const data = createPreviewData('confirmation');
  const unpurchased = '00000000-0000-4000-8000-000000000502';
  data.items.push({ ...data.items[0], artworkVersionId: unpurchased, digitalAddon: false, digitalAddonPriceCents: 0 });
  data.readyDigitalVersionIds.push(unpurchased);
  data.digitalDownloads.push({ artworkVersionId: unpurchased, downloadUrl: 'https://preview.example.test/unpurchased' });
  const rendered = await renderTransactionalEmail({ kind: 'confirmation', data, supportEmail: previewSupportEmail });
  for (const body of [rendered.html, rendered.text]) {
    assert.match(body, /Download artwork/);
    assert.ok(body.includes(data.digitalDownloads[0].downloadUrl));
    assert.doesNotMatch(body, /preview\.example\.test\/unpurchased/);
    assert.doesNotMatch(body, /View order|preview only|sandbox/i);
  }
});

test('confirmation includes purchased ready downloads at any positive integer price', async () => {
  for (const digitalAddonPriceCents of [1, 1000, 1500, 2000]) {
    const data = createPreviewData('confirmation');
    data.items[0].digitalAddonPriceCents = digitalAddonPriceCents;
    const rendered = await renderTransactionalEmail({ kind: 'confirmation', data, supportEmail: previewSupportEmail });
    for (const body of [rendered.html, rendered.text]) {
      assert.match(body, /Download artwork/);
      assert.match(body, /Digital copy included/);
      assert.ok(body.includes(data.digitalDownloads[0].downloadUrl));
    }
  }
});

test('customer shipping copy links to the supplied carrier tracking destination', async () => {
  const data = createPreviewData('shipping', { origin: 'https://thecompanionpiece.com' });
  data.sandbox = false;
  data.customerName = 'Alex';
  data.orderNumber = '0001';
  data.items[0].designName = 'The Boop';
  data.items[0].petName = '';
  const trackingUrl = 'https://carrier.example.test/track/shipment-fixture';
  data.shipments = [{ carrier: 'Carrier', trackingNumber: 'shipment-fixture', trackingUrl }];
  const { html, text } = await renderTransactionalEmail({ kind: 'shipping', data, supportEmail: previewSupportEmail });
  for (const body of [html, text]) {
    assert.match(body, /Your artwork is framed, packed and headed to its new home/);
    assert.match(body, /Tracking updates may take a little time/);
    assert.ok(body.includes(trackingUrl));
    assert.doesNotMatch(body, /Sandbox test only|Synthetic Preview Customer|PREVIEW-NOT-REAL|preview only|FAKE-EMAIL/);
  }
  assert.ok(html.includes(`href="${trackingUrl}"`));
  assert.match(text, /Track your order/);
});

test('shipping preserves each provider tracking URL and never invents arrival estimates or unsafe links', async () => {
  const data = createPreviewData('shipping');
  data.sandbox = true;
  data.testNotice = 'Sandbox test preview only';
  data.shipments = [
    { carrier: 'UPS', trackingNumber: '1Z0000000000000001', trackingUrl: 'https://www.ups.com/track?tracknum=1Z0000000000000001', estimatedArrival: 'December 21–23' },
    { carrier: 'USPS', trackingNumber: '0000000000000000000001', trackingUrl: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=0000000000000000000001' },
  ];
  const { html, text } = await renderTransactionalEmail({ kind: 'shipping', data, supportEmail: previewSupportEmail });
  for (const shipment of data.shipments) assert.ok(html.includes(`href="${shipment.trackingUrl}"`));
  for (const body of [html, text]) {
    assert.doesNotMatch(body, /Sandbox test preview only|Sandbox test only/);
    assert.ok(body.includes('December 21–23'));
    for (const shipment of data.shipments) assert.ok(body.includes(shipment.trackingNumber));
  }
  assert.equal((html.match(/>Estimated delivery</g) || []).length, 1);
  assert.doesNotMatch(html, /left:-|margin-left:-/);
  assert.match(html, /aria-label="Confirmed complete\. Shipped current\. Delivered pending\."/);
  for (const trackingUrl of [null, 'javascript:alert(1)', 'http://carrier.invalid/track', 'https://user:password@carrier.invalid/track']) {
    data.shipments = [{ carrier: 'UPS', trackingNumber: '1Z0000000000000001', trackingUrl }];
    const rendered = await renderTransactionalEmail({ kind: 'shipping', data, supportEmail: previewSupportEmail });
    for (const body of [rendered.html, rendered.text]) assert.doesNotMatch(body, /Track your order|Estimated delivery|View shipping details/);
  }
});

test('delivered layout completes all steps and links only to supplied carrier tracking', async () => {
  const data = createPreviewData('delivery');
  data.sandbox = true;
  data.testNotice = 'Sandbox test preview only';
  data.deliveredAt = '2026-12-22T15:30:00.000Z';
  const trackingUrl = 'https://www.ups.com/track?tracknum=1Z0000000000000001';
  data.shipments = [{ carrier: 'UPS', trackingNumber: '1Z0000000000000001', trackingUrl, estimatedArrival: 'DO NOT USE ESTIMATE' }];
  const { html, text } = await renderTransactionalEmail({ kind: 'delivery', data, supportEmail: previewSupportEmail });
  assert.ok(html.includes(`href="${trackingUrl}"`));
  assert.match(html, /aria-label="Confirmed complete\. Shipped complete\. Delivered complete\."/);
  assert.equal((html.match(/>✓<\/p>/g) || []).length, 3);
  assert.doesNotMatch(html, /left:-|margin-left:-/);
  for (const body of [html, text]) {
    assert.match(body, /View delivery details/);
    assert.match(body, /December 22, 2026/);
    assert.match(body, /Delivered by UPS/);
    assert.ok(body.includes(trackingUrl));
    assert.doesNotMatch(body, /Sandbox test preview only|Sandbox test only|DO NOT USE ESTIMATE|Estimated delivery|Track your order/);
  }
  for (const unsafe of [null, 'javascript:alert(1)', 'http://carrier.invalid/track', 'https://user:password@carrier.invalid/track']) {
    data.shipments[0].trackingUrl = unsafe;
    delete data.deliveredAt;
    const rendered = await renderTransactionalEmail({ kind: 'delivery', data, supportEmail: previewSupportEmail });
    for (const body of [rendered.html, rendered.text]) assert.doesNotMatch(body, /View delivery details|December 22, 2026|DO NOT USE ESTIMATE/);
  }
});

test('physical-only confirmation omits downloads; partial-ready preview renders only supplied ready links', async () => {
  const physical = createPreviewData('confirmation');
  physical.items[0].digitalAddon = false;
  physical.items[0].digitalAddonPriceCents = 0;
  physical.digitalDownloads = [];
  const rendered = await renderTransactionalEmail({ kind: 'confirmation', data: physical, supportEmail: previewSupportEmail });
  for (const body of [rendered.html, rendered.text]) {
    assert.doesNotMatch(body, /Download artwork|A little something for now|Digital copy included|View your order|Your private order link/i);
    assert.doesNotMatch(body, /View order/);
  }
  const partial = createPreviewData('confirmation', { origin: 'https://preview.example.test' });
  partial.items.push({ ...partial.items[0], designName: 'Not ready yet — synthetic', petName: 'Other synthetic pet' },
    { ...physical.items[0], designName: 'Physical only — synthetic' });
  const result = await renderTransactionalEmail({ kind: 'confirmation', data: partial, supportEmail: previewSupportEmail });
  for (const body of [result.html, result.text]) {
    assert.ok(body.includes('Not ready yet'));
    assert.ok(body.includes('Physical only'));
    assert.ok(body.includes('Download artwork'));
    assert.doesNotMatch(body, /Download Not ready|Download Physical only/);
  }
});

test('React escapes synthetic untrusted text in all templates', async () => {
  for (const kind of previewKinds) {
    const data = createPreviewData(kind);
    data.items[0].designName = '<script>alert("preview")</script> & sample';
    data.shippingAddress.name = '<b>not markup</b>';
    const { html } = await renderTransactionalEmail({ kind, data, supportEmail: previewSupportEmail });
    assert.ok(html.includes('&lt;script&gt;'));
    assert.doesNotMatch(html, /<script\b|<b>not markup/);
  }
});

test('fixtures are fresh, whitelist kinds, validate origins, and use a real no-mat PNG', async () => {
  const one = createPreviewData('confirmation');
  one.items[0].petName = 'mutated';
  one.digitalDownloads[0].downloadUrl = 'https://mutated.example.test';
  assert.notEqual(createPreviewData('confirmation').items[0].petName, 'mutated');
  assert.notEqual(createPreviewData('confirmation').digitalDownloads[0].downloadUrl, 'https://mutated.example.test');
  for (const kind of ['refund', '__proto__', '../shipping', undefined]) assert.throws(() => createPreviewData(kind));
  for (const origin of ['http://remote.test', 'https://user:secret@example.test', 'https://example.test/private', 'https://example.test/?token=secret', 'javascript:alert(1)']) {
    assert.throws(() => createPreviewData('digital', { origin }));
  }
  assert.equal((await readFile(previewArtworkFile)).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
});

test('loopback preview server has exact read-only routes and never serves arbitrary files', async t => {
  const server = await startEmailPreviewServer({ port: 0 });
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  assert.equal(server.address().address, '127.0.0.1');
  const base = `http://127.0.0.1:${server.address().port}`;
  const index = await fetch(base);
  assert.equal(index.status, 200);
  assert.match(await index.text(), /Synthetic preview only/);
  for (const kind of previewKinds) {
    for (const suffix of ['', '.txt']) {
      const result = await fetch(`${base}/${kind}${suffix}`, { headers: { Host: 'attacker.example.test' } });
      assert.equal(result.status, 200);
      assert.match(result.headers.get('content-type'), suffix ? /text\/plain/ : /text\/html/);
      assert.ok((await result.text()).toLowerCase().includes(subjects[kind].toLowerCase()));
    }
  }
  const image = await fetch(`${base}${previewArtworkPath}`);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), await readFile(previewArtworkFile));
  for (const route of ['/send', '/.env.local', '/artwork/bath-example-v1.png', '/artwork/%2e%2e/.env', '/confirmation?send=true', '/confirmation/']) {
    assert.equal((await fetch(`${base}${route}`)).status, 404);
  }
  assert.equal((await fetch(`${base}/confirmation`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${base}/digital`, { method: 'HEAD' })).status, 200);
});

const approved = { APP_ENV: 'test', COMMUNICATIONS_MODE: 'sandbox', RESEND_API_KEY: 'fixture-not-a-secret',
  RESEND_FROM_EMAIL: 'orders@mail.sandbox.test', RESEND_REPLY_TO_EMAIL: 'support@mail.sandbox.test',
  RESEND_DOMAIN_VERIFIED: 'true', RESEND_SANDBOX_ALLOWLIST_VERIFIED: 'true',
  RESEND_SANDBOX_RECIPIENTS: 'explicit@example.test,other@example.test', RESEND_TEST_RECIPIENT: 'explicit@example.test',
  RESEND_NONPRODUCTION_DOMAINS: 'mail.sandbox.test', RESEND_PRODUCTION_DOMAIN: 'production.test', COMMUNICATIONS_OWNER_EMAIL: 'explicit@example.test' };

test('queued-send CLI requires explicit opt-in and approvals before touching storage', async () => {
  let calls = 0;
  const output = [];
  const options = { load: async () => { calls++; throw new Error('private database diagnostic'); }, log: value => output.push(value), error: value => output.push(value) };
  for (const args of [[], ['confirmation'], ['digital'], ['--send-queued', 'shipping'], ['--send-queued', '--recipient=other@example.test']]) {
    assert.equal(await runSendTestEmailCli({ ...options, args, env: approved }), 1);
  }
  for (const change of [{ COMMUNICATIONS_MODE: 'production' }, { APP_ENV: 'production' }, { VERCEL_ENV: 'production' },
    { RESEND_TEST_RECIPIENT: '' }, { RESEND_TEST_RECIPIENT: 'outsider@example.test' }, { RESEND_REPLY_TO_EMAIL: '' },
    { RESEND_DOMAIN_VERIFIED: 'false' }, { RESEND_SANDBOX_ALLOWLIST_VERIFIED: 'false' }]) {
    assert.equal(await runSendTestEmailCli({ ...options, args: ['--send-queued'], env: { ...approved, ...change } }), 1);
  }
  assert.equal(calls, 0);
  assert.equal(await runSendTestEmailCli({ ...options, args: ['--send-queued'], env: approved }), 1);
  assert.equal(calls, 1);
  assert.doesNotMatch(output.join('\n'), /explicit@example|fixture-not-a-secret|private database/);
});

test('queued-send delegates only one durable job, narrows recipient and disables alert enqueueing', async () => {
  const client = {}, output = [];
  let invoked = 0;
  const code = await runSendTestEmailCli({ args: ['--send-queued'], env: approved,
    load: async env => { assert.equal(env.RESEND_SANDBOX_RECIPIENTS, approved.RESEND_TEST_RECIPIENT); return client; },
    worker: async options => {
      invoked++;
      assert.equal(options.client, client);
      assert.equal(options.maxJobs, 1);
      assert.equal(options.env.COMMUNICATIONS_OWNER_EMAIL, '');
      assert.equal(options.env.RESEND_TEST_RECIPIENT, approved.RESEND_TEST_RECIPIENT);
      return { disabled: false, processed: 1 };
    }, log: value => output.push(value), error: assert.fail });
  assert.equal(code, 0);
  assert.equal(invoked, 1);
  assert.deepEqual(JSON.parse(output[0]), { processed: 1, delivered: 'not_asserted' });
  assert.equal(approved.RESEND_SANDBOX_RECIPIENTS, 'explicit@example.test,other@example.test');
});