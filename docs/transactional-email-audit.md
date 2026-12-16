# Transactional email audit — The Companion Piece

Requested audit: 2026-12-15. Latest hosted observations returned UTC timestamps
on 2026-12-16. This report distinguishes current local code, hosted development
evidence, provider acceptance, and actual mail-client verification.

## Follow-up — two deployed corrections

The owner requested fixes for the late shipping notification and hardcoded
confirmation digital price. Both are implemented, regression-tested and deployed:

- [New additive shipping migration](../supabase/migrations/202612150002_email_shipping_notification.sql)
  requires a checked **Shipped** snapshot for a new shipping job. A first checked
  **Delivered** snapshot creates only the arrival notification. Confirmed delivery
  also moves never-attempted v4 shipping jobs to review with
  `shipping_superseded_by_delivery`, clearing their leases. Already attempted or
  accepted messages retain their frozen requests/keys for reconciliation.
- [Confirmation eligibility](../emails/transactional.mjs) now uses explicit opt-in
  and a positive safe-integer immutable purchased price, matching the builder and
  download endpoint. It no longer requires exactly $15.
- Regression coverage includes first Delivered with/without tracking, repeated
  checks, explicit enqueue attempts, checked Shipped, leased-job fencing,
  accepted/ambiguous attempt preservation, and a $10 ready version rendered before
  its confirmation reservation is accepted.
- Follow-up validation: **700 full unit/database tests passed, 0 failed/skipped**;
  **48 focused template/SQL/lifecycle tests passed**; TypeScript, JavaScript syntax
  and whitespace checks passed. Architecture tests include the new migration and
  verify that hardened definer search paths and private RPC grants remain intact.
- With explicit owner approval, both pending migrations (database hardening and
  shipping notification) were applied to **goodcompany-development**
  (`navlopvvtvpgbxhcdjyk`). Checksum verification reports **39 applied, 0 pending**.
  Read-only hosted checks confirm the Shipped-only guard, delivery supersession
  marker and denied anonymous/customer access to private functions.
- Vercel deployment **dpl_G3oY8jZUaj1LtbyqH3pKYocLBfxz** is **Ready**, aliased to
  https://thecompanionpiece.com and https://www.thecompanionpiece.com. Fresh
  TypeScript/build/whitespace checks and 47 focused regression tests passed.
  Both domains and health returned 200; unauthenticated email worker returned
  401, unsigned Resend webhook 400, and private environment-file access 404.
- **No sending settings were changed and no email send was invoked.** The
  Vercel Production hosting target remains separate from business production
  activation; the production sending cutoff was absent in inspected metadata.
  Previously frozen provider payloads are not rebuilt. The initial findings below
  are historical for these two issues; cancellation/refund fencing, client QA
  and other qualification gaps remain open.

## Verdict

**Not ready for production activation.** All four v4 templates exist, sender
identity and authenticated receipt handling are verified, and the tested happy
paths work. Cancellation/send-time fencing, late shipping notifications, and
mail-client qualification remain open. No sending gates were enabled, messages
sent, deployments made, or hosted data/settings changed during this audit.
Only this report was added; existing uncommitted application changes were retained.

Validation performed:

- Full unit/database suite: **674 passed, 0 failed, 0 skipped**.
- Focused communications/templates/assets/SQL/worker/scheduler suite:
  **107 passed, 0 failed**; providers mocked and credentials not loaded.
- Email-link browser contracts: **54 passed**, desktop/mobile, isolated legacy
  server. This is not a new Next-adapter or full-storefront certification.
- TypeScript check passed.
- Fresh current-template previews: all four at **1280, 390 and 320 pixels**;
  images loaded and no document-level horizontal overflow.
- Additional in-memory PGlite probes reproduced the open findings below.
- Read-only public DNS, Resend dashboard, hosted endpoints, development queue
  aggregates and scheduler inspection. Secret values were neither printed nor
  copied into this report. Receiving inboxes were not available for inspection.

## Four confirmed-event paths

| Email | Actual authorization and trigger | Result |
| --- | --- | --- |
| Order confirmation | Deferred payment INSERT → v4 enqueue, requiring `payments.status='paid'`. The normal Stripe handler retrieves the Checkout Session and requires a succeeded PaymentIntent with matching amount/amount_received, currency and mode before settlement. A success-page visit or outbox entry alone does not settle payment. | Pass for canonical confirmed-payment path; cancelled-order and post-prepare refund gaps below. |
| Your order is on the way | Deferred supplier snapshot trigger → enqueue after a successful bound supplier status check; payment mode, completed-check supplier ID/integration/mode/timestamp must match. Tracking packages must exist, and the renderer requires carrier, number and a safe HTTPS URL. A supplier webhook is only a refresh hint, not shipment authorization. | Pass for checked Shipped; also queues on first-observed Delivered, producing a stale notification. |
| Your order has arrived | Checked, bound supplier snapshot must report exact Delivered. A direct fulfillment status write cannot authorize delivery. | Pass for confirmed supplier delivery; not independent carrier or customer receipt verification. Send-time binding is not rechecked. |
| Your digital artwork is ready | Accepted/delivered v4 confirmation with provider ID plus paid, positive-priced purchased version, available immutable artwork version and an actual master storage object. Availability/storage changes and confirmation acceptance trigger outstanding-only fallback batches. | Pass. No assumed readiness from preview presence, generation UI or payment alone. Confirmation's separate $15 filter is inconsistent with this eligibility. |

Evidence: [Stripe settlement validation](../commerce.mjs#L50-L86),
[payment/supplier/readiness triggers](../supabase/migrations/202612130001_transactional_email_templates.sql#L162-L222),
[v4 enqueue and confirmation anchor](../supabase/migrations/202612130003_transactional_email_delivery.sql#L143-L193),
[completed supplier-check binding](../supabase/migrations/202612130003_transactional_email_delivery.sql#L26-L38),
[supplier webhook hint](../supplier-lifecycle.mjs#L59-L81),
[tracking validation and v4 builder](../customer-communications.mjs#L44-L66).

**Email delivery is not parcel delivery.** Resend `email.delivered` updates an
email's transport state; it does not trigger the artwork-arrival email.

## Confirmed findings and recommended corrections

### High — cancelled orders and stale supplier evidence can still send

V4 preparation rechecks paid status and included digital readiness, but not
supplier cancellation, fulfillment cancellation or current supplier binding for
shipping/delivery. The renderer and provider sender operate on the frozen job.

Reproductions using the real migrations in an in-memory database:

1. Paid order → queued confirmation → supplier Canceled → preparation still
   returns `running` with prepared IDs. Cancellation is not an eligibility guard.
2. Checked Shipped → queued shipping → supplier order ID rebind → preparation
   still returns `running` with the old tracking number.
3. Payment refunded **before preparation** correctly returns review /
   `payment_not_paid`. Refunded **between preparation and begin-send** still
   permits `communications_begin_send` to persist the request and return running.

Evidence: [prepare guards](../supabase/migrations/202612130003_transactional_email_delivery.sql#L195-L235),
[begin-send guards](../supabase/migrations/202612060014_customer_communications.sql#L156-L164),
[worker sequence](../operations-worker.mjs#L25-L51),
[provider sender](../customer-communications.mjs#L115-L154).

Recommended: define cancellation/refund policy for each of the four kinds;
recheck paid status, cancellation and relevant supplier binding at the final
durable authorization boundary. Preserve the original payload/key for ambiguous
attempts; never blindly generate a replacement. Database authorization and an
external HTTP send are not atomic, so document and reconcile the remaining
in-flight cancellation/refund race rather than promising absolute prevention.

### High — first-observed Delivered queues both shipping and delivery

Shipping's guard accepts Shipped **or Delivered**, and the deferred supplier
trigger calls both enqueues. A first successful supplier check reporting
Delivered with valid tracking produced queued v4 confirmation, shipping and
delivery jobs. The shipping template still says the artwork is headed home and
marks Delivered pending. There is no sequence/supersession rule ensuring the
on-the-way email precedes arrival or preventing it after arrival.

Evidence: [shipping status guard](../supabase/migrations/202612130001_transactional_email_templates.sql#L120-L126),
[both enqueues](../supabase/migrations/202612130003_transactional_email_delivery.sql#L269-L275),
[shipping copy and progress](../emails/shipping.mjs#L12-L47).

Recommended: suppress an unsent on-the-way notification once confirmed delivery
is known, and require appropriate current checked shipment evidence for a new
shipping notification. Do not discard a previously ambiguous provider attempt
without reconciliation.

### Medium — confirmation digital eligibility hardcodes $15

Confirmation renders digital-included copy and downloads only when
`digitalAddonPriceCents === 1500`. Backend preparation, builder and download
authorization accept a positive integer immutable purchased price. A ready $10
purchase in a synthetic template probe omitted both the download button and
included-copy text. The reservation can nevertheless be accepted in the
confirmation ledger, preventing a later digital fallback for that version.

Evidence: [hardcoded template eligibility](../emails/transactional.mjs#L33-L37),
[positive-price builder eligibility](../customer-communications.mjs#L53-L60),
[ready-version SQL](../supabase/migrations/202612130003_transactional_email_delivery.sql#L40-L51),
[reservation receipt handling](../supabase/migrations/202612130003_transactional_email_delivery.sql#L250-L267).

Current configured $15 purchases pass; this is a contract inconsistency and
price-change hazard, not evidence that today's $15 emails are missing downloads.
Use the immutable purchased eligibility consistently; do not infer old prices
from today's cart settings.

### Medium — no explicit dark-mode or mobile viewport qualification

All templates have inline light backgrounds/text but no color-scheme metadata,
dark-mode CSS or viewport meta. Browser dark preference left every template
white with dark text; no overflow was found. This does **not** establish how
Gmail/Outlook forced inversion or Apple Mail will render, and it does **not**
prove unreadable or blank emails. Actual light/dark client tests are required.

Evidence: [confirmation/digital head and layout](../emails/transactional.mjs#L40-L43),
[digital head](../emails/transactional.mjs#L94-L96),
[shipping/delivery head](../emails/shipping.mjs#L39-L41).

### Medium — bounce/retry observability is incomplete

- Signed bounce, complaint, failed and suppression events are recorded; terminal
  bounce/complaint/suppression wins over a late delivered event for the same job.
- There is no application-level recipient-wide suppression guard before another
  job is sent. Resend suppression behavior must be verified separately; a bounced
  confirmation's terminal state does block its new digital fallback anchor.
- `email.delivery_delayed` is retained but treated as accepted by the generic
  status reducer; there is no dedicated delayed state or delay alert here.
- Retry-After is not consumed. HTTP 429/5xx and ambiguous transport responses
  retry on the fixed exponential schedule. Persistent outages exhaust attempts
  into review rather than retry indefinitely.
- Owner alert jobs can be enqueued, but the production claim selects v4 customer
  kinds only, excluding operations alerts. Do not assume production failure
  notifications reach an operator inbox through this worker.

Evidence: [event reducer](../supabase/migrations/202612060014_customer_communications.sql#L109-L124),
[provider response handling](../customer-communications.mjs#L141-L154),
[production claim filter](../supabase/migrations/202612130003_transactional_email_delivery.sql#L54-L72),
[owner alert enqueue](../operations-worker.mjs#L16-L18).

Recommended: verify provider suppression policy, add explicit recipient-wide
protection where appropriate, and provide a monitored non-customer alert channel
for delay, retry exhaustion, queue age and scheduler failures.

### Low — shipment estimates/dates and link-expiry messaging

The normal snapshot does not populate `shippedAt`/`deliveredAt`; package curation
retains carrier/number/URL but drops supplied estimated arrival. An in-memory
checked shipment containing an estimate produced a job with neither date nor
estimate. Omitting unknown dates is safer than inventing them; do not advertise
those fields as working end-to-end. Keep provider event time distinct from
observed check time if added.

Confirmation's ready-download section lacks the default 30-day expiry notice
used in digital-ready; it renders an optional note not supplied by the normal
builder. Long-term renewal/reissue remains unimplemented.

Evidence: [snapshot fields](../supabase/migrations/202612130001_transactional_email_templates.sql#L103-L134),
[provider normalization](../supplier-lifecycle.mjs#L23-L31),
[date rendering](../emails/shipping.mjs#L37-L38),
[optional confirmation note](../emails/transactional.mjs#L75-L80),
[digital expiry copy](../emails/transactional.mjs#L129-L132).

## Resend, sender, reply-to and production safeguards

| Check | Verified evidence / limitation |
| --- | --- |
| Provider configuration | Resend dashboard: domain verified, Forge Ready. Hosted environment metadata lists server-only Resend API/webhook secrets; values were not retrieved. API key scope/rotation policy was not independently inspected. |
| Sender | All four latest dashboard test messages show **The Companion Piece <orders@thecompanionpiece.com>**. V4 production policy requires the exact orders address. |
| Reply-to | All four latest messages show **hello@thecompanionpiece.com**. Existing documented Namecheap forwarding target is goodcompanyorders@gmail.com. End-to-end inquiry receipt and branded outbound reply are unverified. Local public attestation remains false. |
| Activation | Explicit production mode, production app/hosting environment, live job, exact origin/sender/reply-to, verified domain/reply-to, webhook secret and valid cutoff required. Production claim excludes v1-v3 and pre-cutoff v4. |
| Hosted effective sending | Prior hosting evidence records communications off / worker disabled. Current metadata still has those keys hidden; exact current values were not decrypted. **Production cutoff key is absent**, so the current policy cannot qualify production sends. No real-order mail jobs exist in the inspected development database. |
| Sandbox isolation | Exact root-sender test exception allows only the fixed approved Gmail inbox, non-live v4 jobs, explicit allowlist and non-production runtime. It rejects Vercel Production hosting even when APP_ENV is development. Do not enable hosted sandbox flags and assume this worker can send there. |
| Endpoint protection | Actual HTTPS GET worker without Bearer → **401**. Unsigned POST Resend webhook → **400 invalid_webhook**. Health → **200**. |
| Scheduler | Development cron companion-development-email-worker active every minute; latest observed run succeeded at 2026-12-16T06:20:00Z. This proves cron execution, not an authenticated HTTP send; current receipt/queue results are separate evidence. One job per HTTP invocation; capacity/load qualification remains open. |

Evidence: [configuration policy](../customer-communications.mjs#L13-L41),
[version/cutoff/payload fencing](../customer-communications.mjs#L115-L139),
[authenticated bounded scheduler](../email-scheduler.mjs#L42-L86),
[prior hosted setup](prelaunch-hosting.md#L1-L52).

## SPF, DKIM, DMARC and receiving DNS

Fresh Cloudflare DNS checks returned:

| Host | Result |
| --- | --- |
| Apex TXT | One SPF: v=spf1 include:spf.efwd.registrar-servers.com ~all — Namecheap forwarding. |
| resend._domainkey | Public DKIM key present; Resend dashboard domain verified. |
| send CNAME | send.forge.rmta.net; resolved SPF includes _spf.forge.rmta.net; MX feedback.forge.rmta.net. |
| rsend CNAME | rsend.forge.rmta.net; resolved SPF includes amazonses.com. |
| _dmarc TXT | v=DMARC1; p=none; — also confirmed through Google DNS. |
| Receiving apex MX | Namecheap eforward1–5.registrar-servers.com, priorities 10/15/20. |

**DNS configuration passes; actual-message SPF/DKIM/DMARC alignment is not
verified.** Apex forwarding SPF is not the Resend return-path SPF. Do not add a
second SPF record or replace forwarding DNS blindly. DMARC is monitoring only,
without a reporting destination in the observed record; stricter enforcement
should follow real-message alignment tests, not precede them.

## Layout, order data, artwork and links

- Table-based React Email layouts, inline styles, standard font fallbacks,
  plain-text alternatives and meaningful nonempty image alt text are present.
  React escapes untrusted customer/design strings; existing tests pass. No
  customer-name or price-formatting HTML injection was reproduced.
- Generated representative HTML is about **7.2–12.2 KB**, below Gmail's usual
  approximately 102 KB clipping threshold. Many-item/long-content stress cases
  and delivered-message transformations were not certified. Gmail clipping is
  not a 600-pixel-width rule.
- The installed React Email Button emits MSO fallback markup when buttons are
  present; absence of hand-written VML alone is not proof of broken Outlook
  buttons. Classic Windows Outlook table width, padding and rounded progress
  circles remain visual test targets.
- v4 branding uses The Companion Piece; digital footer uses a simpler layout
  than the other three. Legacy immutable v1-v3 Goodcompany subjects/senders are
  retained for retries but excluded from production rollout.
- Thumbnail capabilities bind job/version/expiry and serve the **purchased
  version preview**, scaled without mat/framing/crop. They do not substitute
  original pet photos or expose private storage paths. Versions, payment and
  availability are checked again by the asset route. Image-disabled and real
  Gmail proxy behavior remain inbox QA items.
- Confirmation monetary rows use immutable order subtotal/discount and actual
  payment shipping/tax/settled total; current schema requires USD. Tests cover
  multiple items, quantities, physical/digital purchases and discounts. Preview
  fixture shipping/total values are deliberately not today's customer tariff.
- Safe carrier URLs are validated and preserved; unsafe schemes and URL
  credentials are rejected. No carrier URL reachability for a real shipment was
  tested. Snapshot packages are order-level: later packages do not create a
  second shipping email, and per-package artwork assignment is not represented.
- Real digital links open the order page with fragment-scoped confirmation and
  version selectors, then use a header-authenticated attachment fetch. Paid
  positive-price entitlement, availability and the immutable master are checked;
  tampering, expiry, unauthorized access and unavailable files are covered.
  Browser tests verify blob download, selection without auto-download and retry
  UX. Public sample preview/test links are **not purchased download proof**.

Evidence: [templates](../emails/transactional.mjs),
[shipping/delivery layout](../emails/shipping.mjs),
[thumbnail and digital authorization](../email-assets.mjs#L27-L168),
[escaping/pricing/tracking tests](../test/email-templates.test.mjs#L58-L231),
[real SQL/mock-provider lifecycle](../test/transactional-email-delivery.test.mjs),
[browser download contracts](../test/browser/transactional-email.spec.mjs#L78-L190).

## Duplicates, retries, failures and signed receipts

Verified locally with real migrations and mocked provider responses:

- Unique source keys for payment/shipping/delivery jobs; immutable provider
  request key and frozen payload; two-minute leases, stale-fence rejection and
  overlapping claim exclusion. Per-order/version digital ledger prevents repeat
  inclusion across confirmation/fallback and keeps ambiguous reservations.
- Retry schedule 30 × 2^attempt_count seconds, capped at one hour; with first
  claimed attempt_count 1 the first retry is 60 seconds. Maximum five attempts;
  no retry after the application's 23-hour idempotency safety window. Operator
  review is required after exhaustion or unresolved ambiguity.
- API acceptance and delivery remain distinct. HTTP 4xx other than 429 fails;
  429/5xx/transport ambiguity retries with the same body/key. A 2xx response
  without a valid provider UUID is ambiguous, not delivered.
- Svix verification covers raw bytes, HMAC/timing-safe signature comparison,
  timestamp ±300 seconds, body/header limits and rotation signatures. Invalid
  receipts cannot write; database failures return 503 for provider retry.
- Receipt IDs and hashes deduplicate/reject conflicting replay. Early receipts
  are saved and reconciled on provider acceptance; duplicate arrivals do reapply
  events. No early-receipt loss was reproduced. Timestamp fields are write-once.
- No true multi-connection production PostgreSQL stress test or actual bounce,
  complaint, suppression or provider-outage exercise was performed.

Evidence: [durable job/receipt functions](../supabase/migrations/202612060014_customer_communications.sql#L126-L188),
[Svix and handler](../customer-communications.mjs#L157-L191),
[durable v4 tests](../test/durable-email-database.test.mjs),
[transport/signature tests](../test/customer-communications.test.mjs#L146-L201).

## Actual provider evidence versus inbox evidence

Resend dashboard currently lists two sets of four fixed-inbox test messages,
all Delivered. The latest four were inspected individually during this audit:

| Kind | Provider ID | Sender / reply-to / status |
| --- | --- | --- |
| Confirmation | 01a27d1a-0eff-76f2-a8c2-77e3e68eb903 | exact orders sender / hello reply-to / Delivered |
| Shipping | 01a27d1a-2643-71fb-b1f2-f2d1a046e8dc | exact orders sender / hello reply-to / Delivered |
| Delivery | 01a27d1a-3d17-7614-a921-61d04946c23a | exact orders sender / hello reply-to / Delivered |
| Digital | 01a27d1a-5829-7800-acba-08da4b008811 | exact orders sender / hello reply-to / Delivered |

Read-only development aggregates: **0 customer communication jobs**, **8
email.sent receipts**, **8 email.delivered receipts**. These are isolated
fictional-order tests, not hosted real-order queue processing. No new test sends
were made in this audit. Resend Delivered means recipient-server acceptance,
not inbox placement, opened images, working forwarding or customer receipt.

## Required qualification before production

1. Address the high-priority cancelled/stale-order and first-Delivered shipping
   findings with regression scenarios; preserve ambiguous attempt identities.
2. Align confirmation digital eligibility with purchased immutable price and
   add consistent expiry guidance.
3. Verify actual message headers for all four in Gmail: SPF/DKIM pass and DMARC
   alignment; inbox/spam placement, displayed sender and Reply action.
4. Test Gmail web/mobile, Apple Mail macOS/iOS and Outlook web/classic Windows,
   light and dark, images on/off, long names, many items and split shipments.
   Browser media emulation is not email-client certification.
5. Verify hello forwarding with a separate-inbox inquiry and an outbound reply;
   only then attest reply-to verification. Establish branded outbound mailbox
   or validated Send-As if responses must originate from hello.
6. Exercise real test-mode queued orders/download capabilities on an approved
   isolated environment; do not seed fake paid/live evidence into hosted orders
   or submit manufacturing merely to generate emails.
7. Verify suppression, retry exhaustion, operator alerts, scheduler HTTP results
   and capacity. Reconcile failures without issuing new keys blindly.
8. Obtain explicit production migration/activation approval and verified production
   project/environment. Choose a new forward-only UTC cutoff; do not release
   historical queues. Keep payment, manufacturing and email approvals separate.

This report supersedes older email-readiness statements only where fresh
evidence is stated. [Prior readiness checklist](transactional-email-readiness.md)
and [hosting history](prelaunch-hosting.md) remain useful historical context, not
proof of production activation or mail-client certification.