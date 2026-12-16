# Database operations — approved interim scope

Owner decisions recorded December 16, 2026:

- **Keep paid services off.** Do not upgrade Supabase, enable PITR, activate the paused production project, or restore over an operating project. Production isolation and durable recovery remain launch blockers.
- **Approve conservative interim retention.** Preserve all customer-owned, purchased, financial, provider-attempt and sandbox evidence. Only existing expired direct-upload quarantine cleanup is permitted to remove bytes under its implemented guards. Do not enable abandoned-artwork cleanup or introduce a general purge.
- **Keep monitoring manual.** No new service, scheduled job, notification destination or sending gate is activated. Automated monitoring and verified alert delivery remain launch blockers.

These decisions approve operational scope, not a legal retention term or an accountant-approved financial-record lifetime.

## Daily manual checks

Use [scripts/monitor-database.mjs](../scripts/monitor-database.mjs) with the explicit development flag. It verifies the project declaration and complete migration checksums, then reads aggregate privacy, overdue queue, supplier-review, webhook, Cron and HTTP counters. Exit codes: **0** no observed alarms, **2** alarms, **1** inspection/configuration failure. A failed inspection is not a healthy result.

- Review each alarm the same business day. Privacy alarms (missing RLS/public bucket) require stopping affected access immediately and incident assessment.
- For overdue work, inspect authorized administration views privately. Reconcile provider truth before any retry; never reset an ambiguous attempt or lease merely to clear an alarm.
- SQL Cron success and global pg_net HTTP receipts are separate signals. The HTTP counter is **not correlated to an individual endpoint**. Empty queues do not prove an idle worker is alive. Gallery, print, operations and supplier-status workers require independent heartbeats/process supervision before launch.
- Existing durable email operations alerts and failed/review queues remain authoritative. This monitor does not send mail or prove those owner alerts arrive.
- Record aggregate results and response actions without customer payloads, raw paths, signed URLs, cookies, Cron commands or Vault values. Run the fuller [catalog audit](../scripts/audit-database.sql) after migrations/security changes.

Before automating: select an owner and monitoring destination; run every minute from a trusted existing runner; keep CLI/service credentials server-only; alert on nonzero exit and **missing monitor heartbeat after five minutes**; test a synthetic alarm and actual delivery/recovery. Do not embed credentials in a scheduled command or expose this privileged monitor as a public route.

## Interim retention matrix

| Category | Approved action now | Required before expansion |
| --- | --- | --- |
| Direct-upload quarantine | Existing bounded expiry/lease-fenced sweep only; exact path; Storage API first, receipt deletion second. Failed removal retains receipt. | Monitor failures; do not touch active capabilities, leases, completed photos or completed receipts. |
| Raw/processed photos, artwork masters/versions/PDFs | Preserve customer-owned or purchased assets and all referenced/in-flight objects. | Written availability/retention promises, lawful term, legal holds, restore/deletion tests and a separately approved procedure. |
| Abandoned guest galleries | Keep `ARTWORK_ABANDONED_GRACE_DAYS` unconfigured; no additional purge authorized. | Review renewed 180-day sessions, customer links, any order (including unpaid), active carts and jobs; choose term and test dry-run manifest before enabling. |
| Completed upload receipts, carts, unpaid checkout metadata | Preserve; no new purge. | Define replay/idempotency lifetime and FK/snapshot dependencies before any purge. |
| Orders, payments, refunds, provider attempts, immutable audit | Preserve; never delete/reset to retry or reduce storage. | Jurisdiction/accountant-approved term and minimum-PII anonymization procedure. |
| Email/analytics/customer PII and processor copies | Preserve existing lawful records and consent scrubbing; no blanket account deletion. | Verified requester, scope/legal holds, suppression/revocation, processor erasure, synthetic tests and audited field-level procedure. |
| Local sandbox evidence and the reviewed orphan PDF | Preserve; no deletion approved. | Reconcile local/provider evidence and authorize any cleanup separately. |
| Backups | Private local backup retained; not served or committed. | Encrypted offsite destination, access owner, retention/key recovery and tested full restore. A restored backup must reapply erasures and provider reconciliation. |

## Deletion procedure gates

1. Verify requester identity through authenticated ownership; enumerate every linked guest session and processor record privately. Do not use an order UUID as proof of identity.
2. Apply legal holds and required download/financial/idempotency retention. Revoke capabilities and suppress future sends through reviewed mechanisms; do not promise selective link revocation that is not implemented.
3. Produce a private dry-run manifest with exact object keys, hashes, current references, leases, decision reason and reviewer. Recheck at execution time. **“Unreferenced” alone is not deletion eligibility.**
4. Use a dedicated, tested procedure with minimal PII and immutable completion evidence. Use the Storage API, never SQL deletion of storage metadata. Do not add blanket cascades or disable hosted triggers.
5. Reconcile partial failures, propagate processor erasure and maintain an erasure/hold ledger outside restored payloads. Test backup recovery cannot resurrect erased data or retry external side effects.

Only the existing quarantine workflow currently meets the approved executable scope; general erasure and financial anonymization are not implemented or certified.

## Backup and recovery evidence

[scripts/backup-database.mjs](../scripts/backup-database.mjs) creates an explicitly development-scoped private native PostgreSQL 17 archive, separate public-data SQL, dependency inventory and SHA256 manifests, plus all Storage API object bytes. New backup labels must not already exist. Direct host/session-pooler target checks prevent inherited libpq service overrides; credentials remain in process memory. Directories are 0700 and files 0600. macOS PostgreSQL 17 tools are required; no default local database service needs to run.

[scripts/verify-database-backup.mjs](../scripts/verify-database-backup.mjs) performs an **offline application** restore into PGlite with minimal Auth/Storage dependency fixtures. It verifies archive/data/dependency hashes and every object hash/length, replays the recorded migrations, imports application data with local-only trigger suppression, checks selected FK relationships/version-storage references, RLS and anonymous denial. It does **not** restore full hosted Auth/Vault/extension configuration, provider state or a running Supabase Storage service.

Verified pre-hardening backup label: **pre-hardening-verified-20261216**. Archive **1,084,398 bytes**; **37** recorded migrations; **58** objects/**79,783,617 bytes**. Offline recovery: **164 sessions, 5 artworks, 5 versions, 0 orders, 0 payments**; approximately **1.5 seconds** in this tiny offline fixture, not a production RTO. The backup predates the two now-applied migrations; a recovery must restore its baseline then safely replay the reviewed later migrations before running current cleanup.

Limitations: local backup is **not encrypted, not offsite, not PITR**, and not a proven complete platform restore. Native archive/data/dependency/object captures are separate snapshots, not an atomic cross-service backup; quiesce writes for a planned consistent recovery point. No demonstrated nonempty financial recovery exists in this dataset. Keep outbound workers and Cron off on any restore target and reconcile already-completed provider operations before activation.

Current dashboard: Free has **no managed daily backups**. PITR is a Pro add-on **starting at $100/month**, in addition to plan/compute/storage costs; owner declined paid activation. Database backups alone never contain storage object bytes. The declared production project is inactive and the Vercel production environment currently points to development. These conditions block real-customer production approval.