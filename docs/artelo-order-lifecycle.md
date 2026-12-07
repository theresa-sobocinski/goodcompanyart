# Artelo order lifecycle foundation

## Owner view and expected flow

To explore without placing an order, open **Orders → View sample order**. Use **Preview stage** to switch between production, shipped, delivered and artwork-review examples. It works without sign-in. All sample data stays in the browser, never enters business metrics or the database, and refunds/holds/supplier actions are unavailable. **Exit sample preview** clears the demo and reloads authenticated real orders, if signed in.

**Verified payment → approved artwork → sent to Artelo → supplier accepted → production → shipped → delivered.**

The protected Orders dashboard shows this seven-step journey, production/shipping detail, holds and supplier exceptions, package tracking links, last successful check and observed history. Filters distinguish production, shipped, delivered and orders needing attention. Counts apply only to the latest 100 loaded orders.

Payment must come from the existing verified settlement path, not a success-page visit. Print preparation uses the immutable purchased artwork version, exact geometry, approved product mapping and validated PDF/color profile. Manual print approval and address/risk/quality holds remain mandatory. The existing fulfillment worker retains its separate live-submission gates and original unique order reference for ambiguous-create reconciliation.

Steps use recorded evidence; earlier steps may be inferred from a later supplier state. History timestamps are observation times, not exact production/carrier times. No ETA is invented. Shipping Purchased means a label exists, not pickup; Shipped is Artelo's reported state and may precede pickup. Use carrier tracking for transit detail. Unknown statuses stay visible for review. Supplier cancellation and customer refunds remain separate actions.

Artelo binding seeds a cached status record without resubmitting an order. The independent GET-only worker reads current overall/production/shipping statuses. Signed OrderStatusChange webhooks queue an earlier refresh; they never directly apply status. Dashboard reads are database-only. Confirmed Shipped/Delivered/Canceled updates use the existing idempotent communications queue; sending retains its own disabled-by-default gates.

## Safe connection checklist — not enabled automatically

1. Apply migration 019 through the existing checksum-verified setup workflow. It adds service-role-only cached progress/history and durable status RPCs, preserving purchased snapshots.
2. Configure server-only ARTELO_API_KEY and ARTELO_INTEGRATION_ID. Defaults remain ARTELO_MODE=off and ARTELO_STATUS_SYNC_ENABLED=false.
3. Approved status reads require APP_ENV=production, SUPABASE_ENV=production, ARTELO_MODE=live and ARTELO_STATUS_SYNC_ENABLED=true. Development/test/preview cannot make real status calls. Status permission does **not** authorize manufacturing.
4. Register the public HTTPS endpoint `/api/artelo/webhook` for OrderStatusChange only after it is ready. Store the Artelo-issued secret as ARTELO_WEBHOOK_SECRET, never browser configuration. This change does not register a subscription.
5. Schedule `worker:supplier-status` as a run-once process approximately every minute with the correct server environment file. Default batch 10, maximum 25. Each active order is due every 15 minutes; terminal orders every 24 hours. Webhook hints become due immediately. Higher volumes need adequate worker capacity; monitor overdue updates.
6. Failures retain the last good snapshot, generic error and retry delay, including Artelo Retry-After. Leases and exact supplier binding fence late workers. Delivered orders/packages cannot regress from a late status response. When dedicated tracking is enabled, the legacy fulfillment worker no longer independently polls already-submitted orders.
7. Monitor worker health **and** the Artelo subscription. Eight failed webhook attempts remove the subscription (about 32 hours); HTTP 410 removes it immediately. Disabled ingress returns 503, so do not register before readiness.
8. Separately verify Artelo PDF API support, Adobe RGB profile, approved SKUs, physical print QA and all live-fulfillment permission flags. Creating a ready Artelo order can start production automatically. No manufacturing gates are enabled here.

## Provider documentation reviewed

- [Create order](https://www.artelo.com/artelo-api/documentation/orders/create): ready orders can auto-produce. isTestOrder produces Ignored orders without automatic fulfillment or charges; existing application dev/test calls remain mock-only.
- [Get order by ID](https://www.artelo.com/artelo-api/documentation/orders/get-by-id): query uses **Artelo UUID**; response id is the supplier UUID and orderId is Goodcompany's client reference. Both must match before status is stored.
- [Webhooks](https://www.artelo.com/artelo-api/documentation/webhooks) and [OrderStatusChange](https://www.artelo.com/artelo-api/documentation/webhooks/events/order-status-change): HMAC-SHA256 over exact raw body bytes, hexadecimal x-artelo-signature, stable x-artelo-webhook-id on retries. No documented event timestamp: notifications are refresh hints, not chronological truth. Respond within 10 seconds, after durable enqueue.
- [Errors](https://www.artelo.com/artelo-api/documentation/errors): 50 requests per 10 seconds; honor 429 Retry-After. Manufacturing retries retain the original order reference.

## Verification limits

Migration 019 was applied to the verified **development** project after its 17 existing migration checksums were verified. Production was not modified. Tracking remains disabled; no Artelo credentials or webhook subscription were configured by this change.

Automated tests use PGlite and intercepted/fake provider responses. They do not charge, send emails, register webhooks, upload customer artwork to Artelo, or manufacture. Real account/API compatibility, webhook delivery, physical print QA and customer communications require a later explicitly approved integration test.