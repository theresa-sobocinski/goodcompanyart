# Local 300-PPI enhancement proofs — 2026-12-15

The separate `scripts/enhance-print-files.mjs` workflow runs the upstream portable Real-ESRGAN macOS binary locally, using `realesrgan-x4plus`, exact 4× scale, 128-pixel tiles and no face-restoration model. There is no cloud artwork upload, database write, fulfillment activation or purchased-version replacement. Source images are converted to sRGB before inference; the enhanced sRGB master is then converted to Adobe RGB by the existing strict PDF renderer.

## Generated collection

Eight available local designs produced **24 validated 300-PPI PDF proofs** at 9 × 12, 12 × 16 and 18 × 24. Boop used the existing local original; Martini used its local reference. The other six used current public display samples, **not purchased customer masters**. These are enhancement candidates, not approved production files.

Open the private review collection at [.local/print-enhancement/index.html](../.local/print-enhancement/index.html). It links all PDFs, full enhanced masters and same-size center comparison crops (Lanczos left; AI right). Two per-run manifests retain original/enhanced/PDF hashes, source dimensions, native PPI, model/binary/profile hashes, method and approval flags. Generated files and tools remain Git-ignored.

| Design | Enhanced pixels | Enhanced sampling PPI at 9 × 12 / 12 × 16 / 18 × 24 |
| --- | --- | --- |
| Boop / Martini / Belly / Portrait / Bath | 4344 × 5792 | 482.67 / 362 / 241.33 |
| Ink | 3756 × 5008 | 417.33 / 313 / 208.67 |
| Study | 3000 × 4000 | 333.33 / 250 / 166.67 |
| Rouge | 4428 × 5904 | 492 / 369 / 246 |

All PDFs contain the exact 300-PPI trim and bleed-canvas raster required by the print pipeline. At sizes above the enhanced grid's 300-PPI capacity, a final non-generative Lanczos resampling step is recorded as `post_ai_interpolation`. No repeated AI pass is used. The original native PPI remains recorded and low-native-detail flags remain; the enlarged grid is not evidence of recovered authentic detail.

## Quality boundary

Initial Boop/Martini center-crop inspection shows cleaner edges but altered brushstroke texture. AI detail is inferred, not ground truth. Inspect full composition, pet identity, eyes/nose/fur, thin lines, halos, over-smoothing and seams along inference tiles, at physical scale. Center crops do not check edges or all tile boundaries. Obtain paper/frame proofs before approval. Do not silently substitute these files into a purchased order or show the old preview for materially changed artwork.

The workflow accepts explicit local source paths or `--public-samples`, creates a new unique private output directory on every run, leaves originals unchanged and validates exact 4× geometry, profiles, flattened PDF integrity, dimensions and file size. It intentionally does not infer customer ownership from a local path. Current fulfillment continues using immutable purchased originals; enhancement is not automatically enabled for future customer generations.

Upstream tool/model source: [Real-ESRGAN portable release](https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.5.0). The downloaded archive SHA-256 is `e0ad05580abfeb25f8d8fb55aaf7bedf552c375b5b4d9bd3c8d59764d2cc333a` (recorded locally, not an independently signed supplier attestation). No macOS security controls were disabled. Preserve upstream license notices with tooling if redistributed; this private tool is not bundled in the storefront.

Validation: all 24 saved PDFs were independently reread and checked against their hashes, byte counts, exact geometry and embedded profile; file sizes are 1,863,955–14,712,501 bytes. Every gallery link resolves to an existing local file. The full regression suite passes 674/674 tests, zero skips; TypeScript, new-file diagnostics and diff whitespace checks pass. No physical quality approval was granted.