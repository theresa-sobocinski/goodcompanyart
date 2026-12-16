# Transactional email — Resend + React Email

Current v4 implementation, test results, exact DNS, environment variables and
production blockers: [transactional email readiness](transactional-email-readiness.md).
The sections below describe the earlier v3 implementation; ready downloads and
delivery now use the additive v4 ledger and checked-supplier upgrade.

## Existing infrastructure reused

The Supabase `customer_communication_jobs` outbox, artwork retention references,
verified payment settlement trigger, worker leases, frozen Resend request bodies,
provider idempotency keys, bounded retries and signed Resend delivery receipts are
retained. Templates 1/2 and already persisted bodies remain unchanged. New P0 jobs
use template version 3 and immutable order snapshots. No historical bulk send.

Templates and shared layout: `emails/transactional.mjs` (`OrderConfirmationEmail`,
`ShippingConfirmationEmail`, `DigitalArtworkReadyEmail`). The white, 600px layout
uses table-based React Email components, system fonts, black typography, subtle
dividers and a lowercase wordmark. Thumbnails are actual purchased previews,
scaled without adding mats, borders or frames. HTML and plain text are persisted.

## Environment

Keep all credentials server-only, never `NEXT_PUBLIC_`:

| Variable | Purpose |
| --- | --- |
| `RESEND_API_KEY` | Restricted Resend sending key |
| `RESEND_FROM_EMAIL` | Verified sender address; displayed as Goodcompany |
| `RESEND_REPLY_TO_EMAIL` | Required v3 reply-to address |
| `COMMERCE_SUPPORT_EMAIL` | Support address; reply-to is the email fallback |
| `RESEND_WEBHOOK_SECRET` | Endpoint-specific Svix signing secret |
| `RESEND_DOMAIN_VERIFIED=true` | Operator attestation after actual DNS verification |
| `APP_ORIGIN` | Canonical HTTPS origin reachable by email clients |
| `SESSION_HMAC_SECRET` | At least 32 characters; protects scoped 30-day links |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | Service-only outbox and storage client; existing service-role alias supported |
| `APP_ENV`, `SUPABASE_ENV`, `VERCEL_ENV` | Existing environment binding safeguards |
| `COMMUNICATIONS_MODE` | `off` default; `sandbox` or explicitly approved `production` |

Sandbox additionally requires `RESEND_TEST_RECIPIENT` (one explicit address),
`RESEND_SANDBOX_RECIPIENTS` containing that address,
`RESEND_SANDBOX_ALLOWLIST_VERIFIED=true`, `RESEND_NONPRODUCTION_DOMAINS` containing
the sender domain, and `RESEND_PRODUCTION_DOMAIN` identifying the domain that
must not be used by sandbox sending. No recipient rewriting occurs. All v3
nonproduction sends fail closed without the single explicit test recipient.

Production requires `APP_ENV=production`, appropriate production deployment
binding, `COMMUNICATIONS_MODE=production`, `RESEND_ALLOW_PRODUCTION_SEND=true`,
and a live paid job. Email approvals do NOT enable live fulfillment.

Optional local isolated checkout: `SANDBOX_EMAIL_MODE=local-sandbox-email`,
`STRIPE_SANDBOX_TEST_MODE=true`, existing test Stripe key/signing secret and local
`APP_URL`. `SANDBOX_CONFIRMATION_EMAIL` must equal `RESEND_TEST_RECIPIENT` and the
retrieved Checkout customer email exactly. Disable Artelo autofulfillment for
email-only checkout. This path writes an isolated service-only sandbox snapshot,
not gallery payments, finance, analytics or manufacturing records.

## Triggers and security

- Confirmation: deferred paid-settlement INSERT after verified Stripe processing,
  independent of Artelo completion. New checkout snapshots preserve digital price.
- Shipping: authenticated Artelo receipt schedules a bound read-only status poll.
  A checked Shipped/Delivered snapshot with actual tracking evidence queues one
  shipping job per order. Direct status writes and Ignored test orders do not.
- Arrival: the existing fulfillment trigger queues a legacy `delivery` email
  when the bound supplier order changes to `Delivered`. Its subject is
  “Your Goodcompany delivery update”; it has not been upgraded to the new React
  Email templates. This is parcel arrival, not Resend's `email.delivered` event.
- Digital: an explicit positive-price digital purchase, paid status, available
  immutable version and stored master are all required. Availability/storage
  events enqueue once, and the worker rechecks readiness before every send.
- Duplicate Stripe/Artelo/Resend events do not create duplicate sends. A request
  is frozen before transmission; retries reuse exactly the same body/key. Five
  attempts and a 23-hour window bound ambiguous sends; exhausted work goes to
  review, never receives a fresh automatic key. Missing templates/configuration
  also require review rather than guessing or sending.
- `POST /api/resend/webhook` verifies raw bytes and Svix timestamps/signatures.
  Email IDs, status, attempts, acceptance/delivery/failure timestamps, safe error
  codes and durable receipts are stored in Supabase. Acceptance is not delivery.
- Email images use signed, job/version-scoped application URLs, not public
  buckets or private storage paths. Email proxy caching is outside our control;
  recipients can retain an image they have already received. Treat links as
  private capabilities; redact query signatures from platform access logs.
- Order/download credentials live in URL fragments, then request headers—not
  analytics/query strings. Digital downloads recheck entitlement and stream the
  purchased master with attachment/no-store headers, never redirect to storage.
  Local isolated sandbox downloads intentionally remain disabled.
- The order UI distinguishes pending/retrying/review/accepted/delivered/failure,
  without projecting provider IDs or private payloads.

## Local preview and test sending

`npm run email:preview` starts a loopback-only server at http://127.0.0.1:4344.
Browse `/confirmation`, `/shipping`, `/digital`; append `.txt` for plain text.
Fixtures are conspicuously synthetic and use the fixed public no-mat Boop cover.
There is no sending endpoint. Previews use no credentials or customer data.

`npm run email:test` processes at most one already queued, approved sandbox job
through the real durable worker. It does not create sample orders, redirect
customer emails, generate new idempotency keys, or claim delivery. Generate the
job through a verified sandbox checkout or authenticated test fixtures first.

`npm run worker:email` processes a bounded email-only batch. Schedule it frequently
using the deployment's secured scheduler/worker infrastructure. It never calls
Artelo or reconciles finances. `DOTENV_CONFIG_PATH=.env.local` selects local config.

## Deployment and outstanding checks

1. Review/apply migrations `202612130001_transactional_email_templates.sql` and
   `202612130002_sandbox_email_outbox.sql` with the project's checksum-safe setup
   workflow; do not modify already applied migrations. Neither is backfilled.
2. Verify a dedicated sender domain in Resend, configure sender/reply-to/support
   and restricted key, then set the matching environment attestations.
3. Register the HTTPS Resend webhook and subscribe to sent, delivered, delayed,
   bounced, failed, complained and suppressed events. Store its signing secret.
4. Schedule the email worker and monitor review/failed jobs. Review is not an
   authorization to automatically resend outside Resend's idempotency window.
5. Complete a real Stripe sandbox checkout to the configured test inbox; confirm
   a persisted provider ID and delivered receipt. For remote inbox image rendering,
   use a reachable approved HTTPS origin, not a loopback-only application URL.
6. Verify actual Gmail, Apple Mail and Outlook inbox rendering and mobile layout.
   Local HTML previews and browser tests are not an inbox-client certification.
7. Keep live payment/fulfillment/Artelo manufacturing flags disabled. Shipping
   tests simulate authenticated supplier observations; do not manufacture a live
   order merely to test an email. No external email, hosted migration, live charge
   or supplier submission is performed by the automated hermetic tests.

Tests cover verified Stripe signatures and retrieved payment evidence through
real SQL settlement, 429 identical-body retry, Resend acceptance versus signed
delivery, duplicate events, digital storage readiness/downloads, bound Artelo
tracking, private media, explicit-recipient policy and desktop/mobile UI.

Implementation validation: all 535 unit/database tests passed; 100 targeted
desktop/mobile browser tests passed on the legacy server and the same 100 passed
on Next.js. Type checking, production build and whitespace checks passed. The
complete checkout-to-email test uses real migrations and verified Stripe/Svix
signatures with mocked external providers; it is not an actual inbox delivery.
Setup update (2026-12-13): the guarded development project now has all 36
migrations applied, with zero pending and applied checksums verified. The three
newly applied migrations set the new-checkout digital-copy price to $15 and add
the transactional templates and isolated sandbox email outbox; no backfill or
email sending was performed. Production was not changed.

The Resend domain `thecompanionpiece.com` is verified. Local server-only settings
now include the privately entered API key, `orders@thecompanionpiece.com` sender,
and `goodcompanyorders@gmail.com` reply-to/support/test recipient. Communications
remain off and live fulfillment remains disabled. Webhook, reachable HTTPS
origin, scheduled worker, sandbox sender-domain policy and actual inbox delivery
still need verification before automatic sending is enabled.