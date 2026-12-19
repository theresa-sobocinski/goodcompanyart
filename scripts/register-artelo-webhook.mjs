import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parse } from 'dotenv';

// One-time: registers https://thecompanionpiece.com/api/artelo/webhook with Artelo for order status
// changes (shipped, delivered, ...). Artelo returns a signing secret, which this saves to
// .env.production.local and Vercel production as ARTELO_WEBHOOK_SECRET. Nothing secret is printed.
// Usage (project folder, on the Mac): node scripts/register-artelo-webhook.mjs --register
export const WEBHOOK_URL = 'https://thecompanionpiece.com/api/artelo/webhook';
const API = 'https://www.artelo.com/api/open/webhooks/save';
const PRODUCTION_FILE = '.env.production.local';

const read = file => existsSync(file) ? parse(readFileSync(file)) : {};
const fail = message => { console.error(message); process.exit(1); };

if (process.argv.slice(2).join(' ') !== '--register') fail('Run with --register.');
const production = read(PRODUCTION_FILE), local = read('.env.local');
if (production.APP_ENV !== 'production') fail(`${PRODUCTION_FILE} is missing or not production.`);
if (production.ARTELO_WEBHOOK_SECRET) fail('A webhook secret is already saved; nothing changed.');
const key = production.ARTELO_API_KEY || local.ARTELO_API_KEY;
if (!key) fail('No Artelo API key found in .env.local.');

let body;
try {
  const response = await fetch(API, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ topic: 'OrderStatusChange', url: WEBHOOK_URL }),
  });
  if (!response.ok) fail(`Artelo refused the webhook (HTTP ${response.status}); nothing saved.`);
  body = await response.json();
} catch { fail('Could not reach Artelo; nothing saved.'); }
const { id, secret } = body || {};
if (typeof secret !== 'string' || !/^[\x21-\x7e]{16,512}$/.test(secret) || typeof id !== 'string') fail('Artelo response was not understood; nothing saved.');
if (body.url !== WEBHOOK_URL || body.topic !== 'OrderStatusChange') fail('Artelo saved an unexpected webhook; check the Artelo account.');

appendFileSync(PRODUCTION_FILE, `\n# Artelo order-status webhook (registered ${new Date().toISOString().slice(0, 10)})\nARTELO_WEBHOOK_ID=${id}\nARTELO_WEBHOOK_SECRET=${secret}\n`, { mode: 0o600 });
console.log(`Webhook registered (id ${id}) and secret saved to ${PRODUCTION_FILE}.`);

const vercel = spawnSync('npx', ['--yes', 'vercel', 'env', 'add', 'ARTELO_WEBHOOK_SECRET', '--environment', 'production',
  '--project', 'goodcompanyart', '--scope', 'wallace-2f6b', '--sensitive', '--force', '--yes'],
  { input: secret, encoding: 'utf8', timeout: 120_000 });
console.log(vercel.status === 0 ? 'Secret saved to Vercel production (sensitive).'
  : 'Vercel step failed (is the Vercel CLI logged in?). The secret is safe in .env.production.local; tell Claude.');
