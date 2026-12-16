# The Ink generation release

- Stable product ID: `sketchbook-0`; only its display name changes from The Graphite to The Ink. Existing saved artwork, orders, and version records retain their original immutable snapshots.
- Active medium preview uses Sunburst, `ink-wash-v1`, fixed reference `ink-wash-reference-v1`, style image first and customer pet photo second, PNG 1024×1536 (3:4), normalized on #F7F7F7 paper.
- The supplied `the-ink-refernece.png` is stored privately with a SHA-256-addressed path. The square example is extended, not cropped, to a 3:4 private sample.
- Storefront display uses `public/artwork/ink-example-portrait.png`, a reviewed 939×1252 portrait crop with no added bands, exported by `scripts/export-ink-sample.mjs`. The private reference and immutable generation templates are not changed by this display correction.
- High-quality `ink-wash-v1-final` configuration is approved but inactive. The current queue has no separate Medium preview approval-to-High final workflow; do not imply automatic High final rendering or change an already-purchased print version.
- Migration `202612080024_sketchbook_ink.sql` changes only `sketchbook-0` and narrowly permits its versioned white normalization background. Other designs/templates remain unchanged.
