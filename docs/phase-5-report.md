# Phase 5 — P0 implementation milestone, 2026-12-06

## Acceptance status

**Implemented and locally tested; not production-accepted.** External integration
verification and deployment are blocked by missing environment configuration.
No charges, manufacturing orders, advertising campaigns or real emails were
created. P1 is intentionally not implemented merely to claim full completion.

## 1. Existing functionality reused

- Next.js storefront and original visual assets; private guest gallery cookies,
  Supabase account claim, persistent carts, immutable purchased artwork versions.
- Existing Stripe SDK/client, signed webhook handler, Checkout snapshots,
  payment/refund settlement, refund reservations and replay safeguards.
- Existing Artelo API client, fulfillment worker, print inspection/review,
  retry leases, unique manufacturing references and environment gates.
- Existing cost reservations, generation pricing and server-side quota/budget
  controls. No duplicate AI ledger entries or shared-cost allocations.
- Existing service-only finance and transactional communication implementations.

## 2. New/extended files and approved services

- Central analytics: analytics.mjs, analytics-http.mjs, analytics-worker.mjs,
  app/analytics-client.tsx. Dependencies: **posthog-js and posthog-node only**.
- Wired operations/Resend routes in server.mjs and traced admin assets in
  next.config.ts. The existing Next HTTP adapter remains the only adapter.
- /admin overview, shared Supabase sign-in layout, orders search/filter/pagination,
  date presets, previous-period comparisons, revenue/order/profit charts and costs.
- Operations worker now invokes bounded fee/supplier reconciliation independently
  of email activation. No supplier submissions occur in that worker.
- AI settlement provenance, incident alerts, owner email intents and tests.
- Only PostHog, Meta, Supabase, Stripe, Artelo and Resend are used for Phase 5.
  Existing image-generation integration remains unchanged as a Phase 1–4 dependency.

## 3. Database migrations

Existing saved migrations 013 (operations finance) and 014 (communications) reused.
New migrations:

- 015: guest analytics context, immutable order attribution, transient delivery
  outbox, verified payment/refund and artwork/upload outcome triggers, consent,
  atomic daily event cap, leased retries and deduplication.
- 016: corrected net-merchandise AOV, purchased units and separate expense metrics.
- 017: trusted runtime AI provenance, estimate basis correction, indexed business
  alerts, reactivation/resolution and incident-deduplicated owner email intents.
- 018: service-only order search over existing authoritative entities.

These are tested through the real migration chain in local PGlite. **They have
not been applied to a hosted database.** Use the existing reviewed migration
workflow and checksum ledger; never edit an already applied migration.

## 4. PostHog status

Client SDK + server delivery implemented. Optional consent precedes identity or
SDK initialization. Anonymous UUID persists; server verifies customer account
association and adds the internal customer ID. Browser sign-out resets identity,
Meta identifiers and server analytics consent. Page views are explicit; automatic
DOM/error/network capture is disabled. Feature flags have safe defaults; no live
experiment is launched. Verified outcomes use durable database triggers.

Delivery uses stable $insert_id receipts and independent provider acknowledgments.
Current posthog-node flush resolves on transport failure; error/capture-failure
signals are explicitly checked before acknowledging. Five attempts, leased claims,
exponential backoff; failed payloads scrubbed after seven days on worker runs.
Supabase does not reproduce PostHog behavioral dashboards. Its existing legacy
event receipts remain for existing transactional/cart compatibility; new discovery
events are delivery jobs, not a local behavioral warehouse. Delivered payloads
are erased; event IDs remain deduplication receipts.

**No live project delivery has been verified.** Dashboard setup instructions are
in phase-5-posthog-setup.md. Set project billing caps and recording retention in
PostHog as well as ANALYTICS_DAILY_EVENT_LIMIT (default 10,000/day/environment).

## 5. Meta status

Browser Pixel on public query-free pages only; CAPI through server worker.
Browser/server event IDs match for dual-sent supported events. Purchase is
**server-only**, once per verified payment/order, never on a success URL.
Purchase value is actual amount paid, including shipping/tax, currency USD,
order ID, quantities and product IDs. Financial revenue separately excludes tax.
Sandbox payments are excluded from production analytics even when a production
deployment uses test keys. Matching uses advertising-consented fbp/fbc only;
no IP, email, addresses, payment data, images or artwork URLs.

Pixel is revoked before upload/private gallery/order rendering. Recordings are
disabled everywhere. CAPI skips matching when permitted identifiers are absent;
it does not invent personal matching data. No campaigns created.

**Meta Events Manager test receipt and purchase deduplication remain unverified.**
Set an isolated test pixel/code and confirm one verified sandbox order yields one
Purchase conversion before enabling production.

## 6. Artelo fields verified against documentation

Public Get Order/Create Order documentation reviewed 2026-12-06:

- https://www.artelo.com/artelo-api/documentation/orders/get-by-id
- https://www.artelo.com/artelo-api/documentation/orders/create

Documented: response id (supplier UUID), orderId (merchant reference), details
(what Artelo charges), details.productionCost, details.arteloShipping, branding,
packaging, giftMessage, usSalesTax, gst/hst/pst, wholesaleDiscount, amountRefunded;
productionStatus, shippingStatus, status, shipments.trackingNumber/trackingUrl.
**shippingCost, tax and total in create requests describe customer charges**, not
supplier expense. Never map shippingCost to supplier shipping expense.

The published response examples omit currency and isTestOrder even though create
requests accept them. Examples do not establish complete billed/invoice semantics,
surcharge fields, whether wholesaleDiscount is already netted, or settlement
finality. Consequently the explicit verified mapping gate is retained, not
automatically enabled from examples. Current parser supports disjoint production
and supplier shipping actuals only; other supplier adjustments remain a blocker.
No separate framing expense is added to combined production charges.

## 7. Artelo reconciliation strategy

Bounded periodic cursor sweep using the existing orderStatus client. Cache in
Supabase via idempotent cost revisions; dashboard never fetches supplier data.
Mapping requires documentation URL/evidence SHA, verifier, field paths/units,
supplier ID/test/currency binding and actual-not-retail attestation. Unknown
fields/binding fail closed and raise unresolved alerts. Estimates remain visibly
estimated, never relabeled as billed. Actual revisions replace estimates with
immutable history. Scheduler retry is bounded; existing API rate errors retained.
Verify actual authenticated response + invoice against mapping before activation.
Existing print worker remains responsible for cached fulfillment status updates.

## 8. Stripe reconciliation strategy

Retrieve successful PaymentIntent/latest Charge and authoritative balance
transactions; bind currency/mode/amount/charge/intent/source/type. Retrieve all
locally recorded successful refunds and verify the cache total. Include refund
transaction fee adjustments; missing balance transactions produce alerts rather
than assumed zero fees. Transaction references cannot be booked to two orders.
No payout is revenue. Fraud/dispute fee line-item expansion is not yet complete.
Payment/refund state remains controlled by the existing verified webhook path.

## 9. Resend status

Existing durable transactional jobs, versioned request payloads, recipient/order
binding, purchased-version links, Svix signatures, bounce/delivery events and
bounded retries reused. Webhook is now routed at /api/resend/webhook. Verified
payments, refunds and known supplier transitions queue confirmation/refund/shipping/
delivery/cancellation intents. Critical business alerts use owner-only generic
templates; no customer data in alert body. Source IDs prevent duplicate mail.
Provider idempotency expires conservatively at 23 hours; ambiguous old attempts
need manual reconciliation, not blind resend. Cross-device order links require
existing account/session authorization; links alone never grant access.

**No real mail or DNS verification performed.** Configure verified sending domain
and SPF/DKIM per Resend dashboard, publish DMARC, test an allowlisted nonproduction
recipient and signed delivery/bounce webhook. Domain flags are attestations, not
proof. See phase-5-communications.md for the detailed existing job policy.

## 10. Financial definitions

All order totals integer cents; cost ledger numeric(20,6) cents. AI maintains
sub-cent precision and conservative unknown charge reservations.

- Gross merchandise: settled merchandise + snapshotted discounts.
- Net revenue: gross merchandise − discounts − revenue refund allocation +
  retained customer shipping. Sales tax excluded.
- Net merchandise AOV: net merchandise after allocated merchandise refunds /
  all paid orders in the period (including subsequently refunded orders).
- Before-ad contribution: net revenue − direct variable ledger costs − all
  classified visitor AI/validation expenses, including nonbuyers.
- After-ad contribution: before-ad contribution − actual advertising ledger spend.
- Margin: after-ad contribution / net revenue; undefined when revenue <= 0.
- Units: immutable purchased quantities, not assumed refund-adjusted units.
- Partial-refund tax allocation cannot be inferred without authoritative breakdown:
  reduce non-tax revenue first conservatively, allocate shipping proportionally,
  flag tax uncertainty. Full refunds remove all revenue and known tax liability.
- Refunds reduce revenue, not an additional cost. Supplier refunds/chargebacks
  are not guessed. Replacement reserves are not actual replacement expenses.
- Unknown AI provenance excluded and prominently quantified; new trusted runtime
  settlements classified independent of purchase. Token-rate prices are estimated,
  not provider-invoiced actuals. Shared AI costs are not subtracted twice.
- Order search direct contribution is **provisional before AI allocation**;
  diagnostic generation costs are not blindly allocated across multiple orders.
- This is contribution profit, **not final business net profit**. Fixed overhead,
  income taxes and missing expenses are not accounted for; completeness is false.

## 11. Required environment / scheduling

See .env.example; never expose server keys via NEXT_PUBLIC variables. Existing
Supabase/Stripe/Artelo variables preserved. New groups: ANALYTICS_ENABLED,
POSTHOG_ENV/PROJECT_KEY/HOST/PRODUCTION_PROJECT_KEY, ANALYTICS_DAILY_EVENT_LIMIT,
META_ENABLED/ENV/PIXEL_ID/PRODUCTION_PIXEL_ID/ACCESS_TOKEN/API_VERSION/TEST_EVENT_CODE,
OPERATIONS_ADMIN_USER_IDS and OPERATIONS_ARTELO_FINANCE_MAPPING, plus existing
COMMUNICATIONS_MODE/RESEND_* and COMMUNICATIONS_OWNER_EMAIL, APP_ORIGIN.

Assign operations_admin_roles + explicit allowlisted Supabase users using a
trusted database administration session. Public admin shell contains no data;
all queries/mutations verify bearer identity/role, origin, bounded requests.

Schedule existing npm worker:operations every 5–10 minutes and worker:analytics
every minute using deployment scheduler or host cron. They are run-once tasks;
do not depend on a browser being open. No scheduler has been provisioned here.
Separate database projects, restricted Stripe keys, PostHog projects, Meta pixels
and email domain/allowlists by environment. Preview cannot use production scope.

## 12. Privacy and security protections

Allowlisted properties only; no photos, storage paths, personalized URLs, contact
details, address, payment info or provider error text in behavioral events. Query
strings/private route IDs stripped from landing/referrer attribution. Consent
withdrawal revokes unsent jobs. DNT/GPC conservatively disables optional analytics.
First touch retained; last non-direct only changes with a new campaign/referrer.
Pixel only public query-free pages; disabled on private personalization states.
Recordings/heatmaps disabled until verified privacy QA; masking configuration is
not claimed sufficient merely because it compiles. No automatic error capture.
Existing private Supabase buckets/short-lived artwork URLs and paid-order ownership
remain. Server-only credentials, service RLS, same-origin actions, verified
Stripe/Resend webhooks, role checks, mutation request IDs and audit trails reused.

## 13. Validation

- Full node suite: 340 tests passed before order search/delivery follow-up; final
  counts are recorded below after rerun.
- TypeScript and Next.js optimized production build passed.
- Phase 5 Playwright: six checks passed across configured desktop/mobile projects:
  consent persistence/no tracking, public admin shell/no protected data,
  analytics config disabled and Resend webhook safely unavailable.
- PGlite executes real migration chain, fees/refunds/precision/lease/RLS/alerts/
  provenance/dedup tests. External APIs mocked; no real external side effects.
- Existing sandbox file tracing warning is not a new runtime failure; review
  deployment artifact exclusions before rollout.

## 14. Launch blockers/manual verification

Configuration inspection reports invalid/unconfigured Supabase environment,
missing DB/storage credentials and webhook configuration. PostHog/Meta/Artelo/
Resend live verification therefore unavailable. Must deploy migrations, configure
admin user/roles, enable schedules, verify actual supplier billing fields/invoices,
Stripe fee/refund transactions, Resend DNS/delivery, PostHog funnel event receipt
and Meta one-purchase conversion. Recordings remain off pending actual test replay.

Other P0 acceptance gaps: broad supplier adjustment/tax/refund expense mapping,
supplier invoice finality, authoritative partial-refund tax allocation, fraud/
chargeback fee detail, full order profitability allocation, all item-level event
properties, approved safe supplier cancellation and email resend administration.
They are **not relabeled P1** to make launch acceptance appear complete.

## 15. Intentionally deferred P1

Abandoned cart emails, customer directory/export/deletion flows, reviews, seasonal
collection publishing UI, promotions/margin approval UI, live experiments,
automated ad imports, customer-level CAC/attributed ROAS and additional dimensional
profitability. SEO/retention expansions and experiment profit/cost export require
separate reviewed work. No fabricated reviews, ad expenses or production metrics.

## Final validation record

- Full node unit/database regression suite: **349 passed, 0 failed**.
- Dedicated Phase 5 desktop/mobile Playwright checks: **6 passed, 0 failed**.
- TypeScript, optimized Next.js build and git whitespace validation: passed.
- Editor diagnostics in changed application/analytics/admin files: no errors.
- One pre-existing sandbox dynamic-filesystem output tracing build warning.
- Hosted migrations, actual recording privacy, Meta conversion receipt, Artelo
  invoice mapping and Resend delivery/DNS: **unverified**. Scheduling not deployed.

External status stays unverified regardless of local test success. Additional
P0 acceptance gaps listed above remain open; this milestone is not a declaration
that all 34 requirements are complete.