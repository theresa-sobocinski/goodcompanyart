# The Companion Piece — transactional email readiness

Hosting/webhook update (2026-12-14): the public development-configured deployment
has apex/www HTTPS and no storefront password. Resend webhook/signing secret
and Supabase schedule are configured; the hosted worker and production sending
remain disabled. All four isolated fictional-order emails were sent to the
approved Gmail inbox; Resend reports delivered and signed delivery receipts
were recorded. Inbox placement, visual QA and reply forwarding are not verified.
Fake-order links use a disclosed public sample, not a real purchased download.
See
[current pre-launch hosting status](prelaunch-hosting.md) for verified details.
Older external-blocker statements below are superseded only by that status;
no production email activation or real-order end-to-end readiness is claimed.

## Verified status (2026-12-13)

**Implemented and locally tested, not activated in production.**

- Reuses the Supabase outbox, leases, frozen Resend requests, provider keys,
  retries, authenticated Stripe/Artelo events and signed Resend receipts.
- New v4 confirmation, shipping, delivery and digital-fallback HTML/plain-text
  emails use The Companion Piece branding and actual purchased artwork previews.
- Ready purchased digital masters are reserved per version before confirmation
  rendering. Outstanding versions are eligible only after confirmation acceptance.
  Subsequent fallback batches include only previously unreserved ready versions.
- Per-version reservations survive ambiguous failures. Never release them or
  mint a new provider key simply because a send timed out. Review the same job.
- A frozen request keeps its bytes/key across retries; a revoked included file
  defers the same job. Unpaid/refunded orders cannot authorize new v4 messages.
- Delivery requires a completed, bound supplier status check; direct fulfillment
  status changes cannot authorize it. Shipment needs carrier, tracking number and
  a validated tracking URL. Missing evidence is held, not guessed.
- High-resolution digital downloads use immutable artwork-version masters,
  not original uploads or print-render artifacts. Paid positive-price purchase,
  available version and the existing header-only order capability are checked.
  Per-artwork email links keep credentials and version selectors in fragments.
- Private links expire after 30 days. An account is not required during that
  window. Long-term renewal/reissue is not implemented; do not promise perpetual
  links. Customers may retain downloaded files.
- Development project `navlopvvtvpgbxhcdjyk`: **37 migrations applied, 0 pending**,
  checksums verified. New delivery migration has no historical enqueue/backfill.
  **No production migration was applied.** Do not edit applied migrations.
- `COMMUNICATIONS_MODE=off`, production send approval false and live fulfillment
  disabled were checked after development migration application.

## Scenario results

All passing scenarios below are hermetic: real local SQL and signed synthetic
Stripe/Artelo/Svix events, with external providers mocked. They are **not inbox
delivery verification** and do not create real charges or manufacturing.

| Scenario | Result and coverage |
| --- | --- |
| Physical purchase | Pass: confirmation, no digital section/access without positive-priced opt-in |
| Physical + ready digital | Pass: confirmation contains authorized ready download; no redundant fallback |
| Multiple ready digital downloads | Pass: ready version IDs reserved and included individually |
| Digital unavailable at payment | Pass: immediate confirmation without downloads; fallback after confirmation accepted and file available |
| Partial digital readiness | Pass: confirmation includes ready files; later fallback contains outstanding files only |
| Already included digital | Pass: durable per-version ledger prevents re-inclusion in fallback |
| Digital-only checkout | Not supported by current product checkout; not added. Template accepts digital-only data without a shipping address, but no end-to-end SKU flow is claimed |
| Multiple framed artworks | Pass: item metadata/quantities and snapshot totals rendered; existing pricing unchanged |
| Artelo shipment | Pass: signed simulated hint → bound read-only status completion → tracking email |
| Artelo delivery | Pass: checked Delivered evidence → branded delivery template, deduplicated |
| Failed/unpaid/refunded | Pass: no new confirmation or purchase-authorized digital access |
| Duplicate Stripe event | Pass: no duplicate order confirmation |
| Duplicate Artelo event | Pass: no duplicate shipping/delivery job |
| Temporary Resend failure | Pass: identical payload/key retry, exponential backoff and bounded attempts |
| Unauthorized download | Pass: denied, no original/photo/print-storage URL leakage |
| Resend receipts/replays | Pass: signed receipt verification, timestamps, deduplication and terminal severity; accepted != delivered |
| Production activation boundary | Pass: live v1-v3 and pre-cutoff v4 remain unclaimed; paid post-cutoff v4 eligible; attempts increment |
| Overlapping workers | Pass: distinct leased jobs and fencing. True multi-connection PostgreSQL stress testing remains unverified |
| Actual Gmail receipt — all four | **Blocked/not sent**: reachable HTTPS assets and signing-secret/endpoint setup missing |
| Actual SPF/DKIM/DMARC message headers | **Unverified** until Gmail receives a real message |
| Customer reply-to receipt | Forwarding saved; **unverified** until a customer-style inquiry arrives |
| Gmail/Apple Mail/Outlook layout | Browser previews pass; actual mail-client certification **unverified** |

Validation: **582 unit/database tests pass**, **52 desktop/mobile transactional
browser tests pass on each server adapter** (legacy and Next), typecheck/build
and whitespace checks pass. All four previews checked at 1280px and 390px:
no horizontal overflow; sample images loaded. No actual emails were sent.

### Read-only desktop/mobile previews

Run the existing email preview command. The updated server is currently on
http://127.0.0.1:4346: `/confirmation`, `/shipping`, `/delivery`, `/digital`.
Each also has a `.txt` plain-text route. These synthetic previews deliberately
use a public sample, not customer data or fabricated purchases. Production
messages use purchased personalized versions. Browser preview URLs must never
be used as real email origins. Responsive browser tests cover all four.

## Exact environment configuration

All secrets are server-only. Never prefix them with `NEXT_PUBLIC_`, put them in
URLs, copy them into browser screenshots or commit local environment files.

| Variable | Required value/purpose |
| --- | --- |
| `RESEND_FROM_NAME` | `The Companion Piece` |
| `RESEND_FROM_EMAIL` | `orders@thecompanionpiece.com` |
| `RESEND_REPLY_TO_EMAIL` | `hello@thecompanionpiece.com` |
| `COMMERCE_SUPPORT_EMAIL` | `hello@thecompanionpiece.com` |
| `APP_ORIGIN` | `https://thecompanionpiece.com` |
| `RESEND_API_KEY` | Restricted sending key, already saved privately locally; authorization not proven by presence |
| `RESEND_WEBHOOK_SECRET` | Endpoint-specific `whsec_…`, private entry required |
| `RESEND_DOMAIN_VERIFIED` | `true` only after verified Resend DNS; domain currently verified |
| `RESEND_REPLY_TO_VERIFIED` | `false` until actual inquiry receipt is verified; production requires `true` |
| `SESSION_HMAC_SECRET` | Existing stable server secret, at least 32 characters; changing invalidates links |
| `SUPABASE_URL` | Exact intended isolated project HTTPS URL |
| `SUPABASE_SECRET_KEY` | Server service key; existing service-role alias supported |
| `APP_ENV`, `SUPABASE_ENV` | Matching development/preview/production settings; honor injected `VERCEL_ENV` |
| `SUPABASE_PRODUCTION_PROJECT_REF` | Real production ref used for cross-environment rejection |
| `COMMUNICATIONS_MODE` | Keep `off`; sandbox test only with approved gates; production only after explicit approval |
| `RESEND_ALLOW_PRODUCTION_SEND` | Keep `false` until explicit activation approval |
| `COMMUNICATIONS_PRODUCTION_NOT_BEFORE` | New UTC activation timestamp selected at approval; only post-boundary v4 live jobs can be claimed |
| `EMAIL_WORKER_ENABLED` | Keep `false` until appropriate deployment/test approval |
| `CRON_SECRET` | Dedicated private random printable token, 32–512 characters |
| `RESEND_TEST_RECIPIENT` | `goodcompanyorders@gmail.com` |
| `RESEND_SANDBOX_RECIPIENTS` | `goodcompanyorders@gmail.com` only |
| `RESEND_SANDBOX_ALLOWLIST_VERIFIED` | `true` only for this approved fixed test inbox |
| `RESEND_ROOT_DOMAIN_TEST_APPROVED` | Explicit sandbox exception; exact root sender + fixed Gmail only, never live jobs |

The original separate-nonproduction-domain sandbox configuration still works
through `RESEND_NONPRODUCTION_DOMAINS` and `RESEND_PRODUCTION_DOMAIN`, but it is
not the authorized sender for this task. Real task tests must exclusively use
the root sender and fixed Gmail inbox. Legacy v1-v3 queued bodies are retained
for compatibility; do not use them as branded production rollout/test evidence.
The optional old local isolated-checkout path remains v3, not the v4 production
qualification path. Never fake live payment state to make it production-eligible.

## DNS — exact currently configured records

Namecheap → Domain List → Manage → Advanced DNS. TTL Automatic for new records.
Preserve unrelated records and do not create multiple SPF TXT records per host.

| Type | Host | Value |
| --- | --- | --- |
| TXT | `resend._domainkey` | Public DKIM key below |
| CNAME | `rsend` | `rsend.forge.rmta.net` |
| CNAME | `send` | `send.forge.rmta.net` |
| TXT | `_dmarc` | `v=DMARC1; p=none;` |
| TXT | `@` | `v=spf1 include:spf.efwd.registrar-servers.com ~all` (existing Namecheap forwarding SPF) |

Public DKIM value (not a secret):

`p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC75KUw8jgdPEX5XTiRSuoChQhEES/DC2tsTf6f8YSx8yLQ/ODtVD2+fgDrBHxsU+5lSCA/65CKlQpyYwHubW7/L9lOkjnaG+2Bc5SzpB+mUfy6zN1vI9buL8AaxlkFHxNjbqk608qEy02V8XWurzH6YYh4O4bOkwOlU97Nw+Z5TwIDAQAB`

Existing receiving MX records are Namecheap forwarding:
priority 10 `eforward1.registrar-servers.com`, `eforward2.registrar-servers.com`,
`eforward3.registrar-servers.com`; priority 15 `eforward4.registrar-servers.com`;
priority 20 `eforward5.registrar-servers.com`.
The Resend Forge return-path CNAMEs provide its authenticated sending DNS;
Namecheap root SPF is for forwarding, not a substitute for Resend verification.
Resend currently marks DKIM and both CNAMEs **Verified**, domain **Verified/Ready**.
DNS resolves, but actual-message authentication/alignment awaits inbox headers.
DMARC currently monitors (`p=none`); tighten only after real sender alignment QA.

### Reply-to receiving

Namecheap → Manage → Domain → Redirect Email now has
`hello` → `goodcompanyorders@gmail.com` saved. No catch-all was added.
From a separate inbox, send a customer-style inquiry to
`hello@thecompanionpiece.com`; confirm it arrives in Gmail and can be answered.
Forwarding is not an outbound branded mailbox: use a real mailbox provider or
validated Gmail Send-As/SMTP if replies must originate from `hello@…`.
Domain registrant contact currently shows “Needs to be verified”; complete the
Namecheap verification email privately to avoid suspension. Forwarder saving or
MX presence is not proof of actual receipt. Leave reply verification false.

## Website, Resend webhook and worker

The root HTTPS website did not resolve during the check; existing `www` points
to Namecheap parking and root URL redirect points to `www`. Do not infer a working
storefront from verified email DNS. In Vercel, attach the domain to the intended
approved deployment and copy the **current project-specific** A/CNAME records
shown there; replace only parking/redirect website records, preserve email DNS.
Verify HTTPS/TLS and the actual API/image/download endpoints before test sends.
Do not blindly copy a generic Vercel IP or deploy the unrelated dirty working
tree without release review. No domain/deployment cutover was performed here.

After an approved reachable deployment exists:

1. Resend → Webhooks → Add endpoint:
   `https://thecompanionpiece.com/api/resend/webhook` for production.
   Use a separate approved HTTPS development endpoint/secret for sandbox.
2. Subscribe to `email.sent`, `email.delivered`, `email.delivery_delayed`,
   `email.bounced`, `email.failed`, `email.complained`, `email.suppressed`.
3. Create/copy the endpoint signing secret **privately in your unshared browser**
   and enter `RESEND_WEBHOOK_SECRET` in the correct server environment.
   Creation screens can reveal secrets; they were deliberately not opened here.
4. Redeploy with sending still off. Confirm invalid signatures are rejected and
   actual signed test receipts reach Supabase. Endpoint DB failures return 503
   for provider retry; they do not roll back checkout/fulfillment transactions.
5. Complete the [email-only scheduler setup](email-worker-deployment.md).
   Route: `GET /api/internal/email-worker`, exact private Bearer `CRON_SECRET`.
   One bounded job per call; lease/key fencing protects overlap/restarts.
6. Vercel **Pro/Enterprise** supports `* * * * *`; Hobby only daily and cannot
   meet this requirement. The current UI offers upgrade-to-Pro. No incompatible
   active cron was committed. Use the documented optional config after plan
   confirmation, or an approved external HTTPS scheduler every minute.
   Vercel cron runs only on Production deployments; use a separate scheduler
   for sandbox Preview. Do not relabel a development DB as production.

## Production deployment / activation checklist

- [ ] Verify Namecheap registrant email; confirm root HTTPS domain and TLS.
- [ ] Confirm hello-forwarded inquiry receipt; then attest reply verification.
- [ ] Enter secrets privately in correct environments, never public/client config.
- [ ] Deploy reviewed code to isolated development; qualify v4 paid test jobs.
- [ ] Enforce Stripe test mode and Artelo `isTestOrder: true` server-side for
      every external test-order interaction. Use existing bound test order only;
      simulated HMAC shipment/delivery events are preferable. Never submit a
      live supplier order merely to generate an email.
- [ ] Send all four actual messages from root orders sender only to fixed Gmail.
      Confirm inbox receipt, sender/reply-to, Show Original SPF/DKIM/DMARC,
      images, tracking, digital authorization and signed Supabase timestamps.
- [ ] Test Gmail desktop/mobile and actual Apple Mail/Outlook as applicable.
- [ ] Confirm scheduler plan/capacity, authenticated endpoint and missed-run recovery.
- [ ] Review failed/review jobs; production cutoff intentionally excludes stale
      jobs. Never authorize a historical bulk send by changing the cutoff backward.
- [ ] Obtain explicit approval **before any production migration**; use guarded
      checksum workflow against the separately verified production project.
- [ ] Obtain explicit production email activation approval, choose current UTC
      cutoff, set exact production gates and redeploy. Monitor queue age,
      accepted vs delivered, retries, bounce/complaint and review counts.
- [ ] Keep live Artelo fulfillment disabled unless separately approved. Email
      gates do not enable payment/fulfillment. No test event analytics conversion
      or production revenue writes are made by these hermetic tests.
- [ ] Rollback: set sending off and worker disabled, redeploy and disable schedule.
      Already in-flight/accepted emails cannot be recalled.

## Remaining blockers / actions required

1. Reachable approved HTTPS website/API/assets (current domain not reachable).
2. Privately entered Resend endpoint signing secret and actual webhook QA.
3. Private cron secret and approved every-minute host/schedule, plus deployment.
4. Actual hello inquiry receipt and Namecheap registrant verification.
5. Actual fixed-inbox delivery and message-header/client QA for all four types.
6. Explicit approval for production migrations and later email activation.

**No actual inbox delivery, hosted cron execution, production deployment, live
charge, supplier submission, physical production or customer email is claimed.**