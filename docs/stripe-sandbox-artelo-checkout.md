# Localhost customer checkout → Stripe Sandbox → Artelo Ignored test order

## Scope and current readiness

Prepared for **manual customer testing at http://127.0.0.1:4243/**. Stripe test credentials were independently checked with a read-only Balance API request (`livemode: false`). Stripe CLI **1.56.3** forwards Checkout events to the signed localhost webhook endpoint. The separate sandbox Artelo worker is running, and the existing gallery generation worker remains available. The running gallery reports **generationReady: true**, **8 approved templates**, and sandbox Artelo test-order mode.

**No checkout payment or new Artelo order was placed during preparation.** Actual Stripe Checkout completion and its automatically created Artelo Ignored order remain to be verified by the owner's manual test. The earlier **GOODCOMPANY-TEST-001** is a separate already-Ignored API test; it is not used by this flow.

### Safety boundaries

- Local HTTP loopback only; development/test APP_ENV; no Vercel deployment; Stripe **sk_test/rk_test** keys only. Unknown/live keys and contradictory live switches fail closed.
- `STRIPE_SANDBOX_TEST_MODE=true` and a separate `ARTELO_SANDBOX_AUTO_FULFILLMENT_ENABLED=true` opt-in are required. **All live fulfillment, live Stripe, physical QA and production-manufacturing switches remain off.**
- Ready personalized artwork and its exact immutable `artwork_versions` master/hash/geometry are pinned into the test bag and Checkout reservation. A source-photo or sample preview cannot be submitted as purchased personalized artwork. Old source-photo test-bag entries must be removed and re-added from a ready artwork.
- Stripe raw-body signature verification happens before sandbox dispatch. Both completed and asynchronous-success events require a paid remote Checkout Session, exact receipt owner/reference/currency/amount, and a matching **succeeded, non-live PaymentIntent**. The return page never settles payment or initiates fulfillment.
- The worker downloads the pinned personalized master, verifies provenance/hash/dimensions, then uses the unchanged Lanczos3 / 300-PPI / genuine Adobe RGB / bleed pipeline and unchanged **exact local PDF validator**. Native-detail flags remain recorded; this is not physical print QA approval.
- All PDF lines pass validation before any supplier upload. Stored and Artelo-downloaded original PDF bytes must match. The existing supplier-only ±1-pixel PDF metadata tolerance does not alter local raster dimensions, placement or validation.
- The exact serialized Artelo request is checked server-side for **`isTestOrder: true`**, **`dangerouslySkipDPICheck: false`**. Artelo uses the selected standard frame, size, ArchivalMatteFineArt, Vertical, no mat, pins and assembly. No production-action endpoint exists in this client.
- A separate GET must verify **Ignored**, production **Ignored**, shipping **Shipping Pending**, empty shipments and matching saved product configuration. Any mismatch is held, never automatically sent to production.

## Manual test instructions

The three local services are already running. Keep their terminals open.

1. Open **http://127.0.0.1:4243/** in your normal browser and refresh. Check the banner says **Stripe sandbox · personalized PDF → Artelo Ignored test order**. Use this exact origin, not another localhost port.
2. Choose **Create your artwork**, select a design (for example **The Boop**), upload your own pet photo, and personalize it.
3. Wait until the **personalized artwork is ready**. Inspect it, then choose your frame and size. To repeat the previous configuration, select **Natural oak / 12 × 16**. Do not add the design's example or a still-processing source-photo preview.
4. Add it to your bag. Remove any old source-photo test entries. Check that the bag displays your generated artwork and intended frame/size/quantity.
5. Click **Test Stripe Checkout**. Stripe collects shipping details. Use the approved test email **goodcompanyorders@gmail.com** and synthetic destination:
   - Name: **Goodcompany API Test Only**
   - Street: **100 Main St**
   - City: **Miami**
   - State: **FL**
   - ZIP: **33101**
   - Country: **United States**
6. Use Stripe's sandbox test card **4242 4242 4242 4242**, a future expiry such as **12/34**, and CVC **123**. **Do not use a real card.** The displayed amount is simulated; a single $89 print currently has $6.95 retail shipping, before any configured tax.
7. Complete Checkout yourself. Leave the return page open. After server verification of a successful test payment, it displays **Thank you for your order!**, a conspicuous **Test order** notice, purchased artwork, verified totals and shipping address. It does not wait for supplier preparation. Test orders never show real production or shipment progress.
8. Supplier IDs, PDF processing and debugging details are internal, not customer-facing. Inspect the isolated local job records and Artelo dashboard to verify **Ignored** using the stored `GC-SBX-…` reference. Do not create another checkout to refresh status.
9. In Artelo, verify the reference, quantity, selected product and personalized artwork under **Expand product preview**. Confirm API/durable results say Ignored with no shipments. Any displayed supplier cost fields are not proof of billing; check **Settings → Billing → Charge history** if desired.
10. Reload the same confirmation URL to repeat read-only status checks. It does not resubmit an order. **Do not complete another checkout just to retry status, edit the Artelo order, or send it to production.**

If the return page says **held**, preserve the bag, receipt, PDFs and attempt records and request investigation. An ambiguous upload/order attempt must not be reset or blindly repeated. A webhook may be safely redelivered; the durable receipt/job/reference prevents creating another supplier order.

## Test confirmations

**Only goodcompanyorders@gmail.com is explicitly approved.** Checkout pre-fills it; if it is changed, the application suppresses the confirmation. The Artelo shipping payload contains **no email or phone**.

The Resend API/sender/domain setup is currently **not configured**, so actual application confirmation emails remain **disabled**. Approval of a recipient does not fabricate verified sender/domain credentials. Enabling email later also requires the existing sandbox-only communications policy: verified nonproduction sender/domain, explicit recipient allowlist, and no production sending. The test email subject starts **[TEST]**, identifies the test payment/order, and states no real charge/manufacturing/shipping. One persisted send attempt and a stable provider idempotency key prevent automatic duplicate sends. This configuration does not alter Stripe's account-level receipt settings.

## Persistence and duplicate protection

This is intentionally an **isolated local test store**, not a production commerce ledger:

- Owner-scoped carts, immutable Checkout reservations, Stripe session/payment IDs, webhook ID/hash/signature receipts and companion piece order UUIDs are saved under the Git-ignored local sandbox bag store (owner-only file permissions).
- Each order records its pinned artwork/version/hash, exact PDF validation, Artelo upload IDs, explicit outgoing test payload/hash, stable `GC-SBX-<companion piece UUID without hyphens>` reference, Artelo order ID/status and email outcome.
- Local PDF copies are saved in the Git-ignored sandbox orders directory; private development Supabase artwork storage holds supplier source PDFs under a separate sandbox prefix.
- Cross-process exclusive locks, atomic file replacement and fsync protect the shared test store. Workers use fenced leases. Upload/order attempts are persisted **before** external writes, and ambiguous writes are **never automatically retried**. A restart can GET-reconcile an already-created order by its stable unique reference.
- Duplicate or concurrent Stripe events cannot replace the purchased snapshot or create another job. Successful/held orders are not automatically reclaimed. The bag remains intact for deliberate further testing.
- Test orders never enter production `gallery_orders`/payments/revenue tables or the production supplier worker. They carry `livemode: false` and `analyticsExcluded: true`; browser/server conversion analytics are disabled in explicit sandbox mode. No production purchase/revenue/conversion event is emitted by this flow.
- A leftover store lock after a crash fails closed. Do not remove locks or attempt markers without checking for running processes and reconciling the specific operation first.

## Services and restart order

After stopping services, the documented local restart sequence is:

1. [Private preparation script](../scripts/prepare-stripe-sandbox-e2e.mjs) verifies existing test credentials/profile and writes local-only settings without printing secrets.
2. [Stripe sandbox listener](../scripts/stripe-sandbox-listener.mjs) privately refreshes the webhook secret and keeps forwarding active. Start it **before** starting/restarting the storefront, so the application loads the same signing secret.
3. Start the built Next storefront at **127.0.0.1:4243**, or build first if code changed. The ordinary package start script defaults to **4242**, so it is not the correct origin for this prepared test unless all associated settings are deliberately changed together.
4. [Sandbox fulfillment worker](../scripts/stripe-sandbox-fulfillment-worker.mjs) processes only the isolated signed-test-payment jobs. Keep the existing gallery generation worker running. **Do not enable the production print worker.**

The initial one-time API-test approvals remain revoked/consumed. The new automatic sandbox opt-in is separate and does not revive them.

## Verification performed

- Read-only Stripe Sandbox API check and genuine Adobe RGB profile load passed.
- Local webhook no-op probe: valid signature **200**, missing signature **400**, changed raw body **400**, correctly signed live event **400**. This verifies local raw-signature enforcement without creating a payment; actual CLI-delivered paid Checkout remains the manual test.
- Running health: sandbox payment and Artelo test-order mode enabled; webhook/gallery configured; tax automatic calculation remains disabled (no fabricated registration).
- Running gallery: generation ready, 8 approved templates; sandbox mode and webhook readiness reported.
- Offline tests cover personalized-cart ownership/version binding, immutable Checkout snapshots, exact Stripe financial binding, duplicate events, full PDF→upload→Ignored flow, missing/false test flags, live/deployed contexts, malformed profile/master/provenance, larger supplier dimension errors, corrupt supplier original, pending/ambiguous upload/order reconciliation, concurrent store instances/processes, lease fencing and email suppression.
- Final validation: **487 unit tests passed**, **6 desktop/mobile sandbox-return browser tests passed**, production build, TypeScript and diff checks passed. The separate local sandbox store contains **0 fulfillment orders** before the manual test.
- Privacy audit found **0 configured private-credential matches** across 26 changed-source/public-build files, **0 private environment/local artifact entries** in 8 build traces, and **404** responses for private environment, sandbox store and readiness-report HTTP probes. This is local evidence, not a deployed-production audit.
- Production build/types pass; private environment and local artifacts remain excluded from build tracing and static routes. **No paid checkout, real supplier order, deployment or GitHub push was performed during preparation.**

### Implementation

[Sandbox cart and webhook settlement](../sandbox-commerce.mjs) · [Mode and personalized-version binding](../sandbox-policy.mjs) · [Isolated PDF/Artelo worker](../sandbox-fulfillment.mjs) · [Raw webhook entry point](../server.mjs) · [Customer return status](../stripe-client.js) · [Worker safety tests](../test/sandbox-fulfillment.test.mjs) · [Bag/payment tests](../test/sandbox-commerce.test.mjs) · [Local readiness report](../.local/stripe-sandbox-e2e-readiness.json)