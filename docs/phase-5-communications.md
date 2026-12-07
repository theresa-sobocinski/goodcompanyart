# Integration follow-up — 2026-12-06

The main implementation now wires `/api/resend/webhook` and `/admin`, and the
operations CLI invokes existing bounded finance reconciliation even when mail is
disabled. Critical business incident alerts join the existing email queue through
migration 017. The earlier deferred wiring statements below describe the original
communications-only milestone, not current repository wiring. Hosted migration,
DNS and actual Resend delivery remain unverified. See phase-5-report.md.

# Phase 5 P0 — transactional Resend communications

Implementation only. No migration was applied to a remote database, no production
email was sent, no DNS was changed, and no charges or manufacturing were initiated.
Only the six assigned new files are owned by this change. Existing server,
environment, dependency and scheduler wiring belongs to the main agent.

## Existing authoritative data inspected

- [Commerce schema](../supabase/migrations/202612060010_commerce.sql): `payments`
  is inserted only after trusted commerce settlement; refunds are authoritative
  Stripe-normalized records with `succeeded` status. Pending Checkout sessions,
  client success redirects, refund requests and display status are not authority.
- The commerce RPC inserts `payments` **before** the immutable
  `order_email_outbox` contact intent. A deferred payment constraint trigger sees
  the recipient at commit and creates exactly one confirmation job in that same
  transaction. Missing contact creates a review job without undoing settlement.
  An outbox intent without a payment does not create a send job.
- [Print schema](../supabase/migrations/202612050006_print_pipeline.sql) stores
  workflow `status` independently of `supplier_status`. [Supplier worker](../fulfillment.mjs)
  stores the validated Artelo response's exact status. Mail supports only exact
  `Shipped`, `Delivered`, `Canceled` values with a stored supplier order ID and a
  paid `payments` row. `Ignored`, unknown status, holds, supplier review and
  `PendingFulfillmentAction` do not imply cancellation/shipping. This is a narrow
  stored-state mapping, not a claim that live Artelo transitions were verified.
  Cancellation is explicitly **not** a refund confirmation. No tracking URL or
  delivery estimate is invented.
- Jobs reference existing orders and refunds; a service-only junction references
  the purchased immutable artwork versions using actual foreign keys. No new
  payment/order tables, public asset URLs, private images, attachments or pet data.

## Main-agent integration contract

Apply [migration 014](../supabase/migrations/202612060014_customer_communications.sql)
after the existing commerce/address migrations, using the normal reviewed migration
process. The tests apply all available migrations through 014 (including the
concurrent finance migration 013 when present); the final combined main-agent
integration still requires validation before deployment.
There is deliberately no historical backfill or bulk enrollment of old orders.

[customer-communications.mjs](../customer-communications.mjs) exports:

- `handleCommunicationsWebhook(request,response,url,{readBody,sendJson,client,env})`
  — exact path **POST /api/resend/webhook**. Await it in the existing dispatcher
  before returning a 404; return when it returns `true`. Pass `client: db`.
  `url` is the parsed URL. `readBody(request,limit)` must return a **Buffer of
  unchanged raw bytes**; `sendJson(response,status,body)` follows the existing
  adapter convention. This endpoint uses a signed provider webhook, not cookies
  or browser CSRF. Preserve the raw body through the Next HTTP adapter. Invalid
  signatures return 400; durable-storage failure returns 503 for provider retry;
  successful receipt/replay returns 200. Other paths return `false`.
- `verifyResendWebhook(rawBody,headers,secret,now)` — Svix HMAC-SHA256,
  base64-decoded `whsec_` secret, signed `id.timestamp.rawBody`, constant-time
  comparison, multiple v1 signatures and ±300-second timestamp tolerance.
- `communicationsPolicy(env,recipient,livemode)`, `buildCommunication(job,env)`,
  `escapeEmailHtml(value)`, `communicationsRpc(client,name,params)` and
  `sendCommunication(job,{env,fetch,now})` for isolated tests/integration.
  Normal sending must go through the fenced worker, not directly through REST.

[operations-worker.mjs](../operations-worker.mjs) exports:

- `runCommunicationsWorkerOnce({client,env,fetch,maxJobs=10})` — bounded batch,
  at most 100 jobs, no server startup or interval. Default mode is disabled.
- `runOperationsWorkerOnce({client,stripe,env,reconcile,...options})` — invokes
  the **injected** `reconcile({client,stripe,env})`, then communications. Without
  an injection finance is explicitly deferred. Main agent should pass a bounded,
  read/reconcile-only finance wrapper with the new module's actual export shape;
  no speculative static import or automatic charge/refund creation is present.

The CLI is a scheduler-friendly run once: invoke Node on the operations worker
with environment supplied by the scheduler. It does **not** load dotenv, import
the server, start manufacturing, create charges, or statically import finance.
It creates a Supabase client only in explicit sandbox/production mail mode. CLI
finance reconciliation remains deferred until the main agent wires a wrapper.
Logs expose only batch counts or a generic failure, never provider error bodies,
request bodies, recipients, credentials or webhook signatures.

## Configuration and deployment gates

No existing environment file is changed. Required server-side values:

| Variable | Purpose |
| --- | --- |
| `COMMUNICATIONS_MODE` | Unset/anything else = disabled; explicit `sandbox` or `production` |
| `RESEND_API_KEY` | Restricted sending key; scheduler/server secret only |
| `RESEND_FROM_EMAIL` | Bare verified sender email; display name is fixed Goodcompany |
| `RESEND_DOMAIN_VERIFIED=true` | Operator attestation after checking the domain in Resend; not automated DNS verification |
| `APP_ORIGIN` | Canonical same-app HTTPS origin, with no path, query, userinfo or fragment; localhost HTTP only in sandbox |
| `RESEND_WEBHOOK_SECRET` | Endpoint-specific signing secret, independent of API key |
| `COMMUNICATIONS_OWNER_EMAIL` | Configured owner alert recipient; absent/unapproved means no alert mail, jobs remain durable |
| `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEY` | Scheduler's existing service database connection |

Sandbox additionally requires `RESEND_SANDBOX_ALLOWLIST_VERIFIED=true`, comma-separated
`RESEND_SANDBOX_RECIPIENTS`, `RESEND_NONPRODUCTION_DOMAINS`, and an explicit
`RESEND_PRODUCTION_DOMAIN` exclusion. The operator must verify ownership of each
allowlisted test mailbox before attesting. Sandbox accepts only non-live jobs,
non-production deployment, and a sender domain explicitly approved as nonprod
and outside the production domain/subdomain tree. It never rewrites a real
customer recipient to a test mailbox. Unallowlisted job recipients enter review.
Use isolated test payments/mailboxes; do not use customer data for testing.

Production requires `APP_ENV=production`, `RESEND_ALLOW_PRODUCTION_SEND=true`,
production mail mode, verified sender attestation and **live** payment jobs.
`VERCEL_ENV`, if present, must be production. Explicit sandbox mode cannot be
used in a production deployment. Neither `NODE_ENV` nor a configured API key alone
authorizes sending. Existing environment checks should also protect which
Supabase project the main agent supplies to the worker.

Before enabling: register and verify the sending domain in Resend; publish/check
the required **SPF and DKIM** records and an approved **DMARC** policy/alignment.
Use a separate nonprod domain and restricted key, verify the webhook in the
correct Resend account, disable open/click tracking for transactional privacy,
and confirm monitoring/ownership. No claim of verified DNS/domain or operational
deliverability is made by this implementation.

## Durable behavior and recovery boundaries

- Unique source keys: payment ID, successful refund ID, order/known fulfillment
  milestone; one owner alert per failing customer job. Trigger jobs roll back with
  financial transactions. No customer send is generated by finance polling alone.
- Each job has recipient, order/refund/version associations, mode, fixed template
  version, unique provider request key, provider UUID, failure code, status,
  next retry, attempt count and fenced lease. Database identity guard prevents
  changing recipient/source/template/key, persisted payload, first send time or
  known provider ID. Restarts keep the exact payload/key. Configuration changes
  (including app origin/sender) require review rather than mutating a retry.
- Claims use row locks/skip-locked, a two-minute lease and a new UUID fence.
  Begin-send persists payload and first attempt **before** the network request;
  stale/expired workers cannot begin or finish. REST timeout is 20 seconds.
- At most five claims; exponential bounded retry for network ambiguity, 429 and
  5xx. Permanent HTTP rejection is terminal failed. Successful API acceptance is
  not delivery. Never retry an accepted provider ID as a new creation.
- Resend keys expire after 24 hours. At **>=23 hours** from the first attempted
  request, automatic creation stops in review (one-hour safety margin). A lost
  response/crash does not justify a fresh key. Do not reset time/attempts, delete
  the job, rotate the key or manufacture a replacement to “recover” it.
- Verified webhook ledger stores only ID, raw-byte hash, provider ID, event type
  and timestamps; no full payload/address/bounce diagnostic. Replay is deduped;
  same ID/different hash is rejected. Events received before REST response are
  retained and applied when the provider ID is recorded. Advisory/row locks
  serialize that race. Late lower-severity events cannot undo delivery/bounce.
  Deterministic precedence: complaint > bounce > suppression > delivery >
  provider failure > sent/delayed. Bounce/complaint/suppression never trigger resend.
- Owner alerts scan durable review/failure/bounce/complaint/suppression states.
  They contain **no customer details or identifiers**; the owner inspects the
  protected queue. Alert send failures do not recursively create alerts. A
  failure discovered during a batch is alerted on the next scheduled run.
- Templates use the storefront's paper/ink/muted palette, escape rendered values,
  and never use images or secrets in links. Current links target the existing
  same-app `/api/orders/:id` route, whose [getOrder](../commerce.mjs) checks guest
  cookie/account ownership **before signing storage assets**. An order UUID is
  not authorization. The existing session/account must still be present; a new
  device cannot access a guest order by email alone. This API currently returns
  JSON; a friendly authenticated order page and cross-device sign-in/claim UX
  remain main-agent work. Do not substitute a bare-token URL.
- Service-only RLS/no anon or authenticated grants on mail tables and RPCs.
  Deletion-restricted order/refund/artwork references protect financial evidence.
  Do not include these records in abandoned-gallery cleanup, marketing retention,
  or unsubscribe purges. Financial/legal retention periods and approved PII
  redaction must be designed with the owner; no blanket delete job is implemented.

**P1 explicitly deferred:** durable historical backfill/recovery enrollment,
provider-ID reconciliation for unrecorded ambiguous acceptance, reviewed
recipient repair, delivery UI, alert escalation, consent-managed marketing,
abandoned checkout campaigns, cross-recipient suppression policy and approved
retention/redaction tooling. P0 never adds unsafe marketing or automated resend
outside the idempotency window.

## Tests and blockers

[Unit tests](../test/customer-communications.test.mjs) use mocked REST only;
[database tests](../test/communications-database.test.mjs) use local PGlite with
all available real migrations through 014, actual cart checkout/commerce settlement,
purchased-version foreign keys, transaction ordering/rollback, successful refunds,
known fulfillment dedup, early webhook receipt, hash conflicts, lease fencing,
bounded retries, owner alerts and service-only access. No production HTTP actions.

Deployment blockers: main-agent dispatcher/Next raw-body wiring, scheduler and
finance injection, reviewed combined migrations, isolated sandbox mailboxes and
verified nonprod domain, verified production SPF/DKIM/DMARC and sender,
configured owner, cross-device account UX decision, and sandbox end-to-end
receipt test. Local tests do not prove live delivery or production readiness.

Documentation consulted (2026-12-06):
[Resend send API](https://resend.com/docs/api-reference/emails/send-email),
[idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys),
[webhook verification](https://resend.com/docs/webhooks/verify-webhooks-requests),
[event types](https://resend.com/docs/webhooks/event-types),
[delivered](https://resend.com/docs/webhooks/emails/delivered),
[bounced](https://resend.com/docs/webhooks/emails/bounced), and
[Svix manual verification](https://docs.svix.com/receiving/verifying-payloads/how-manual).
Supported email events use top-level `type`, `created_at`, and `data.email_id`;
additional fields such as `to`, `bounce`, `subject`, `tags` and `message_id` are
intentionally not persisted. Open/click/inbound/domain/contact events are ignored.