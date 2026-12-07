# Business dashboard: goals and interface review

## What this dashboard should help the owner decide

1. **Are sales growing?** Read revenue, paid orders and average order value; compare the selected period with the immediately preceding equal-length period. Use the daily chart to spot changes.
2. **Are we making money?** Read estimated profit after recorded costs and advertising, then inspect the expense breakdown. Check missing-cost warnings before making spending decisions.
3. **What needs attention?** Review open fulfillment, artwork, shipping and refund issues; go to the existing order desk for operational actions.

There are no configured revenue or profit targets. Period comparisons show performance, not progress toward an invented goal. Conversion, customer acquisition cost and return on ad spend are not presented without verified supporting data.

## Problems found

- Nearly thirty equal-weight metric cards mixed business outcomes with raw accounting and data-quality fields.
- Two-stage sign-in and connect controls made a successful login appear incomplete.
- Unfinished customer/catalog screens were listed alongside usable destinations.
- Technical reconciliation terminology and raw cents required interpretation.
- Loose inline controls and inconsistent card content caused alignment problems.
- Empty results and missing costs were difficult to distinguish.

## Changes made

- Four headline cards: revenue, paid orders, average order value and estimated profit. Margin accompanies profit; calculation definitions and period comparisons are visible.
- Three decision areas: sales trend, attention and profitability. Technical records and admin tools use expandable disclosure.
- Existing signed-in sessions automatically load protected data; retry appears only on failure. Server role/allowlist verification is unchanged.
- Shared alignment, responsive grids, dollar formatting, readable tables and alerts, labeled chart axes, and honest empty states.
- Advertising expenses accept dollars; requests retain integer cents, audit and idempotency safeguards.
- Test/live labeling remains prominent. Profit remains an estimate; unclassified AI and missing supplier updates remain visible. Alerts are across all dates, while sales/cost totals and order search use the selected range. Latest cost entries are explicitly labeled as all dates.
- No invented sales, new providers, schema changes, financial target assumptions, or changes to payment/fulfillment behavior.

## Recommended reading order

At the start of the day: check attention, review sales compared with the previous period, then review estimated profit and missing-cost warnings before adjusting advertising spend.

UI regression tests use intercepted fixtures only, including empty results, reader permissions, retry, sign-out clearing, dollar conversion and desktop/mobile layout.

## Orders page follow-up

- Renamed the technical “Order desk” to **Orders**, with the same navigation and visual identity as the overview.
- Automatically loads after the shared login is ready. A dedicated owner allowlist remains mandatory; Orders actions are not granted to every dashboard reader.
- Shows loaded-order counts, customer display names where recorded, dates, dollar totals, payment/fulfillment status and suggested review actions. Search and status filters cover the latest 100 loaded records, not an unbounded historical search.
- Mobile order rows become labeled cards so status and next actions remain visible without horizontal scrolling.
- Order details lead with totals, progress, shipping address and purchased artwork. Raw financial snapshots and audit records are expandable. Full addresses and signed artwork previews remain available only in protected order inspection, not the list.
- Hold/release, read-only shipping review, and refund actions retain backend safeguards. Refund input is in dollars, converted to integer cents. Confirmation and exact original request-ID retries remain required; a successful request does not imply a settled refund.
- No order, refund, supplier submission or payment-provider mutation was made during validation. UI tests intercept all requests; protected-route tests use hermetic fixtures.