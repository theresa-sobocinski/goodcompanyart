# Launch readiness — main-flow test session

Requested December 15, 2026. Provider/browser timestamps may use December 16 UTC.

## Verdict

**Not ready to accept real paid orders.** Public browsing works, but live commerce
approvals and production operations are incomplete. A preview launch is different
from approving payments, manufacturing or customer-data production use.

This session made no payment, supplier upload/order, customer email send,
deployment, migration or integration-setting change. Live browsing creates normal
anonymous session/context requests. Provider-dependent tests used intercepted
responses and an isolated Next server with credentials and manufacturing disabled.
No customer photos were uploaded and no AI provider generation was requested.

## Newly verified live observations

Both https://thecompanionpiece.com and https://www.thecompanionpiece.com returned
HTTP 200, hydrated successfully, displayed the Companion Piece wordmark/title,
opened product detail and the empty bag, and had no document-level horizontal
overflow on a fresh 390-pixel mobile viewport. Desktop 1440-pixel product size and
frame controls updated their selected states without overflow. No uncaught browser
exceptions occurred in these probes. Neither fresh mobile session showed an
automatic consent banner or sent optional PostHog/Meta tracking requests.

Both health endpoints returned HTTP 200/status ok, with Stripe/shipping/webhook
configuration present and tax disabled. **Configuration presence is not payment,
tax compliance, manufacturing or worker readiness.**

Read-only inspection of the live public catalog returned:

| Field | Observed |
| --- | --- |
| Variants | 24 |
| available=true | 24 |
| purchasingVerified=true | **0** |
| supplierMappingVerified=true | **0** |
| shippingVerified | **false** |
| Approved bundle prices | Empty |
| Standard retail shipping | $6.95 |
| Free shipping threshold | $99 |
| Digital copy price | $15 |

Thus “available” alone does not mean purchasable. Product Add to bag remained
disabled before a personalized preview, as expected; no approved configuration was
found in the public catalog. Do not bypass approvals to make checkout accessible.

The live frontend differs from the current workspace. The tested live product did
not display a standalone base price before preview; local pricing regressions
passed. Do not assume local fixes are deployed.

## Major launch blockers

1. **Commerce authorization:** no purchase-verified supplier mappings or approved
   shipping in the live catalog. Current cost/margin/fee/reserve evidence and dated
   approvals must be reviewed rather than fabricated. See
   [sandbox setup and approval requirements](stripe-sandbox-launch-setup.md).
2. **Production data and recovery:** the current operations runbook records the
   hosted app pointing at development, the declared production project inactive,
   and no demonstrated complete encrypted/offsite platform recovery. It explicitly
   keeps paid activation off. This session did not independently re-query private
   hosted environment or backup entitlement. See
   [approved database scope](database-operations-runbook.md).
3. **Physical fulfillment:** current approved mappings, frame-lip measurement,
   purchased-master/physical sample quality, supplier substitution preferences and
   cancellation/replacement procedures remain required. Historical ignored test
   orders do not prove physical production. See
   [Artelo fulfillment audit](artelo-fulfillment-audit.md).
4. **Real integrated customer delivery:** no real Stripe test-card payment-to-order
   chain, AI generation, new real inbox delivery, or physical fulfillment was
   exercised here. Historical actual test webhook deliveries exist; they do not
   certify a paid checkout. Production email/send-time fencing and mail-client
   qualification remain separate review requirements. See
   [email audit and deployed follow-up](transactional-email-audit.md).
5. **Support and supervision:** the live Contact page says “Customer care contact
   details will be available before orders open.” It contains no mailto link.
   Publish a working support contact and verify replies before sales. The operations
   runbook also requires worker supervision/heartbeats and tested alert delivery;
   manual aggregate checks and empty queues are not proof of running workers.

## Confirmed customer-visible bug

**Digital-copy opt-in is lost when size or frame changes.** Reproduced on the live
site at both 1440 and 390 pixels, without creating a cart or order:

1. Open The Boop and select Add a digital copy: checkbox is checked.
2. Select 18 × 24: checkbox becomes unchecked.
3. Check it again and select the gold metal frame: checkbox becomes unchecked.

The existing [digital upsell regression](../test/browser/commerce.spec.mjs) fails
on both desktop and mobile against current local source too. Resolve this before
offering the paid add-on; a user should not silently lose an explicit choice.

One fresh www probe also returned HTTP 403 from the analytics-context endpoint;
the main browsing flow remained functional. Reproduce and assess canonical-origin
handling separately; no optional tracking request was observed.

## Executed validation

| Check | Result |
| --- | --- |
| Full credential-free unit/SQL/HTTP suite | **723 passed, 0 failed/skipped** |
| TypeScript | Passed |
| Fresh production build | Passed; existing sandbox filesystem tracing warning |
| Production dependency audit | 0 reported vulnerabilities |
| Focused desktop/mobile Next browser run | **204 passed, 2 failed** |
| Additional bag/pricing/upsell/version run | 10 passed, 4 failed |
| Whitespace check | Passed |

The focused run covered photo-first upload, automatic preview loading, upload
completion retry, closing/reopening upload, unavailable-AI/legacy/direct-upload
handling, unverified purchasing gates, price visibility, quantity/remove/reload,
free-shipping calculations, checkout cancellation/retry, pending/paid confirmation,
authorization/logout, all sandbox confirmation stages, email state truthfulness,
digital entitlement/download/retry/repeated-download behavior, and responsive UI.
Backend settlement, webhook replay protection, email rendering/receipt handling and
fulfillment safety were exercised with hermetic providers in the full unit suite.

The two focused failures happen **after** canonical shipping and identical checkout
retry assertions pass: the cart upsell expects the removed set-builder heading,
but the rendered page contains the gallery and Include in set controls. This is
not evidence of incorrect shipping math or failed checkout retry identity.

Broader browser attempts stopped at 8 and 12 failures, respectively. Many failures
are outdated expectations: two frame matches where a locator expects one, an
optimized hero image expected to have the original width, removed designs/catalog
counts, hidden checkmark presentation, and removed set-builder controls. However,
the whole suite is **not green** and has not been certified. The ready-version
regeneration/add test fails before reaching its add assertion because its expected
version selector is absent; exact-version addition under that fixture remains
uncertified. Do not count aborted/unrun tests as passing or dismiss all failures as
fixture issues without revalidation.

Existing servers were preserved: the normal test port was already occupied, so
tests used a separate ignored configuration and port 4491. No application source
was changed. Local terminal logs are retained under /tmp with the companion-launch
prefix; they are test diagnostics, not production monitoring.