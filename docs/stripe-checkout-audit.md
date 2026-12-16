# Stripe and checkout lifecycle audit

Audit date: 2026-12-15. **Not approved for live checkout.**

**Follow-up:** the original read-only snapshot below is superseded where indicated by [sandbox setup and branding preparation](stripe-sandbox-launch-setup.md). Standard/free rates and hosted webhook delivery are now configured, Google Pay is enabled, and Companion Piece session branding/assets are prepared. Account-wide branding, device eligibility, source deployment, and evidence-backed commerce approvals remain outstanding. The owner requested retaining the commerce block. No payment was made.

## Scope and safety

- Reviewed the normal checkout, localhost-only sandbox checkout, SQL payment/refund state machines, Next.js raw-body adapter, digital download authorization, confirmation, and fulfillment gates.
- Executed hermetic tests with local Stripe/Supabase transport doubles and PGlite. Read only non-customer development pricing/configuration and Stripe **test-mode** account settings. The read-only account checks rejected non-test keys before making requests.
- No Stripe payment, Checkout Session, refund, tax calculation, registration, account update, supplier upload/order, customer email, production database write, or deployment was created by this audit. Browser checkout tests intercept payment requests; they are not actual wallet/card purchases.
- Production account settings and deployed payment lifecycle are **not verified**. A test key proves mode, not separate Stripe account/sandbox identity; keep independent development/CI/production credentials, endpoint secrets, database projects, and integration scopes.

## Verified configuration: development database and Stripe sandbox

| Setting | Read-only result |
| --- | --- |
| All eight frame finishes, 9 × 12 | USD $69, all eight variants |
| All eight frame finishes, 12 × 16 | USD $89, all eight variants |
| All eight frame finishes, 18 × 24 | USD $139, all eight variants |
| Digital copy | $15 per selected unit; not free and not client-priced |
| Standard retail shipping | $6.95 |
| Free shipping threshold | $99 in discounted merchandise, including selected digital add-ons; equality qualifies |
| Legacy Gallery 3 setting | $219; explicit bundle configurations are separately gated |
| Explicit bundle table | All configurations disabled and unapproved; Duo legacy price is null |
| Commerce cost/shipping approvals | Both null; automatic preparation false |
| Local payment environment | Development; test secret key; publishable-key mode checks pass; live-payment flag false |
| Standard/free Stripe rate IDs | Neither configured; normal checkout fails closed |
| Stripe Tax local flag | Disabled; registration-confirmed false; product/shipping classifications unset |
| Test account Tax Settings | Pending; no active registrations; default code txcd_10000000 is not evidence of a suitable artwork classification |
| Registered test webhook endpoints | None; a configured local signing secret does not prove an active CLI listener or deployed endpoint |
| Default payment methods | Card enabled/available; Apple Pay on/available; Google Pay off/unavailable |
| Stripe customer-facing business name | Good Company |
| Statement descriptor | GOOD COMPANY; card descriptor prefix unset |
| Branding/support | No logo/icon, support URL, or support email configured on the retrieved account |

These are actual configuration reads, not inferred from migration defaults. No configuration was changed. Sandbox prices/settings do not establish production parity.

## Fixes made

1. **Payment verification before settlement:** the normal webhook previously relied on a retrieved paid Checkout flag and a PaymentIntent ID, without checking the expanded intent's financial evidence. It now requires a valid intent ID, `succeeded`, matching `livemode` and currency, positive integer Checkout total, and exact `amount` and `amount_received`. Missing/unexpanded/failed/processing/mismatched evidence returns 503 before the durable settlement RPC or fulfillment. Existing amount, shipping, discount, ownership, risk, and SQL binding checks remain in place.
2. **Both-direction event separation:** test events now fail before provider/database access under an explicitly enabled live key, including unhandled event kinds. Previously only the live-event/test-key direction was explicitly rejected. Retrieved Checkout identity must also match the signed event's object ID.
3. **Shipping mode separation:** an otherwise matching Stripe shipping rate must have the active key's `livemode` before session creation.
4. **Regression coverage:** added correctly signed HTTP and unit tests for incomplete PaymentIntent evidence, wrong-mode shipping, duplicate charge-wide/refund-specific streams, out-of-order refund states, webhook hash conflicts, and over-refund rollback. Existing hermetic email settlement fixtures now supply complete intent evidence.

Relevant implementation: [commerce.mjs](../commerce.mjs), [server.mjs](../server.mjs). Tests: [test/commerce.test.mjs](../test/commerce.test.mjs), [test/cart-http.test.mjs](../test/cart-http.test.mjs), [test/commerce-database.test.mjs](../test/commerce-database.test.mjs), [test/transactional-email-delivery.test.mjs](../test/transactional-email-delivery.test.mjs).

## Complete lifecycle assessment

| Area | Assessment and evidence |
| --- | --- |
| Test/live separation | Key/public-key mode checks and explicit production/live-payment gates; both-direction webhook checks added. Local Artelo test flow additionally requires localhost and test-only gates. Never infer live permission from NODE_ENV or a Vercel production alias. |
| Server prices and discounts | Service-only SQL resolves owned artwork versions and current variants, reprices the cart, validates revisions, and snapshots amounts. Client price/discount/total fields do not determine charges. Bundle eligibility is server-checked; disabled/unapproved bundles fail closed. |
| Quantities and line totals | Integer bounded quantities, ownership/configuration checks, immutable order snapshots, and exact Stripe line total validation. Remainder cents are split over at most two Stripe price lines so quantities/discounts balance exactly. No adjustable Stripe quantities or promotion-code entry is enabled. |
| Digital add-on | SQL-priced and snapshotted. Download requires paid payment state, positive purchased add-on price, exact purchased available artwork version, and scoped HMAC credential; client flags or another version's ID cannot grant access. Refund/dispute state blocks digital access. |
| Shipping | Server quote uses approved discounted merchandise/units and pinned policy; one fixed Stripe option with matching cents. Actual full Checkout address is validated after payment. Ineligible/incomplete addresses record money but hold fulfillment; no silent underpriced address substitution. |
| Sales tax | Optional flag, not universally enforced. When enabled, server checks active same-mode Tax Settings/registrations and canonical configured product code before adding automatic tax. Exclusive tax raises the final customer total. Current sandbox cannot collect tax: disabled flag, pending settings, zero registrations. Production legality/nexus, physical vs digital classification and shipping classification require owner/tax-advisor confirmation. Current combined print/digital line uses one product tax code; separately taxable digital goods may need separate line items after classification is confirmed. |
| Apple Pay / Google Pay | Dynamic methods are preserved (no card-only allowlist). Apple Pay is account-enabled, but actual availability depends on eligible device/browser, wallet card, geography, and account. Google Pay currently unavailable/off. Hosted Checkout handles wallet integration/domain requirements differently from embedded Elements; no device-wallet transaction was performed. |
| Session creation | Origin/cookie authorization, rate limiting, revision checks, server snapshot, immutable stored parameters before Stripe create, stable order-derived idempotency key, then session binding. Ambiguous creates reuse the same parameters/key; unbound attempts older than 23 hours require reconciliation rather than risking key-pruning duplicates. |
| Expiration | No custom expires_at: Stripe's default 24-hour session expiration applies. Expired bound sessions are retrieved before allowing a new attempt; old receipts remain immutable. GET restoration/confirmation does not settle or fulfill. |
| Success / async success | Signed completion/async success retrieves current Checkout plus fully verified intent; SQL validates session/order/intent, currency, merchandise, shipping, tax total and zero extra discount. Settles once, removes only purchased cart units, queues confirmation/preparation once, and applies holds. Unpaid completed sessions do not fulfill. |
| Failure / abandonment / cancellation | Failures and expiration retain bag and do not reverse paid settlement. Browser cancel return is navigation, not proof Stripe Session expired: an open session is reused. Abandonment has no fulfillment. Late async success is accepted even after expiration; out-of-order failed/expired events cannot downgrade already paid orders. |
| Refunds / partial refunds | Admin authentication, origin, actor/reason validation, service-only reservation, remaining refundable amount, stable request UUID/key, same-mode verified provider response, and immutable binding. Only webhooks settle status. 23-hour ambiguous refund attempts reconcile rather than recreate. Pending/failed/canceled are not counted as successful refunds; successful sums produce partial/full refund state and fulfillment holds. No real refund was issued. |
| Duplicate payment prevention | Per-cart-revision/order reservation and stable Stripe idempotency, immutable binding, unique PaymentIntent/order constraints, and locked settlement. This is not a guarantee against a customer intentionally ordering again after changing a cart or using another session. |
| Signature verification | Raw request bytes and Stripe SDK timestamp/signature verification before provider retrieval or durable inbox, including through the Next.js adapter. Missing, invalid, stale, and tampered signatures are tested. Endpoint-specific secrets must be deployed separately. |
| Duplicate/out-of-order events | Durable unique event scope and raw hash, first immutable normalized envelope, retryable failed processing, advisory/row locks, unique refund identity, terminal refund/dispute transitions. Refund-before-payment retries after settlement. PGlite stream test serializes local SQL; not a multi-process production PostgreSQL stress test. |
| Fulfillment | Read-only return pages cannot trigger settlement. SQL records payment before preparing jobs; risk/shipping/margin/contact/refund/dispute holds and independent manufacturing/physical-QA gates remain. Production fulfillment still requires verified live payment and all explicit approvals. |
| Confirmation | Authorizes cookie/account or scoped HMAC before reads/signing; uses authoritative snapshot and settled totals/tax/shipping. Immediate Stripe return independently validates succeeded intent but remains read-only. Queued email is not reported sent; provider acceptance is not claimed delivered. Partial/full refund and dispute statuses remain visible, not reset by replay. |
| Descriptor / branding | Uses Stripe account defaults (no per-checkout override). GOOD COMPANY is recognizable only if it matches customer expectations; current store uses The Companion Piece. Owner approval is needed before changing legal/business name or descriptor. Missing support details/logo and mismatched presentation remain unresolved. |

## Validation and limits

- Full hermetic suite: **665 passed, 0 failed, 0 skipped**.
- TypeScript check and Next.js production build passed. Existing dynamic-filesystem tracing warning remains; it predates this audit and is not proof of deployed sandbox filesystem support.
- Isolated current desktop/mobile confirmation, email/digital, cancellation and failed/refunded/disputed payment contracts: **130 passed**. They intercept every payment request and use mocked results, not bank/card/wallet authorization.
- Broader desktop/mobile storefront run: **138 passed / 44 failed (182 total)**. The failures are in [test/browser/commerce.spec.mjs](../test/browser/commerce.spec.mjs), including a `.gc-product-print .frame` selector matching two elements, an add button now correctly requiring an on-demand preview, a missing `#allSetPets` bundle control, and stale upload/product/bag-view assumptions. Several checkout/confirmation tests time out behind these storefront assumptions. This audit did not alter storefront production code or weaken guards to make those assertions pass. The broad frontend suite remains unresolved; do not treat the isolated payment contracts as a clean storefront-wide result.
- No production account, production webhook delivery, real device wallet eligibility, or actual Stripe-hosted card decline/refund transaction was certified. Passing fixtures cannot replace those launch checks.

## Required before accepting real payments

1. Independently verify production Stripe and Supabase identity/mode, endpoint secrets and restricted-key permissions; do not enable live flags to run an audit.
2. Approve cost/supplier/shipping policy in the intended database and configure matching standard/free Stripe shipping rates ($6.95/$0 for this current policy).
3. Confirm tax obligations/classifications with the owner/tax advisor, then complete origin/registrations in the appropriate environments. If required, separate print/digital tax lines. Verify taxability_reason in an authorized sandbox calculation; do not guess tax codes or create registrations automatically.
4. Register an HTTPS webhook endpoint and verify delivery for checkout completion, async success/failure, expiration, refunds/charge refunds and disputes. A CLI signing secret is not a production webhook deployment.
5. Review/enable eligible Google Pay settings and manually verify eligible Apple Pay/Google Pay devices using sandbox-only checkout. Do not promise wallet buttons on every device.
6. Approve consistent The Companion Piece / Good Company business presentation, legal descriptor, logo and support details. Production account defaults must be checked separately.
7. Apply/deploy the reviewed code only after separate approval. Keep physical manufacturing/QA gates disabled until their independent requirements are satisfied.
8. Repair the broader storefront fixtures/selectors and investigate any remaining behavior failures; rerun that suite before certifying end-to-end storefront readiness.

## Stripe reference material

- [Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment?ui=full-page)
- [Dynamic payment methods](https://docs.stripe.com/payments/payment-methods/dynamic-payment-methods)
- [Wallets](https://docs.stripe.com/payments/wallets)
- [Checkout customization](https://docs.stripe.com/payments/checkout/customization)
- [Checkout expiration/abandoned carts](https://docs.stripe.com/payments/checkout/abandoned-carts)
- [Stripe Tax setup](https://docs.stripe.com/tax/set-up)
- [Canonical tax codes](https://docs.stripe.com/tax/tax-codes)
- [Tax testing](https://docs.stripe.com/tax/testing)
- [Webhook verification](https://docs.stripe.com/webhooks#verify-events)