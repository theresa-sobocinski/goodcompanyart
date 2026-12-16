# Artelo fulfillment audit — 2026-12-15

## Decision and scope

**Do not enable live fulfillment yet.** The normal customer workflow has confirmed-payment, manual print-review, environment, upload-identity and duplicate-prevention safeguards. The remaining blockers are manufacturing/sample approval, evidence-backed current mappings/costs, supplier substitution preferences, operational recovery and live tracking/alert readiness.

This audit reviewed the current working tree, database migrations, tests and current public Artelo documentation. It made **no authenticated provider calls, uploads, orders (including test orders), cancellations, replacements, database changes, deployments or gate changes**. Historical API tests below are explicitly dated; they were not repeated. Changes in this audit are regression tests and this report only. Local configuration-file checks printed only safe gate booleans, not credentials or customer data. Hosted configuration, migration state, worker schedules and actual supplier account settings were not verified.

### Verification results

- Focused Artelo/payment/fulfillment/status/sandbox/operations suite: **213 passed, 0 failed, 0 skipped**.
- Full credential-free unit/database suite: **674 passed, 0 failed, 0 skipped**.
- New live-worker negative fixtures: unpaid order, test-mode payment, different supplier integration, expired lease, a hold appearing during upload, and an ambiguous prior upload all prevent order creation. Unpaid/test/different-integration fixtures also prevent artwork exposure.
- Expanded PGlite status test: two packages persist independently; Delivered with omitted package details updates retained packages; late Shipped replay neither duplicates packages nor regresses delivery.
- Both local environment files report fulfillment permission, physical QA approval, PDF API approval, print-worker enablement and effective dedicated status sync **false**. These file-level checks are not proof of an already-running process's environment or deployed settings.

## Confirmed payment: what is verified

The supported customer path is:

1. Raw Stripe webhook signature verification in [server.mjs](../server.mjs), including the shared server handler used by Next routes.
2. [processStripeEvent()](../commerce.mjs#L50-L114) retrieves the authoritative Checkout Session and expanded PaymentIntent. A paid Session alone is insufficient: the intent must be succeeded, have a valid identity, matching mode/currency, and exactly matching positive integer amount and amount received. Retrieval/evidence failure returns non-2xx rather than recording payment.
3. [commerce_process_webhook()](../supabase/migrations/202612060010_commerce.sql#L589-L681) verifies exact order/Session binding and immutable merchandise/shipping/tax totals. Unpaid/failed/expired events do not record settlement. Settlement, the payment row and print-job creation occur transactionally. Replays are deduplicated and cannot create a second fulfillment row.
4. [print_admin_action()](../supabase/migrations/202612060010_commerce.sql#L841-L865) requires paid payment evidence and no unresolved refund; approval/retry cannot bypass risk/shipping holds. Release additionally refuses a prior submission attempt, active lease or supplier binding. Direct legacy settlement/admin helpers are revoked from service-role execution.
5. [submitFulfillment()](../fulfillment.mjs#L206-L266) requires enabled production manufacturing and a live fulfillment row, a paid gallery order, all purchased lines ready, exact validated print files and current approved supplier mappings. Immediately before submission it rechecks mappings, manual hold and the lease, then persists the submission marker.

**Result:** no pre-payment submission was found in supported customer routes/admin/worker paths; negative fixtures verify the worker blocks an unpaid order. An asynchronous completion, browser success-page visit, unexpanded intent or test payment is not manufacturing authorization.

**Boundary, not an absolute guarantee:** the low-level exported [createArteloClient()](../artelo.mjs#L77-L100) checks environment permission but does not independently retrieve payment evidence for a caller-supplied order. It is an internal transport, not a customer endpoint. Privileged code/service-role misuse or external dashboard actions are outside the customer-path guarantee. The worker also does not reload the dynamic payments/refunds/checkouts immediately before POST; gallery order status stays paid after a refund. Refund/dispute processing sets a manual hold, and a hold during upload is tested, but a change after the final hold read is not atomically fenced against an external POST. Strengthen the final database submission-claim transition to check current paid mode/binding, refunds, risk/shipping holds and lease, and keep real-submit capability private. An initial confirmed payment is distinct from remaining safe to manufacture after a refund/dispute.

## Coverage checklist

| Requested area | Assessment | Evidence / remaining requirement |
| --- | --- | --- |
| Current API compatibility | Compatible documented endpoint shapes; live lifecycle not certified | Bearer auth; JSON POST create/upload; GET status/list; 30-second timeout and redirects rejected. Current docs reread; historical ignored-order API acceptance is not physical fulfillment evidence. |
| Product/frame/paper/size identifiers | Centralized; all 24 historically priced successfully | Exact values below. Current approved mappings still required. Catalog family listing is not SKU inventory. |
| Production costs and shipping | Historical estimate accuracy established; current order accuracy not established | Full supplier precision retained, all-in quote arithmetic validated. Runtime checkout uses approved cost assumptions/brackets rather than a fresh order-specific Artelo quote. |
| Customer address | Strong eligibility/syntax gates, no deliverability certification | State/ZIP policy, required name/street/city, bounded fields, control-character rejection, actual-vs-preflight mismatch hold. No USPS/carrier normalization or ZIP-to-state/street/unit verification. |
| Artwork upload/association | Strong pre-submit validation | Immutable purchased version/master/hash; all lines validated before exposure; per-file/integration durable upload claim; processed ID/PDF/byte-size/dimensions checked; image ID attached to the exact order item. |
| Test/live separation | Verified offline | Standard development/test client is mock-only; live worker requires live row and production gates. Separate local sandbox forces serialized isTestOrder=true and zero prices, expects Ignored/no shipments. |
| Retries/idempotency | Stable-reference recovery with limitations | Durable attempt marker; same orderId/integration; exact-reference reconciliation; bounded new-order attempts and Retry-After. See retry findings. |
| Duplicate physical orders | Layered safeguards, not blanket exactly-once proof | Unique fulfillment/job/upload records, database leases, stable supplier reference, provider integration-scoped uniqueness. Never reset ambiguous attempts/change integration/reference to retry. |
| Status synchronization | Implemented, separately gated | Signed hints durably queued, fresh GET by supplier UUID, exact supplier/client IDs, fenced leases, cached history, mode isolation, delivery replay protection. Live scheduler/subscription not verified. |
| Tracking/delivery | Persisted and communication queue implemented | HTTPS tracking links; shipping/delivery/cancellation status triggers. Sending needs independent approved email workers/settings. A label/Shipped state does not certify pickup. |
| Multiple shipments | Storage supported; granular package lifecycle incomplete | Two-package persistence/replay now tested. All package states derive from order-level status; no supplier item-to-package allocation or separate carrier-event ingestion. |
| Failed/rejected fulfillment | Held/retried with audit trail | Upload Deleted/invalid output holds; submission failure holds after retry budget; manual review surfaced. Generic HTTP errors lack structured provider diagnostics. |
| Stockouts/discontinued products | Not operationally complete | No runtime inventory reservation/catalog-retirement sync. Mapping expiry/revocation blocks future sends, but provider substitutions must be controlled separately. |
| Lost/damaged/incorrect shipments | Manual supplier claim required | Delivery Issue/Shipment Error warnings and shipment exception alerts exist. No internal claims/evidence/replacement linkage workflow. |
| Cancellation/replacement | Manual only | Artelo APIs exist, but application clients do not expose cancellation/design replacement/send-to-production. Customer refund does not cancel Artelo production. |
| Manual-intervention alerts | Implemented subset; readiness/escalation gaps | Immediate held/review/submission-failure alerts and aged delay/exception alerts. No dedicated supplier-poll failure/unknown-status/all production-substatus alerts or timed severity escalation. |

## API identifiers and current contracts

[artelo-manufacturing.mjs](../artelo-manufacturing.mjs#L1-L30) builds:

- catalogProductId: **IndividualArtPrint**.
- paperType: **ArchivalMatteFineArt**. The human label “230 gsm archival matte” is not an API enum.
- size: **x9x12**, **x12x16**, **x18x24**.
- orientation: **Vertical**; packagingType: **Standard**.
- includeMats: **false**; includeFramingService: **true**; includeHangingPins: **true**.

| Storefront finish | API frameColor |
| --- | --- |
| oak | NaturalOak |
| black | BlackOak |
| white | WhiteOak |
| dark | WalnutOak |
| metal-white | WhiteMetal |
| metal-black | BlackMetal |
| metal-silver | SilverMetal |
| metal-gold | GoldMetal |

These are standard/non-Premium frame enums. Do not invent a frameType field; the separate country-cost endpoint uses frameStyle Oak/Metal. The live payload uses productInfo, not an arbitrary stored SKU as arteloProductId; the mapping supplierProductId is an internal approval/binding identity.

Create orderId is our reference, unique within the integration and at most 40 characters; the customer UUID is 36. GET get-by-id's orderId query is **Artelo's UUID**. OrderStatusChange's body orderId is also Artelo's UUID. Each item has our orderItemId and a design imageId from the verified upload. Exact design overrides are pixels at 300 DPI, not inches. Current docs confirm ready creates can auto-start production; no separate send-to-production call is needed for a ready create. A needs-action order requires explicit operator resolution, not repeated creation.

Historical non-creating validation on **2026-12-13** accepted 24/24 selected combinations. The existing single, separately authorized test order was Ignored and did not manufacture; its approval is consumed/revoked. It must not be reset or reused. See [the dated lifecycle evidence](artelo-order-lifecycle.md) and [prior Boop API test](artelo-boop-api-test.md). No new provider validation was performed here.

## Costs and shipping accuracy

Historical **2026-12-13**, quantity-one, synthetic Miami FL destination, no-mat/pins/assembled estimates in USD:

| Size | Production | Shipping | Supplier sales tax | Holiday fee | All-in supplier estimate |
| --- | ---: | ---: | ---: | ---: | ---: |
| 9 × 12 | 22.96 | 6.9405 | 1.79 | 0.35 | 32.0405 |
| 12 × 16 | 28.21 | 7.8435 | 2.16 | 0.35 | 38.5635 |
| 18 × 24 | 43.32 | 8.8935 | 3.13 | 0.35 | 55.6935 |

These are neither current invoices nor universal destination/quantity prices. The 12 × 16 production and rounded shipping matched the historical dashboard estimate. [arteloQuoteCosts()](../artelo-costs.mjs#L1-L15) rejects absent/negative/nonfinite amounts and unexplained totals, correctly preserving fractional cents. **Fractional supplier cents are not a validation bug.** Do not add assembly/pins twice or confuse customer shipping revenue ($6.95/free at $99 in the existing policy) with supplier shipping expense.

Current official shipping guidance prices domestic shipping at the **order level**: highest base plus additional-unit charges, normally with a 5% framed adjustment; account-specific rates can override this. Mixed sizes/quantities cannot be accurately priced by summing quantity-one shipping quotes. Older help examples differ from newer guidance; use full current price-check results for the account/address/configuration rather than reimplementing approximate public tables.

**Required:** evidence-backed cost/mapping approvals, a fresh full-order non-creating quote before manufacturing with a material-cost/margin hold, dated quote evidence and explicit rounding rules, and comparison with actual charged production/shipping/tax/fee credits. [parseArteloFinance()](../operations-finance.mjs#L32-L62) deliberately requires verified semantic paths including currency/test evidence. The documented create/GET response does not expose all those fields; a working real-response mapping/actual-charge evidence has not been demonstrated by this audit. Keep unresolved actuals unknown, not zero or silently relabeled quote estimates.

## Findings to resolve before live operation

### High — supplier substitution can change the purchased configuration

Artelo's current issues policy describes automatic equal/higher-quality substitutions (including standard-to-premium frame upgrades), with possible larger-size offers, and also describes preference/opt-in controls. The account's actual settings are unverified. Pre-submit mapping checks cannot control a later factory substitution. [normalizeArteloStatus()](../supplier-lifecycle.mjs#L20-L29) discards returned orderItems/product configurations, so ongoing sync would not detect a changed frame/paper/size.

Obtain written account-specific **no unapproved frame/material/finish/paper/size substitution** preferences, particularly no size upgrades. On stockout/discontinuation, hold and seek customer approval/refund; do not silently substitute or mutate the immutable purchase. Add returned-item/configuration comparison and an operator incident. Physical samples cannot verify ongoing stock availability or substitution preferences.

### High — incomplete manufacturing authorization evidence

Technical PDFs and historical API acceptance do not approve print appearance. Current mappings require dated verification, selected configuration and a reviewed finite nonnegative frame-lip overlap. Do not fabricate a zero lip or mark mappings/physical QA approved to unblock an order. The latest [print audit](print-production-audit.md) found all examined public display samples below 150 native PPI; these are not purchased masters. Resizing to 300 PPI does not restore native detail. Every purchased master/output still needs manual visual approval and physical sample evidence.

### High — cancellation, claims and replacement procedures are not application workflows

The supplier supports DELETE orders/cancel using its UUID, POST orders/cancel-items using supplier item UUIDs (not our item references), and POST orders/update-item-designs only in PendingFulfillmentAction. The application does not implement these actions or a durable replacement linkage. There is no general automatic “resubmit on rejection” permission. A second create under a new reference is a new potentially billable physical order.

Adopt the manual procedures below before accepting live paid orders. Future tooling needs audited authorization, independent idempotent attempt state, original/replacement linkage, approved new artwork/configuration, explicit expense responsibility and protection against two operators requesting the same remake. Do not require a second customer charge for an approved supplier-funded replacement; record the original payment and supplier claim authorization instead.

### Medium — recovery preserves uniqueness but can strand an accepted order

[createArteloClient().submit()](../artelo.mjs#L88-L98) reconciles using only the first 10 fuzzy-name matches, then exact reference. It neither paginates nor checks multiple exact matches/complete returned lines. Supplier uniqueness on the same integration should reject a duplicate create, but a missed existing result can exhaust retries and hold a physically accepted order without local binding. The live worker validates only truthy response ID/status and matching orderId; unlike the sandbox, it does not independently verify returned products/quantities/design association.

Use complete bounded lookup/pagination with duplicate detection, independent supplier UUID GET and exact returned-item verification; reconcile before any repeat create. Keep the original reference/integration and submission_started marker. Never “fix” a timeout by clearing it or moving to another integration.

### Medium — HTTP rejection handling/diagnostics

[runSupplier()](../fulfillment.mjs#L269-L304) treats every HTTP 400 and 409 as retryable, although current docs say ordinary validation 4xx should not be retried unchanged. New submissions hold after five attempts. Bound submitted-order polling can continue without that limit; continuing read-only status recovery is not duplicate manufacturing, but needs overdue/failure alerts. Generic errors discard provider validation issues and the x-request-id even though Artelo recommends it for support. Save bounded private structured codes/paths and request IDs; distinguish duplicate 400 reconciliation, processing 409, rate limits and permanent configuration/address rejection. Retain existing immutable audit history.

### Medium — address eligibility is not address deliverability

[validateDestination()](../commerce.mjs#L35-L44) and [SQL address validation](../supabase/migrations/202612060010_commerce.sql#L157-L192) preserve string ZIP leading zeroes and intentionally exclude Alaska/Hawaii/territories/military destinations. They do not certify that a ZIP corresponds to the selected state or a street exists. The final worker checks required truthy address fields, not the complete policy again. Bad actual addresses are recorded with payment and held, not used to roll back financial settlement. Existing shipping reconciliation can attest the **same actual address**, not edit a paid destination. Establish address-confirmation/correction/refund-and-recheckout support procedures and optional verified carrier normalization; do not silently change shipping or a purchased address.

### Medium — package-level partial delivery is not modeled

[supplier_finish_status()](../supabase/migrations/202612060019_supplier_lifecycle.sql#L66-L106) upserts multiple stable carrier/tracking keys, retains old package records, and protects delivered packages from regression. However all current packages receive the order-level shipped/delivered/exception state. A single order-level Delivered marks all retained packages delivered, including omitted packages; this behavior is now explicitly tested, not proof of independent delivery. No package-to-item allocation, partial-delivery evidence, replacement-package identity or carrier scan timestamps exist in the documented Shipment schema consumed here. Changing a carrier code can also change the derived package key.

Display all known packages without claiming individual delivery absent evidence. Confirm Artelo's aggregate semantics and use separate carrier evidence for package-specific cases. Overall status emails are idempotent at order level, not notifications for every newly added package. No physical sample is needed to test database splitting; actual carrier/Artelo integration evidence is needed for real partial-shipment semantics.

### Medium — live status/alerts need independent operational readiness

Dedicated status sync requires its own approved production environment, API/integration and scheduler. Signed HMAC raw-body webhooks are deduplicated durable refresh hints, never direct state mutation. GET snapshots bind both identities and retain immutable change history. Active polls normally run every 15 minutes, terminal polls every 24 hours; batch capacity must cover volume. Eight failed webhook attempts can delete the provider subscription; 410 deletes it immediately. Never register while ingress returns disabled 503.

Without dedicated status sync, legacy submitted-order polling records overall status but does **not** normalize/persist shipment arrays. Enable and validate dedicated tracking separately before claiming automatic shipment tracking. Stale failures retain last good snapshots. Unknown overall statuses are visible rather than assumed valid, but future unknown webhook statuses currently receive 400. Other terminal states (Canceled/Ignored) lack the explicit Delivered anti-regression guard; events are hints, yet fresh-read races should be tested for cancellation semantics too.

[Operations alerts](../supabase/migrations/202612060017_operations_alerts.sql#L53-L142) cover paid-without-fulfillment after 30 minutes, immediate held/review/failed-submission incidents, preparation delay after 24 hours, unshipped submitted/transit after 14 days, and persisted shipment exceptions. Those are internal thresholds, not supplier/customer guarantees. Delivery Issue with no package rows produces a dashboard warning but no shipment-row exception alert. QC Issue/Frame Production Delay on an InProduction order, unknown supplier statuses, repeated poll failure and deleted webhook subscriptions lack dedicated immediate alerts. Add these plus severity/SLA escalation and heartbeat monitoring. Owner emails require independently approved sender/recipient/send gates and a worker; a queued alert is not evidence someone received it. No automatic customer failure/claim-resolution email exists.

## Manual operations runbook (recommendations, not actions performed)

1. **Failed/ambiguous submission:** hold locally; inspect the original integration/reference through read-only Artelo lookup, original upload and exact purchased lines. Bind an existing accepted order after verification; never clear attempt markers to manufacture again. Capture provider request ID and open an in-app Artelo Order Issues ticket if unresolved. Do not replace artwork to repair an unknown accepted-order outcome.
2. **Stockout/discontinued configuration:** request expected availability and exact proposed alternative, enforce written no-substitution preferences, and communicate delay/options. An approved alternative must be an explicit new authorization with provenance, not an invisible purchased-snapshot edit. Otherwise cancel/refund when possible. Never assume price-check acceptance reserves stock.
3. **Cancellation before submission:** hold locally first, confirm no ambiguous/accepted supplier order, and handle the customer refund via the existing reserved/refund-webhook process. If a submission may have occurred, use the original reference to reconcile before concluding there is nothing to cancel.
4. **Cancellation after submission:** promptly use Artelo's eligible Cancel Order control or support; verify supplier cancellation independently. Current policy bases eligibility/credits on the stage **when reviewed**, not when requested. Printed work may still be charged; framed work may incur full production cost; marked-shipped/awaiting-pickup orders cannot be canceled. Supplier credits go to the Artelo wallet and do not refund the customer automatically. Record both outcomes separately.
5. **Damaged/incorrect product:** collect order/reference, affected tracking/package/item, clear photos of packaging/product/label and comparison to approved artwork/configuration; open the in-app Order Issues ticket (or support@artelo.com) with proposed replacement/refund. This evidence list is a recommended operating checklist, not a claimed supplier-mandated form. Confirm cause and expense responsibility before any new physical order.
6. **Lost/delivered-not-received/returned-to-sender:** confirm every package's carrier history, actual address and delivery attempt; coordinate with customer/carrier and Artelo. Lost/late claims are case-by-case. Delivered-not-received, incorrect/undeliverable addresses and returned-to-sender generally are not covered under current policy, with possible case-specific review. Do not promise a free remake automatically.
7. **Replacement:** prefer supplier-managed authorized replacement where appropriate; retain claim ID, reason, original and replacement identities, revised approved master/configuration, and explicit cost authorization. Supplier print errors/damage may be covered; customer wrong size/image/placement/mapping mistakes or dislike are not generally covered. Reconcile wallet credits/remake costs/customer refund independently. Obtain separate explicit authorization before any replacement create.
8. **Escalation/closure:** assign an owner, customer next-update deadline and internal follow-up; verify sent/accepted email evidence rather than outbox existence. Close only after confirmed cancellation/refund or all replacement packages are resolved. The current public policy does not publish a universal claim-filing deadline; confirm applicable deadlines with Artelo rather than inventing one.

## What requires an actual physical sample

**Not ordered by this audit.** Physical QA cannot be satisfied by Ignored test orders, price checks, PDF validation, browser mockups or an upscaler's output dimensions.

| Requires physical inspection | Acceptance evidence |
| --- | --- |
| Native sharpness and pet likeness | Exact representative purchased-quality master, fur/eyes/nose/text/fine marks at normal viewing distance; compare source/output/print. Include lowest-detail styles and largest 18 × 24 size. |
| Paper/color fidelity | Verify actual ArchivalMatteFineArt stock, texture/white point, saturated colors, neutral grays, shadows/highlights and skin/fur tones against a controlled reference. Confirm Adobe RGB conversion on the actual worker host. Archival longevity claims additionally need manufacturer evidence; a sample cannot prove lifetime. |
| Trim/bleed/frame-lip placement | Measure all three nominal sizes, visible opening, real overlap, centered placement and safe-area losses; inspect important edge details and confirm no accidental mat/borders/crop marks. Supplier ±1-pixel PDF metadata tolerance is not physical placement approval. |
| Frame finish/construction | Inspect actual oak/metal finish, especially dark→WalnutOak; corners, glazing, backing, rigidity, surface defects and consistency with storefront mockups. Approve every advertised finish using samples/swatches and representative assembled frames. |
| Assembly/hanging hardware | Confirm no-mat framing service, hanging pins, hardware, orientation, mounting instructions and readiness to hang safely. |
| Packaging/customer experience | Inspect shipping protection, box damage, label/sender branding, included materials and whether the exact ordered artwork/configuration arrives. Verify no unapproved substitution. |
| Actual fulfillment experience | Record time to production, label, pickup and delivery plus actual charges. One sample demonstrates that journey only, not universal SLA/shipping precision or lost/damage rates. |

An eventual separately authorized matrix should cover **all three sizes**, both frame materials, every finish's appearance and representative high/low-detail styles. A single oak 12 × 16 sample cannot approve all 24 variants. Full 24-variant assembled sampling may be needed if dimensional/assembly tolerances vary; decide from supplier evidence and measured results, not price equivalence. No sample order is authorized by this report.

**Does not inherently require a physical sample:** payment gating, duplicate prevention, retries, database multi-package persistence, webhook verification, status schema, inventory preference agreements, cost arithmetic or cancellation/claims policies. Test those with hermetic fixtures, read-only account verification and controlled integrations. Real webhook/carrier/charge behavior still needs separately authorized integration verification; do not induce damaged/lost shipments to test code.

## Public sources reread on 2026-12-15

- [Create order](https://www.artelo.com/artelo-api/documentation/orders/create), [GET by supplier UUID](https://www.artelo.com/artelo-api/documentation/orders/get-by-id), [list/reconcile orders](https://www.artelo.com/artelo-api/documentation/orders/get), [order lifecycle](https://www.artelo.com/artelo-api/documentation/orders).
- [Upload create](https://www.artelo.com/artelo-api/documentation/uploads/files/create), [processed upload GET](https://www.artelo.com/artelo-api/documentation/uploads/files/get-by-id), [catalog families](https://www.artelo.com/artelo-api/documentation/catalog/get), [price check without creation](https://www.artelo.com/artelo-api/documentation/orders/price-check), [design preparation](https://www.artelo.com/artelo-api/documentation/preparing-your-designs).
- [Errors/retries/rate limits](https://www.artelo.com/artelo-api/documentation/errors), [webhooks](https://www.artelo.com/artelo-api/documentation/webhooks), [OrderStatusChange identities](https://www.artelo.com/artelo-api/documentation/webhooks/events/order-status-change).
- [Cancel order](https://www.artelo.com/artelo-api/documentation/orders/cancel), [cancel supplier item IDs](https://www.artelo.com/artelo-api/documentation/orders/cancel-items), [replace designs while awaiting action](https://www.artelo.com/artelo-api/documentation/orders/update-item-designs), [send awaiting-action order to production](https://www.artelo.com/artelo-api/documentation/orders/send-to-production).
- [Current issues/cancellation/substitution policy](https://help.artelo.com/en/articles/9712840-artelo-s-order-issues-policy), [support tickets](https://help.artelo.com/en/articles/10211861-how-artelo-s-support-ticket-system-works), [newer order-level shipping guidance](https://help.artelo.com/en/articles/16045254-how-shipping-costs-work-in-artelo), [older multi-item examples](https://help.artelo.com/en/articles/11772771-how-shipping-costs-work-when-you-order-multiple-items), [production/shipping/status explanations](https://help.artelo.com/en/articles/11165464-understanding-artelo-production-and-shipping-times).