# PostHog setup and external verification

No project/dashboard was created remotely: account access is not configured.
Use these definitions in the correct isolated project, not the internal admin.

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
Unique visitors = unique distinct IDs; sessions = unique session_id (Goodcompany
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

Use a separate test Pixel, CAPI token, META_ENV and META_TEST_EVENT_CODE. Set
META_PRODUCTION_PIXEL_ID marker for nonproduction isolation. Consent to ads on
the public storefront; verify PageView/ViewContent and matching event IDs in Test
Events. Private upload/gallery pages revoke browser Pixel; allowed CAPI events
continue using saved consented matching IDs. Complete one sandbox Stripe order
and its signed webhook, run analytics worker twice: one Purchase event ID
purchase:<order UUID> and exactly one conversion. Verify actual paid value,
currency, product IDs, quantity. No purchase is emitted by return page. Check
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