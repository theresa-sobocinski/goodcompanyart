# Transactional email

Resend + React Email setup, durable delivery, secure artwork access, local
previews and environment requirements are documented in
[Transactional emails](docs/transactional-emails.md). Email remains disabled until
the sender, explicit test recipient, webhook and worker are configured. Live
fulfillment is not enabled by email configuration.

# Phase 5 growth and operations

The Next.js `/admin` shell now includes Supabase sign-in, cached business finance,
order search, protected operations actions and provider console links. Optional
PostHog/Meta analytics and Resend delivery are disabled until isolated credentials,
consent, migrations and external verification are configured. No production
acceptance is claimed from local tests alone.

See [implementation status and blockers](docs/phase-5-report.md),
[PostHog dashboard and privacy verification setup](docs/phase-5-posthog-setup.md),
and [transactional communication policy](docs/phase-5-communications.md).
See [Artelo order flow and safe supplier setup](docs/artelo-order-lifecycle.md)
for the Orders timeline, cached status worker and signed webhook foundation.
Supplier tracking and manufacturing remain separately gated and disabled by default.
Schedule `worker:operations` (every 5–10 minutes) and `worker:analytics` (every
minute) using your deployment scheduler. Both are bounded run-once scripts.

# Local Stripe sandbox bag testing

For testing the actual photo → frame → bag → Stripe Checkout flow without AI,
set `STRIPE_SANDBOX_TEST_MODE=true` in the ignored local environment file, with
`APP_ENV=development`, a loopback HTTP `APP_URL`, and a Stripe **test** key.
Run `node scripts/stripe-sandbox-listener.mjs`, then start the local server using
`DOTENV_CONFIG_PATH=.env.local npm run start:legacy`. The helper privately copies
the existing test key from the root environment file if needed and saves the CLI
webhook signing secret; it never prints either value. Keep the listener running.

The site displays a test-mode banner. Save a photo, select its frame, click
**Add to bag (test)** and click **Test Stripe Checkout**. Address entry belongs in
hosted Checkout, not in a separate bag form.
Use Stripe's documented test card `4242 4242 4242 4242`, a future expiry, and a
three-digit CVC. Never use a real card. Checkout totals are simulated USD;
shipping/tax are zero for this isolated diagnostic, not verified retail policies.

Sandbox bags and pinned checkout/webhook receipts persist privately under the
ignored local state directory, separately from normal Supabase carts/orders.
Source photos remain in private Supabase storage. No generated artwork, supplier
approvals, production orders, emails, or fulfillment jobs are fabricated. Signed
webhooks confirm test payment; the test bag remains available for another test.
This is a single-process localhost diagnostic, not a deployment feature or proof
that production commerce is ready. Sandbox mode fails closed for live keys,
production/preview environments, Vercel, and non-loopback origins. Set the flag
back to `false` and restart to restore the normal artwork/supplier purchase gates.

# Phase 3 commerce

See [the Phase 3 implementation report](docs/phase-3-report.md) for the new commerce migration, verified local test results, approval-controlled pricing/shipping, protected order operations, and remaining launch blockers. Production payments and manufacturing must remain disabled until separately verified and authorized.

# companion piece

Interactive storefront for personalized framed pet art.

## Phase 1 foundation

The storefront now runs through **Next.js App Router and TypeScript**. Existing
HTML, marketing assets, gallery/cart behavior and Node business modules are
retained behind a server-only compatibility layer; this is not a storefront redesign.

- Local development: `npm run dev` (http://localhost:4242).
- Production build/start: `npm run build` then `npm start`.
- TypeScript: `npm run typecheck`.
- Regression suites: `npm test`, `npm run test:browser` (legacy adapter),
  `npm run test:next` (build first).
- Direct Supabase instructions: [docs/supabase-setup.md](docs/supabase-setup.md).
- Database/security/retention audit and restoration runbook:
    [docs/database-supabase-audit.md](docs/database-supabase-audit.md).
    Owner-approved interim retention, manual monitoring and verified local recovery:
    [docs/database-operations-runbook.md](docs/database-operations-runbook.md).
- Status and implementation report: [docs/phase-1-report.md](docs/phase-1-report.md).
- Personalization implementation, limits, tests and launch blockers:
    [docs/phase-2-report.md](docs/phase-2-report.md).

Hosted migrations and credentials must be connected before private photo uploads
work. Artelo mappings remain unverified and checkout fails closed for those
configurations. Production payments/manufacturing are disabled by default.

## Local Setup

Install dependencies and create a local environment file:

```sh
npm install
cp .env.example .env
```

Add a Stripe **sandbox** key to `STRIPE_SECRET_KEY` in `.env`. Never put keys in source code or share them in chat. The Stripe sandbox has a $7.50 standard shipping rate and a free rate for orders over $99; set their IDs as `STRIPE_SHIPPING_RATE_ID` and `STRIPE_FREE_SHIPPING_RATE_ID`. Start the site with:

```sh
npm run dev
```

Open `http://localhost:4242`. For local webhook testing, run this in another terminal and set the printed signing secret as `STRIPE_WEBHOOK_SECRET` in `.env`:

```sh
stripe listen --forward-to localhost:4242/api/stripe/webhook
```

## Payments And Tax

The bag creates a hosted Stripe Checkout Session. Prices, allowed sizes, frame finishes, and the three-medium-print bundle price are validated and calculated on the server. US shipping is $7.50; merchandise totals over $99 after discounts and before tax receive free shipping.

Stripe Tax is off by default. The connected sandbox currently has no tax registrations, so automatic tax must not be enabled until registrations are confirmed with a tax advisor and a product tax code is selected. Prices are configured as tax-exclusive, matching the storefront display.

Live payments are disabled by default. The webhook verifies Stripe signatures and records paid Session IDs in `.local/paid-sessions.jsonl` for manual fulfillment follow-up. This local log is not a production order database, and no print supplier fulfillment is automated yet.

## Private Pet Galleries

Apply every SQL migration in `supabase/migrations` in filename order to your Supabase project (SQL editor or `supabase db push` after linking). These create private `pet-photos` and `artworks` buckets, gallery/order tables, RLS policies, and atomic generation/job functions. Do not add public Storage policies or expose the service-role key to the browser. Use a dedicated project; do not apply these migrations to unrelated application schemas.

Copy the additional variable names from `.env.example` into your existing `.env` without replacing the Stripe values. Required server-only configuration:

- `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` for private database/storage access.
- `SESSION_HMAC_SECRET`: at least 32 random characters, generated locally with `openssl rand -hex 32`. Used to hash rate-limit keys; cookie tokens are independently random and stored only as SHA-256 hashes.
- `OPENAI_API_KEY`, supported vision/image models, and all five `*_USD_PER_MILLION` token rates. Confirm current provider pricing before setting `AI_PRICING_CONFIRMED=true`. No guessed pricing is supplied.
- `APP_URL`: exact storefront origin; use HTTPS in production so guest cookies receive `Secure`. Run behind a trusted HTTPS proxy with a 20 MB upload limit and edge abuse controls. The app does not trust forwarded IP headers: IP limits otherwise apply to the proxy address.

Uploads are disabled until private storage, session secrets, and confirmed provider pricing are configured. No account, email or payment is required for upload. A 180-day HttpOnly/SameSite cookie identifies the guest gallery; clearing it loses access to an unlinked gallery. `POST /api/gallery/claim` accepts a verified Supabase Auth Bearer token and attaches the current gallery to that customer. An existing account UI can call this after verified sign-in; no new sign-in requirement is imposed.

Photos are sniffed from bytes, decoded and orientation-corrected. Original camera bytes are stored privately at full resolution; processed inputs and thumbnails are stripped of EXIF/GPS metadata. Processed images fit within 1536 px; thumbnails within 240 px. Original landscape, portrait and square compositions are accepted. HEIC/HEIF use libheif decoding; unsupported/corrupt files and images below 128 px are rejected before vision validation. Minor quality issues produce warnings; material pet visibility, multiple-pet and severe-blur failures block generation. Phase 2 uses signed direct-storage upload receipts to avoid serverless request-body limits; actual bytes are still validated server-side before being admitted.

Storage layout:

```text
pet-photos/<pet>/<photo>/original
pet-photos/<pet>/<photo>/processed.jpg
pet-photos/<pet>/<photo>/thumbnail.webp
pet-photos/quarantine/<session>/<receipt>/source
artworks/<artwork>/<version>/master.png
artworks/<artwork>/<version>/preview.webp
artworks/<artwork>/<version>/thumbnail.webp
```

Only owned gallery records are signed. Image URLs expire after five minutes and are refreshed while the page is visible. Local storage contains view preferences, not the cart. Session storage may temporarily retain an unresolved mutation receipt (opaque IDs/configuration only), never photos, signed image URLs or credentials. Server cart records are revalidated against retained artwork versions before Stripe checkout. Changing photos adds a new pet/gallery and does not overwrite previous artwork or orders.

## Persistent Shopping Cart

Apply `supabase/migrations/202612050005_persistent_carts.sql` before deploying the updated server and clients. It migrates existing server JSON bags once, creates normalized carts/items, catalog variants, immutable artwork versions and order snapshots, and restricts mutations to service-role RPCs. It fails rather than silently discard an invalid legacy selection; resolve such data before rerunning. Browser-only legacy bags are not imported as authoritative carts.

- Anonymous carts use the existing random, HttpOnly guest cookie; accounts are optional. Guest cookies renew with activity. Carts expire after 180 days; expired selections remain in the database but are not silently restored into a new session.
- Size, frame, digital add-on and quantity edits use revision-checked, idempotent operations. Multiple tabs synchronize; lost mutation responses retain their receipt for safe replay. Loading does not display a false empty bag.
- Every line references an immutable version containing the exact master/preview paths. Restoring or editing a product never invokes AI generation. Unavailable artwork stays visible; discontinued variants can be changed explicitly, never substituted automatically.
- Prices and non-overlapping discounts are calculated in PostgreSQL, in cents. Existing Gallery pricing is $219 for three medium prints from the same pet. The repository has no existing Duo retail price: configure `cart_settings.duo_two_price_cents` to enable remainder-pair discounts. Digital add-ons are disabled until `digital_addon_price_cents` is configured. Do not invent prices or supplier product IDs.
- `product_variants` holds physical configuration and optional `supplier_product_id`. Populate approved Artelo mappings before automated fulfillment. Shipping settings must agree with the actual Stripe fixed shipping rates; checkout fails closed on a mismatch.
- An account UI may provide `window.goodcompanyAuth` (Supabase Auth client), or dispatch `goodcompany:authenticated` with `{accessToken}`. It must also dispatch `goodcompany:signed-out` on logout when not using that client. Alternatively call `goodcompanyGallery.claim(accessToken)` / `logout()`. Claims verify the user server-side and merge atomically. Logout revokes the linked browser cookie and issues a new guest session; no authentication UI is added.
- Checkout sends only a revision and mutation UUID, not client prices/items. Same-revision attempts reuse one immutable order and Stripe session. Canceled/failed payments leave the bag intact. Only signature-verified paid webhooks consume purchased quantities; later additions and changed configurations remain. Redirects never clear carts. Required webhook configuration gates checkout.
- Active-cart objects cannot be removed or overwritten through Storage metadata operations. Paid-order objects are retained indefinitely pending an approved order-retention policy. Unpaid snapshots protect objects for 180 days, even after checkout expiration. Expired unpaid metadata/receipt cleanup requires a separately reviewed privileged maintenance workflow; do not disable paid-order protections. Direct external storage administration cannot be protected by database triggers.

The additional analytics events are `add_to_cart`, `remove_from_cart`, `cart_restored`, `cart_item_updated`, `cart_viewed`, `bundle_discount_applied`, `begin_checkout`, `checkout_abandoned` and `purchase`. Mutation and purchase events are recorded atomically, once per receipt/order. No raw photos or private image URLs are included.

## Jobs And Cost Controls

`npm start` runs Next.js and does not start background workers. Run `npm run worker` separately in a supervised, persistent process. This command loads local configuration and watches imported worker modules, restarting when generation code changes so an old process cannot keep rejecting newly approved templates. After updating an existing installation, stop any worker launched with the old command before starting this one. Jobs survive browser navigation/refresh and are stored in Postgres. Atomic claims enforce global concurrency across worker processes. The legacy Node server may explicitly opt into local workers, but untracked serverless background promises are not used.

Homepage/collection uploads queue three approved featured styles; product uploads prioritize the selected design as one of those three. Other designs require an explicit free preview request. Size/frame changes never call generation. Immutable templates store each prompt/model/settings version and approved references; no generic or invented template activates personalization. Matching artwork is cached and new regenerations preserve all earlier versions. See the Phase 2 report for exact server-side settings and approval requirements.

Phase 2 defaults: three initial + six additional free previews, two regenerations, 12 successful/pending daily jobs, three globally concurrent jobs, 12-unit session and 25-unit rolling daily cost budgets. Existing photo/API limits remain. Validation and generation reserve costs before calling providers. Returned token usage is priced as an explicitly labeled estimate, not a provider-reported dollar charge; unresolved calls retain reservations. Set provider-side spending limits too.

SDK automatic retries are disabled. Settled transient pre-provider failures and explicit 429 rejections use bounded durable retries, with three maximum attempts. Ambiguous timeouts/interrupted jobs require operator reconciliation to avoid double billing. A job interrupted for over 20 minutes becomes failed, never silently regenerated. Review provider records and the ledger before resolving unknown jobs. Monitor worker health, queue age and reserved/spent costs; retain purchased assets and remove abandoned uploads only after checking their durable status.

## Artwork and print fulfillment

See [Print pipeline operations](docs/print-pipeline.md) for the migration, worker and admin setup, Artelo integration, fulfillment review, and physical QA checklist.

## Analytics And Tests

`analytics_events` records the requested upload, validation, preview, favorite, cart, pet and gallery events with opaque IDs only. Names, emails, raw photos and provider prompts are excluded. `gallery_revenue` is recorded once per paid order. Join per-session upload starts/completions, distinct preview/cart artwork IDs, `cost_reservations.spent_cost`, and paid `gallery_orders.amount_cents` to measure completion, actual generation cost, preview-to-cart conversion and revenue per gallery.

```sh
npm test
npx playwright install chromium
npm run test:browser
HEIC_TEST_FILE=/path/to/iphone-photo.heic npm run test:heic
```

Unit/integration tests cover actual HEIC decoding, byte validation, orientation/metadata privacy, aspect ratios, quality gates, actual PostgreSQL migrations/RLS/quotas/deduplication, HTTP ownership/CSRF, and print-file gates. Browser tests cover desktop/mobile upload entry points, persistence, pet switching, favorites, selection preservation and no generation on size/frame changes. PostgreSQL tests use PGlite with Supabase auth/storage schema fixtures; browser/HTTP tests use isolated storage/provider responses and never create paid API calls. Real Supabase deployment, actual provider output quality, an iPhone camera/library upload, Stripe webhook delivery and Artelo acceptance still require configured-service smoke tests before production launch.

The small HEIC fixture is from the MIT-licensed `alexcorvi/heic2any` decoder demo (`demo/1.heic`); see the adjacent fixture license. Visual examples of good/bad pet photos are not fabricated from customer images.
