import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import Stripe from 'stripe';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { checkoutBranding } from '../checkout-branding.mjs';
import { appEnvironment, stripeReady } from '../environment.mjs';

const accountId = 'acct_1UjRlHECrwnSClLg';
const endpointUrl = 'https://thecompanionpiece.com/api/stripe/webhook';
const manifestUrl = new URL('../.local/stripe-sandbox-setup.json', import.meta.url);
export const webhookEvents = ['checkout.session.completed', 'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed', 'checkout.session.expired', 'refund.created', 'refund.updated',
  'refund.failed', 'charge.refund.updated', 'charge.refunded', 'charge.dispute.created', 'charge.dispute.updated',
  'charge.dispute.closed', 'customer.created'];

export function assertSandbox(env) {
  if (!/^(sk|rk)_test_\S+$/.test(env.STRIPE_SECRET_KEY || '') || !stripeReady(env) ||
      appEnvironment(env) !== 'development' || env.STRIPE_ALLOW_LIVE_PAYMENTS === 'true') {
    throw new Error('Dedicated development test credentials and disabled live payments required.');
  }
}
export function rateMatches(rate, amount) {
  return rate?.livemode === false && rate.active === true && rate.type === 'fixed_amount' &&
    rate.fixed_amount?.currency === 'usd' && rate.fixed_amount?.amount === amount;
}
function hostedVariable(name, value, sensitive = false) {
  const child = spawnSync('npx', ['vercel', 'env', 'add', name, '--environment', 'production',
    '--project', 'goodcompanyart', '--scope', 'wallace-2f6b', ...(sensitive ? ['--sensitive'] : []),
    '--force', '--yes'], { input: value, encoding: 'utf8' });
  if (child.status !== 0) throw new Error(`Hosted ${name} update failed; private output suppressed.`);
}
async function persist(manifest) {
  await mkdir(new URL('../.local/', import.meta.url), { recursive: true });
  await writeFile(manifestUrl, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  await chmod(manifestUrl, 0o600);
}
async function configure() {
  const env = dotenv.parse(await readFile(new URL('../.env.local', import.meta.url), 'utf8'));
  assertSandbox(env);
  const stripe = new Stripe(env.STRIPE_SECRET_KEY, { maxNetworkRetries: 0, timeout: 15000 });
  const account = await stripe.accounts.retrieve();
  if (account.id !== accountId) throw new Error('Unexpected sandbox account; no configuration changed.');
  let manifest;
  try { manifest = JSON.parse(await readFile(manifestUrl, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; manifest = { accountId, endpointUrl }; }
  if (manifest.accountId !== accountId || manifest.endpointUrl !== endpointUrl) throw new Error('Setup scope changed.');
  for (const [name, amount] of [['standardRateId', 695], ['freeRateId', 0]]) {
    let rate;
    if (manifest[name]) rate = await stripe.shippingRates.retrieve(manifest[name]);
    else {
      const rates = await stripe.shippingRates.list({ active: true, limit: 100 }).autoPagingToArray({ limit: 1000 });
      rate = rates.find(row => rateMatches(row, amount));
      rate ||= await stripe.shippingRates.create({ display_name: amount ? 'Standard shipping' : 'Free standard shipping',
        type: 'fixed_amount', fixed_amount: { amount, currency: 'usd' },
        metadata: { storefront: 'goodcompanyart', purpose: 'companion-piece-sandbox-setup' } },
      { idempotencyKey: `companion-piece-sandbox-rate-usd-${amount}-v1` });
    }
    if (!rateMatches(rate, amount)) throw new Error('Sandbox shipping rate mismatch.');
    manifest[name] = rate.id; await persist(manifest);
  }
  const endpoints = await stripe.webhookEndpoints.list({ limit: 100 }).autoPagingToArray({ limit: 1000 });
  let endpoint = manifest.endpointId ? endpoints.find(row => row.id === manifest.endpointId) : null;
  if (!endpoint) {
    if (endpoints.some(row => row.url === endpointUrl)) throw new Error('Endpoint exists without its retained secret; reconcile rather than rotate.');
    endpoint = await stripe.webhookEndpoints.create({ url: endpointUrl, enabled_events: webhookEvents,
      description: 'Companion Piece — development Stripe sandbox only',
      metadata: { storefront: 'goodcompanyart', environment: 'development' } },
    { idempotencyKey: 'companion-piece-sandbox-hosted-webhook-v2' });
    if (endpoint.livemode !== false || !endpoint.secret) throw new Error('Non-test or incomplete endpoint response.');
    manifest.endpointId = endpoint.id; manifest.endpointSecret = endpoint.secret; await persist(manifest);
  }
  if (endpoint.livemode !== false || endpoint.url !== endpointUrl || !manifest.endpointSecret ||
      endpoint.status !== 'enabled' || webhookEvents.some(kind => !endpoint.enabled_events.includes(kind))) {
    throw new Error('Sandbox endpoint settings mismatch; no secret was rotated.');
  }
  hostedVariable('STRIPE_SHIPPING_RATE_ID', manifest.standardRateId);
  hostedVariable('STRIPE_FREE_SHIPPING_RATE_ID', manifest.freeRateId);
  hostedVariable('STRIPE_WEBHOOK_SECRET', manifest.endpointSecret, true);
  // Only non-secret shipping IDs change locally. The CLI signing secret is
  // deliberately retained: hosted endpoint and local listener use different keys.
  const localUrl = new URL('../.env.local', import.meta.url);
  let local = await readFile(localUrl, 'utf8');
  for (const [name, value] of [['STRIPE_SHIPPING_RATE_ID', manifest.standardRateId], ['STRIPE_FREE_SHIPPING_RATE_ID', manifest.freeRateId]]) {
    const pattern = new RegExp(`^${name}=.*$`, 'gm');
    local = pattern.test(local) ? local.replace(pattern, `${name}=${value}`) : `${local.trimEnd()}\n${name}=${value}\n`;
  }
  await writeFile(localUrl, local, { mode: 0o600 }); await chmod(localUrl, 0o600);
  console.log(JSON.stringify({ accountId, standardRateId: manifest.standardRateId, standardCents: 695,
    freeRateId: manifest.freeRateId, freeCents: 0, endpointId: endpoint.id, endpointMode: 'test',
    hostedVariablesUpdated: true, localListenerSecretPreserved: true, existingDeploymentRedeployRequired: true }));
}
async function wallets() {
  const env = dotenv.parse(await readFile(new URL('../.env.local', import.meta.url), 'utf8')); assertSandbox(env);
  const stripe = new Stripe(env.STRIPE_SECRET_KEY, { maxNetworkRetries: 0, timeout: 15000 });
  if ((await stripe.accounts.retrieve()).id !== accountId) throw new Error('Unexpected sandbox account.');
  const configurations = await stripe.paymentMethodConfigurations.list({ limit: 100 });
  const config = configurations.data.find(row => row.is_default && row.active && row.livemode === false);
  if (!config) throw new Error('No default test payment method configuration.');
  const result = await stripe.paymentMethodConfigurations.update(config.id,
    { google_pay: { display_preference: { preference: 'on' } } });
  if (result.livemode !== false) throw new Error('Wallet response mode mismatch.');
  console.log(JSON.stringify({ configurationId: result.id, mode: 'test', googlePay: result.google_pay,
    applePay: result.apple_pay, deviceEligibilityTested: false }));
}
async function branding() {
  const localUrl = new URL('../.env.local', import.meta.url);
  const env = dotenv.parse(await readFile(localUrl, 'utf8')); assertSandbox(env);
  const stripe = new Stripe(env.STRIPE_SECRET_KEY, { maxNetworkRetries: 0, timeout: 15000 });
  if ((await stripe.accounts.retrieve()).id !== accountId) throw new Error('Unexpected sandbox account.');
  const manifest = JSON.parse(await readFile(manifestUrl, 'utf8'));
  if (manifest.accountId !== accountId) throw new Error('Manifest scope mismatch.');
  const svg = await readFile(new URL('../public/companion-piece-logo.svg', import.meta.url));
  const png = await sharp(svg).png().toBuffer();
  const hash = createHash('sha256').update(png).digest('hex');
  if (manifest.logoHash && manifest.logoHash !== hash) throw new Error('Brand artwork changed; new upload requires explicit review.');
  const file = manifest.logoFileId ? await stripe.files.retrieve(manifest.logoFileId)
    : await stripe.files.create({ purpose: 'business_logo', file: { data: png, name: 'companion-piece-logo.png', type: 'image/png' } },
      { idempotencyKey: `companion-piece-sandbox-brand-${hash}` });
  if (file.purpose !== 'business_logo' || !/^file_[A-Za-z0-9]+$/.test(file.id)) throw new Error('Brand file mismatch.');
  manifest.logoFileId = file.id; manifest.logoHash = hash; await persist(manifest);
  await writeFile(new URL('../public/companion-piece-logo.png', import.meta.url), png);
  hostedVariable('STRIPE_CHECKOUT_LOGO_FILE_ID', file.id);
  hostedVariable('COMMERCE_SUPPORT_EMAIL', 'hello@thecompanionpiece.com');
  let local = await readFile(localUrl, 'utf8');
  for (const [name, value] of [['STRIPE_CHECKOUT_LOGO_FILE_ID', file.id], ['COMMERCE_SUPPORT_EMAIL', 'hello@thecompanionpiece.com']]) {
    const pattern = new RegExp(`^${name}=.*$`, 'gm');
    local = pattern.test(local) ? local.replace(pattern, `${name}=${value}`) : `${local.trimEnd()}\n${name}=${value}\n`;
  }
  await writeFile(localUrl, local, { mode: 0o600 }); await chmod(localUrl, 0o600);
  const settings = checkoutBranding({ ...env, STRIPE_CHECKOUT_LOGO_FILE_ID: file.id, COMMERCE_SUPPORT_EMAIL: 'hello@thecompanionpiece.com' });
  // API acceptance probe only: never visit/pay; immediately expire it. Foreign
  // storefront marker prevents settlement, emails and supplier work on expiry.
  const session = await stripe.checkout.sessions.create({ mode: 'payment', ...settings,
    line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: 100,
      product_data: { name: 'Companion Piece branding probe — never pay' } } }],
    success_url: 'http://127.0.0.1:4243/', cancel_url: 'http://127.0.0.1:4243/',
    metadata: { storefront: 'companion-readiness-only', no_payment: 'true' } });
  await stripe.checkout.sessions.expire(session.id);
  if (session.livemode !== false || session.branding_settings?.display_name !== 'Companion Piece' ||
      session.branding_settings?.logo?.file !== file.id) throw new Error('Checkout branding acceptance mismatch.');
  console.log(JSON.stringify({ checkoutDisplayName: session.branding_settings.display_name,
    logoFileId: file.id, supportEmail: 'hello@thecompanionpiece.com', probeSessionExpired: true,
    accountPublicNameChanged: false, sourceDeploymentRequired: true, noPayment: true }));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    if (process.argv.slice(2).join(' ') === '--configure') await configure();
    else if (process.argv.slice(2).join(' ') === '--wallets') await wallets();
    else if (process.argv.slice(2).join(' ') === '--branding') await branding();
    else throw new Error('Use --configure, --wallets or --branding; all actions are test-only.');
  } catch (error) {
    console.error(JSON.stringify({ failed: true, type: error.type || error.name, code: error.code || null,
      message: error.type ? 'Stripe rejected sandbox setup; private details suppressed.' : error.message }));
    process.exitCode = 1;
  }
}