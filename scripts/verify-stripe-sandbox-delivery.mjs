import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import dotenv from 'dotenv';
import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { assertSandbox } from './setup-stripe-sandbox.mjs';
import { assertSupabaseEnvironment } from '../environment.mjs';

try {
  if (process.argv.slice(2).join(' ') !== '--verify') throw new Error('Explicit --verify required.');
  const env = dotenv.parse(await readFile(new URL('../.env.local', import.meta.url), 'utf8'));
  assertSandbox(env); assertSupabaseEnvironment(env);
  const stripe = new Stripe(env.STRIPE_SECRET_KEY, { maxNetworkRetries: 0, timeout: 15000 });
  const manifest = JSON.parse(await readFile(new URL('../.local/stripe-sandbox-setup.json', import.meta.url), 'utf8'));
  if ((await stripe.accounts.retrieve()).id !== manifest.accountId) throw new Error('Account changed.');
  const customers = await stripe.events.list({ type: 'customer.created', limit: 100 });
  const event = customers.data.find(row => row.livemode === false &&
    row.data.object.metadata?.purpose === 'companion-piece-webhook-readiness');
  if (!event) throw new Error('Readiness event missing.');
  const db = createClient(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const receipt = await db.from('webhook_events').select('external_event_id,status,livemode,signature_verifier')
    .eq('external_event_id', event.id).maybeSingle();
  if (receipt.error || receipt.data?.status !== 'processed' || receipt.data.livemode !== false ||
      receipt.data.signature_verifier !== 'server-verified-stripe') throw new Error('Hosted real Stripe delivery is not yet verified.');
  console.log(JSON.stringify({ hostedRealStripeDelivery: true, eventId: event.id, endpointId: manifest.endpointId,
    storedStatus: receipt.data.status, paymentCreated: false }));
  // A separate temporary CLI probe leaves the owner's existing listener intact.
  // It checks the existing local secret in memory, never prints the CLI secret.
  const result = await new Promise((resolve, reject) => {
    const child = spawn('stripe', ['listen', '--events', 'checkout.session.expired',
      '--forward-to', 'http://127.0.0.1:4243/api/stripe/webhook', '--color', 'off'],
    { env: { ...process.env, STRIPE_API_KEY: env.STRIPE_SECRET_KEY }, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '', started = false, sessionId, done = false;
    const finish = (error, evidence) => {
      if (done) return; done = true; clearTimeout(timer); child.kill('SIGTERM');
      if (error) reject(error); else resolve(evidence);
    };
    const timer = setTimeout(() => finish(new Error('Local Stripe delivery probe timed out; no payment was attempted.')), 45000);
    async function consume(chunk) {
      text = (text + chunk.toString()).slice(-20000);
      const secret = text.match(/whsec_[A-Za-z0-9]+/)?.[0];
      if (!started && secret) {
        started = true;
        if (secret !== env.STRIPE_WEBHOOK_SECRET) return finish(new Error('CLI signing key differs; local server restart/configuration required.'));
        try {
          const session = await stripe.checkout.sessions.create({ mode: 'payment',
            line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: 100,
              product_data: { name: 'Webhook probe — immediately expired, never pay' } } }],
            success_url: 'http://127.0.0.1:4243/', cancel_url: 'http://127.0.0.1:4243/',
            metadata: { storefront: 'companion-readiness-only', no_payment: 'true' } });
          if (session.livemode !== false) throw new Error('Probe session mode mismatch.');
          sessionId = session.id;
          await stripe.checkout.sessions.expire(session.id);
        } catch { finish(new Error('Test expiration probe failed; do not retry a payment.')); }
      }
      const match = text.match(/\[200\]\s+POST\s+http:\/\/127\.0\.0\.1:4243\/api\/stripe\/webhook\s+\[(evt_[A-Za-z0-9]+)\]/);
      if (match && sessionId) {
        try {
          const received = await stripe.events.retrieve(match[1]);
          if (received.livemode !== false || received.type !== 'checkout.session.expired' ||
              received.data.object.id !== sessionId) throw new Error();
          finish(null, { localRealStripeCliDelivery: true, eventId: received.id, sessionId,
            sessionExpired: true, paymentCreated: false, originalListenerPreserved: true });
        } catch { finish(new Error('Local delivery identity mismatch.')); }
      }
    }
    child.stdout.on('data', consume); child.stderr.on('data', consume);
    child.on('error', () => finish(new Error('Stripe CLI probe could not start.')));
    child.on('exit', () => { if (!done) finish(new Error('Stripe CLI probe ended without delivery evidence.')); });
  });
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(JSON.stringify({ failed: true, message: error.type ? 'Provider verification failed; private output suppressed.' : error.message }));
  process.exitCode = 1;
}