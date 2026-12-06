# Goodcompany Art

Interactive storefront for personalized framed pet art.

## Local Setup

Install dependencies and create a local environment file:

```sh
npm install
cp .env.example .env
```

Add a Stripe **sandbox** key to `STRIPE_SECRET_KEY` in `.env`. Never put keys in source code or share them in chat. The Stripe sandbox has a $7.50 standard shipping rate and a free rate for orders over $99; set their IDs as `STRIPE_SHIPPING_RATE_ID` and `STRIPE_FREE_SHIPPING_RATE_ID`. Start the site with:

```sh
npm start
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

Photos are sniffed from bytes, decoded, orientation-corrected and stripped of EXIF/GPS metadata. The original stored asset is a full-resolution normalized JPEG, not an unmodified camera file. Processed images fit within 1536 px; thumbnails within 240 px. Original landscape, portrait and square compositions are accepted. HEIC/HEIF use libheif decoding; unsupported/corrupt files and images below 128 px are rejected before vision validation. Minor quality issues produce warnings; material pet visibility, multiple-pet and severe-blur failures block generation.

Storage layout:

```text
pet-photos/originals/<session>/<photo>.jpg
pet-photos/processed/<session>/<photo>.jpg
pet-photos/thumbnails/<session>/<photo>.webp
artworks/masters/<session>/<artwork>.png
artworks/previews/<session>/<artwork>.webp
artworks/print-ready/<order>/<artwork>-<dimensions>.jpg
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

`npm start` runs the web server and worker by default. For a production worker deployment, set `GALLERY_WORKER_ENABLED=false` on the web process and run `npm run worker` separately in a supervised, persistent process. Jobs survive browser refresh and process restart in Postgres. Atomic `FOR UPDATE SKIP LOCKED` claims allow multiple workers without concurrent duplicate jobs.

Homepage/collection uploads queue three featured styles; product uploads prioritize only the selected design. Other designs require an explicit preview request. Size/frame changes never call generation. Photo content hashes are unique per guest session, and artwork is unique per photo/design/prompt version. Increment `ARTWORK_PROMPT_VERSION` when prompts change; do not mutate purchased masters.

Defaults: 10 photos per guest, 6 new previews per guest/day, 12 lifetime previews, 12 upload requests/IP/hour, 120 gallery mutations/minute, $25 rolling daily provider budget. Generation and validation reserve configurable conservative costs before calling the provider. Actual token usage is settled using configured prices; unresolved calls retain their reservations. These reservations are admission controls, not a guarantee of the provider's final invoice: set provider-side spending limits too.

SDK automatic retries are disabled. Explicit rejected/pre-provider generation failures permit one customer retry without reuploading; ambiguous timeouts/interrupted jobs require operator reconciliation to avoid double billing. A job interrupted for over 20 minutes becomes failed, never silently regenerated. Review the provider dashboard and `cost_reservations` before resolving uncertain jobs. Monitor worker health, oldest queued job, failed validation, reserved/spent costs, and storage usage. Schedule retention/cleanup appropriate to your published policy; retain purchased assets and orders, and remove abandoned partial uploads only after checking their database status.

## Artelo Fulfillment Gate

The repository has no automated Artelo API integration; the existing verified-webhook/manual fulfillment workflow is retained. Gallery orders now also persist in Postgres, idempotently marked paid only by verified Stripe webhooks. Make sure webhook delivery is configured before taking orders.

Generated masters are contained on a 3:4 canvas without stretching or clipping facial features; storefront previews are separate 600 × 800 WebP files. Do not send storefront mockups, framed images or thumbnails to a supplier. The image provider currently generates preview-scale masters, not true print-resolution masters. A paid order needs an approved high-resolution source/upscaling workflow and human composition review before fulfillment.

After confirming Artelo's actual requirements, set `ARTELO_FILE_REQUIREMENTS_JSON` with `approved`, `mime_type`, `color_space`, `ppi`, `max_file_bytes`, `max_width_px`, and `max_height_px`. The current preparer supports verified JPEG/sRGB/300 PPI requirements; it fails closed for other specifications or insufficient resolution. Do not mark requirements approved without supplier confirmation.

```sh
node fulfillment.mjs <paid-order-uuid> <artwork-uuid> '12 × 16' /path/to/approved-3x4-master.png
```

This server-side/operator-only command checks payment and purchased artwork/size, creates a private separate fulfillment file, and never modifies the generated master. If an order includes multiple versions of the same artwork and size, append the purchased order-line UUID after the source path to select the exact version; ambiguous requests fail closed. Assets and filenames are version-specific. Required outputs are 2700 × 3600, 3600 × 4800, and 5400 × 7200 px. Files remain `requires_artelo_review` until the operator verifies content, bleed/framing, paper/product compatibility and supplier acceptance. Automatic high-resolution generation/upscaling and Artelo order submission are not enabled.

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
