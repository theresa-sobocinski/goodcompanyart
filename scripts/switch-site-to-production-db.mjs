import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parse } from 'dotenv';

// Points thecompanionpiece.com at the production database, then redeploys it.
// Real payments, Artelo sending and production email stay OFF (those switches are not touched).
// Values are read from .env.production.local and piped to the Vercel CLI; nothing secret is printed.
// Usage (project folder, on the Mac): node scripts/switch-site-to-production-db.mjs --switch
const SCOPE = ['--project', 'goodcompanyart', '--scope', 'wallace-2f6b'];
const KEYS = [
  ['APP_ENV', false], ['SUPABASE_ENV', false], ['SUPABASE_PRODUCTION_PROJECT_REF', false],
  ['SUPABASE_PROJECT_REF', false], ['SUPABASE_URL', false], ['NEXT_PUBLIC_SUPABASE_URL', false],
  ['NEXT_PUBLIC_SUPABASE_ANON_KEY', false], ['SUPABASE_SECRET_KEY', true],
];
const fail = message => { console.error(message); process.exit(1); };

if (process.argv.slice(2).join(' ') !== '--switch') fail('Run with --switch.');
const env = parse(readFileSync('.env.production.local'));
if (env.APP_ENV !== 'production' || env.SUPABASE_ENV !== 'production') fail('.env.production.local is not production.');
const ref = env.SUPABASE_PRODUCTION_PROJECT_REF;
if (!/^[a-z0-9]{20}$/.test(ref || '') || env.SUPABASE_PROJECT_REF !== ref
  || env.SUPABASE_URL !== `https://${ref}.supabase.co` || env.NEXT_PUBLIC_SUPABASE_URL !== env.SUPABASE_URL) {
  fail('Production database settings are inconsistent; nothing changed.');
}
for (const [key] of KEYS) if (!env[key]) fail(`${key} is missing; nothing changed.`);
for (const unsafe of ['STRIPE_ALLOW_LIVE_PAYMENTS', 'PRODUCTION_FULFILLMENT_ENABLED']) {
  if (env[unsafe] === 'true') fail(`${unsafe} is on in .env.production.local; refusing.`);
}

for (const [key, sensitive] of KEYS) {
  const result = spawnSync('npx', ['--yes', 'vercel', 'env', 'add', key, '--environment', 'production', ...SCOPE,
    ...(sensitive ? ['--sensitive'] : []), '--force', '--yes'], { input: env[key], encoding: 'utf8', timeout: 120_000 });
  if (result.status !== 0) fail(`Saving ${key} to Vercel failed. Earlier settings may already be saved; the live site is unchanged until it redeploys.`);
  console.log(`Saved ${key}`);
}
const deploy = spawnSync('npx', ['--yes', 'vercel', 'redeploy', 'thecompanionpiece.com', '--target', 'production',
  '--scope', 'wallace-2f6b'], { encoding: 'utf8', timeout: 600_000 });
console.log(deploy.status === 0 ? 'Redeployed: the live site now uses the production database.'
  : 'Settings saved, but the redeploy failed. Tell Claude (the live site is still on the old database).');
