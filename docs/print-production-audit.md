# Print production audit — 2026-12-15

## Verdict

**Technical export configuration conforms; all-artwork physical production approval is NOT established.** Do not release artwork solely because the PDF contains a 300-PPI raster. None of this audit enables manufacturing, changes approvals, uploads artwork, places orders, writes to Supabase or deploys the application.

Scope: current rendering/fulfillment code, eight public storefront display samples rendered at three sizes (24 in-memory PDFs), genuine local Adobe RGB conversion, and isolated order-mapping/upload regressions. Private purchased masters and their per-order approval records were not enumerated. Display samples are not substitutes for purchased masters. Consequently, this audit cannot certify every customer artwork.

## Current supplier requirements

Artelo's [printing file guidelines](https://help.artelo.com/en/articles/11943177-artelo-printing-file-guidelines), [preparing designs](https://www.artelo.com/artelo-api/documentation/preparing-your-designs), [upload creation](https://www.artelo.com/artelo-api/documentation/uploads/files/create), [processed upload schema](https://www.artelo.com/artelo-api/documentation/uploads/files/get-by-id), [fine-art papers](https://www.artelo.com/fine-art-printing) and [frame specifications](https://www.artelo.com/framing) were reread on 2026-12-15. These are public requirements, not a new authenticated SKU/inventory check.

- JPG/PNG/TIFF/PDF supported; flattened PDF recommended; maximum 750 MB.
- Minimum 150 PPI at print size; 300 PPI recommended. Supplier DPI checks cannot identify interpolated detail.
- RGB export: Adobe RGB (1998). CMYK alternative: GRACoL2006_Coated1v2; this pipeline uses RGB, not CMYK.
- Recommended bleed: 0.125 inches each side; file dimensions are trim + 0.25 inches in each axis. Critical content at least 0.25 inches inside trim. No crop marks needed.
- Exact order placement uses pixel coordinates at 300 DPI. Default supplier fit can crop; this implementation uses explicit full-canvas overrides.
- Archival Matte is a smooth, bright-white 230-gsm archival fine-art paper. Its product enum is `ArchivalMatteFineArt`.
- Public framing tables list 9 × 12, 12 × 16 and 18 × 24 in both standard oak and metal. Hangers are supplied with frames; hanging nails are an add-on. The payload explicitly includes hanging pins and assembly/framing service.

## Configuration and geometry

| Check | Result |
| --- | --- |
| Portrait aspect ratio | Exact 3:4 **trim/master**; bleed canvas intentionally has a different ratio |
| Output resolution | Exact 300 PPI in raster metadata and physical PDF placement |
| Paper / mat | `ArchivalMatteFineArt` / `includeMats=false` |
| Hanging / assembly | `includeHangingPins=true` / `includeFramingService=true` |
| Orientation / finishes | `Vertical`, all eight standard non-Premium oak/metal finishes, 24 size/finish combinations |
| PDF | One flattened high-quality 4:4:4 JPEG, PDF 1.4, embedded ICCBased Adobe RGB, exact Media/Bleed/Trim boxes, no separate overlays or crop marks |
| Color conversion | LittleCMS transforms pixel values, not profile relabeling; genuine Apple-installed Adobe profile validated locally |

| Trim inches | Trim pixels | Bleed canvas pixels | Safe-area dimensions, before any larger frame overlap |
| --- | --- | --- | --- |
| 9 × 12 | 2700 × 3600 | 2775 × 3675 | 8.5 × 11.5 inches |
| 12 × 16 | 3600 × 4800 | 3675 × 4875 | 11.5 × 15.5 inches |
| 18 × 24 | 5400 × 7200 | 5475 × 7275 | 17.5 × 23.5 inches |

Bleed is 37.5 raster pixels per edge at 300 PPI: the integer raster uses 37 top/left and 38 bottom/right, while the PDF has symmetric 9-point trim insets. This is at most half-pixel alignment error (0.00167 inches), not a change in trim dimensions. Lanczos3 scales the complete upright master without cropping or stretching. Copied outer pixels supply bleed; they do not invent image content. Inspect repeated edge texture and any visible seams on proofs. Safe-area coordinates are calculated, but semantic content such as eyes/signatures cannot be certified by geometry alone.

## Actual available sample diagnostics

The eight current public sample overrides in the storefront were decoded and rendered in memory using `scripts/audit-print-files.mjs --public-samples`. All 24 exports passed strict byte/geometry/ICC/full-decode checks. Output sizes were **1,129,010–11,378,569 bytes**, well below 750,000,000 bytes. The Ink file's alpha channel was fully opaque and accepted; genuinely transparent masters are rejected.

| Display sample | Source pixels | Native PPI at 9 × 12 / 12 × 16 / 18 × 24 |
| --- | --- | --- |
| Ink | 939 × 1252 | 104.33 / 78.25 / 52.17 |
| Study | 750 × 1000 | 83.33 / 62.50 / 41.67 |
| Rouge | 1107 × 1476 | 123 / 92.25 / 61.50 |
| Boop | 1086 × 1448 | 120.67 / 90.50 / 60.33 |
| Belly | 1086 × 1448 | 120.67 / 90.50 / 60.33 |
| Portrait | 1086 × 1448 | 120.67 / 90.50 / 60.33 |
| Martini | 1086 × 1448 | 120.67 / 90.50 / 60.33 |
| Bath | 1086 × 1448 | 120.67 / 90.50 / 60.33 |

**Every output has `low_native_detail`.** Typical 1152 × 1536 generated masters similarly yield 128 / 96 / 64 native PPI. For comparison, genuine 150-PPI sampling requires 1350 × 1800 / 1800 × 2400 / 2700 × 3600 pixels before bleed; genuine 300-PPI sampling requires the trim pixels above. Merely increasing pixel count does not satisfy these native-detail goals.

Provider-original dimensions, normalization canvas and print output are different quantities. Current normalization pads to 3:4 without enlarging the original image. Added blank/copied regions do not provide new detail. Print `sourcePpi` describes the master sampling grid, not the sharpness of the original pet photo, generated texture or previously resampled input. Lanczos3 does not recover fine fur/eye detail; compression and resampling can affect texture/edges. No subjective sharpness score or physical quality claim was assigned.

A screen inspection of Boop, Martini and Rouge found no obvious watermark or mockup layer. Boop has intentional bottom/side crops; Martini's table is naturally bottom-cropped; Rouge's leftmost tail approaches the left edge. Those observations do not approve frame coverage, prove all pixels watermark-free or certify customer likeness. Do not silently recrop purchased artwork to repair an edge problem.

## Safeguards verified and strengthened

- Exact purchased artwork/version, master/preview paths, variant, size, frame and trim geometry must match. Checksum and immutable version/spec/profile cache identity protect the production PDF. Same-version/same-size PDFs may be reused across finishes; frame-specific approval remains per order line.
- Added rejection when a version's master path aliases its preview or thumbnail. Rendering reads the master, never browser screenshots, framed mockups, CSS overlays or WebP preview URLs. A watermark already baked into a master is **not** automatically detected or removed; prompts plus visual review are not a deterministic watermark detector.
- Added distinct order-line checking so duplicate jobs cannot fulfill the line count while omitting another purchased line.
- Added authoritative `uploadStatus` reads for both new and cached uploads, including immediate-success creation responses. Success requires matching upload ID, PDF type, exact reported byte count and expected processed dimensions before order submission.
- Supplier PDF processing may report independently ±1 pixel per dimension; this existing tolerance now applies to the production worker too. Larger discrepancies hold the order. Local PDF dimensions remain exact; placement remains the original canvas, never enlarged to match supplier rounding. Metadata checks do not independently verify the supplier's downloadable file hash.
- Added valid positive-integer supplier byte limits and a 750-MB ceiling. Missing/null mapping limits fall back to the documented ceiling; they no longer accidentally reject files as zero or bypass validation via NaN. A verified account-specific smaller limit takes precedence.
- Current mapping dates, exact no-mat/paper/finish/pins/assembly options and finite measured frame overlap are rechecked before exposure and submission. Missing or stale approvals stay held.
- Genuine ICC profile installation is still required on non-macOS worker hosts. Local profile availability does not establish hosted provisioning or paper-specific soft proofing.

## Required release evidence

For **each exact purchased master, size and frame**, record an operator review with the PDF checksum, artwork version, native PPI, selected configuration and measured overlap. Existing approval stores an actor/reason audit, but does not enforce individual checklist attestations. Required review:

1. Compare uploaded pet photo, unmodified provider result, normalized master, purchased preview and exact PDF. Confirm identity and composition; identify padding or prior upscaling.
2. Evaluate at physical scale and close inspection: eyes/nose/fur, thin lines, halos/ringing, gradients, JPEG artifacts and edge-extension seams. At large sizes, inspect both normal viewing distance and close detail; do not rely on a zoomed browser thumbnail.
3. Confirm intentional crops and keep essential content within the 0.25-inch safe zone and the measured visible opening. No-mat does not mean zero frame overlap. A cross-section/frame-face width is not a lip measurement.
4. Inspect the full master/output for unwanted text, watermarks, preview badges, frame/mat/room mockups and decorative overlays. Reject contaminated artwork; do not introduce an automatic destructive removal step.
5. Soft proof with Artelo's paper-specific profile on a calibrated display, while retaining the required Adobe RGB export profile. Record matte-paper gamut/contrast changes and approve physical color, not raw RGB-number equality.
6. Obtain separately authorized proofs at all three sizes, covering detailed painterly and fine-line/graphic artwork, actual paper, assembly and hardware. Verify supplier preview/placement and physical trim/lip coverage. Larger-size native detail remains a release blocker without this evidence.

Historical non-creating quotes accepted all 24 options on 2026-12-13. The separately authorized Boop Ignored API test established one exact 12 × 16 PDF upload/order preview, **not physical manufacture**, and observed the documented-in-project one-pixel supplier metadata discrepancy. See [the prior test evidence](artelo-boop-api-test.md). No new provider calls were made in this audit.

## Validation

- 27 focused print/Artelo tests passed, including all three genuine Adobe-profile landmark renders, strict local geometry/ICC validation, processed-upload mismatch holds, exact placement under rounding, reused uploads, preview-master rejection and duplicate-line rejection.
- **646/646 full-suite tests passed; zero skipped.** TypeScript, production build, edited-file diagnostics and diff whitespace checks passed. The existing sandbox dynamic-filesystem tracing warning remains; hosted worker memory/profile/packaging are not certified by this local build.
- The offline diagnostic accepts explicit local master file paths as an alternative to `--public-samples`. It emits per-size technical results, source/PDF hashes, bytes and native-detail flags without saving PDFs or granting approval. It cannot verify a supplied file is an owned purchased version; use the immutable order snapshot and Print Review for that.