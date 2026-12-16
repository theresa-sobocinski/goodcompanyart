import { mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import dotenv from 'dotenv';
import { communicationsPolicy, communicationSender, sendCommunication } from '../customer-communications.mjs';
import { renderTransactionalEmail, subjects } from '../emails/transactional.mjs';
import { createPreviewData, previewKinds, previewArtworkPath } from '../emails/preview-data.mjs';

// Owner-approved synthetic inbox QA only. No Supabase, Stripe, Artelo, real order
// queue, production activation, or paid generation. One frozen send per call;
// persistent state prevents repeated invocations from minting duplicate sends.
const origin = 'https://thecompanionpiece.com';
const recipient = 'goodcompanyorders@gmail.com';
const directory = new URL('../.local/', import.meta.url);
const lockFile = new URL('fake-order-email-tests.lock', directory);

export function emailTestRunFile(args) {
  if (![1, 2].includes(args.length) || !['--send-next-fake-order', '--check'].includes(args[0])) throw new Error('explicit_test_action_required');
  if (args.length === 1) return new URL('fake-order-email-tests.json', directory);
  const match = /^--run=([a-z0-9][a-z0-9-]{0,63})$/.exec(args[1]);
  if (!match) throw new Error('invalid_test_run');
  // A separately authorized copy review must never reset earlier frozen sends.
  return new URL(`fake-order-email-review-${match[1]}.json`, directory);
}

export function fakeEmailEnvironment(env) {
  if (env.APP_ENV === 'production' || env.RESEND_ALLOW_PRODUCTION_SEND === 'true'
    || env.STRIPE_ALLOW_LIVE_PAYMENTS === 'true' || env.PRODUCTION_FULFILLMENT_ENABLED === 'true'
    || env.FULFILLMENT_MODE === 'live' || env.ARTELO_MODE === 'live' || env.VERCEL_ENV
    || !/^(sk|rk)_test_\S+$/.test(env.STRIPE_SECRET_KEY || '')) throw new Error('unsafe_test_environment');
  const isolated = { ...env, APP_ENV: 'development', GENERATION_ENABLED: 'false',
    COMMUNICATIONS_MODE: 'sandbox', RESEND_ALLOW_PRODUCTION_SEND: 'false',
    RESEND_ROOT_DOMAIN_TEST_APPROVED: 'true', RESEND_TEST_RECIPIENT: recipient,
    RESEND_SANDBOX_RECIPIENTS: recipient, RESEND_SANDBOX_ALLOWLIST_VERIFIED: 'true',
    RESEND_FROM_EMAIL: 'orders@thecompanionpiece.com', RESEND_FROM_NAME: 'The Companion Piece',
    RESEND_REPLY_TO_EMAIL: 'hello@thecompanionpiece.com', APP_ORIGIN: origin };
  if (!communicationsPolicy(isolated, recipient, false)) throw new Error('test_sender_not_configured');
  return isolated;
}

export async function fakeEmailJob(kind, env, runId) {
  const data = createPreviewData(kind, { origin });
  data.orderNumber = `FAKE-EMAIL-TEST-${kind.toUpperCase()}`;
  data.createdAt = new Date().toISOString();
  data.testNotice = 'Fictional order for inbox testing only. Artwork, totals, address, shipment and delivery are synthetic. Links open the public storefront or sample artwork.';
  data.orderUrl = origin + '/';
  data.digitalDownloads = ['confirmation', 'digital'].includes(kind)
    ? [{ designName: 'Boop — public test sample', downloadUrl: origin + previewArtworkPath }] : [];
  if (['confirmation', 'digital', 'shipping', 'delivery'].includes(kind)) {
    // Customer-facing copy review only; job identity/mode/recipient stay isolated.
    // Keep the public asset URL; do not invent a paid private entitlement.
    data.sandbox = false;
    delete data.testNotice;
    delete data.customerName;
    data.orderNumber = '0001';
    data.items = data.items.map(item => ({ ...item, designName: 'The Boop', petName: '' }));
    if (kind === 'confirmation' || kind === 'digital') {
      data.digitalDownloads = [{ artworkVersionId: data.items[0].artworkVersionId, designName: 'The Boop', downloadUrl: origin + previewArtworkPath }];
      data.digitalDownloadNote = 'Open the link above to view and save your artwork.';
    }
  }
  if (kind === 'shipping') {
    // No parcel exists for inbox QA. Never fabricate carrier tracking or use
    // the storefront homepage as a shipment-tracking destination.
    data.shipments = [];
    data.orderUrl = null;
  }
  if (kind === 'confirmation') {
    data.customerName = 'Alex Morgan';
    data.shippingAddress = { name: data.customerName, street1: '123 Oak Street',
      city: 'San Francisco', state: 'CA', zipcode: '94103', country: 'US' };
  }
  const rendered = await renderTransactionalEmail({ kind, data, supportEmail: env.RESEND_REPLY_TO_EMAIL });
  return { id: randomUUID(), kind, livemode: false, template_version: 4, recipient,
    created_at: data.createdAt, first_attempt_at: data.createdAt,
    provider_request_key: `fake-inbox-test:${runId}:${kind}`,
    request_payload: { from: communicationSender(env, 4), to: [recipient],
      reply_to: env.RESEND_REPLY_TO_EMAIL, subject: subjects[kind], ...rendered }, status: 'unsent' };
}

const save = async (state, stateFile) => {
  const temporary = new URL(`${stateFile.href}.tmp`);
  await writeFile(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(temporary, stateFile);
};
async function readState(stateFile) {
  try { return JSON.parse(await readFile(stateFile, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export async function runFakeEmailTests(args, env, request = globalThis.fetch) {
  const stateFile = emailTestRunFile(args);
  const isolated = fakeEmailEnvironment(env);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const lock = await open(lockFile, 'wx', 0o600);
  try {
    let state = await readState(stateFile);
    if (args[0] === '--check') {
      if (!state) throw new Error('no_test_run');
      for (const job of state.jobs.filter(job => job.providerId)) {
        const response = await request(`https://api.resend.com/emails/${job.providerId}`, {
          headers: { Authorization: `Bearer ${isolated.RESEND_API_KEY}` }, signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error('provider_status_unavailable');
        const result = await response.json();
        job.providerEvent = result.last_event;
      }
      await save(state, stateFile);
    } else {
      if (!state) {
        state = { runId: randomUUID(), jobs: [] };
        for (const kind of previewKinds) state.jobs.push(await fakeEmailJob(kind, isolated, state.runId));
        await save(state, stateFile);
      }
      if (state.jobs.some(job => !['unsent', 'accepted'].includes(job.status))) throw new Error('ambiguous_send_requires_review');
      const job = state.jobs.find(job => job.status === 'unsent');
      if (!job) throw new Error('four_tests_already_sent');
      job.status = 'sending';
      await save(state, stateFile); // Freeze identity and exact request BEFORE any network call.
      const result = await sendCommunication(job, { env: isolated, fetch: request });
      job.status = result.outcome;
      job.providerId = result.providerId || null;
      job.failure = result.failure || null;
      await save(state, stateFile);
      if (result.outcome !== 'accepted') throw new Error('test_send_not_accepted');
    }
    return state.jobs.map(job => ({ kind: job.kind, status: job.status,
      providerEvent: job.providerEvent || 'not_checked', providerId: job.providerId || null }));
  } finally {
    await lock.close();
    await unlink(lockFile);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  dotenv.config({ path: '.env.local', quiet: true });
  try { console.log(JSON.stringify(await runFakeEmailTests(process.argv.slice(2), process.env))); }
  catch { console.error('Fake-order inbox test stopped safely; private details suppressed. Inspect the isolated test record before retrying.'); process.exitCode = 1; }
}