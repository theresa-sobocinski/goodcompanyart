import { readFile, writeFile, chmod, mkdir } from 'node:fs/promises';
import { validationEnvironment } from './validate-artelo.mjs';
import { sandboxArteloEnabled } from '../sandbox-policy.mjs';
import { sandboxEnabled } from '../sandbox-commerce.mjs';
import { loadPrintProfile } from '../print-renderer.mjs';
import Stripe from 'stripe';

const env = await validationEnvironment();
if (!sandboxEnabled(env) || !env.ARTELO_API_KEY) throw new Error('Existing localhost sandbox Stripe and Artelo keys required.');
const profile = await loadPrintProfile(env.ARTELO_ADOBE_RGB_ICC_PATH);
const stripe = new Stripe(env.STRIPE_SECRET_KEY, { maxNetworkRetries: 0 });
const balance = await stripe.balance.retrieve();
if (balance.livemode !== false) throw new Error('Stripe sandbox verification failed.');
// Bootstrap existing private credentials; never print them or place them in args.
const file = new URL('../.env.local', import.meta.url);
let text = await readFile(file, 'utf8');
const settings = { APP_ENV: 'development', APP_URL: 'http://127.0.0.1:4243', STRIPE_SANDBOX_TEST_MODE: 'true',
  STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY, ARTELO_API_KEY: env.ARTELO_API_KEY,
  STRIPE_ALLOW_LIVE_PAYMENTS: 'false', FULFILLMENT_MODE: 'disabled', PRODUCTION_FULFILLMENT_ENABLED: 'false',
  ARTELO_MODE: 'disabled', ARTELO_PHYSICAL_QA_APPROVED: 'false', ARTELO_SANDBOX_AUTO_FULFILLMENT_ENABLED: 'true',
  SANDBOX_CONFIRMATION_EMAIL: 'goodcompanyorders@gmail.com', ANALYTICS_ENABLED: 'false', META_ENABLED: 'false' };
if (!sandboxArteloEnabled({ ...env, ...settings })) throw new Error('Unsafe sandbox settings.');
for (const [name, value] of Object.entries(settings)) {
  const pattern = new RegExp(`^${name}=.*$`, 'm');
  text = pattern.test(text) ? text.replace(pattern, () => `${name}=${value}`) : `${text}\n${name}=${value}\n`;
}
await writeFile(file, text, { mode: 0o600 }); await chmod(file, 0o600);
const report = { preparedAt: new Date().toISOString(), origin: settings.APP_URL,
  stripeSandboxApiVerified: balance.livemode === false, sandboxKeysOnly: true, arteloTestOrdersOnly: true,
  liveFulfillmentEnabled: false, approvedConfirmationAddress: settings.SANDBOX_CONFIRMATION_EMAIL,
  emailProviderConfigured: Boolean(env.RESEND_API_KEY && env.RESEND_FROM_EMAIL),
  emailSendingEnabled: false, emailNote: 'Sender and nonproduction domain verification are required before email can be enabled; no emails sent during preparation.',
  genuineAdobeRgbProfileLoaded: profile.bytes.length > 0,
  manualCheckoutCompleted: false, paidOrderPlaced: false, deployed: false, pushed: false };
const directory = new URL('../.local/', import.meta.url); await mkdir(directory, { recursive: true, mode: 0o700 });
await writeFile(new URL('stripe-sandbox-e2e-readiness.json', directory), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
console.log(JSON.stringify(report, null, 2));