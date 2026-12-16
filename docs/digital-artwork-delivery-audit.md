# Digital artwork delivery audit

Date: 2026-12-15. **Result: locally verified with fixes; not fully launch-certified.**

Scope: current purchased digital add-ons, individual artwork and multi-artwork orders, private storage, email capabilities, download recovery and repeat downloads. Tests use synthetic customers, payments, providers and isolated databases. Hosted evidence is read-only against **goodcompany-development**, project `navlopvvtvpgbxhcdjyk`; the CLI calls its main branch “production”, which does not make it a live-payment environment.

The original audit performed no real purchase, payment/refund mutation, provider send, storage upload, database mutation, migration application or deployment. The subsequent user-authorized application deployment is recorded below. Existing unrelated working-tree changes were preserved.

## Verification matrix

| Requirement | Result | Evidence / limitation |
| --- | --- | --- |
| Purchased customers only | Pass for entitlement checks; bearer-link caveat | Header credential must be signed, unexpired, scoped to the exact order and bound to a retained communication job and its creation time. Every request rechecks `payments.status='paid'`, positive integer digital add-on price, purchased version and availability. Anonymous, forged, wrong-order, wrong-version, physical-only, pending, refunded, partially refunded and disputed requests are denied. Anyone possessing a valid email capability can use it: it is not independent identity verification. |
| Individual digital artwork | Pass for current add-on model | A paid individual artwork's original master is returned as PNG/JPEG/WebP with an attachment disposition. A standalone digital-only checkout product is not implemented or certified by this audit. |
| Digital collections | Pass for per-artwork delivery; linked-session caveat | Each paid digital add-on is delivered independently; unpurchased physical lines remain inaccessible. Fixed the order API's all-or-nothing readiness bug so a missing collection member no longer hides ready members. This is a set of individual downloads, not a ZIP/bulk download product. Cross-session account-linked readiness remains a separate concern below. |
| Full-resolution quality | Pass for preserving master bytes; quality acceptance pending | Successful digital responses are byte-identical to stored master bytes, with no download-time resizing or recompression. Repeats retain dimensions. Added fail-closed rejection of masters aliased to preview/thumbnail paths. Native resolution, detail and customer-facing quality promises still need approval; technical correctness is not high-resolution print certification. |
| Private storage / secure links | Pass in local tests and hosted-development metadata | `artworks` and `pet-photos` buckets are private; hosted storage object policies are empty (no direct customer read policy). Download handler uses service storage reads and never redirects/signs a public master URL or projects storage paths. Responses include `private, no-store`, `no-referrer`, `nosniff`. Credentials originate in URL fragments and are sent in headers, not download query strings. |
| Expiration / regeneration | Expiration passes; regeneration gap | Email order/download capabilities expire 30 days after immutable job creation, not after the last download or retry. Exact expiry, tampering and wrong scopes are rejected. No self-service renewal or supported expired-link resend workflow exists; reopening an expired email does not renew it. |
| Customer / order / pet / artwork association | Pass for current-session snapshots; linked-session readiness not certified | SQL validates artwork version against artwork, session, pet, photo, product and master/preview paths; cart items must match those identities and a verified owner. Order snapshots retain the exact purchased version, preventing later generation from substituting a new image. Download requests additionally require that version in the exact paid order. Hosted-development has no purchased digital items to independently verify real customer associations. |
| Failed delivery recovery | Pass for transient failures; terminal support gap | Tests cover provider retry with frozen body/idempotency key, lease fencing, partial readiness, acceptance versus delivered receipts, deduplication and retained reservations after ambiguity. Storage 503 → retry → successful download works without a new purchase/token. At five attempts or the provider's 23-hour retry safety boundary, jobs require review; no customer-facing/operator recovery workflow was certified. |
| Repeat downloads | Pass within capability lifetime | Multiple downloads with the same credential succeed. No one-use consumption occurs. Every repeat rechecks payment and availability; refund/revocation blocks subsequent requests. Downloaded copies cannot be revoked. |

## Fixes made locally

1. [commerce.mjs](../commerce.mjs): readiness now calls the existing service-only `communications_ready_versions` RPC once and uses the returned set per purchased item, rather than applying the all-items `communications_digital_ready` boolean to every item. Durable payment is required for download eligibility, even if a Checkout display flag is paid. Missing/error RPC evidence fails closed without blocking confirmation.
2. [email-assets.mjs](../email-assets.mjs): full-resolution requests reject master paths equal to the immutable version preview, thumbnail or purchased preview path before downloading storage bytes.
3. [test/commerce.test.mjs](../test/commerce.test.mjs), [test/email-assets.test.mjs](../test/email-assets.test.mjs): added independent collection readiness, payment/RPC failure, per-version master selection, exact byte/dimension preservation on repeats, transient recovery, payment rechecks and alias-rejection regressions. New regressions failed before the fixes.
4. [test/browser/transactional-email.spec.mjs](../test/browser/transactional-email.spec.mjs): added real browser failure → successful retry → repeat download behavior, preserving header-only credentials and query-free download requests.

No existing applied migration was edited. These application fixes were subsequently **deployed** with the current workspace changes; see the deployment verification below.

## Hosted-development read-only evidence

- Both existing customer asset buckets (`artworks`, `pet-photos`) have `public=false`; no `print-files` bucket was present in the inspected bucket set.
- Five immutable artwork versions; all have recorded native master dimensions **1152 × 1536**; none have missing dimensions or master/preview/thumbnail path aliases.
- All five master object records are retained; recorded sizes **1,677,902–2,951,056 bytes**. These are metadata checks, not authenticated downloads, pixel/hash verification or customer quality approval.
- **Zero purchased digital items and zero digital-delivery jobs.** Zero association mismatches or missing purchased masters therefore do not prove a completed real-order scenario.
- Anonymous and authenticated roles cannot execute `communications_ready_versions`; version metadata has owner-scoped RLS via `cart_version_owned(id)`. Storage object policies are empty.
- No live/production customer order, inbox download, expired-link renewal or hosted effective sender/worker configuration was certified.

## Remaining decisions / release blockers

1. **Expired-link renewal:** provide a rate-limited recovery flow with verified customer/order ownership and a fresh, separately scoped capability. Do not extend immutable email creation time or retry payloads, blindly resend accepted jobs, accept an order UUID as authorization, or claim support can regenerate a link through a nonexistent tool. Define retention and refund/dispute rules for renewal.
2. **Resolution promise:** approve native-pixel targets and visual quality. The five current masters are 1152 × 1536, not 3600 × 4800; adding DPI metadata or resizing does not recover detail. [photo-processing.mjs](../photo-processing.mjs) preserves source pixels and may extend canvas edges to 3:4 before storing the PNG master; previews are reduced separately. No purchased-master quality inspection was done.
3. **Linked-customer sessions:** [communications_ready_versions](../supabase/migrations/202612130003_transactional_email_delivery.sql) requires `v.session_id=o.session_id`, whereas cart validation permits a version from another session belonging to the same verified customer. Such an allowed cart may have its ready digital file omitted by readiness/email preparation. A targeted cross-session SQL regression and a narrowly owner-verified additive migration are needed before certifying this path. Do not remove ownership checks indiscriminately. Existing same-session tests do not cover it.
4. **Terminal delivery support:** define handling for review, bounce, complaint, suppression and exhausted/ambiguous provider attempts; preserve idempotency and per-version reservation evidence. Digital fallback enqueue currently requires an accepted/delivered v4 confirmation anchor, so a failed confirmation does not automatically become a replacement digital email. Do not treat an email being queued/accepted as actual delivery.
5. **Real E2E acceptance:** with explicit authorization, test an individual paid digital add-on and a multi-artwork order through the deployed runtime, actual recipient inbox, owned master downloads, partial readiness, repeat download and expired-link recovery. No such provider/customer mutations were authorized or performed here.

## Validation performed

- Focused authorization/confirmation/asset/durable-email/SQL/provider-mock suite: **135 passed, 0 failed, 0 skipped**.
- Full unit/database/HTTP suite: **682 passed, 0 failed, 0 skipped**.
- Browser transactional email/digital delivery suite: **56 passed** for the legacy server and **56 passed** for Next.js, desktop and mobile. Isolated ports 4474/4475 avoided changing active previews; APIs/providers were intercepted, not real customer delivery.
- Typecheck, production build, changed-file diagnostics and diff whitespace checks passed. The build retains the existing sandbox dynamic-filesystem tracing warning.
- The browser checks cover header credential transport, private UI output, blob downloads, individual/partial collection controls, unpaid/invalid entitlement rejection, pending/preparing/retry states and repeat downloads. They do not certify arbitrary other storefront flows or real inbox compatibility.

## Subsequent deployment verification

User-authorized deployment on 2026-12-15: Vercel production deployment `dpl_6gHnmYxMUVCtBpPH7uBHCnpLB5kK`, project `goodcompanyart`, scope `wallace-2f6b`, marked **Ready** and aliased to <https://thecompanionpiece.com/> and <https://www.thecompanionpiece.com/>. This deployed the current application workspace, not database migrations or configuration changes.

- Release-candidate full suite: **700 passed, 0 failed, 0 skipped**; typecheck/build/diff checks passed. The earlier 682/135/56 test counts describe the original digital audit.
- Public asset scan: 38 files, zero configured private-secret matches; nine server traces, zero private environment/local-project entries.
- Hosted root and www returned HTTP 200; health returned HTTP 200 and `status=ok`. Deployed digital-download client bytes matched the workspace.
- Anonymous digital download returned HTTP 404 with `private, no-store`, `no-referrer`, `nosniff`. Private environment/local setup file probes returned HTTP 404.
- No payment, email, fulfillment flags or database migrations were changed by this deployment. The real-customer E2E, expired-link renewal, linked-session and quality limitations above remain unresolved.

## Main implementation / test references

- [order-confirmation.mjs](../order-confirmation.mjs): scoped deterministic HMAC, expiry and header credentials.
- [email-assets.mjs](../email-assets.mjs): private thumbnails and paid master download handler.
- [stripe-client.js](../stripe-client.js): per-item UI, fragment selection, blob download and retry controls.
- [customer-communications.mjs](../customer-communications.mjs): immutable email construction and sending.
- [persistent-cart migration](../supabase/migrations/202612050005_persistent_carts.sql): version/cart/order binding, snapshots and retention.
- [durable-delivery migration](../supabase/migrations/202612130003_transactional_email_delivery.sql): per-version readiness/reservations, partial fallback, fencing and activation boundary.
- [test/durable-email-database.test.mjs](../test/durable-email-database.test.mjs), [test/durable-email-worker.test.mjs](../test/durable-email-worker.test.mjs), [test/transactional-email-delivery.test.mjs](../test/transactional-email-delivery.test.mjs): real SQL and hermetic provider lifecycle.