# Application security and privacy review

Review date: December 15, 2026 (session date). Scope: authorized repository, disposable local HTTP/browser/PostgreSQL fixtures, and read-only metadata/zero-row probes against the verified **development** Supabase project.

## Executive assessment

**Do not treat this review as production security certification.** No configured private credential exposure or public HTTP cross-customer/payment bypass was demonstrated. Strong controls exist for private storage, ownership, server-authoritative pricing, signed webhooks, and opt-in analytics. Nevertheless, there are actionable database deployment, privacy-lifecycle, abuse-prevention, and defense-in-depth gaps.

Highest priority: the development database has **not applied the existing database-hardening migration**. Its old ownership predicate can be fooled by temporary tables in a disposable direct-SQL reproduction. This is a conditional SQL-access vulnerability, **not a demonstrated anonymous REST exploit**. Customer deletion/redaction is also not implemented end-to-end.

No production security probes, purchases, refunds, uploads, emails, manufacturing requests, hosted DDL/DML, deployments, secret rotation, or live-gate changes were performed. Customer records and credential values were not retrieved or printed. Existing unrelated working-tree edits were preserved. Review additions are documentation and regression tests only.

## Findings and priorities

### SEC-01 — High, conditional: pending definer-search-path hardening

**Evidence:** Development metadata reported 115 application security-definer functions without the pending `public, pg_temp` search path. The browser-callable `cart_version_owned` still has `search_path=public`; the authenticated database role has TEMP privilege. PostgreSQL implicitly searches temporary relations before public tables when `pg_temp` is omitted.

The [current ownership function](../supabase/migrations/202612050005_persistent_carts.sql#L688-L692) joins unqualified artwork/session tables. The new [offline regression](../test/security-review.test.mjs) extracts the exact original definition and demonstrates false → true ownership after an authenticated SQL session fabricates temporary relations. Setting `search_path=public,pg_temp` restores false. The [existing complete database test](../test/database-architecture.test.mjs) also verifies hardened customer isolation and temporary-table resistance.

**Impact/prerequisite:** An attacker able to run SQL as the authenticated role in a shared database connection can falsify this predicate and weaken artwork-version RLS. Ordinary Supabase REST calls do not provide arbitrary `CREATE TEMP TABLE` execution; no public SQL-execution endpoint was found. Do not report this as an established web IDOR or claim a service-role worker takeover.

**Action:** Review and apply the already-authored [database-hardening migration](../supabase/migrations/202612150001_database_hardening.sql#L1-L17) through the approved deployment workflow; then verify actual function ACLs/search paths and direct-SQL negative tests. Production migration state is unknown. No hosted fix was applied during this review.

### SEC-02 — Medium: owner-readable worker capabilities/raw errors

Development metadata confirms authenticated SELECT privilege on `print_fulfillments.lease_token` and `error_message`. The existing owner-only RLS policy limits rows to the customer's orders, so **cross-customer exposure was not demonstrated**. Nonetheless, backend fencing capabilities and raw processing errors are not customer UI data.

The [pending column-privilege restriction](../supabase/migrations/202612150001_database_hardening.sql#L19-L23) removes these fields while retaining customer-facing columns. HTTP order confirmation already uses a [limited projection after authorization](../commerce.mjs#L119-L137).

**Action:** Apply SEC-01's migration and recheck `has_column_privilege`; keep workers/service-role credentials server-only. A readable lease alone is not proof of unauthorized writes: worker RPCs remain service-only.

### SEC-03 — Medium: no complete customer deletion/redaction workflow

There is no verified customer/support workflow to erase or redact all linked photos, artwork, shipping/contact data, analytics, communication recipients, and provider copies. Logout and cart removal are **not deletion**. Unsubscribe only changes newsletter status.

[Immutable cart/order/version links](../supabase/migrations/202612050005_persistent_carts.sql#L644-L658), paid-object retention, restricted foreign keys, and communication audit records intentionally prevent naive deletion. [README retention policy](../README.md#L150) retains paid-order objects indefinitely pending approval. The [communications design](phase-5-communications.md) explicitly defers financial/legal retention and PII-redaction tooling. The expiry sweep in [direct-photo-upload.mjs](../direct-photo-upload.mjs#L118-L134) handles staging receipts, not completed customer photos.

**Action:** Define identity verification for privacy requests, lawful retention exceptions, object/metadata/provider retention periods, and an audited privileged redaction/deletion process. Cover originals, derivatives, masters/PDFs, expired unpaid snapshots, newsletter status/suppression, analytics identities/events, email payloads, backups, and provider records. Test referential integrity, legal holds, capability revocation, and restored backups. Do not disable immutable financial protections or promise deletion from Stripe/Artelo/Resend/OpenAI without verifying their processes. This is a privacy/operational gap, not an automatic finding of legal noncompliance or a critical remote exploit.

### SEC-04 — Medium: shared rate-limit identity and incomplete bot defenses

The [Next adapter](../lib/server/http-adapter.ts#L9-L15) deliberately maps every request to `next-platform`, rather than trusting attacker-selected forwarding headers. [Guest-session creation](../gallery.mjs#L78-L84), uploads, newsletter signup, and email assets use this address for some limits. Consequently, those limits are **shared across all Next storefront users**, rather than per real client: new sessions 30/hour, photo starts 12/hour, newsletter 20/minute, email assets 60/minute.

This is conservative for spend protection but permits denial of availability by exhausting a shared bucket. Exact Origin validation is CSRF protection, not bot authentication: non-browser clients can set Origin. Session/API quotas and transactional generation budgets limit damage; no load/flood tests were performed.

**Action:** Add trusted hosting-layer/WAF rate limits and abuse challenges for expensive actions; obtain client identity only from a documented, platform-verified source. Keep session-level limits and global spend caps, but separate availability budgets. Do not blindly use arbitrary `X-Forwarded-For`.

### SEC-05 — Medium: unauthenticated upstream checkout reads

[getCheckoutSession](../server.mjs#L170-L183) validates the ID shape, then calls Stripe **before** checking the guest credential and local order ownership. Unlike checkout creation and the regular order endpoint, this read has no explicit rate-limit call. Client-supplied, plausible session IDs can therefore induce provider reads even when the caller will ultimately receive 401/404. Different upstream outcomes can also produce distinguishable failures. The existing HTTP suite proves foreign-owner denial, not zero upstream work for an unauthorized read.

**Action:** Authenticate the guest/account first; query a locally owned bound order by session ID before contacting Stripe, then rate-limit the authorized operation. Preserve independent payment-evidence checks and generic not-found responses. Add a fixture assertion that missing/foreign credentials produce zero Stripe reads. No real Stripe enumeration or provider-volume testing was performed.

### SEC-06 — Medium defense-in-depth: CSP and legacy-header gaps

[Next security headers](../next.config.ts#L21-L32) include CSP, `nosniff`, referrer/permissions restrictions, `frame-ancestors 'none'`, `object-src 'none'`, and constrained network origins. However, script CSP still permits `'unsafe-inline'`, weakening protection if an HTML injection is introduced. The isolated HEIC worker permits `'unsafe-eval'`; do not broadly copy that permission into the page policy.

The [legacy server](../server.mjs#L321-L337) does not set equivalent CSP, framing, or permissions headers. Browser checks confirm the legacy API lacks CSP and the fresh Next API supplies framing/object restrictions. No permissive API CORS was observed. HSTS is not explicitly configured in application headers; hosting-layer TLS/HSTS and actual production responses were not audited.

**Action:** Treat legacy mode as local/test-only unless hardened at the server/proxy. Plan nonce/hash-based script CSP compatible with preserved storefront scripts and Next hydration; validate Stripe/analytics/HEIC functionality before enforcing it. Verify production HSTS/TLS separately rather than assuming absence from local HTTP.

### SEC-07 — Medium privacy hardening: bearer links disclose order data if shared

[Order confirmation capabilities](../order-confirmation.mjs#L5-L45) expire after 30 days, bind order/job/expiry using HMAC, and are accepted only in headers at the API. Email links carry them in a fragment, avoiding normal HTTP URL/referrer transmission. A holder may still read the authorized order's email/address and previews, or a purchased digital master. [Email thumbnails](../email-assets.mjs#L20-L36) have a separate 30-day query-signed capability; normal gallery image URLs last 300 seconds.

This is intended bearer authorization, **not publicly enumerable artwork or a signature bypass**. Individual confirmation/thumbnail-token revocation is not implemented; rotating the shared secret is broad revocation, not a selective customer workflow. Forwarded email, copied URLs, browser extensions, and downloaded copies remain risks. Thumbnail query signatures may enter infrastructure access logs; production log redaction was not verified.

**Action:** Add scoped revocation/renewal records and verified support recovery; consider narrower separation of order PII vs artwork download permissions. Redact authorization/cookies and signed-query values in platform logs/support exports; use no-referrer/no-store on private surfaces. Explain link-sharing risks. Expiry cannot revoke already downloaded files.

### SEC-08 — Low/privacy design: original photos retain camera metadata

[Photo processing](../photo-processing.mjs#L27-L70) normalizes orientation and strips metadata from processed inputs/thumbnails, but deliberately stores `originalUpload: bytes`. Thus private originals can retain EXIF/GPS/device metadata. [Print administration](../print-admin.mjs#L34-L43) can sign the original for an explicitly allowlisted administrator. This is not evidence that public previews or AI inputs expose GPS.

**Action:** Document the original-photo purpose/retention, restrict original access, and include originals in SEC-03. If metadata is unnecessary, evaluate a normalized archival original instead of preserving camera bytes; do not silently sacrifice required print quality. Independently verify provider storage/log retention.

### SEC-09 — Low configuration hardening: broad Stripe test credential

Metadata-only checks show a test-mode secret key rather than a restricted key in the local environment. Private environment files are ignored and mode 0600; no configured key was found in source/history/client artifacts. The baseline dotenv file lacks a strong session secret, but [requireGallery](../gallery.mjs#L34-L38) fails closed rather than permitting unsafe guest access. The development override has a ≥32-character session secret and matching application/Supabase development labels. Live payment, live fulfillment, and print-worker flags checked in local files are false; these observations do not certify already-running processes or deployed settings.

**Action:** Use separate least-privilege restricted Stripe keys per environment/service; maintain protected secret storage, rotation/offboarding, and deployment-scoped variables. Ensure startup commands load the intended validated environment. Publishable Supabase/Stripe/analytics project identifiers are intentionally public, not private credentials. No key rotation or environment changes were performed.

## Requested control checklist

| Area | Evidence/result | Remaining qualification |
|---|---|---|
| Exposed credentials | 10 distinct configured private values compared against 345 source/public/client text files: zero matches; no private-key markers or long Stripe-key-shaped strings. 253 reachable Git blobs ≤5 MB: zero configured-secret matches. Only the example environment file is tracked; no Git history for the three checked private env filenames. Fresh build: 12 client artifacts, zero configured-secret matches; nine traces exclude private env/local/project files. | Pattern/value scanning is not proof that unknown or differently encoded secrets never existed; not all history/artifact sizes were scanned. No incident-triggering exposure found. |
| Environment isolation | Development target independently verified before hosted reads. [environment.mjs](../environment.mjs) checks matching Supabase origins/environment, rejects known production-project credentials in nonproduction, and gates live Stripe/manufacturing separately. | Production values, key permissions, webhook destinations, and secret-manager policies not inspected. See SEC-09. |
| Authentication/authorization | Guest tokens are random 32-byte values, stored as SHA-256 hashes, HttpOnly/SameSite=Lax and Secure for HTTPS APP_URL. Verified Supabase user plus explicit UUID allowlist protects print/commerce/personalization administration; operations adds roles. [Logout](../gallery.mjs#L209-L215) revokes the old browser credential; verified account linking rejects unconfirmed/mismatched users. | 180-day sliding guest sessions and JS-accessible admin sessionStorage increase stolen-browser/XSS risk. Commerce/print allowlists intentionally grant broad admin powers; absence of granular roles is not arbitrary-user access. Production admin MFA/allowlists unverified. |
| IDOR | HTTP and SQL fixtures deny foreign photos, artwork, carts, orders, and customer views. Signing follows ownership. | SEC-01 conditional SQL weakness and SEC-02 owner column permissions remain in the hosted development database. |
| XSS | Escaping of dynamic text/attributes in the preserved storefront, React email escaping, fixed newsletter HTML, safe tracking URLs. New desktop/mobile test renders a hostile saved pet name as text with no injected executable image. | This is representative XSS coverage, not exhaustive proof of every DOM sink. SEC-06 CSP hardening remains. |
| Injection/SSRF/traversal | Supabase typed query/RPC arguments; UUID/enumeration/length checks; static asset filenames come from fixed allowlists, not filesystem paths supplied by users. AI receives local normalized bytes/reference files and returns base64, not user-selected fetch URLs. Provider adapters use configured endpoints. | SEC-01 is a search-path injection issue under direct SQL access. No arbitrary web SQL/command execution or user-controlled SSRF was found. Native decoders still require patching/resource isolation. |
| CSRF/CORS | Cookie mutations validate configured Origin; no wildcard/reflective CORS observed; SameSite=Lax. Admin credentials are explicit bearer headers. Raw signed webhooks intentionally do not require browser Origin. | Print admin lacks the additional Origin check used by commerce/operations; bearer-only auth and absent permissive CORS mitigate conventional CSRF. Consistent origin/Fetch Metadata checks are additional hardening. |
| Upload safety | ≤20 MB byte limit, MIME allowlist plus byte sniffing, ≤64 MP decoding, HEIC checks, minimum dimensions, metadata-stripped derivatives, random trusted quarantine paths, declared-vs-actual size checks, owner-scoped completion and checked lease fencing. | Native decode CPU/time isolation and monitoring remain operational concerns; signed upload lasts two hours. No malicious files sent to cloud storage. |
| Webhook spoofing | Stripe verifies raw signature before durable processing, mode/bound session/PaymentIntent/amount/currency checks and idempotency. Resend checks HMAC/Svix timestamp/replay; supplier HMAC receipts only trigger authoritative identity-bound refresh. Scheduler endpoints require dedicated credentials. | Actual production signing secrets/endpoints and provider replay configuration unverified. No real webhook registration or sends. |
| Unauthorized API usage | Anonymous admin data fails closed; private files return 404; private API JSON uses no-store; workers/admin actions remain service-protected. | SEC-05 makes upstream reads before authorization. Public admin HTML is a shell, not customer-data exposure. Health/config endpoint exposes intentionally limited readiness/public project metadata. |
| Price manipulation | SQL authoritative catalog/cart revision/ownership snapshots; Stripe line-item amounts from stored prices, validated shipping/tax, independent succeeded PaymentIntent and signature evidence; duplicate/replay protections. Full HTTP/SQL suite passes. | A browser may alter displayed prices but not authoritative checkout cents. Production catalog/approval/payment setup is not certified by fixture tests. |
| Bot abuse | Per-session API/generation quotas, transactional spend reservations/global budgets, bounded request bodies/jobs, newsletter per-email limit. | SEC-04/05; no verified WAF/CAPTCHA deployment. No stress tests performed. |
| Dependencies | `npm audit --json`: zero advisories across production/development dependency graph; report listed 119 production and 23 development dependencies. | Point-in-time registry result; not a code/maintenance audit of all native or optional libraries. Maintain lockfile review and recurring scans. |
| Logs/analytics | [Server error responses/logs](../server.mjs#L339-L348) avoid raw exception messages for unknown errors; workers use generic messages. [Analytics allowlists](../analytics.mjs), consent, DNT/GPC/internal opt-out, no replay/autocapture, sensitive-route suspension, no email/address/photo fields, IP suppression, server-only purchase evidence. 26 intercepted Meta browser scenarios pass. | Pseudonymous IDs/attribution are still personal data for retention planning. Infrastructure/APM/provider logs and provider policy are unverified; sanitize signed URLs/authorization. |
| Public generated artwork | Development `pet-photos` and `artworks` buckets are private; anonymous table probes denied; short-lived gallery preview signatures and paid/header-authenticated digital delivery. Static public artwork files are intentional catalog examples. | SEC-07; public sample provenance/consent and provider-hosted print URL lifetime require owner/provider review. No customer photo/master path was moved into public assets. |
| Headers/TLS | Fresh Next desktop/mobile framing/object CSP/no CORS checks pass. | SEC-06 and production hosting verification. |
| Customer deletion | Logout, cart removal, signed unsubscribe, staging cleanup exist; financial/storage immutability is tested. | SEC-03: no complete erasure/redaction workflow or verified provider-copy deletion. |

## Customer information handling

- **Uploaded photos:** private storage; normalized stripped derivatives supplied to the AI provider. Original bytes can retain metadata; only authorized original-photo admin links were found. Staging cleanup is bounded/fenced and must not delete active capabilities. Existing customer photos/artwork are not swept by that routine.
- **Generated artwork:** private masters/previews/print files. Normal storefront receives only owner-scoped preview/thumbnail signatures; purchased digital masters additionally require durable paid evidence, purchased version, availability, and valid confirmation credential. Email thumbnails are small resampled images, not exposed direct-storage master URLs.
- **Shipping addresses:** collected in Stripe-hosted Checkout, validated for the supported destination, stored in protected fulfillment records, shared with the fulfillment provider for shipment, and returned only to authorized owner/capability/admin views. TLS is configured for hosted provider connections; independent at-rest encryption settings were not audited.
- **Email addresses:** protected outbox/communication/newsletter tables; explicit newsletter signup and signed unsubscribe; sandbox sends have a fixed owner-inbox allowlist and production sending has explicit gates. Unsubscribe does not erase email evidence. Transactional email may contain necessary order/address content; Resend's retention, open/click-tracking dashboard settings, and independent copies require separate verification.
- **Payment information:** Stripe-hosted Checkout handles card entry. Application evidence stores provider IDs, currency/cents, status/refund/dispute and validated transaction snapshots. No PAN/CVC/CVV storage or logging path was found in reviewed runtime code. This does not establish PCI certification or certify external provider/account configuration.
- **Analytics:** photos, artwork, shipping/email, payment objects, credentials, and private URL fragments are excluded from designed event payloads. Replays and automatic capture are disabled. Pseudonymous session/customer/visitor IDs and allowlisted marketing context still need an approved deletion/retention policy.

## Hosted development checks — read-only

- 65 public tables; all have RLS enabled. No unsafe authenticated security-definer views found.
- Neither anon nor authenticated can CREATE in public schema. Neither can SELECT Vault decrypted secrets.
- Private `pet-photos` bucket: 20 MB limit, allowed image formats including HEIC/HEIF. Private `artworks`: 200 MB, JPEG/PNG/WebP/PDF allowlist.
- Fifteen actual customer/operational/analytics/newsletter tables were probed with anonymous `apikey`, `select=*&limit=0`: all returned 401 / PostgreSQL `42501`; no customer rows requested. Three initially guessed table names returned schema-not-found and were **not** counted as access-control evidence.
- 37 hosted migrations vs 39 local migrations at inspection: no checksum drift; pending database hardening and email-shipping-notification migrations. Five pre-existing NOT VALID object-key constraints remain; new writes enforce them, but historical rows have not been validated. Do not infer historical stored-path compliance without an approved non-PII validation workflow.
- Hosted platform `rls_auto_enable` was additionally browser-executable, with `search_path=pg_catalog`; this is not an application SQL-execution RPC or proof of access to customer records. Review platform-managed ACLs with Supabase rather than indiscriminately changing them.

## Validation and changes

- Full final `npm test`: **701 passed, zero failed/skipped** (includes hermetic HTTP, real in-memory SQL/RLS/ownership/quota/payment/webhook tests and new direct-SQL regression).
- Isolated legacy browser security checks: **6 passed** across desktop/mobile.
- Fresh Next security + selected privacy/admin wiring checks: **14 passed** across desktop/mobile.
- Fresh Next intercepted Meta consent/privacy suite: **26 passed**; no analytics/provider writes. Total browser checks in these runs: **46**.
- TypeScript check, fresh Next build, new-file diagnostics, and `git diff --check` passed. Build retains the existing sandbox dynamic-filesystem tracing warning; nine inspected traces contain no private env/local/project files.
- New [security regression](../test/security-review.test.mjs) and [browser regression](../test/browser/security-review.spec.mjs) are repeatable fixtures, not attacks against hosted data. Initial browser fixture failures were due to the disabled gallery-management gate and missing saved-photo fixture; corrected fixture passes without application changes.

## Remediation order and acceptance criteria

1. **Deploy approved database hardening to development**, verify safe search paths/column ACLs and replay negative isolation checks; independently assess production migration state before a separately authorized rollout. Do not apply migrations blindly or claim the pending fix is already deployed.
2. **Move checkout authorization before upstream reads**, add local-only missing/foreign credential zero-Stripe-call tests, and use trusted edge abuse protection rather than shared platform-address quotas alone.
3. **Approve and implement customer retention/deletion/redaction**, including provider/backups, legal holds, and per-capability revocation. Demonstrate completion with synthetic customers, not destructive production tests.
4. **Strengthen CSP and standardize headers**, or explicitly prohibit public legacy deployment. Validate nonce/hash CSP and hosting HSTS without breaking integrations.
5. **Review least-privilege credentials, admin MFA, private-original access, provider retention, and infrastructure-log redaction.** Continue dependency/security regression scans.

Remaining unknowns: production deployment/configuration/ACLs/TLS/WAF, real account MFA/restricted-key scopes, actual access logs/observability redaction, provider retention/deletion contracts, consent provenance of public samples, privacy-policy alignment, and full native-image-decoder adversarial/resource review. No destructive production testing is recommended.