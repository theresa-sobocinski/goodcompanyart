# PostHog setup and external verification

## Website connection — December 16, 2026

- Separate free organizations preserve the existing Salty Sticker project:
  The Companion Piece (production project **821525**) and The Companion Piece —
  Development (development project **821526**), in the US region.
- The public website currently uses `APP_ENV=development` and test payments.
  Its Vercel Production deployment therefore connects to the **development**
  PostHog project. The production key is an isolation marker only; no events
  should enter that project until a separately reviewed production launch.
- Website overview dashboards contain nine saved insights each:
  [current website / development](https://us.posthog.com/project/821526/dashboard/2514013)
  and [future production](https://us.posthog.com/project/821525/dashboard/2514015).
  They cover visitors, page views, product interest, device categories, traffic
  sources, journey sessions, personalization, checkout, and verified purchases.
- Hosted settings: `ANALYTICS_ENABLED=true`, `ANALYTICS_WORKER_ENABLED=true`,
  `POSTHOG_ENV=development`, US ingestion host, separate public project keys,
  and a 5,000-event daily database cap. No personal/secret PostHog API key is
  needed at runtime. No paid subscription or payment method was added.
- `/api/internal/analytics-worker` is authenticated with the existing server-only
  `CRON_SECRET`, awaits at most three leased jobs with bounded provider/database
  I/O, and returns aggregate counts only. The Supabase schedule reuses the
  existing vault secret without reading or rotating it. Configure paused with
  `scripts/setup-analytics-cron.mjs --configure-development`; activate only after
  deployment verification with `--activate-development`.
- Analytics remains opt-in, respects Do Not Track / Global Privacy Control,
  and excludes photos, artwork, email/address fields and private URL tokens.
  Session replay, autocapture, heatmaps, console capture and advertising remain
  disabled. No synthetic purchases are sent as part of setup.
- Local sandbox fixtures remain analytics-disabled; this setup does not alter
  local sandbox mode, generation, payment, fulfillment or email permissions.

### Verified hosted behavior

- The website is connected and the `companion-development-analytics-worker`
  schedule is active every minute. Actual scheduled HTTP responses returned
  `200` with `disabled:false` and processed counts, not merely successful cron SQL.
- A consented public browsing visit produced `$pageview`, `product_viewed` and
  `design_selected`. All three were acknowledged in the development queue and
  independently confirmed in PostHog's project events API. The future production
  project's events API remained empty. No synthetic checkout or purchase occurred.
- Selecting **Essential only** saved revoked consent. Subsequent size, frame and
  homepage interactions made zero analytics event requests, and the queue still
  contained only the same three delivered events. The verification browser was
  left with analytics and advertising consent disabled.
- Hosted `STRIPE_SANDBOX_TEST_MODE=false` disables the fixture simulator that
  previously blocked analytics; it does **not** enable Stripe live mode. Local
  fixture settings and payment/fulfillment/email safety gates remain unchanged.
- Final validation: 668 unit tests passed, TypeScript and production build passed,
  and `git diff --check` passed. The existing sandbox file-tracing build warning
  remains. Session recordings, autocapture, heatmaps and Meta tracking were verified
  off. Both PostHog organizations use the free plan; no paid upgrade was purchased.
- The 5,000-event limit is an application/database daily cap, not a separately
  configured PostHog monthly billing limit. Future production launch still requires
  explicit runtime/database/payment review and switching to the production project.

The detailed insight definitions below remain guidance for future expansion,
not a claim that every listed dashboard or experiment has been created.

## Project and billing

1. Create separate production/development/preview projects. Set matching runtime
   keys/hosts and POSTHOG_ENV. Supply production key marker in every nonproduction
   deployment so accidental reuse fails closed.
2. Settings → Billing → usage limits: explicitly set approved monthly event cap,
   session replay cap and feature-flag request cap. Use spend notifications.
   Disable replay ingestion initially. Configure retention appropriate to consent.
3. Enable analytics only after hosted DB migrations + worker schedule. Opt in on
   the test storefront; confirm $pageview, product_viewed, upload start/completion,
   generation completion, add_to_cart, begin_checkout and purchase in Activity.
4. Use stable distinct IDs; anonymous visitor UUID, internal guest session UUID,
   verified customer UUID when linked. Do not identify with email/pet name.

## Shared insight settings

Dashboards → New dashboard → Blank. Insights → New insight; save each insight to
the named dashboard below. Default last 30 days, daily interval, production only.
Unique visitors = unique distinct IDs; sessions = unique session_id (companion piece
journey guest session, **not** PostHog 30-minute browsing session). This distinction
must remain in dashboard descriptions. New/returning uses first_seen on a distinct
ID; do not infer customer count from sessions.

Filters: device_category, art_style, design_id, first_touch.utm_source,
last_non_direct.utm_source, first_touch.landing_page, date. If nested attribution
is not selectable, use HogQL property access; do not upload raw URLs to work around
it. Purchase values use dollars; business contribution uses Supabase cents.

Funnel definitions: ordered, person-based, first conversion, **7-day window**,
no step exclusions, compare previous equal date range. Report conversion rate
as final-step distinct people / first-step distinct people. A separate 24-hour
checkout funnel may be shown but must not mix its denominator with seven-day data.

## Website performance

- Trends $pageview: Unique users, total events; breakdown first_touch.landing_page,
  last_non_direct.utm_source and device_category in separate insights.
- Trends $pageview: unique session_id with HogQL countDistinct(properties.session_id).
- Trends purchase: Sum value; formula purchase sum(value) / $pageview unique users
  for revenue per visitor (payment value incl shipping/tax, not accounting revenue).
- Funnel $pageview → purchase, seven days, conversion percentage.
- New/returning: first_seen cohorts; label returning within selected project.

## Customer conversion funnel

Funnel $pageview → photo_upload_started → photo_upload_completed →
generation_completed → add_to_cart → begin_checkout → purchase, seven days.
Break down one dimension at a time to keep denominators consistent.

## Personalization performance

- Funnel photo_upload_started → photo_upload_completed (24 hours).
- Funnel generation_requested → generation_completed (24 hours).
- Trends generation_completed: average duration_ms; only records with duration.
- Funnel gallery_viewed → add_to_cart, seven days.
- Funnel photo_upload_completed → purchase, seven days.
- Trends additional_preview_requested: total / unique users.
- Cache rate: generation_cache_hit total / generation_requested total.
  Distinguish request-level cache hits from completed newly generated artworks.
- Failures: generation_failed trends, not all uncompleted requests classified failed.

## Checkout performance

- Funnel cart_viewed → begin_checkout → purchase (24 hours).
- Abandonment = 1 − begin_checkout→purchase completion in that same 24-hour funnel.
  Wait for window maturity; do not call cancel-return events all abandonment.
- Separate seven-day purchase funnel for comparison; clearly label window.

## Artwork performance

Trends product_viewed, generation_requested, generation_completed,
artwork_favorited, add_to_cart, purchase by design_id/art_style. Seven-day funnel
product_viewed → purchase by initial view design. Purchase currently supports
product_ids/quantities but does **not** attribute the entire multidesign purchase
to each design. Design-level revenue requires item-level purchase instrumentation;
leave that revenue insight unpublished until supported. Do not fabricate a split.

## Bundle performance

Trends purchase breakdown bundle_type (single/duo/gallery); sum quantity and
sum value. AOV = sum purchase value / count purchase events (payment-value AOV,
not the merchandise AOV in finance). Units/order = sum quantity/count purchases.
Bundle adoption = duo+gallery purchase count/all purchase count. Upsell funnel
upsell_clicked → purchase seven days; does not establish causal uplift.

## Privacy QA and recording activation gate

**Recordings are currently hard-disabled; dashboards cannot prove replay privacy.**
Do not remove the gate just to complete a checklist. On a separate test project,
review PostHog's current SDK privacy controls; block all uploaded/generated image
elements, private gallery/order/modal containers, mask text/attributes/input values,
disable network/console bodies and auto error payloads. Restrict replay to public
pages. Inspect actual mobile + desktop recordings while uploading an authorized
test photo, rendering artwork and entering address/payment details. Verify no
image pixels, source URLs, names/email/address/card data in replay or network/event
payloads. Obtain applicable consent/legal approval. Only then implement and review
a narrowly scoped activation change. Heatmaps remain unavailable while replay/
autocapture is disabled. This is a launch acceptance blocker, not verified work.

## Meta verification

Use a separate test Pixel/CAPI token, META_MARKETING_ENV=test, META_TEST_MODE=true,
and META_TEST_EVENT_CODE. Set META_PRODUCTION_PIXEL_ID for nonproduction isolation. Consent to ads on
the public storefront; verify PageView/ViewContent and matching event IDs in Test
Events. Private upload/gallery pages suspend browser Pixel/capture until a safe
public-page reload; this does not withdraw consent or replace trusted public source
context. Allowed CAPI events continue using saved consented matching IDs. Actual
opt-out/DNT/GPC/internal withdrawal clears identifiers and server consent, and the
claim RPC blocks queued CAPI. Complete one normal durable Stripe test order (not
the synthetic sandbox bag/email flow)
and its signed webhook, run analytics worker twice: one Purchase event ID
purchase:<order UUID> and exactly one conversion. Verify actual paid value,
currency; production payloads use authoritative money and no private product metadata. No purchase is emitted by return page. Check
consent revocation suppresses subsequent sends. Keep production disabled until
these checks succeed. No advertising campaigns are created by this integration.

## Experiments

Feature flags use safe fallback values and the SDK's stable distinct ID. Create
flags disabled first. No prices/entitlements/shipping experiments launched.
Approved complimentary previews and generation budgets are enforced by Supabase,
not browser flags. Verified purchases, nonbuyer AI costs and contribution profit
must be analyzed together before any winning variant is approved. Cost/profit
experiment export is not implemented, so do not claim revenue-only results prove
profit uplift. Manually approve each customer-facing experiment before enabling.