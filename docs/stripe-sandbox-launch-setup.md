# Companion Piece — sandbox setup follow-up

## Decision and authorization

This follow-up repairs test configuration; **live checkout and manufacturing are not approved**. The owner authorized test resources, hosted signing-secret replacement, and a configuration-only redeploy of the existing deployment, not deployment of the uncommitted source tree. The owner subsequently selected **keep commerce approvals blocked** and **prepare branding assets/instructions until Dashboard access is available**.

No payment, refund, supplier upload/order, customer email, production-database approval, live-payment activation, or uncommitted-source deployment occurred. Readiness probes created a metadata-only test customer and immediately expired test Checkout Sessions without payment. An uploaded test branding file is not an account-wide branding update.

## Completed configuration and independent evidence

| Area | Verified result |
| --- | --- |
| Standard shipping | Active test USD $6.95 rate `shr_1UnBd5ECrwnSClLg2Ejix1rx`; replaces the previous hosted $7.50 selection |
| Free shipping | Active test USD $0 rate `shr_1UjSdoECrwnSClLg8PpK54Sy`, reused |
| Retail threshold | Development cart setting remains $99; prices and threshold not changed |
| Hosted endpoint | Enabled test endpoint `we_1UnBdmECrwnSClLg8c219FJx`, https://thecompanionpiece.com/api/stripe/webhook |
| Event coverage | Checkout completion, asynchronous success/failure, expiration; refund created/updated/failed and charge refund streams; dispute created/updated/closed; customer.created for nonpayment readiness |
| Hosted configuration | Both rate IDs and endpoint signing secret installed; local CLI secret deliberately preserved |
| Configuration-only redeploy | Existing source redeployed to `dpl_H7ZLgQreDgP9fynSSHYTKUTBysH2`, READY; no working-tree source upload |
| Real hosted delivery | Stripe-originated `customer.created` event `evt_1UnBgUECrwnSClLgl0b7LA9q`: durable processed receipt, livemode false, server-verified-stripe |
| Real local CLI delivery | `checkout.session.expired` event `evt_1UnBhKECrwnSClLgutsaAKty`: CLI forwarding HTTP 200, independently retrieved matching test Session/event |
| Secret isolation | Hosted-secret signature accepted hosted HTTP 200 and rejected local HTTP 400; this synthetic check supplements, not replaces, actual Stripe delivery |
| Google Pay | Default test configuration preference on, available true |
| Apple Pay | Default test configuration preference on, available true; unchanged |

Wallet availability is not proof of device/browser/customer eligibility or a successful wallet authorization. The original local listener was retained; its original subscription has only the four Checkout event types. The temporary expiration-verification listener was stopped. Hosted coverage includes refunds/disputes; full local listener coverage remains a separate operational setup task.

The Vercel environment target is named Production but the app intentionally remains development/test with live payments disabled. Configuration values for rates/signing secret took effect through the existing-source redeploy. A long-running local server started before the local configuration change may need a supervised restart before using new settings. Do not equate updated files with refreshed process state.

## Prepared Companion Piece branding

- Name: **Companion Piece**, exactly; not “The Companion Piece” or the legal entity name.
- Proposed black-on-white wordmark: [SVG](../public/companion-piece-logo.svg), [PNG for Stripe upload](../public/companion-piece-logo.png). This is a prepared asset, not an owner-approved trademark design.
- Support email: **hello@thecompanionpiece.com**; no phone number or legal name invented.
- Test branding file: `file_1UnBlMECrwnSClLgftYO65wK`.
- [checkout-branding.mjs](../checkout-branding.mjs) supplies server-owned Checkout display name/colors, optional Stripe file logo, and support custom text. [server.mjs](../server.mjs) and [sandbox-commerce.mjs](../sandbox-commerce.mjs) include it in new immutable session parameters. Request bodies cannot override it.
- Server-only logo-file ID and support email configured locally/hosted. Stripe accepted the exact name and file logo in an immediately expired test Session. This tests API acceptance, not visual/device rendering or account branding.
- **The new Checkout source is not deployed.** Hosted configuration alone does not apply these source changes to the old deployment. Existing Checkout Sessions are not rewritten. Keep deployment review separate from this authorized configuration-only redeploy.
- Account-wide public name remains **Good Company** and statement descriptor **GOOD COMPANY** until independently changed/read back through the Dashboard. No account legal entity or public settings were changed here.

### Dashboard handoff — sign in privately

1. Sign in to Stripe in your own browser, then share only the authenticated settings page. Do not share login passwords, API-key pages, or signing secrets.
2. Confirm the exact account/sandbox selector. **Test mode can share account settings with live mode**; a test key alone does not establish isolated branding. If the page warns that the setting affects live/shared business details, stop and obtain explicit authorization before saving.
3. In customer-facing public business details, set business display name **Companion Piece**, support email **hello@thecompanionpiece.com**, and support website **https://thecompanionpiece.com/**. Do not fill mandatory phone/legal/address fields with guesses; ask the owner for those privately.
4. In Branding, upload the prepared PNG after owner review; use white background and black button/accent as supported. Verify the preview. A Files API upload alone does not select a logo in account Branding.
5. Review the statement descriptor separately. Proposed **COMPANION PIECE** fits the usual length constraint, but requires the correct approved account scope; do not silently modify shared/live descriptor or legal business name.
6. Read back saved public details and branding, and later check a newly created test Checkout preview on supported devices. Do not pay to verify appearance.

## Commerce approval evidence — deliberately still blocked

Actual development database reads found no supplier mappings, empty shipping-cost brackets, no dated shipping/production approvals, and null cost/margin/fee/reserve assumptions. Automatic preparation remains false. The queried guessed model-pricing table does not exist; its failure is not evidence that generation costs are zero.

The owner must supply/review the following before any approval write:

| Required evidence | Approval requirement |
| --- | --- |
| Current supplier variants | Exact size/frame/paper/no-mat/pins/assembly mapping, current USD production cost, dated verification/expiry, measured frame-lip overlap and relevant sample/configuration approval |
| Supplier shipping expense | Inclusive nonoverlapping minUnits/maxUnits/costCents brackets covering permitted orders; full-order estimates across allowed destinations, mixed sizes/quantities, framed adjustments/account overrides, taxes/fees and rounding policy |
| Margin floor | Explicit minimum_margin_cents and minimum_margin_bps, reviewed against every enabled cart/bundle configuration |
| Processor fees | Account-specific processor_fee_bps and processor_fee_fixed_cents; include the intended fee basis/payment methods rather than blindly assuming advertised rates |
| Generation/preparation | Evidence-backed generation_cost_per_version_cents and print_preparation_per_unit_cents; generation failure/regeneration/upscaling budgets as applicable |
| Reserves | Explicit fraud_reserve_cents and refund_reserve_cents, including an owner-approved rationale if legitimately zero |
| Approval provenance | Nonfuture shipping_approved_at/production_approved_at and named approved_by actors; maintain dated source evidence |

The SQL [shipping policy](../supabase/migrations/202612060010_commerce.sql) rejects missing approval, invalid/overlapping brackets and unit counts without exactly one matching bracket. Checkout also requires all cost fields, current verified mappings and sufficient margin. Retail shipping revenue **$6.95/free at $99 is not supplier expense**.

Historical 2026-12-13 no-mat/pins/assembled quantity-one Miami quotes are review context only: production $22.96/$28.21/$43.32; shipping $6.9405/$7.8435/$8.8935; supplier tax $1.79/$2.16/$3.13; holiday fee $0.35; totals $32.0405/$38.5635/$55.6935. They are not current invoices, universal destination prices, multiunit brackets, measured geometry, or production approval. See [Artelo audit](artelo-fulfillment-audit.md) for remaining sample/operational requirements. No dummy mapping, zero-cost fallback or fabricated approval date was applied.

## Validation and private state

- Full credential-free unit/SQL/HTTP suite: **693 passed, zero failed/skipped** on final rerun. The first run overlapped a concurrent database ACL fixture correction; the corrected rerun is the final result.
- Focused Stripe/Checkout/sandbox/email suite: **157 passed, zero failed/skipped**.
- TypeScript, production build, syntax checks, editor diagnostics and whitespace checks pass. The pre-existing broad sandbox filesystem-tracing build warning remains.
- Earlier isolated browser audit remains 130 passing payment/confirmation contracts; broad storefront browser failures were not resolved/retested by this follow-up. No storefront-wide launch certification.
- [scripts/setup-stripe-sandbox.mjs](../scripts/setup-stripe-sandbox.mjs) exposes explicit --configure/--wallets/--branding actions with development/test/account guards. Branding probes always expire before checking response evidence. Re-running --branding creates another no-payment probe; do not run it merely to reread configuration.
- [scripts/verify-stripe-sandbox-delivery.mjs](../scripts/verify-stripe-sandbox-delivery.mjs) verifies actual receipt/CLI transport separately from manual HMAC tests. It creates an immediately expired test Session only on explicit --verify.
- Signing secrets are retained only in ignored owner-readable private state/local configuration and sensitive hosted variables. Do not print or commit the private setup manifest or environment files. Resource IDs in this report are not secret keys.
- Final independent GET readback reconfirmed both rates, endpoint coverage/mode, and both wallet preferences/availability. Local environment and private manifest are Git-ignored with 0600 permissions; an exact-secret scan of 48 updated-source/public/browser-bundle files found zero matches.