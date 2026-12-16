# The Companion Piece — Meta setup

## Verified Meta assets (2026-12-15)

- Business portfolio: **Companion Piece**, ID **3100602670274752**.
- Dedicated ad account: **Companion Piece**, ID **1639076169288720**.
- Reporting timezone: **America/Los_Angeles** (Pacific).
- Currency: **USD**.
- Dataset / Meta Pixel: **Companion Piece**, ID **3060207107674664**.
- The dataset's Connected assets view shows the dedicated ad account; verified after reload.
- Portfolio business verification and contact-email confirmation remain pending.

The original account **2032785260111755** appeared under Other assets, without established Companion Piece ownership. It was not claimed or connected. The saltysticker portfolio **1084408634376021** and its ad account **1801198387726237** were left unchanged. No payment method was added and no ads were run. No Conversions API token was generated. Portfolio-wide automatic Conversions API connection was not enabled.

## Deployment status — browser enabled, CAPI awaiting private tokens

### Token configuration update

The owner saved both token variables privately. Their names were verified without retrieving values. The existing published release was redeployed (no local source upload) as **dpl_9BHfV5ZqhH915Knscy8iDwPyZ1E4**, aliased to the custom domain. The public config now returns **`metaCapiEnabled=true`**, with production pixel **3060207107674664** and backend **development**. Checkout and advertising settings were not changed.

Read-only Meta Overview checks still showed no received activity in either dataset; Meta notes reporting may lag up to 30 minutes. No test purchases or synthetic production events were sent. Existing backend delivery flags are not independent proof of receipt: skipped/ineligible Meta payloads also finish with `meta_sent=true`. Token authorization and actual delivery therefore remain unverified.

Separate test-dataset end-to-end validation still requires a test-scoped runtime with private access to the test token. Do not switch the public production-marketing runtime to test mode or send synthetic purchases to production to obtain a green check. The earlier token-blocker status below records the initial deployment, not current effective config.

Deployed to the public custom domain on 2026-12-15, Vercel deployment **dpl_4vsQJ3vuWydYQoMq48Ere53MW6LP**. The HTTPS configuration endpoint returned HTTP 200 with `metaEnabled=true`, `pixelId=3060207107674664`, `metaEnvironment=production`, and `metaOrigin=https://thecompanionpiece.com`. It returned `metaCapiEnabled=false`, correctly gated by the absent production token. Backend environment remains development, existing PostHog settings are unchanged, recordings are disabled, and live checkout was not enabled.

The existing development analytics cron was inspected read-only: active, once per minute, with 21 recent SQL runs reporting succeeded. SQL success is not evidence of a Meta receipt or authenticated endpoint success. No cron was created or changed.

Both datasets' automatic detailed page/product information, automatic events, and automatic website matching settings were verified **Off after reload**. A fresh public browser showed the consent dialog, no Meta script, no `fbq`, and no Meta resource before consent. No production opt-in test events or purchases were generated. Complete backend request interception was not established during that browser check, so no claim of zero analytics context writes is made.

Automated mocked validation passed: **672 unit tests, 26 desktop/mobile browser tests**, typecheck and build. Real test-dataset CAPI receipts, deduplication and later live Purchase validation remain pending. Privately add `META_PRODUCTION_ACCESS_TOKEN` and `META_TEST_ACCESS_TOKEN` in Vercel, then redeploy before checking CAPI readiness. Do not generate or display tokens in shared browser tabs or paste them into chat.

The browser Pixel and server Conversions API now have an independent marketing scope. Neither requires PostHog credentials or `APP_ENV=production`. Implementation and deployment did not retrieve private tokens, generate provider test events, create ads, or change Stripe checkout. Browser readiness is verified separately from CAPI readiness; CAPI is not active yet.

The public domain is **thecompanionpiece.com**, on Vercel's Production deployment target, while **APP_ENV=development / SUPABASE_ENV=development and Stripe test checkout remain unchanged**. Hosting production is not commerce production.

## Public visitor deployment settings

Set these in the **Vercel Production** target, not Preview or local environment:

| Variable | Value / requirement |
| --- | --- |
| `META_ENABLED` | `true` after privacy approval |
| `META_MARKETING_ENV` | `production` |
| `META_PUBLIC_ORIGIN` | `https://thecompanionpiece.com` — exact origin, no slash/path/query |
| `META_PRODUCTION_PIXEL_ID` | `3060207107674664` |
| `META_TEST_PIXEL_ID` | `1175821665180808` — must differ from production |
| `META_INTERNAL_TRAFFIC` | `false` (set `true` to disable Meta for an internal-only deployment) |
| `META_TEST_MODE` | `false` for public production marketing |
| `META_CAPI_ENABLED` | `true` only when production token and worker are ready; otherwise `false` |
| `META_PRODUCTION_ACCESS_TOKEN` | Private sensitive Vercel variable, authorized only for the production dataset |
| `META_TEST_ACCESS_TOKEN` | Separate private token authorized only for the test dataset; never a production fallback |
| `META_API_VERSION` | `v25.0` (validated version syntax; default `v25.0`) |
| `ANALYTICS_WORKER_ENABLED` | `true` only after configuring delivery and the authenticated schedule |
| `CRON_SECRET` | Existing private shared analytics/email scheduling secret; never exposed to client code |

Vercel supplies `VERCEL_ENV=production`; do not spoof that marker locally. Production marketing requires it and an exact allowed custom HTTPS origin. Localhost, Vercel Preview, `.vercel.app` origins, and missing hosting markers cannot enable the production dataset. The config endpoint additionally suppresses Meta for requests on a different host. There is no non-Vercel hosting bypass.

`ANALYTICS_ENABLED` and all `POSTHOG_*` variables retain their existing behavior. They may remain disabled/empty while Meta operates; do not fabricate keys. Public config exposes only switches, dataset ID, origin, and scopes, never tokens or Test Events codes. `META_ENV`, `META_PIXEL_ID`, and `META_ACCESS_TOKEN` are no longer runtime activation variables.

## Separate test dataset / purchase validation

Use an explicitly isolated test deployment/local invocation, never production marketing scope:

- `META_MARKETING_ENV=test`, `META_TEST_MODE=true`, `META_ENABLED=true`.
- `META_TEST_PIXEL_ID=1175821665180808`, `META_PRODUCTION_PIXEL_ID=3060207107674664`.
- `META_TEST_EVENT_CODE=TEST67662` — actual Events Manager Test Events code, not a fabricated placeholder. Confirm it remains valid before an owner-approved test.
- `META_TEST_ORIGIN` is the exact testing origin (example default: `http://localhost:4242`). Browser and API Origin/Referer must match it.
- `META_CAPI_ENABLED=true` and private `META_TEST_ACCESS_TOKEN` only for approved test delivery. Production token is never selected in this mode.
- Preview is rejected even in test mode. `STRIPE_SANDBOX_TEST_MODE=true` is the existing special localhost fake-bag flow and is excluded entirely. Validate normal durable Stripe test payments instead; synthetic sandbox-email/Artelo orders are not marketing purchases.
- Test checkout requires the existing signature-verified webhook and stored payment/order/checkout records; browser props cannot create a purchase. No real provider requests are made by automated tests.

Only test CAPI payloads contain `test_event_code`. A stored test payment or old/missing source attribution can never be promoted into production by changing configuration. Test and production source scopes must match the immutable checkout attribution snapshot and the job context.

## Consent, privacy, safe ad links

- No Pixel script, identifiers, or marketing events before advertising consent. Analytics and advertising opt-ins are independent: Essential only, Allow analytics, Allow advertising, Allow both.
- DNT, Global Privacy Control, and the browser-local `goodcompany-internal-testing=true` opt-out override consent. Internal testers must set this localStorage flag **before visiting** the public storefront, or use the test deployment; public-host humans cannot otherwise be reliably distinguished as staff. Reset it only to test explicit consent. Requests with `X-Goodcompany-Internal: true` are also denied Meta source eligibility.
- Actual advertising withdrawal, DNT/GPC, or internal opt-out clears all legacy and pixel/environment-scoped matching IDs and host-only `_fbp`/`_fbc` cookies, revokes Pixel consent, and clears server consent/pending delivery eligibility. The existing claim RPC rechecks current consent even when the checkout snapshot previously permitted marketing. No user email, IP, address, user agent, pet name, photo, artwork, or order ID is sent to Meta.
- Private upload/pet/gallery/order content **suspends browser SDKs, not user consent**: revoke browser Pixel permission, stop recordings/capture, and suppress all browser events. Preserve only previously explicitly consented, server-verified public source context and matching IDs for authoritative Purchase. Suspension submits no private DOM, URL, context update, or renewed advertising grant. It cannot establish consent/source when none existed.
- Native SPA `pushState`/`replaceState` are guarded before URL mutation; popstate, hashchange, storage changes, and each track call recheck genuine privacy overrides separately from private-route suspension. Repeated sensitive hooks are safe. The browser stays suspended until a full reload on a safe public page, even if the SPA URL becomes public or preferences are saved again; prior trusted attribution survives until real withdrawal.
- Only `/` is eligible, optionally with known public `product` IDs or collection labels. `fbclid` must be an opaque 20–250-character ID. `utm_source` allows meta/facebook/instagram/fb/ig; `utm_medium` allows cpc/paid_social/social; campaign/content/term accept **numeric IDs only**, 5–30 digits. Use Meta dynamic campaign/ad ID substitutions, not campaign names. Duplicate keys, other values/queries, unknown products, private paths, and any fragment disable Meta. Named campaigns and unrecognized ad-link parameters intentionally fail closed.
- Pixel automatic configuration is disabled before initialization; no automatic DOM/form/button matching or a second unconditional snippet. Explicit browser events use `trackSingle` for the configured dataset (never broadcast `track`), with PageView, ViewContent, InitiateCheckout, empty custom metadata and the same `eventID` submitted to the outbox. Matching localStorage is scoped by marketing environment and pixel ID with no legacy/production fallback. Personalized/gallery/upload events are not sent to Meta. Browser Purchase is never emitted.

## CAPI and authoritative purchases

The existing service-only analytics outbox, unique event receipts, leases, consent checks, and provider acknowledgment columns are reused. **No new SQL migration is required and no applied migration was edited.** Existing SQL's `analytics_consent` is the transport/visitor eligibility bit; new context field `posthog_consent` separately controls PostHog. Advertising-only consent can therefore use the existing schema without enabling behavioral analytics.

The worker claims the **backend** environment (development today), then independently checks the job's marketing scope. Production browser events are possible on test commerce, but production Purchase requires all of:

1. Exact `purchase:<order UUID>` durable event ID and matching job/order session binding.
2. Stored live payment, paid order/checkout, verified tax status, matching bound Stripe checkout session and expected integration.
3. Payment settled integer cents equal merchandise + shipping + tax; merchandise/shipping and settled amount match the authoritative order. Currency is the current commerce schema's USD, never browser currency. CAPI value includes actual shipping and tax.
4. Processed Stripe checkout webhook receipt with verified signature marker/hash, matching live mode, integration, order, checkout session, PaymentIntent, paid status, total and component amounts/currency.
5. Advertising consent and verified exact public production source in both the job and immutable checkout attribution. Current consent is rechecked by the existing claim RPC.

Meta payloads use matching identifiers only (`fbp`/`fbc`) and a root-only source URL. No matching identifiers means no delivery. Production/test tokens are selected separately. PostHog failure cannot stop or acknowledge Meta, and Meta failure cannot undo successful PostHog acknowledgment. Retry keeps the exact event ID; Meta and the existing unique outbox receipt provide deduplication. Old/missing/invalid proof is skipped, not relabeled; database read failures retain retry eligibility. Meta accepts only events within seven days. Current outbox allows five attempts, retains existing bounded backoff, and is not an indefinite replay service.

## Scheduled delivery and launch checklist

1. Keep all current development Supabase binding, Stripe test keys, live-payments=false, fulfillment and mail safety switches unchanged. Enabling public marketing does not authorize live commerce.
2. Privately configure the correct dataset token and shared `CRON_SECRET`. Browser readiness alone is not CAPI readiness: verify `metaEnabled` and `metaCapiEnabled` separately.
3. `/api/internal/analytics-worker` accepts GET with the exact Bearer secret only, defaults off, validates Supabase isolation, and awaits at most three jobs per invocation. Reuse the existing Vault-backed analytics cron/email shared secret. The guarded development cron helper now permits development PostHog or isolated public-production Meta CAPI. Do not overwrite or duplicate an existing cron; inspect its active status privately before any approved activation. No schedule was modified by this change.
4. Deploy only after approval. Verify public custom-domain config enables Meta with PostHog off, and localhost/preview/internal/DNT/GPC/private pages remain off. Check opt-in, revocation, safe ad-query links and private SPA transitions without generating production test conversions.
5. Separately validate Stripe test purchases in dataset **1175821665180808** with **TEST67662**, never dataset **3060207107674664**. Then revert testing scope before public marketing.
6. Before enabling live checkout later, complete the existing Stripe/live database/webhook configuration and safety approvals. Only the final owner-approved live E2E may validate a genuine production Purchase. This change did not switch checkout or perform that test. No paid ads are authorized.

Limitations: token permissions/ownership, Events Manager receipt/dedup, remote worker schedule, browser SDK vendor behavior, and live-purchase E2E remain externally unverified. Full CAPI cannot be claimed active without the private token and operational cron. If PostHog alone processes rows while CAPI is off, those rows are not a promised later Meta backfill; configure delivery before collecting validation traffic. The Facebook Page remains a separate asset and is not required to install Pixel.