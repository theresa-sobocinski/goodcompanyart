import { spawn, spawnSync } from 'node:child_process';
import { readFile, writeFile, chmod } from 'node:fs/promises';
import dotenv from 'dotenv';
import { sandboxEnabled } from '../sandbox-commerce.mjs';

// Bootstrap the existing sandbox key privately, then keep signed webhook
// forwarding alive. Never put keys into arguments, output or shell history.
const file = new URL('../.env.local', import.meta.url);
const text = await readFile(file, 'utf8');
const local = dotenv.parse(text);
const base = dotenv.parse(await readFile(new URL('../.env', import.meta.url), 'utf8'));
const key = local.STRIPE_SECRET_KEY || base.STRIPE_SECRET_KEY;
const env = { ...local, STRIPE_SECRET_KEY: key };
if (!sandboxEnabled(env)) throw new Error('Explicit localhost sandbox mode and a test key are required.');
const childEnv = { ...process.env, STRIPE_API_KEY: key };
const probe = spawnSync('stripe', ['listen', '--print-secret'], { env: childEnv, encoding: 'utf8', timeout: 30000 });
const secret = probe.status === 0 ? probe.stdout.match(/\bwhsec_[a-zA-Z0-9]+\b/)?.[0] : null;
if (!secret) throw new Error('Could not initialize sandbox webhook signing; raw output suppressed.');
let updated = text;
for (const [name, value] of Object.entries({ STRIPE_SECRET_KEY: key, STRIPE_WEBHOOK_SECRET: secret })) {
  const pattern = new RegExp(`^${name}=.*$`, 'm');
  updated = pattern.test(updated) ? updated.replace(pattern, () => `${name}=${value}`) : `${updated}\n${name}=${value}\n`;
}
await writeFile(file, updated, { mode: 0o600 });
await chmod(file, 0o600);
console.log('Sandbox key and webhook signing secret saved privately. Live payments remain disabled.');
const listener = spawn('stripe', ['listen', '--events', 'checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired',
  '--forward-to', `${local.APP_URL}/api/stripe/webhook`], { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
for (const output of [listener.stdout, listener.stderr]) output.on('data', bytes => {
  const text = bytes.toString();
  if (/Ready!|ready to receive/i.test(text)) console.log('Sandbox webhook listener ready.');
  for (const match of text.matchAll(/checkout\.session\.(?:completed|async_payment_succeeded|async_payment_failed|expired)/g)) console.log(`Sandbox event: ${match[0]}`);
  for (const match of text.matchAll(/\[(\d{3})\]\s+POST/g)) console.log(`Sandbox webhook delivery: HTTP ${match[1]}`);
});
listener.on('error', () => { console.error('Sandbox listener failed; details suppressed.'); process.exitCode = 1; });
listener.on('exit', code => { process.exitCode = code || 0; });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => listener.kill(signal));