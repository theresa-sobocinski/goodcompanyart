# Artelo order lifecycle foundation

## Owner view and expected flow

To explore without placing an order, open **Orders → View sample order**. Use **Preview stage** to switch between production, shipped, delivered and artwork-review examples. It works without sign-in. All sample data stays in the browser, never enters business metrics or the database, and refunds/holds/supplier actions are unavailable. **Exit sample preview** clears the demo and reloads authenticated real orders, if signed in.

**Verified payment → approved artwork → sent to Artelo → supplier accepted → production → shipped → delivered.**

The protected Orders dashboard shows this seven-step journey, production/shipping detail, holds and supplier exceptions, package tracking links, last successful check and observed history. Filters distinguish production, shipped, delivered and orders needing attention. Counts apply only to the latest 100 loaded orders.

Payment must come from the existing verified settlement path, not a success-page visit. Print preparation uses the immutable purchased artwork version, exact geometry, approved product mapping and validated PDF/color profile. Manual print approval and address/risk/quality holds remain mandatory. The existing fulfillment worker retains its separate live-submission gates and original unique order reference for ambiguous-create reconciliation.

The submission worker checks current supplier-mapping verification, verification dates and geometry for every order line before supplier uploads. It reloads approval before each upload and again for every line after uploads, before submitting the order. Missing, revoked, expired, malformed or future-dated approvals hold fulfillment with `supplier_mapping_unverified`; a prior checkout or print review does not grandfather approval. Offline print preparation can still run without approved supplier mappings. These application checks cannot atomically lock an external provider request against a simultaneous database change.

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
- [Get order by ID](https://www.artelo.com/artelo-api/documentation/orders/get-by-id): query uses **Artelo UUID**; response id is the supplier UUID and orderId is companion piece's client reference. Both must match before status is stored.
- [Webhooks](https://www.artelo.com/artelo-api/documentation/webhooks) and [OrderStatusChange](https://www.artelo.com/artelo-api/documentation/webhooks/events/order-status-change): HMAC-SHA256 over exact raw body bytes, hexadecimal x-artelo-signature, stable x-artelo-webhook-id on retries. No documented event timestamp: notifications are refresh hints, not chronological truth. Respond within 10 seconds, after durable enqueue.
- [Errors](https://www.artelo.com/artelo-api/documentation/errors): 50 requests per 10 seconds; honor 429 Retry-After. Manufacturing retries retain the original order reference.

## Verification limits

Migration 019 was applied to the verified **development** project after its 17 existing migration checksums were verified. Production was not modified. Tracking remains disabled; no Artelo credentials or webhook subscription were configured by this change.

Automated tests use PGlite and intercepted/fake provider responses. They do not charge, send emails, register webhooks, upload customer artwork to Artelo, or manufacture. Real account/API compatibility, webhook delivery, physical print QA and customer communications require a later explicitly approved integration test.

## Initial Vercel readiness check — 2026-12-13

This is the initial snapshot before the explicitly authorized local API validation below; its credential and test-failure observations are superseded by that follow-up.

- The `Wallace` Vercel team's `goodcompanyart` project is connected to `theresa-sobocinski/goodcompanyart`. Its framework preset is Next.js, with the repository root as the application root.
- The dashboard lists no Production or Preview deployments. No hosted build has run, so there are no hosted build results to validate. No deployment, push, environment change or live fulfillment activation was performed during this check.
- The project Environment Variables list contains only `ARTELO_API_KEY`, scoped to Production. The value was not revealed or tested against Artelo. Adding a key alone does not permit manufacturing.
- The current local production build and TypeScript check pass using existing local environment files. The build warns about broad dynamic filesystem tracing in the localhost-only sandbox adapter. This is a packaging/size concern, not a compilation error; Vercel size/runtime compatibility is still unverified.
- The focused Artelo/print/environment/status regression run passes 25/25 tests, including mapping revocation/expiry during uploads. The full suite passes 435/436: the unrelated `gallery FAQ uses the existing sizePrices and has no independent numeric prices` test expects the old inline FAQ implementation rather than the current shared FAQ helper. This was reported, not changed as part of the Artelo work.
- Effective local configuration has no Artelo API key, integration ID or ICC profile path; fulfillment permission and manufacturing/status/print-worker switches are disabled. Local tests use in-memory storage/database fixtures and intercepted supplier responses only.
- The working tree includes substantial uncommitted storefront changes and untracked artwork assets. A GitHub deployment would use the older committed version, not the current local storefront. Review and publish intended changes separately; do not commit local credentials or private state.

### Missing hosted configuration, by feature

These are not all build prerequisites. The marketing storefront can be built separately from enabling its integrations.

| Feature | Configuration still absent from the Vercel project |
| --- | --- |
| Hosted origin/environment | `APP_ENV`, HTTPS `APP_URL` (and matching `APP_ORIGIN` where used) |
| Private galleries and admin authentication | `SUPABASE_ENV`, `SUPABASE_URL`, server-only `SUPABASE_SECRET_KEY` or `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SESSION_HMAC_SECRET`; appropriate admin allowlists; production-project isolation declaration |
| Artwork generation | `OPENAI_API_KEY`, matching `OPENAI_ENV`, explicit generation permission, confirmed model pricing/rates and budgets; approved database templates and a separately hosted worker |
| Checkout | Environment-appropriate Stripe secret/publishable keys, webhook secret, both configured shipping-rate IDs, migrated/approved catalog, shipping and supplier mappings; production payment permission stays disabled |
| Later Artelo operation | `ARTELO_INTEGRATION_ID`; worker-host Adobe RGB profile path; independent PDF/API and physical QA approvals. Signed status ingress additionally requires `ARTELO_WEBHOOK_SECRET` and a separately approved status-sync setup |

Apply and verify the intended environment's migrations and private storage before enabling customer workflows. Never copy development credentials indiscriminately into Production/Preview. A Vercel storefront deployment does not host the persistent generation/print worker loops; they need a separate supervised worker host. Run-once workers need an explicit scheduler/endpoint design, not just an npm command entered as a Vercel cron path.

For the current local-only stage, keep `FULFILLMENT_MODE=mock`, `PRODUCTION_FULFILLMENT_ENABLED=false`, `ARTELO_MODE=off`, `ARTELO_API_PDF_CONFIRMED=false`, `ARTELO_PHYSICAL_QA_APPROVED=false`, `ARTELO_STATUS_SYNC_ENABLED=false` and `PRINT_WORKER_ENABLED=false`. Do not enable them merely to test that the API key was saved.

## Real local read-only Artelo validation — 2026-12-13

### Secret handling and permitted API surface

The owner's Vercel Development variables were pulled using the Vercel CLI into a new `.env.artelo-vercel-development.local`, not into `.env` or `.env.local`. The new file is Git-ignored and has owner-only `0600` permissions. Existing secrets were not overwritten. The diagnostic reads existing process/local configuration first and uses the pulled variables only to fill missing names. Neither the key nor Vercel login credentials belong in this document, frontend code, reports or Git.

`createArteloValidationClient()` in `artelo.mjs` reuses the established authenticated transport, error type, timeout and redirect policy. It permits only these fixed endpoints, with separate explicit local-development permission checked on every call:

- `GET /authentication/check`
- `GET /catalog/get`
- `POST /catalog/get-costs` — product-cost lookup, not a catalog mutation
- `POST /orders/price-check` — documented estimate **without creating an order**

It exposes no order creation, upload, product-set write, fulfillment, cancellation, webhook registration or arbitrary URL method. Existing manufacturing and status-sync gates were not relaxed. The explicit local diagnostic is `node scripts/validate-artelo.mjs --allow-read-only`; it refuses deployed/nondevelopment environments or enabled fulfillment. Non-opted-in execution makes no provider request. Authentication/rate/network failures stop validation instead of being mislabeled as unsupported configurations. Retry-After is retained; no automatic retry/order fallback occurs.

### Authentication and catalog results

At **2026-12-13 08:53:51 UTC**, the server-side Development key successfully authenticated (`success: true`). The real catalog returned **20 product families**: Individual Art Print; sets of 2/3/4/5/6/8/9/10/12/15 prints; Brighton/Bristol/Camden/Hudson/Kent/Warwick/Windsor/York; and Picture Frame. The catalog list returns family IDs/names, not a complete SKU/options inventory. Specific options were therefore checked through the documented product schema and real pricing requests, not inferred from family names.

All **24 candidate framed combinations** were accepted by real non-creating price checks: sizes **9 × 12, 12 × 16, 18 × 24**, each with these standard frames:

| Existing frame option | Artelo candidate `frameColor` | Pricing style/material |
| --- | --- | --- |
| Natural oak (`oak`) | `NaturalOak` | `Oak` |
| Black oak (`black`) | `BlackOak` | `Oak` |
| White oak (`white`) | `WhiteOak` | `Oak` |
| Dark oak (`dark`) | `WalnutOak` | `Oak` |
| White metal (`metal-white`) | `WhiteMetal` | `Metal` |
| Black metal (`metal-black`) | `BlackMetal` | `Metal` |
| Silver metal (`metal-silver`) | `SilverMetal` | `Metal` |
| Gold metal (`metal-gold`) | `GoldMetal` | `Metal` |

Common quote options: `IndividualArtPrint`, `orientation=Vertical`, `paperType=ArchivalMatteFineArt`, `includeMats=true`, `includeFramingService=true`, `includeHangingPins=false`, `packagingType=Standard`, quantity 1. API size identifiers are `x9x12`, `x12x16`, `x18x24`.

The literal legacy database paper label **`230 gsm archival matte` was rejected with HTTP 400** as an API `paperType`. The documented enum **`ArchivalMatteFineArt` was accepted**. Artelo's fine-art paper comparison identifies Archival Matte as 230 gsm. This is a validated candidate translation, not a database/catalog mutation. Likewise, `dark` → `WalnutOak` is a candidate: finish appearance still needs owner/sample approval. No tested size/color/material candidate was rejected. Price acceptance is not inventory assurance, artwork acceptance, physical QA or approved manufacturing mapping.

### Actual API-returned cost estimates (USD)

These are real pricing responses, **not incurred charges or final invoice amounts**. Tax was estimated for the synthetic address “API Validation Only, 100 Main St, Miami FL 33101, US”; no customer address or artwork was sent. The price-check schema requires one design, so the estimate uses a non-resolving `example.invalid` placeholder, not a real upload. No real or test order was created.

All eight finishes, including both standard materials, returned identical amounts within each size:

| Size | Assembled production | US shipping | US sales tax (sample FL destination) | Holiday fee | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| 9 × 12 | 26.09 | 6.9405 | 1.98 | 0.35 | 35.3605 |
| 12 × 16 | 32.73 | 7.8435 | 2.43 | 0.35 | 43.3535 |
| 18 × 24 | 49.49 | 8.8935 | 3.50 | 0.35 | 62.2335 |

Packaging, branding, gift message, wholesale discount, GST, HST and PST were each zero for this scenario. Preserve fractional-cent response precision for audit; displayed two-decimal estimates are $35.36/$43.35/$62.23, not promises of final settlement rounding. Shipping/taxes/discounts/surcharges can differ by destination, quantity, options, account and time. The country-only product-cost endpoint omits tax and the holiday fee; do not treat its production+shipping sum as an all-in cost.

The API aggregates production rather than returning invoice-level printing/framing line items. Additional real requests varied frame-only/printing/assembly options to compare components:

| Size | Standalone full-size unframed print | Frame + mat only | Print + frame + mat, unassembled | Assembly option delta | Assembled production |
| --- | ---: | ---: | ---: | ---: | ---: |
| 9 × 12 | 5.93 | 16.23 | 19.77 | 6.32 | 26.09 |
| 12 × 16 | 7.82 | 20.31 | 25.62 | 7.11 | 32.73 |
| 18 × 24 | 14.65 | 28.88 | 41.58 | 7.91 | 49.49 |

Oak and metal costs matched in each request. The assembly delta is the observed difference when `includeFramingService` changes from false to true for the same product. The matted-print addition, derived from unassembled minus frame-only production, is $3.54/$5.31/$12.70. These are configuration differences, not independently itemized supplier invoice fees. **Do not add the standalone full-size print to frame-only plus assembly:** matted artwork has a smaller print area and the separate configurations do not share an additive price model.

The read-only development database check found **24 variants with unknown/null production costs, zero supplier mappings, and no supplier shipping-cost assumptions**. A numeric actual-versus-assumed supplier cost discrepancy cannot be calculated from absent values; unknown is not zero. Nothing was written back or marked verified.

The current development customer shipping policy is **$6.95**, free at the **$99** threshold. This is customer revenue, not a supplier cost assumption. Compared with single-unit supplier shipping, the 9 × 12 quote is $0.0095 below that charge; 12 × 16 is $0.8935 above it. At the unchanged $139 retail price, a single 18 × 24 qualifies for free customer shipping while Artelo quotes $8.8935 shipping. Tax and the $0.35 holiday fee are additional supplier costs. Retail prices remain $69/$89/$139; neither prices nor customer shipping policy were changed.

The credential-free detailed report is saved privately to `.local/artelo-readonly-validation.json`. No secret response headers, environment values, customer records or key material are persisted in it.

### Print requirements versus the current pipeline

The official printing file guide confirms JPG/PNG/TIFF/PDF (PDF recommended), flattened artwork, **750 MB maximum**, **150 DPI minimum / 300 DPI recommended**, **Adobe RGB (1998)** for RGB (GRACoL2006_Coated1v2 for CMYK), **1/8-inch bleed on all sides**, critical details **1/4 inch inside trim**, and **no crop marks**. API exact placement coordinates are at 300 DPI. These are documentary requirements, not proof this account's upload API accepted a particular PDF.

The existing renderer exports a flattened RGB PDF with embedded ICC profile, 300-PPI output, 0.125-inch bleed, 0.25-inch safe margin and bounded file size. Existing tests check dimensions, PDF boxes, flattening, checksums and color conversion:

| Nominal trim | Trim pixels at 300 PPI | Canvas pixels with bleed |
| --- | --- | --- |
| 9 × 12 | 2700 × 3600 | 2775 × 3675 |
| 12 × 16 | 3600 × 4800 | 3675 × 4875 |
| 18 × 24 | 5400 × 7200 | 5475 × 7275 |

**Matted geometry is a release blocker.** Artelo's standard 9 × 12 / 12 × 16 / 18 × 24 frames have nominal mat openings **6 × 8 / 8.5 × 11 / 16 × 20**, with about 1/8-inch opening overlap. Artelo's guide specifically calls for artwork sized to the smaller opening rather than the outer frame; for example, a 12 × 16 frame matted to 8.5 × 11 needs 8.5 × 11 artwork. The current pipeline assumes full-trim, upright 3:4 art. Two of these openings are not 3:4. Full-size canvas overrides cannot simply be declared compatible with these matted quotes. Resolve the intended physical configuration, crop/placement and mapping first; do not silently crop or change the purchased composition or customer UI.

The local genuine Adobe RGB ICC profile is not configured. Existing test profiles validate processing but cannot substitute for the production profile. Typical 1152 × 1536 source art has only 128/96/64 native PPI at the three full-trim sizes; resampling to 300 PPI does not restore detail. Account-specific PDF import, file limits/placement at actual upload, color handling and physical samples remain untested. No file was uploaded during this validation.

### Code quality and next approval boundary

The stale FAQ test was corrected to exercise the existing shared seven-question `storefrontFaq()` and dynamic shipping text/fallback, rather than expecting the removed inline size-price FAQ. No UI source or retail price was changed by this correction. New isolated tests cover the local-only API permission, exact allowed endpoints, rechecked permission, secret precedence, schema failures, 24-variant coverage and non-mutating behavior. Automated regression runs use fake provider responses; real validation runs require the explicit local CLI opt-in.

Final checks: **441/441 automated tests pass**, TypeScript passes, production build passes, and `git diff --check` passes. The pre-existing sandbox adapter's broad filesystem-tracing build warning remains; hosted packaging/runtime behavior has not been tested or deployed. An exact-key scan of **577 tracked/new diagnostic/public/build files** found zero matches. The pulled environment file remains ignored with `0600` permissions, and effective fulfillment permission plus production/PDF/physical-QA/status-sync/print-worker switches remain disabled.

Before any later order/upload validation: resolve physical mat/canvas compatibility and candidate finish approval, install the genuine ICC profile, record evidence-backed supplier identities/costs, and obtain separate authorization for API upload tests and eventual samples. Preserve the existing manual review, verified-payment and manufacturing gates. No orders, uploads, webhook registrations, database writes, verification changes, live-fulfillment activation, GitHub pushes or Vercel deployments were performed in this follow-up.

Sources: [authentication](https://www.artelo.com/artelo-api/documentation/authentication/check), [catalog](https://www.artelo.com/artelo-api/documentation/catalog/get), [product costs](https://www.artelo.com/artelo-api/documentation/catalog/get-costs), [non-creating price check](https://www.artelo.com/artelo-api/documentation/orders/price-check), [product input schema](https://www.artelo.com/artelo-api/documentation/orders/create), [paper specifications](https://www.artelo.com/fine-art-printing), [frame specifications](https://www.artelo.com/framing), [printing file guidelines](https://help.artelo.com/en/articles/11943177-artelo-printing-file-guidelines), [mat sizing](https://help.artelo.com/en/articles/11507398-mat-sizes-for-artelo-frames).

## MVP no-mat manufacturing validation — 2026-12-13

This phase supersedes the **selected manufacturing options** and **local ICC availability** in the earlier matted validation. It does not supersede the requirement for evidence-backed supplier mappings, artwork review, upload validation and physical approval.

### Exact selected API configuration

`artelo-manufacturing.mjs` centralizes all 24 combinations: `catalogProductId=IndividualArtPrint`, `paperType=ArchivalMatteFineArt`, `includeMats=false`, `includeHangingPins=true`, `includeFramingService=true`, `orientation=Vertical`, `packagingType=Standard`. Sizes are `x9x12`, `x12x16`, `x18x24`. The eight `frameColor` values remain NaturalOak, BlackOak, WhiteOak, WalnutOak, WhiteMetal, BlackMetal, SilverMetal and GoldMetal. **There is no documented `frameType=Standard` product input**: these non-Premium finish enums select Standard oak/metal; the country-cost endpoint instead uses `frameStyle=Oak` or `Metal`. Framing service means Artelo fits the print into the frame before shipment. No invented “Portrait” or “Ready-to-hang” enum is sent.

Every worker-created item uses the centralized builder, not arbitrary fields copied from a supplier mapping. Before exposing a file, and again before submission, the worker requires a current verified mapping with the exact selected configuration, correct full-trim canvas, no mat openings, and an explicitly reviewed finite nonnegative frame-lip measurement. Approval of an old matted/no-pin/premium/unassembled configuration is rejected as `supplier_configuration_mismatch`; missing overlap is `supplier_overlap_unverified`. No mapping or product variant was written or automatically approved. Stored historical product descriptions are not proof of the new manufacturing approval.

### Real updated quotes and savings

Authentication succeeded. The completed sweep started **2026-12-13T17:03:20.346Z** and accepted **24/24 MVP configurations and 24/24 prior configurations**, quantity one, USD, the same synthetic `API Validation Only / 100 Main St / Miami FL 33101 / US` destination. No customer data/artwork was sent; the required design still uses the non-resolving placeholder. The larger first sweep encountered HTTP 429; the diagnostic now paces calls and honors bounded Retry-After responses only on its four non-mutating methods. A successful complete report is preserved separately in `.local/artelo-mvp-validation.json`; the original report is unchanged.

All eight finishes share these costs. Exact supplier response precision is retained in the report; displayed values below do not promise settlement rounding:

| Size | MVP assembled production, incl. pins | Shipping | Florida sales tax | Holiday fee | MVP total | Prior with-mat/no-pin total | Production savings | Total savings |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 9 × 12 | 22.96 | 6.9405 | 1.79 | 0.35 | 32.0405 | 35.3605 | 3.13 | 3.32 |
| 12 × 16 | 28.21 | 7.8435 | 2.16 | 0.35 | 38.5635 | 43.3535 | 4.52 | 4.79 |
| 18 × 24 | 43.32 | 8.8935 | 3.13 | 0.35 | 55.6935 | 62.2335 | 6.17 | 6.54 |

The concurrently re-quoted prior production amounts remain 26.09/32.73/49.49, matching the historical report; this comparison did not show price drift. Shipping is unchanged. Packaging, branding, gift message, GST/HST/PST and wholesale discount are zero for this scenario. Tax decreases account for the extra total savings above production savings. These remain supplier **estimates**, not invoices, physical approval or a fixed fulfillment cost.

Additional country-cost requests isolate options for both materials:

| Size | No-mat framed print, unassembled with pins | Assembly option delta | Pin option delta | Mat-removal savings with pins unchanged | Standalone full-size unframed print | Frame-only with pins |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 9 × 12 | 16.64 | 6.32 | 1.58 | 4.71 | 5.93 | 13.10 |
| 12 × 16 | 21.10 | 7.11 | 1.58 | 6.10 | 7.82 | 15.79 |
| 18 × 24 | 35.42 | 7.90 | 1.58 | 7.75 | 14.65 | 22.71 |

Assembly and pin amounts are **measured differences between otherwise identical options**, not separately invoiced lines; do not add them again to assembled production. Mat removal alone saves 4.71/6.10/7.75, offset by the newly selected 1.58 pins, yielding the net production savings above. Separate print-only/frame-only configurations still do not add up to the supplier's aggregate framed-print production price; the API does not explain an invoice-level printing allocation. Do not interpret the residual as another fee or infer artwork canvas dimensions from price arithmetic.

**Dashboard cross-check:** every 12 × 16 finish returns **28.21 production**, exactly matching the user-supplied dashboard estimate. API shipping **7.8435** rounds to dashboard **7.84**; the 0.0035 difference is display precision, not a meaningful discrepancy. The dashboard's selected options were not independently inspected, but these figures match the new no-mat/pins/assembled API inputs. Taxes and the holiday fee are outside that production+shipping subtotal.

`artelo-costs.mjs` validates each real quote's production, variable shipping, all documented taxes, packaging/branding/gift/holiday fees, discount and total, preserving fractional cents. It rejects invalid/missing amounts and unexplained totals rather than assuming an all-in fixed amount. This estimate parser does not treat quote results as actual financial ledger entries. Existing evidence-mapped actual-order finance reconciliation and unknown cost assumptions remain separate. Development still has 24 null production-cost assumptions and zero supplier mappings. Customer retail prices **69/89/139**, shipping **6.95**, and free-shipping threshold **99** were not changed.

### Print pipeline and genuine ICC validation

No mats removes the earlier mat-opening aspect-ratio mismatch: all three **nominal trim sizes are 3:4**. The purchased upright master is resized proportionally with **non-generative Lanczos3**, without cropping, added decorative borders, generative detail or pet alteration. Bleed copies edge pixels outside trim. Target trim/canvas dimensions remain:

| Size | 300-PPI trim | Canvas with 0.125-inch bleed |
| --- | --- | --- |
| 9 × 12 | 2700 × 3600 | 2775 × 3675 |
| 12 × 16 | 3600 × 4800 | 3675 × 4875 |
| 18 × 24 | 5400 × 7200 | 5475 × 7275 |

Public guidance confirms 0.125-inch bleed, critical details at least 0.25 inches inside trim, no crop marks, flattened RGB PDF preferred and 750 MB maximum. At 300 PPI each bleed edge is 37.5 pixels; the raster uses 37/38 pixels while PDF trim boxes remain symmetric. Standard-frame cross-section widths are **not** frame overlap measurements. No precise no-mat lip dimension was found in public docs; confirm it with Artelo/physical evidence and review important edge content, without silently changing the purchased composition. Removing mats does not mean every trim-edge pixel is visible under the frame.

The genuine Apple-installed **Adobe RGB (1998)** profile was found and successfully validated at `/System/Library/ColorSync/Profiles/AdobeRGB1998.icc` (560 bytes; SHA-256 `304f569a83c1e5eddaddac54e99ed03339333db013738bb499ab64f049887e28`). On macOS the loader now uses this only if no explicit `ARTELO_ADOBE_RGB_ICC_PATH` is set; other worker hosts still require the mounted genuine profile. No existing environment secret was overwritten, no profile is redistributed, and no worker was started.

Sharp/LittleCMS **converts source-profile pixel values** before embedding the destination Adobe profile; it does not merely relabel pixels. Synthetic four-quadrant landmark tests used the real installed profile, rendered all three sizes, and converted output back to sRGB to check landmark locations and color appearance within encoding tolerance. The validator checks exact raster dimensions, 300-DPI JPEG metadata, complete decoding, ICC byte identity, PDF page/trim/bleed boxes, flattening, checksum and file size. Processing version is now `goodcompany-pdf-v2` so previous cached files lacking validated density cannot silently pass as current files.

These are **technical/local tests, not physical color or likeness approval**. Typical 1152 × 1536 source artwork remains only **128/96/64 native PPI**. It is flagged `low_native_detail`; 150–299 native PPI is flagged below the recommended native detail level. Upscaled 300-PPI dimensions alone do not prove adequate detail. Every order still needs identity/native-detail/safe-area/edge review of the exact purchased master and output; unsuitable art must stay held. Real supplier PDF import, placement preview, paper-specific proofing, print sharpness/color and sample quality remain untested.

### Approval boundary and validation

The existing paid-live-order gates, manual print review, current supplier approvals, stable integration/order identity, durable leases, upload claims, pre-send submission marker and exact-ID duplicate reconciliation remain. Pricing never sets manufacturing-ready status. Live fulfillment, print workers and production/PDF/physical-QA switches remain disabled. Any later artwork upload or physical order requires separate explicit authorization; this phase creates no orders (including test orders), uploads no artwork, changes no retail/shipping/UI, and performs no GitHub push or Vercel deployment.

Final validation: **448/448 full-suite tests passed**, including isolated manufacturing/quote/safety tests and all three real local Adobe-profile renderings; **TypeScript, production build and diff whitespace checks passed**. The newly introduced profile-tracing warning was eliminated by explicitly treating the externally mounted profile as a runtime dependency; only the pre-existing sandbox filesystem-tracing warning remains. An exact-key scan of **549 tracked/new diagnostic/public/build files** found no matches; **10 build traces** contained no private environment/local/project entries. The pulled credential file remains ignored and `0600`, and effective fulfillment plus all production/PDF/QA/status/print-worker switches remain disabled. Hosted runtime/profile provisioning and physical manufacturing are still outside this validation.