# First real Boop Artelo API test — 2026-12-13

## Initial result: stopped after upload validation; no order created

The owner authorized one non-customer, Ignored Artelo API test order, with no live fulfillment, paid orders, deployment or GitHub push. The exact PDF uploaded successfully, but Artelo's processed dimensions differed from the validated PDF raster. The run stopped before price-check or order creation. No safeguard was disabled to continue.

### Inspect the actual local files

- [Original non-customer Boop artwork](../.local/artelo-boop-test/BOOP-ORIGINAL.png)
- [Actual print-ready PDF — GOODCOMPANY-TEST-BOOP-12x16.pdf](../.local/artelo-boop-test/GOODCOMPANY-TEST-BOOP-12x16.pdf)
- [Safe-area proof extracted from that exact PDF](../.local/artelo-boop-test/BOOP-SAFE-AREA-PROOF.png)
- [Detailed actual results](../.local/artelo-boop-test/results.json)
- [Narrowly scoped test-only approval](../.local/artelo-boop-test/test-only-approval.json)

Files are local, Git-ignored and owner-only; no print input or customer artwork was modified. Proof red lines mark trim and dashed blue lines mark the 0.25-inch safe area. These marks are **not** in the PDF.

## Artwork and file validation

The existing public Boop sample is a reencoded copy of the fixed Dalmatian Boop reference. Its decoded pixels were compared exactly with the reference, proving non-customer provenance without reading customer galleries or generating new artwork.

| Property | Actual result |
| --- | --- |
| Original artwork | 1086 × 1448 pixels, upright 3:4 PNG, opaque, sRGB |
| Original file size | 2,662,218 bytes (2.66 MB) |
| Native resolution at 12 × 16 | 90.5 PPI |
| Resampling | Existing `renderPrintFile()` Lanczos3 pipeline, 3.314917× upscale |
| Trim raster | 3600 × 4800 pixels |
| Final PDF raster including bleed | 3675 × 4875 pixels, 300 PPI |
| PDF page | 12.25 × 16.25 inches (882 × 1170 points) |
| Trim box | 12 × 16 inches (9-point bleed inset on each edge) |
| Bleed | 0.125 inches each edge, copied edge pixels; 37/38 raster-pixel allocation |
| Safe margin | 0.25 inches inside trim, 75 pixels |
| Final file size | 4,720,525 bytes (4.72 MB / 4.50 MiB) |
| Color | LittleCMS-converted Adobe RGB (1998); genuine 560-byte ICC embedded in the JPEG and PDF ICCBased color space |
| PDF | Single flattened RGB image; no crop marks; pipeline structural, geometry, density, color-profile and full-decode validation passed |
| Quality warning | `low_native_detail`; 300-PPI resampling does not restore native detail |

PDF SHA-256: `146bf4b351d7a94bdfc25de8904851893753301b50395c8483b4f59530512eb7`.

Original PNG SHA-256: `3ac7a45e90310d15761ebf103a052e2d5d62d56a83ef91a261b66b085accf6d9`.

ICC SHA-256: `304f569a83c1e5eddaddac54e99ed03339333db013738bb499ab64f049887e28`.

### Composition review

No additional crop, stretch, added paper border or generative detail was applied. The original extreme nose-first close-up and bottom muzzle/body crop remain intact. Both eyes and the central nose are within the quarter-inch safe rectangle. Outer ears and lower body intentionally approach the trim; edge content can be concealed by a frame lip. The exact physical lip is unverified, so this is **not physical manufacturing or sharpness/color QA approval**. The original light background is retained.

## Scoped approval and actual API actions

The local approval is bound to this PDF hash, filename, exact configuration, quantity one, one stable client reference, an expiration, `isTestOrder: true`, `dangerouslySkipDPICheck: false`, and explicit `liveProductionApproved: false` / `physicalQaApproved: false`. No product variant, supplier mapping, customer order, payment record or global production approval was written. The existing paid/live worker gates remain unchanged.

Selected configuration: `IndividualArtPrint`, `x12x16`, `NaturalOak` (standard natural oak), `ArchivalMatteFineArt`, `includeMats: false`, `includeHangingPins: true`, `includeFramingService: true`, `orientation: Vertical`, `packagingType: Standard`.

The intended one-time client order reference is `GC-TEST-BOOP-146bf4b351d7a94b`. This is **not an Artelo order ID**; it was never submitted.

1. Real server-side Artelo authentication succeeded. No key was printed or copied to frontend/report files.
2. The exact PDF was placed temporarily in the private development artworks bucket. A short-lived HTTPS fetch returned identical SHA-256 bytes before Artelo was contacted.
3. `POST /uploads/files/create` sent that URL with name **GOODCOMPANY-TEST-BOOP-12x16.pdf**, omitting `parentFolderId` as documented for the root Uploads folder.
4. Actual upload ID: **aa1fa60c-3f05-499e-b373-1497a1764bf5**.
5. Bounded GET-only upload processing checks reached **Success**, fileType **PDF**, size **4,720,525 bytes**, but Artelo reported **3676 × 4876 pixels**. The documented upload ID is the image reference, but it was not used for an order because validation failed.
6. The exact-dimension check failed. The scoped approval was revoked. No retry upload, DPI override, order create, production action or status-changing API request followed.
7. The temporary private source object was removed after Artelo reported Success. The uploaded Artelo library asset and local original/PDF remain available for inspection.

The API root-library insertion and successful processing are confirmed. **Dashboard visibility is not independently verified**: the agent's shared browser is not authenticated to the Artelo app. The owner can inspect the root Uploads library for the exact filename/ID. No sign-in credentials were requested or handled.

## Order and costs

- **Artelo order ID:** none; no order creation request sent.
- **Ignored order status:** not verified; no order exists from this run.
- **Current test-specific estimate:** not requested after validation failed.
- **Prior read-only estimate for the same product, synthetic Miami FL 33101 destination:** production $28.21, shipping $7.8435, Florida tax $2.16, holiday fee $0.35, total $38.5635 (display $38.56). This is the earlier documented estimate, **not a fresh quote for this upload and not an incurred charge**.

## Next boundary

Investigate Artelo's PDF rasterization/page rounding and whether the one-pixel difference is expected before authorizing any continuation. Preserve this upload rather than uploading again. Reconcile the existing ID with GET-only requests; validate placement and physical dimensions against documented PDF import behavior. Do not silently accept the changed raster dimensions or reset attempt records. A later continuation requires explicit authorization and renewed exact test-only approval; no live/physical approval follows from an Ignored API order.

## Automated verification

17 focused test-order, read-only API and fulfillment-safety tests passed before the external upload; the final run passes 18/18, including a regression that blocks quotes/orders on the actual 3676 × 4876 dimension mismatch. Tests cover rejection of production/deployed contexts, test flags, wrong file hash/origin/configuration, repeated/ambiguous writes and revoked permissions; existing live-worker mapping/overlap safeguards are unchanged. TypeScript, file diagnostics and diff whitespace checks pass. A final exact-key scan of the new source, report and local approval/result files passes; credentials and local PDFs are Git-ignored, PDF permissions are 0600, and effective live fulfillment remains false. Local PDF validation passed again on the real ICC profile. No deployment, GitHub commit/push or live fulfillment activation occurred.

References: [Upload an image](https://www.artelo.com/artelo-api/documentation/uploads/files/create), [Get an upload](https://www.artelo.com/artelo-api/documentation/uploads/files/get-by-id), [Create an order](https://www.artelo.com/artelo-api/documentation/orders/create).

## Follow-up: existing upload validated; quote and payload for review only

The initial stop above is retained as historical evidence. The authorized follow-up reused **aa1fa60c-3f05-499e-b373-1497a1764bf5**; it did not upload another file, regenerate artwork, reset attempts, revive the revoked create-order approval, or submit any order.

### Independent discrepancy investigation

- macOS CoreGraphics `CGPDFDocument`, independently of the generator, confirms one upright page with MediaBox and BleedBox **[0, 0, 882, 1170] points**, TrimBox **[9, 9, 873, 1161] points**, and rotation zero.
- At 300 PPI, 882 × 300 / 72 = **3675 pixels** and 1170 × 300 / 72 = **4875 pixels**. The page is exactly **12.25 × 16.25 inches**; trim remains **12 × 16 inches**, 3:4.
- The embedded JPEG is exactly **3675 × 4875**, density **300**, with the genuine Adobe RGB ICC. The unchanged strict local validator passed again.
- Artelo still reports **Success / PDF / 3676 × 4876 / 4,720,525 bytes**. Downloading its original PDF produced **byte-for-byte identical** bytes and the same SHA-256 as the local PDF above.
- This isolates the extra pixel to supplier processed-PDF metadata, consistent with rasterization boundary rounding—not an incorrect PDF page or raster. Artelo's internal rasterizer is not exposed, so its implementation is not independently confirmed.
- The authenticated Artelo root Uploads library was independently checked and displayed **one file**, with the exact requested filename.

### Narrow tolerance and integrity

[Supplier dimension validation](../artelo.mjs) now accepts independently **±1 pixel per dimension only for Artelo-processed PDFs** with Success status and valid integer dimensions. Non-PDF rasters remain exact; missing/invalid types, invalid dimensions, unsuccessful processing, and discrepancies greater than one pixel fail closed. No tolerance was added to [local print validation](../print-renderer.mjs).

Placement remains **x=0, y=0, rotation=0, width=3675, height=4875**—not Artelo's rounded metadata dimensions. No artwork resize, crop, stretch or regeneration was performed. The original hash, ICC, bleed, safe-area proof and artwork composition remain unchanged. The native **90.5 PPI / low_native_detail** warning and unverified physical frame lip remain; this is not physical QA approval.

The [review-only client](../scripts/review-artelo-boop.mjs) can GET this existing upload, verify exact original bytes, obtain a non-creating price estimate, and save a payload. It exposes no upload or order-submission method, uses separate expiring review permission, and cannot restore the revoked original approval.

### Fresh estimate and prepared payload

Fresh quote obtained **2026-12-13 23:07:39 UTC**, using the exact existing upload and manufacturing configuration, for the **synthetic API-test Miami FL 33101 US destination**:

| Component | USD |
| --- | ---: |
| Production | 28.21 |
| Shipping | 7.8435 |
| US sales tax | 2.16 |
| Holiday fee | 0.35 |
| Other fees / discounts | 0 |
| **Estimate total** | **38.5635** |

This is a fresh **estimate**, not an incurred charge or final invoice. Display-rounded total is **$38.56**; supplier fractional-cent precision is retained in the result.

- [Prepared order request for review](../.local/artelo-boop-test/order-request-review.json)
- [Revalidation evidence and fresh quote](../.local/artelo-boop-test/upload-review-results.json)
- [Separate review-only permission](../.local/artelo-boop-test/upload-review-permission.json)
- [Independent CoreGraphics inspection](../scripts/inspect-print-pdf.swift)
- [Dimension and integrity regressions](../test/artelo-pdf-dimensions.test.mjs)

The payload retains `isTestOrder: true`, `dangerouslySkipDPICheck: false`, one 12 × 16 standard NaturalOak ArchivalMatteFineArt print, no mat, pins, assembly, Vertical orientation and Standard packaging. Its stable client reference remains **GC-TEST-BOOP-146bf4b351d7a94b**, not an Artelo order ID. **No order was submitted, no Ignored order exists, live fulfillment remains disabled, and no deployment or push occurred.**

Focused follow-up regressions passed **24/24**, covering exact/±1/>1 PDF comparisons, strict non-PDF comparisons, local raster/page/ICC/integrity checks, separate review permissions, exact hash binding, original placement, and existing live-worker safeguards. Order creation requires a separate explicit authorization; this prepared payload is review-only.

Final full unit suite: **460/460 passed, zero skipped**. TypeScript, changed-file diagnostics and diff whitespace checks passed. Exact private-key scanning found zero matches across the ten changed source/report/permission files checked. Effective environment is development and live fulfillment remains false. The actual print PDF and revoked initial approval remain unchanged.

## Authorized one-order continuation: Ignored test created and verified

The owner subsequently explicitly approved **exactly one Artelo API test order**, using the existing upload and synthetic Miami address, with reference **GOODCOMPANY-TEST-001**. This supersedes only the earlier review-only boundary, not any live-production or physical-QA safeguard. A new independent approval was used; the revoked original upload-run approval was not revived.

| Verification | Actual result |
| --- | --- |
| Artelo order ID | **d59911e5-592a-46d8-8b8e-3b18d67fee35** |
| Reference | **GOODCOMPANY-TEST-001** |
| Outgoing wire body | Explicit **isTestOrder: true**, **dangerouslySkipDPICheck: false** |
| Create response | **Ignored** |
| Independent GET retrieval | **Ignored**; productionStatus **Ignored** |
| Shipping | **Shipping Pending**, empty shipments array; dashboard **No shipments yet** |
| Configuration | Quantity 1; 12 × 16; NaturalOak / standard Oak; ArchivalMatteFineArt; Vertical; Standard packaging; no mat; hanging pins and assembly included |
| Artwork | Existing upload **aa1fa60c-3f05-499e-b373-1497a1764bf5**, unchanged PDF hash and original 3675 × 4875 placement |
| Dashboard artwork | Product preview independently shows the nose-first Dalmatian Boop artwork in Natural Standard Oak with no mat |
| Duplicate check | 0 exact reference matches before submission; exactly 1 afterward, matching the returned Artelo ID |
| Billing | Current Billing charge history **No data found / 0-0 of 0**; wallet **$0.00**, no payment methods, auto-fund disabled |
| Emails | Synthetic address has no email or phone; application communications/worker were not invoked |

**Direct dashboard link:** [GOODCOMPANY-TEST-001 in Artelo](https://www.artelo.com/app/orders/d59911e5-592a-46d8-8b8e-3b18d67fee35). Sign into the same Artelo account. Alternatively open **Orders**, search **GOODCOMPANY-TEST-001**, open the order, then **Expand product preview** to inspect its artwork. Do not edit the order or send it to production.

### No billing, manufacturing or shipping initiated

Artelo's [documented test-order contract](https://www.artelo.com/artelo-api/documentation/orders/get) explicitly states test orders are Ignored and are not billed, sent to production or shipped. This run's outgoing test flag, create/GET Ignored statuses, productionStatus Ignored, empty shipments, and current empty Billing charge history independently support that contract. Dashboard production progress remains Processing **0/1**, Printing **0/1**, Cutting **0/1**, without a completed Paid milestone.

The order response/dashboard displays production/shipping/tax cost values. These are **not evidence of a charged test order**. No card/wallet charge appears in the current charge history. This is a point-in-time Artelo verification, not an external bank audit or physical print QA.

### Durable duplicate prevention

The [isolated submission script](../scripts/submit-artelo-approved-test.mjs) has no upload, production or email methods. It validates the **serialized outgoing body** before persistence and again immediately before transmission, aborting on missing/false test flags, DPI bypass, unexpected reference/address/item/configuration or unverified original PDF.

Before its sole POST, it uses exclusive-create **wx** and filesystem **sync** to durably record the attempt. Existing attempt files block re-execution before any API access; concurrent contenders cannot both acquire the file. In-memory attempt tracking blocks repeats and ambiguous failures, with **zero automatic write retries**. Artelo separately requires this stable reference to be unique within the integration. The original attempt and new consumed approval must not be deleted/reset to retry.

### Saved actual evidence

- [Actual test results, dashboard checks and duplicate protection](../.local/artelo-boop-test/approved-test-results.json)
- [Exact outgoing API order payload](../.local/artelo-boop-test/approved-outgoing-order.json)
- [Durable submission attempt and serialized wire-body hash](../.local/artelo-boop-test/approved-submission-attempt.json)
- [Actual create response](../.local/artelo-boop-test/approved-create-response.json)
- [Independent retrieved order](../.local/artelo-boop-test/approved-retrieved-order.json)
- [Consumed one-order approval](../.local/artelo-boop-test/approved-existing-test-permission.json)
- [One-shot safety regressions](../test/artelo-approved-existing-test.test.mjs)

Exactly **one test-order create** was attempted and succeeded. No duplicate artwork upload, real order, DPI bypass, customer email, live-fulfillment activation, deployment or GitHub push occurred. The original artwork and strict local PDF validation remain unchanged.

Re-execution was explicitly tested: it returned **stopped_no_retry / durable_attempt_exists_no_resubmission** before any API access; no second POST was sent. The new one-order approval is now **consumed and revoked**. Final full unit suite **464/464 passed, zero skipped**; TypeScript, changed-file diagnostics, diff whitespace and exact-private-key scan (9 source/evidence files, zero matches) passed. The saved serialized wire-body hash was independently checked and matches; its test flag is true and DPI skip flag false. Live fulfillment remains disabled.