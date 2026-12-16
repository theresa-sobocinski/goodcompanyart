# Phase 3 — Commerce implementation report

## Status

Implemented and verified locally. **Not certified production-ready; Phase 3 acceptance is not fully complete.** No hosted database migration, real Stripe sandbox payment, live charge, tax registration, or manufacturing submission was performed. Existing CLI context was live; the user authorized skipping the blocked planner rather than changing account context.

## 1. Existing functionality reused

- Central product variants, approved single retail prices, Medium default, eight frame definitions, and 3:4 print geometry.
- Supabase persistent carts, mutation UUID receipts, revision locking, guest/account ownership, cross-session cart claims, and retained exact artwork versions.
- Existing on-demand personalization, immutable artwork templates and storage retention; configuration changes never request generation.
- Existing gallery_orders and its orders/order_items projections, not duplicate order tables.
- Existing webhook_events durable inbox, cost_reservations/cost_events, and print_fulfillment_audit/audit_logs.
- Stripe SDK 23.2.0, hosted Checkout routes, raw-body signature verification, and deployment-mode protections.
- Existing print preparation jobs, supplier mapping verification, protected Supabase administrator identity checks, and manufacturing gates.

## 2. New services and components

- commerce.mjs: trusted Stripe object normalization, reconciliation dispatch, shipping preflight validation, tax setup reads, and curated owner-authorized order responses.
- commerce-admin.mjs/html/js and the Next administrator orders page: simple protected order inspection, costs/margins, holds/releases, shipping reconciliation, authorized refunds, and failed webhook retries. No credential entry fields or new analytics dashboard.
- Gallery builder: two/three ready versions, mixed pets/styles, shared size/frame, combined frontend-framed preview, approved prices/savings, and atomic add_bundle mutation.
- Product specifications and purchasability derived from current verified supplier mappings; unknown specifications explicitly remain unknown.
- Cart canonical shipping estimates, savings, tax-pending totals, editable variants/quantities, contextual suggestions, and state/ZIP preflight.
- Personalized confirmation with bounded pending polling, refreshed signed previews, and cookie/account-authorized return links. An order UUID is not bearer authorization.

## 3. Database migration

Added 202612060010_commerce.sql. Earlier migrations were not rewritten.

- commerce_settings: explicit shipping/cost approvals, contiguous-US restrictions, nonlinear supplier shipping brackets, fee/reserve estimates, minimum contribution margins, and default-disabled automatic preparation.
- commerce_bundle_prices: approval-controlled configuration behind the existing bundle_rules projection.
- checkout_sessions: durable attempt, Stripe binding, immutable creation parameters, preflight destination, shipping policy, full supplier product/geometry snapshot and estimated costs; separate dynamic payment, shipping review, risk and fulfillment status.
- payments/refunds: unique intent/order/refund references, immutable financial amounts, refund reservation and nonfinancial response binding, refund/dispute lifecycle.
- order_email_outbox: one immutable queued confirmation intent per order.
- Existing cart render/repricing/mutation/snapshot functions extended through guarded wrappers. Explicit bundle associations prevent independent bundles from overlapping; distinct versions receive at most one eligible unit discount per group.
- Service-only commerce RPCs, restrictive RLS/column grants, foreign keys and unique constraints. Customer direct SQL cannot read raw order item JSON, supplier snapshots or internal costs. HTTP projects signed previews, never storage keys.

## 4. Product and bundle pricing

Existing single prices are preserved: Small $69, Medium $89, Large $149. Variant prices remain backend integer cents, including frame-specific pricing.

Unapproved proposal rows are seeded for each existing frame tier:

| Size | Single (existing) | Duo proposal | Gallery proposal |
| --- | ---: | ---: | ---: |
| Small 9 × 12 | $69 | $125 | $169 |
| Medium 12 × 16 | $89 | $159* | $219* |
| Large 18 × 24 | $149 | $269 | $379 |

*Existing configured Medium Duo pricing takes precedence when present; existing Medium Gallery pricing is preserved. Every seeded bundle remains disabled, even if a legacy retail value existed: supplier costs and contribution targets are not verified.

Enabling a rule requires approval plus conservative cost/margin validation. A trusted administrator may supply an explicit documented margin override; it is not customer-controlled. Checkout independently validates its actual estimated contribution margin. Discounts are nonoverlapping; Stripe promotional discounts are rejected to prevent double discounting.

## 5. Shipping

- Initial contiguous-US state/DC and ZIP eligibility, rejecting AK/HI, territories and military prefixes. This is syntactic eligibility, not postal deliverability verification.
- Existing backend policy is preserved: $7.50 below $99, free at/above $99 after merchandise discounts and before tax. **The requested $6.95/$100 proposal has not been approved or enabled.** Configure cart_settings only after supplier verification.
- shipping_approved_at/by and nonoverlapping per-order unit brackets are required. Supplier shipping expense is not a linear per-print multiplication and is never exposed to customers.
- Stripe standard/free rate objects are retrieved and compared with snapshot cents before creating a new attempt. Inline fixed shipping data is frozen with the attempt.
- Checkout collects the full address. Valid money received with an altered/invalid destination is recorded as paid but held for shipping review; fulfillment cannot release until approved reconciliation. Resolution verifies the existing actual address against pinned policy/costs, retains the hold, and requires a separate release. It does not rewrite purchased snapshots or add charges.
- Unsupported preflight destinations, unknown shipping brackets and unknown/unprofitable costs block checkout with actionable errors.
- Real supplier delivery estimates, postal address validation and physical shipping costs remain unverified; no invented delivery promise is displayed.

## 6. Stripe integration status

- Server-only hosted Checkout, dynamic payment methods, guest email/full-address collection and safe success/cancel redirects.
- No raw card collection. Legacy demo checkout cannot be rendered by the active gallery flow.
- Immutable attempt parameters stored before Stripe creation and reused exactly on ambiguous retries. Bound sessions retrieved/reused; verified expired sessions can be retired. Unbound attempts at least 23 hours old require reconciliation instead of risking a duplicate create after provider key retention.
- Metadata contains internal order/cart/attempt identifiers, no photos, storage URLs or customer addresses. Private personalized images are not passed into Stripe product_data.images.
- companion piece/legal entity/public name and statement descriptor are account-level manual setup; these were not changed or verified.
- Tax flag requires confirmed registration/code configuration plus read-only account settings, active registrations, canonical product-code and mode verification for new taxed attempts. Exclusive tax applies only where account registrations support it. No registrations are created. Actual tax is stored from verified Stripe payment data.
- **Real sandbox Checkout, wallets and tax calculations have not been tested.** Local tests use the real Stripe SDK with loopback transport fixtures.

## 7. Supported webhook events

- checkout.session.completed (paid gate), checkout.session.async_payment_succeeded, checkout.session.async_payment_failed, checkout.session.expired.
- refund.created, refund.updated, refund.failed, charge.refund.updated and charge.refunded (enumerates authoritative refunds).
- charge.dispute.created, charge.dispute.updated, charge.dispute.closed.

Raw signatures are verified first. Current authoritative Stripe objects are retrieved; embedded metadata prices/payment claims are not trusted. Normalized allowlisted envelopes are hashed against exact signed request bytes and stored in the existing inbox. Event processing, payment settlement, snapshot cart subtraction, jobs, audit and email intent are transactional and retry-safe. Failures retain sanitized codes. Unknown events are acknowledged without purchase effects.

Financial checks include exact intent/binding, environment, currency, merchandise, shipping, tax-total arithmetic and zero extra Stripe discount. Refunds before payment processing fail durably for retry; later paid events do not undo refunds/disputes or administrator decisions. Disputes/refunds hold fulfillment.

Valid money received is never rolled back solely because actual tax-inclusive fees reduce margin or the email is unavailable: payment settles on an audited review hold. Invalid/missing email creates no fabricated confirmation recipient.

Stripe retrieval failures occur before normalized inbox insertion and return non-2xx for Stripe redelivery. Database processing failures remain available to protected manual retry; there is no independent scheduled inbox retry worker yet.

## 8. Sandbox/local test results

Final recorded local verification:

- npm test: **287 passed, 0 failed**.
- npm run test:browser: **118 passed**, desktop/mobile legacy server.
- npm run test:next: **118 passed**, desktop/mobile Next server.
- npm run build, npm run typecheck, editor diagnostics and git diff --check: passed.
- Nine build trace manifests checked: zero .env or .local paths.

Coverage includes exact versions/ownership, cart restoration and multiple pets, availability, Singles/bundles, independent bundle grouping, manipulated totals, shipping thresholds/unsupported destinations, immutable snapshots, real-SDK fixture Checkout/signatures, failed/expired/delayed events, duplicate orders/jobs/emails/purchases, refunds/disputes, review holds, administrator refund recovery and desktop/mobile purchase UI.

PGlite is local PostgreSQL-compatible validation, not hosted Supabase rollout or proof of multi-connection race behavior. No Stripe test card was submitted to a real sandbox; that acceptance criterion remains open.

## 9. Security results

- Unauthorized order/cart access denied before signing artwork URLs.
- Service-only private costs, webhook envelopes and financial mutation RPCs; direct customer raw snapshots/cost SELECT denied.
- Forged frontend totals ignored; incompatible discounts rejected.
- Invalid signatures rejected; live events/credentials blocked in nonproduction; retrieved mode mismatches rejected.
- Administrator bearer verified against configured IDs; same-origin required for actions, rate-limited, audited.
- Refund response ID/amount/currency/intent/mode validated before durable nonfinancial binding. Bound retries retrieve; older unbound requests reconcile metadata matches and never blindly create another refund.
- Uncertain cart writes retain receipt UUID/body. Payment success removes only purchased matching quantities and preserves later additions.
- Logs redact SQL/provider details; raw photos/private URLs are not analytics fields.
- New tax tests verify setup gate failures, not actual taxability. Refund-tax reversal behavior remains unverified against a real Stripe account.

## 10. Estimated margins

**No verified product/bundle margin figures can be supplied.** Supplier production/shipping costs, frame differences, fee assumptions, generation/preparation costs and refund reserves are not approved.

The checkout cost snapshot calculates contribution from merchandise-after-discounts plus customer shipping, less supplier production, nonlinear shipping, processing fees, fraud reserve, generation, preparation and replacement/refund reserve. Tax is not contribution revenue; actual tax-inclusive processing-fee effects are checked at settlement. Protected order management exposes estimates; actual supplier/Stripe costs still require reconciliation.

## 11. Remaining blockers / explicitly deferred requirements

1. Apply all ten migrations to an isolated development Supabase project, verify permissions/storage and approve Phase 2 templates. No hosted data was changed here.
2. Verify Artelo IDs/specifications, actual mat inclusion, glazing/hardware, outer geometry, shipping brackets, production/delivery promises and physical samples. Supplier mockups remain schematics until verified.
3. Confirm shipping policy, single/bundle profitability, targets and cost reserves before enabling approvals. Seeded proposals must not be mistaken for approval.
4. Configure an isolated Stripe sandbox, restricted permissions, webhook subscription/signing secret and shipping rates. Perform real success/decline/async/refund/dispute replay testing, including taxability_reason for registered jurisdictions.
5. Confirm legal entity, public companion piece business name, descriptor, support email and shipping/returns copy.
6. Confirm legally applicable tax registrations/classification with the business/adviser. No nationwide registration assumption or tax-authority registration is made.
7. Confirmation intents queue exactly once; **no transactional email provider/delivery worker is configured or implemented**. Do not report emails as sent. Guest order access requires the existing browser cookie or linked account; cookie-loss email-link recovery is not implemented.
8. **Approved external promotions are not implemented**; promotion codes remain disabled. Bundle discounts are implemented.
9. Purchase/refund events are transactionally deduplicated and interaction events recorded. **Attribution/traffic denominators, conversion metrics aggregation, revenue-by-style/size reporting and cross-system analytics export are not implemented**. Existing order snapshots permit later reporting; do not infer conversion from event counts alone.
10. Scheduled webhook retry/alerting, actual supplier/Stripe fee reconciliation and verified refund-tax adjustments remain operational work. Active lost disputes remain held for administrator investigation.
11. Fraud uses current charge outcome/review flags and configurable high-value threshold, holding missing/unresolved data. Full Radar account-rule approval, unusual-attempt/address rules and dedicated review-event reconciliation remain unverified/deferred.

## 12. Phase 4 recommendations

- Keep PRODUCTION_FULFILLMENT_ENABLED=false, PRINT_WORKER_ENABLED=false and Artelo off/mock until explicit physical QA and approval. New commerce auto_preparation_enabled defaults false; successful paid snapshots queue jobs but hold them.
- Validate exact purchased version/variant/product_snapshot through PDFs and Artelo payloads, not current artwork/catalog replacements.
- Reconcile real shipping and production invoices to estimates; verify reserves and margin rules using representative Single/Duo/Gallery orders.
- Verify lease races, supplier submission idempotency, refunds after production, shipping review and dispute operational procedures.
- Add transactional email delivery with a deduplicated provider key and protected guest recovery links before launch.
- Finish promotions/analytics and operational retry monitoring, then complete a real sandbox acceptance run. Production charge/manufacturing tests require explicit authorization.