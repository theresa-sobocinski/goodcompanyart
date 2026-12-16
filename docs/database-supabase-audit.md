# Database and Supabase architecture audit

Audit date: December 15, 2026 (hosted observations cross into December 16 UTC).

## Owner follow-up — December 16, 2026

The original audit below is historical. Current results and approved operating limits:

- **Hardening is applied.** A fresh ordered-ledger/name/SHA256 verification reports **39 applied, 0 pending** in `goodcompany-development` (`navlopvvtvpgbxhcdjyk`). The parallel email follow-up applied hardening and shipping notification before its reported Vercel deployment; see [transactional-email follow-up](transactional-email-audit.md). This session's single-migration guard stopped when it found both already applied; no replay or baseline repair occurred. Earlier independent deployment chronology was not fully reconstructed, so the original “before cleanup deployment” requirement is not retrospectively certified for every deployment. The database dependency is now satisfied before any further deployment.
- **Hosted effects reverified:** 65 tables, zero without RLS; recovery denied to anonymous/authenticated and allowed to service role; authenticated fulfillment lease/error SELECT denied; no public-only definer paths; pet ownership trigger present; all 10 indexes present; zero public buckets and zero historical pet/session owner mismatches. No customer records, storage bytes, Cron or Vault secrets were changed by this session.
- **Production isolation fails verification.** Vercel production environment pulls resolve `SUPABASE_URL` to development. The separate declared production project (`wutnuqurzxojgakfklnv`) is **INACTIVE**. No activation, configuration rewrite or new deployment was made here. Development tests cannot certify that inactive production database.
- **Backup/PITR entitlement verified privately in the authenticated dashboard:** organization Free; no managed daily backups; PITR is not active and requires Pro plus an add-on starting at **$100/month**. Owner selected **keep paid services off and document launch blockers**.
- **Private pre-hardening backup and offline recovery passed:** native PostgreSQL 17 custom archive **1,084,398 bytes**, all **58 storage objects/79,783,617 bytes**, SHA256 verification; application recovery of **37 migrations, 164 sessions, 5 artworks, 5 versions, 0 orders/0 payments**; all application tables RLS-enabled, anonymous photos denied, selected relational and version/storage references checked. No hosted restore/write occurred. Full Auth/Vault/platform restoration, encryption, offsite storage, PITR and nonempty financial recovery remain **unverified/unavailable**. Separate capture snapshots are not an atomic cross-service recovery point.
- **Conservative interim retention approved:** preserve customer/purchased/financial/provider/sandbox evidence; permit only existing guarded expired-quarantine cleanup. Abandoned-asset cleanup remains unconfigured; no broad purge or account-erasure procedure is activated. See [approved operations runbook](database-operations-runbook.md).
- **Manual monitoring implemented and run:** [scripts/monitor-database.mjs](../scripts/monitor-database.mjs) checks migration drift, RLS/buckets, overdue generation/email/analytics, stranded uploads, failed webhooks, supplier review, per-job Cron SQL freshness/failures and global HTTP outcomes. At **07:12 UTC**, all alarm counters were zero and storage remained **79,783,617 bytes**. Owner selected manual checks only. No automated schedule or notification was installed; idle-worker heartbeat and actual external alert delivery remain blockers. Existing durable email operations alerts/failed queues are not replaced by this monitor.
- **Orphan reviewed and preserved:** the **4,200,640-byte** object is an `application/pdf`, created/updated **December 14 at 00:12:11 UTC**. SHA256 **243445c3545897165ef8d89e955d7ee3e902ee21415e771cd394e2f1c167add0** exactly matches a retained local sandbox fulfillment PDF; its object key matches the sandbox worker's `goodcompany-sandbox-orders` naming scheme. Local sandbox records show **paid/ignored** states. PDF 1.4 MediaBox is **882 × 1170 points** (12.25 × 16.25 inches). It is absent from hosted application references because sandbox fulfillment evidence is local, not a hosted paid order. This is a concrete external/manual reference, **not an abandoned customer master or safe-to-delete inference**. Provider state was not re-queried. Backup bytes verified; no deletion approved or performed.

New operational scripts are [backup creation](../scripts/backup-database.mjs), [offline recovery](../scripts/verify-database-backup.mjs) and [manual health monitoring](../scripts/monitor-database.mjs), with [backup/monitor regression tests](../test/database-operations.test.mjs). Current validation: **719/719 full tests pass, zero failed/skipped**; TypeScript, build, editor diagnostics and whitespace checks pass. Existing sandbox dynamic-filesystem tracing warnings remain. Native `pg_restore` reads **1,439 archive TOC entries**; all **62 backup files** have private permissions and the backup is Git-ignored. Repeated offline recovery verified all 58 assets. None of these checks enables paid backups or certifies production recovery.

## Verdict and scope

**No cross-customer access bypass was found in the reviewed routes or final SQL.** Two synthetic customers and an unrelated guest were tested against the complete migration chain with permissive hosted-style default grants. Customer A cannot read or mutate B's photos, artwork, versions, carts, orders, profile, or private storage. Server authorization precedes signing and downloading.

This is not an unconditional production security certification. The verified hosted project is **development**, not a separately audited production database. The public storefront domain currently has development-backed scheduler integrations. Its database has **zero orders, zero payments, zero fulfillments, and zero claimed sessions**: empty-table consistency results must not be presented as live financial or authenticated-customer evidence. Real production settings, paid backup entitlement/PITR, and a restoration drill remain unverified.

No hosted migrations, record updates, storage deletions, secret rotations, Cron changes, purchases, provider submissions, or restoration operations were performed. Existing working-tree changes were preserved.

## Architecture map

| Domain | Authoritative objects and boundaries |
| --- | --- |
| Identity | Supabase Auth users; `customer_profiles`; `guest_sessions` containing hashed browser tokens and optional verified `customer_id`. Guest isolation is enforced by server-scoped queries/RPCs, not a client-supplied UUID. |
| Photos and pets | `pets`, `pet_photos`, quarantined `photo_upload_receipts`; validation state and per-session content-hash deduplication. Originals/processed photos/thumbnails are in private `pet-photos`. |
| Generation | Immutable `artwork_templates`, personalization settings/requests, `artworks`, generation attempts and cost reservations. Ready immutable `artwork_versions` plus availability records pin exact purchased assets. |
| Catalog and cart | Designs/styles/themes, sizes/frames/paper, variants; `carts`, `cart_items`, immutable mutation receipts and merge receipts. Partial unique indexes allow one active cart per customer or guest. |
| Checkout and finance | `gallery_orders` with immutable line snapshots; `gallery_order_versions` retain versions; `checkout_sessions` retain preflight/creation parameters; `payments`, `refunds`, signed-event inbox and queued confirmation intents are separate. |
| Manufacturing | `print_files`, supplier upload cache, preparation jobs, `print_fulfillments`, supplier progress/history, shipments and immutable audit. Internal capabilities and supplier errors are not customer UI data. |
| Communications/analytics | Durable customer jobs, version links, provider webhook receipts, digital-delivery receipts, analytics delivery jobs and consent/attribution records. Local sandbox email/order persistence is explicitly separate from real financial evidence. |
| Operations | Reconciliation/cost ledgers, history, roles, sync leases and durable incidents. Compatibility views use invoker security, not owner privileges. |

Entrypoints: [gallery.mjs](../gallery.mjs), [cart.mjs](../cart.mjs), [commerce.mjs](../commerce.mjs), [email-assets.mjs](../email-assets.mjs). Migration administration: [scripts/setup-supabase.mjs](../scripts/setup-supabase.mjs) and [scripts/setup-supabase-cli.mjs](../scripts/setup-supabase-cli.mjs).

## Hosted read-only findings

Twenty reusable read-only checks in [scripts/audit-database.sql](../scripts/audit-database.sql) ran successfully against the explicitly verified development project. Results are catalogs and aggregates, never customer records, raw object keys, Cron command text, Vault values, or credentials.

| Check | Observed result before this audit's new migration |
| --- | --- |
| Migration consistency | All **37** hosted migration versions/names/SHA256 checksums exactly matched local history; no pre-existing pending migrations or checksum drift. |
| Tables/RLS | **65 application tables**, all with RLS enabled. Internal financial/job/audit tables have no customer policies and revoked browser privileges. |
| Function ACLs | No anonymous application data RPCs. Authenticated access limited to `cart_version_owned` and two pure foundation helpers. The additional hosted `rls_auto_enable` is a PostgreSQL `event_trigger` with fixed `pg_catalog` search path, not a normal callable data RPC; do not mistake it for an application bypass or remove it. |
| Views/schema | No browser-readable owner-security views. Neither anonymous nor authenticated roles can CREATE in public schema. |
| Buckets | Only `pet-photos` and `artworks`, both private. Photo maximum **20 MiB**, artwork maximum **200 MiB**. MIME allowlists present; no customer/guest storage-object policies. |
| Legacy CHECKs | Five storage-key CHECK constraints still `NOT VALID`. They enforce new/changed rows but do not certify historical rows. No validation was applied. |
| Storage | **43 artwork objects / 76,510,674 bytes**; **15 photo objects / 3,272,943 bytes**. Total **79,783,617 bytes (~79.8 MB / 76.1 MiB)**, with zero unknown object sizes. |
| Orphan review | One unreferenced artwork object, **4,200,640 bytes**, after checking template samples/references, artwork/version paths, PDFs, fulfillment assets and quarantine receipts. This is a review candidate, not deletion approval: external/manual references and in-flight writes may exist. No photo orphan candidates. |
| DB footprint | Approximately **20 MB** overall. Largest application relation: carts (~304 KiB). Statistics include dead tuples; autoanalyze/autovacuum activity is present. No scale benchmark or production query-plan certification. |
| Upload receipts | Six completed receipts are past upload expiry; no stranded processing receipts in this snapshot. Completed receipts deliberately remain replay evidence, not live upload capabilities. |
| Queue population | Five ready artworks; four valid/one invalid photos; three delivered analytics jobs; five processed webhook events. Print/email queues empty. Invalid photo is terminal validation, not a stuck retry. |
| Financial consistency | No payment/order/projection/fulfillment mismatch counts, but orders/payments/fulfillments are **empty**, so this is not live settlement evidence. |
| Supabase extensions | `pg_cron`, `pg_net`, `supabase_vault`, `pg_stat_statements` installed. |
| Cron | Email and analytics jobs both active, every minute. At the second sample, **1,493 successful SQL runs** in the preceding 24-hour window. Retained pg_net responses: **413 HTTP 200**, no observed timeouts. pg_net history is shorter than Cron history; totals need not match. |
| Vault | One stored secret; anonymous/authenticated cannot read decrypted-secret view or execute Vault functions. Service role can decrypt: keep it server-only. Secret values were never read. |
| Backups | Dashboard redirected to sign-in. Project plan, oldest/latest backup, PITR window and recoverability cannot be confirmed from SQL catalogs. |

## Verified gaps fixed locally

New additive migration: [supabase/migrations/202612150001_database_hardening.sql](../supabase/migrations/202612150001_database_hardening.sql). It was local-only during the original audit and is **now verified applied to development** as described above. Existing previously applied migration files were not edited.

1. **Medium — stranded processing uploads.** Original cleanup selected expired pending/failed receipts only. A process crash left processing receipts permanently outside that sweep once both receipt and lease expired. New service-only `recover_expired_photo_uploads()` fences at most 100 expired processors per invocation with row locks/`SKIP LOCKED`, changes them to failed, and clears leases. [direct-photo-upload.mjs](../direct-photo-upload.mjs) then uses the Storage API before deleting receipts. Active capabilities/leases and completed receipts are untouched. Superseded processors cannot complete under old fencing values. Storage failure retains the failed receipt for retry. Missing RPC/migration fails closed; gallery generation is not blocked by optional cleanup failure.
2. **Medium — excess fulfillment read privileges.** Authenticated owners previously had table-wide fulfillment SELECT, exposing lease tokens, supplier IDs and raw errors. RLS prevented cross-customer reads, but those internal fields were unnecessary. Replaced with a customer-facing column allowlist, retaining owner policies and service privileges.
3. **Medium — uploads after sign-in missed pet owner projection.** `reserve_photo` created pets without the already-claimed session's customer ID. The gallery HTTP scope could see those photos while authenticated RLS could not. New pet insert/ownership-update guard derives the customer from the verified parent session and rejects mismatched trusted writes. It does not rewrite historical rows; existing production mismatches would need a separately reviewed repair.
4. **Defense in depth — definer lookup paths.** Fixed public definer paths now explicitly place `pg_temp` last, preventing temporary relation shadowing. Public-schema CREATE is explicitly revoked. Function bodies, identities and existing ACLs are preserved; platform/extension functions are excluded. Tested with attacker-controlled temporary tables.
5. **Performance groundwork.** Added indexes for customer/session gallery restoration, abandoned guest scans, pet ownership, version/session and order/session lookup, all-status refunds by order and stranded uploads. Existing payment/checkout/fulfillment order IDs already have unique/primary indexes; no redundant indexes were added to those. Gains require representative `EXPLAIN` and load measurements after deployment, not assertions from tiny development tables.

### Safe rollout

- Review the additive SQL and back up the target first. Use the existing explicit environment/project/checksum/ordered-baseline setup guards; never replay old migrations over a populated unbaselined database.
- Apply the new migration **before** deploying the changed cleanup code. Re-run read-only ACL/RLS/Vault checks in that exact target, then deploy/restart workers. Cleanup remains unavailable without the RPC; do not weaken its expiry checks as a workaround.
- Ordinary index creation and ALTER FUNCTION occur inside the migration transaction and can lock objects. Use a maintenance window for large production tables; consider a separately planned concurrent-index rollout if scale requires it.
- Inspect historical pet owner mismatches and the five unvalidated storage-key CHECKs without returning customer rows to logs. Validate only after violations are understood and repaired with approved procedures.

## Isolation, privileges and capability caveats

- Service-role clients bypass RLS by design. They are trusted-server-only; browser JSON must never choose an owner/customer identity. Server guest cookies are cryptographically random, stored hashed, HttpOnly, SameSite=Lax and Secure on HTTPS. Origin checks protect mutating guest routes. Account claim takes identity from verified Supabase Auth and refuses already-claimed foreign sessions.
- Gallery reads and mutations use the verified session or sessions belonging to its verified customer. SQL customer policies use `auth.uid()`, pet/customer ownership, cart ownership or the narrow version-ownership predicate. Guests have no direct table/RPC/storage access; their server API is the authorization boundary.
- Order IDs and asset IDs are full UUIDs. UUID entropy is not authorization. The shortened display order number is not guaranteed globally unique and must not become an access credential or primary identifier.
- Order confirmation tokens and signed image/upload URLs are **bearer capabilities**. Possession intentionally permits scoped access. A forwarded valid link can expose its authorized order/image; downloaded copies cannot be revoked. Storage preview URLs generally last 300 seconds; email credentials last 30 days; upload capabilities about two hours. This cannot be described as “access is impossible under all circumstances.”
- [email-assets.mjs](../email-assets.mjs) binds job/order/version, purchase entitlement, durable paid state and availability before reading storage; uses private/no-store and no-referrer headers. Refunded/unavailable assets fail closed. Do not log link tokens, email bodies, addresses, cookies or signed URLs.
- Same-customer multi-session consistency needs a separate digital-delivery regression: the cart allows versions from linked customer sessions, while `communications_ready_versions` currently requires the version session to exactly equal the order session. This can deny legitimate delivery rather than expose another customer's asset; do not remove its ownership check without reproducing the case and replacing it with an equally strong verified-owner check.
- Guest sessions renew to 180 days and remain account capabilities after claim. Logout revokes that browser token. Rotation strategy for stolen sessions and long-lived confirmation links remains a security-policy decision; other already-claimed browser sessions are not globally revoked by a single logout.
- Private customer masters must never move into a public bucket/CDN as a performance shortcut. Public storefront sample assets are separate from customer images. Object-key prefixes are namespaces, not a substitute for authorization.

## Constraints and transaction integrity

- Full migration replay succeeds. Foreign keys retain order/version/photo/cart relationships, with restrictive deletion for purchased assets and audit receipts. Immutable triggers guard version content, checkout snapshots, mutation receipts, mappings and history.
- Unique token hashes; per-session photo hashes; template versions/request/cache keys; active-cart indexes; order Checkout binding; one payment per order and unique PaymentIntent; refund/webhook/source-key deduplication and supplier IDs provide idempotency and identity constraints. Monetary/mode/currency/state CHECKs constrain valid records.
- Cart mutations, claims and checkout/financial processing share transactional serialization and revision/idempotency receipts. Generation budgets use a separate serialization boundary: different lock namespaces are intentional, not automatically a cart race.
- Raw Stripe signature verification and authoritative retrieved Stripe objects precede the service settlement RPC. Receipt processing uses a PL/pgSQL exception subtransaction: financial/fulfillment/cart/email effects roll back together while the failed event receipt remains retryable. Existing replay/tamper/partial-refund/out-of-order/dispute/rollback tests pass.
- `gallery_orders.status='paid'` records historical completed checkout, not current net-payment state. Refund/dispute state belongs to `payments` and checkout projection; manufacturing progress belongs to fulfillment/shipments. A refunded order remaining historically paid is intentional, not corruption. Releasing an unresolved payment is blocked.
- External Storage/Stripe/AI/Artelo/Resend calls cannot share a Postgres transaction. Durable before-write markers, idempotency, fenced leases and reconciliation manage those boundaries. An external supplier POST racing a hold/refund is not made atomic by RLS; ambiguous provider writes must remain in review, never blind retry. See [artelo-fulfillment-audit.md](artelo-fulfillment-audit.md) and [stripe-checkout-audit.md](stripe-checkout-audit.md).

## Retry queues, scheduling and recovery

| Work | Existing safeguards | Operator action / remaining coverage |
| --- | --- | --- |
| Photos/generation | Budgets/quotas; stale validation detection; lease/attempt recovery; safe retry classification and generation-attempt evidence. | Unknown provider charges require reconciliation, not resetting attempts. Run the gallery worker independently of email/analytics Cron. |
| Direct uploads | Receipt ownership/path checks, expiry, bounded cleanup, new expired-processor fencing. | Alert on stranded count and sweep/storage errors; preserve receipts on removal failure. Completed receipt retention remains undefined. |
| Print/supplier | Preparation and supplier queues, fenced leases, exponential retry and review/held states, immutable audit, unknown-write safety. | Long-lived print and supplier-status workers must be deployed and monitored separately; their jobs are not scheduled by the observed two Cron jobs. |
| Stripe inbox | Durable deduped receipts, safe failed-state persistence, Stripe redelivery and protected admin retry of stored event. | No autonomous general failed-Stripe-inbox sweeper was found. Alert on failed/old receipts; replay stored verified receipts through the protected path. |
| Transactional email | Durable source keys, payload/idempotency windows, finite attempts, accepted/delivered/bounced/complained states, review escalation. | Existing communications alerts enqueue owner notices for terminal jobs; do not claim there is no dead-letter handling. Configure owner-recipient/sender/worker gates and monitor actual provider IDs/delivery evidence. |
| Analytics | Consent/environment-scoped queue, fenced claims and retries, payload scrubbing/revocation. | One-minute Cron is active. Monitor oldest pending age and backlog, not only HTTP 200. Respect consent when recovering jobs. |

Cron commands retrieve the authentication secret from Vault at execution time, not a hardcoded value. Setup scripts start new schedules paused and activation is a separate action: [scripts/setup-email-cron.mjs](../scripts/setup-email-cron.mjs), [scripts/setup-analytics-cron.mjs](../scripts/setup-analytics-cron.mjs). The observed active configuration supersedes any assumption that local CLI config alone proves Cron is absent.

Cron SQL success only proves `net.http_get` was enqueued. Monitor its HTTP outcomes, worker execution evidence and queue age independently. Suggested alerts: no scheduler HTTP receipt for >5 minutes, non-2xx/timeouts, email/analytics queued age >10 minutes, expired live leases, failed webhook/unknown supplier write, any new table without RLS, any newly public bucket. Thresholds are proposals, not deployed monitoring.

Vault restore/rotation must keep the deployed endpoint's secret and Vault secret consistent. Only privileged operators should decrypt or manage secrets. Service-role Vault access is verified but is broader than an ideal dedicated Cron role; consider a narrowly scoped scheduler role. Do not inspect `cron.job.command` or decrypted values in shared logs/UI.

## Retention, deletion and orphan policy — unresolved launch requirements

Existing abandoned-gallery cleanup is optional, runs in the print worker, and needs a valid `ARTWORK_ABANDONED_GRACE_DAYS`. It handles up to 100 known referenced storage paths after guest expiry/grace and excludes customers, orders, active carts and running jobs. With 180-day renewed guest sessions it does not imply short photo retention. It is not a complete bucket inventory.

Important limitations:

- Any order for a session excludes it from the abandoned scan, including old unpaid orders. Retained metadata/receipts and restrictive foreign keys can prevent ordinary record deletion indefinitely.
- Objects written before metadata commits, failed multi-object uploads, manual uploads and removed external references can become orphans. The one hosted artwork candidate needs provenance review. **Never delete based only on “not referenced” counts or delete `storage.objects` rows directly**; use the Storage API and recheck retention/leases.
- Paid order/version assets and audit data are deliberately retained. There is no complete approved customer/account-erasure or PII anonymization procedure; restrictive auth-user FKs can block account deletion. No blanket cascade should be introduced to “fix” this.
- Completed upload receipts, operational histories, rate-limit keys, event IDs and many financial/email records have no explicit purge timetable. Analytics delivery/revocation scrubs some payloads but is not a universal data-retention policy.

Before real customer launch, assign an owner and approve a retention matrix: raw/processed photos and generated masters; cart/guest metadata; unpaid checkout receipts; paid order/shipping PII; email payloads/provider receipts; analytics; immutable financial/audit records; backups. Suggested starting proposals are 30–90 days for abandoned unpurchased assets/PII, 30–90 days for completed upload receipts, and a jurisdiction/accountant-approved financial-record term. These are **not enacted policies or legal advice**. Published promises, download availability, chargebacks, tax/accounting and legal holds must govern the final terms.

Deletion runbook: verify requester identity; revoke sessions/capabilities and suppress future sends; enumerate all sessions/order/assets/email/analytics/provider records under legal hold; anonymize/delete only approved fields with a dedicated audited procedure; use Storage API for eligible bytes; retain required financial proof without excess PII; propagate to processors; record completion without the erased data. Track a deletion ledger outside restored payloads so later backup restoration reapplies erasure. Test the process on synthetic accounts before any real purge.

## Backups and restoration — high-priority unresolved requirement

Current official [Supabase backup documentation](https://supabase.com/docs/guides/platform/backups) states:

- Pro/Team/Enterprise daily database backups have plan-dependent windows (7/14/up to 30 days). Free projects should maintain off-site logical exports. The actual plan/window here was **not verified**.
- PITR is a paid add-on; published worst-case RPO is approximately two minutes. Daily backups can lose roughly a day's changes. Neither option supplies a demonstrated project-specific recovery time.
- **Database backups contain storage metadata, not Storage API object bytes.** Restoring a deleted image's database row does not restore its photo/master/PDF. Independent encrypted off-site object backups are required.
- In-place restoration causes downtime and replaces later changes. Project deletion also removes its managed backups. Custom role passwords need separate re-establishment; replication integrations and environment secrets need verification.

Proposed goals pending business approval: database RPO <=24h with daily exports, or <=2min when verified PITR is enabled; private-asset RPO <=24h or continuous immutable replication; RTO <=4h. These are targets, **not achieved capabilities**. Use encrypted off-site, access-controlled backups with tested retention and checksums. If object versioning is used, verify actual availability/retention and include noncurrent versions in cost calculations; versioning is not an off-site backup.

Restoration drill (synthetic isolated target only):

1. Verify backup manifests, checksums, encryption keys and recoverable time windows; disable all outbound generation/payment/supplier/email/analytics workers and Cron on the target. Never restore over the operating project without separate approval.
2. Restore schema/data/role grants and migration ledger; restore matching private storage bytes, names, hashes and MIME metadata separately. Re-establish auth/role/secret dependencies securely without logging values.
3. Verify RLS, all function/column/view ACLs, private buckets, no guest storage policies and both-customer negative tests. Match retained orders/versions/files and sample asset hashes.
4. Reconcile provider truth against the restored payment/refund/webhook and external-submission markers; a database rewind must not re-charge, re-send or re-submit already-completed provider operations. Fence old leases; do not automatically reset unknown attempts.
5. Reapply privacy deletions/legal holds; validate backup restoration cannot resurrect erased data or revoked capabilities. Test a synthetic end-to-end order with provider writes disabled.
6. Record actual loss/downtime and evidence; activate only reviewed schedules/workers in the correct environment. Review quarterly and after schema/security changes.

## Storage growth, cost and performance

At ~0.0798 GB of recorded assets, current project storage is small; that does not establish the organization's invoice or usage across projects. Current official [storage pricing](https://supabase.com/docs/guides/platform/manage-your-usage/storage-size) is $0.0213 per GB-month above paid-plan quota, measured by GB-hours; Free includes 1 GB and Pro/Team 100 GB. Organization quota, spend cap, compute/disk, egress, image transformations, PITR and independent backup storage must be checked separately.

Incremental asset storage estimate: average retained GB above the applicable organization allowance × published GB-month rate. For example, 1,000 artworks retaining 25 MB each add ~25 GB before originals/previews/PDFs/backups/version history; 10,000 add ~250 GB. This is a planning model, not an invoice. Signed URL expiry does not remove bytes or reduce storage billing; repeated image downloads still incur egress.

Existing print/operations ledgers estimate file storage and processing costs; they are not provider billing reconciliation. Take daily bucket-byte/object/unreferenced/age measurements, track organization usage and quota alerts (proposed 70/85/95%), and assign cost owners. Compare actual bills against estimates monthly. Do not publicly serve private masters to save costs.

Current indexes include due queues, session/photo dedup, active carts, version links, unique Checkout/payment IDs, shipment/order lookup, reconciliation and alert/date indexes. New targeted gallery indexes address uncovered session scans. No partitioning/materialized aggregation is warranted solely from this 20 MB snapshot. Use normalized `pg_stat_statements` metrics without raw PII-bearing query logs, representative load, `EXPLAIN (ANALYZE, BUFFERS)` for reviewed read-only queries and keyset pagination before adding further indexes/partitions. Pay particular attention to global advisory-lock throughput, dashboard date-range aggregation, expired-cart sweeps and storage-retention joins as volume grows.

## Validation and outstanding priorities

- [test/database-architecture.test.mjs](../test/database-architecture.test.mjs): complete migration replay under permissive defaults; table writes/ACLs; customer A/B/guest negative reads; direct storage denial; service-only RPCs; temp-shadow attack; ownership coherence; expired/active capability and lease recovery; bounded batches; stale completion fencing; historical CHECK status and restrictive deletion.
- [test/direct-photo-upload.test.mjs](../test/direct-photo-upload.test.mjs): cleanup ordering, recovery unavailability, live-lease exclusion and storage-failure retry.
- Existing gallery/cart/commerce/email/supplier HTTP and SQL suites cover server signing boundaries, verified financial replay/rollback and provider ambiguity. PGlite models PostgreSQL constraints/roles, but not the hosted Storage service, PITR or distributed production load.
- **25 focused tests pass; full suite 693/693 passes with zero skips; typecheck/build/diff validation pass.** Build retains the existing sandbox dynamic-filesystem tracing warning. Twenty hosted read-only audit checks pass; no write actions occurred.

Priorities before real customer launch:

1. Apply/reverify the reviewed hardening migration in each intended target, then deploy the worker code.
2. Establish/verify a separately isolated production database and live environment boundaries; do not call development evidence production certification.
3. Verify backup/PITR entitlement and independent asset backups; complete an isolated restore drill.
4. Approve/test retention, customer deletion and old-unpaid-order cleanup procedures; review the one unreferenced artwork object manually.
5. Deploy/monitor all workers, HTTP Cron outcomes and failed/review queues; confirm owner alerts actually send.
6. Validate the five legacy storage-key CHECKs and inspect historical ownership consistency with approved maintenance.