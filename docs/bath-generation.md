# The Bath — Lifestyle

New design `lifestyle-0` alongside The Martini. Migration 030 adds exactly one
design; existing styles, designs, templates, artwork and orders stay unchanged.
No new sets or replacement designs are introduced.

## Versioned generation

- Complete supplied master: `BATH_MASTER_PROMPT` in bath-template.mjs.
- Prompt versions: lifestyle-bath-v1 (Medium preview), lifestyle-bath-v1-final (High).
- Reference: lifestyle-bath-reference-v1; exact supplied Bath-reference.png bytes
  stored privately under a SHA-256 content-addressed key.
- Image A: fixed artwork first. Image B: customer photo second. Both are always
  included in the existing image-edit request, with the full versioned master.
- Existing configured Sunburst identifier; PNG output normalized without stretching
  to exact 3:4 using the existing pipeline.
- #FAF9F5 is technical normalization padding only, not a flat scene background.
  The full-bleed painting retains the specified six-color cool bathroom palette.
- Scoped framing supplement preserves the full-height right curtain, left silver
  faucet, 40–45% head scale, visible eyes/nose, natural lower tub crop and dog/cat
  identity. No generic whole-subject central-80% framing is appended to Bath.

The public cover artwork/bath-example-v1.png retains the supplied painting without
cropping or recoloring; only minimal padding is added if needed for exact 3:4.
The reference itself is never transformed. Both Lifestyle designs link to one
another without the legacy inaccurate “View all six” count.

## Provisioning and limitations

Load .env.local explicitly for scripts/setup-bath.mjs. Default is dry-run;
--publish-sample exports the cover. --apply --approve --activate uploads immutable
assets, saves approved inactive High, and activates approved Medium only for Bath.
Apply migration 030 in the verified development project first. Existing reference
keys are downloaded and compared byte-for-byte; uploads never overwrite objects.

The existing infrastructure has no automatic Medium-preview-to-High-final stage.
High remains saved but inactive; current print masters derive from approved previews.
Do not silently regenerate or substitute versions into purchased artwork.
Offline contract tests validate configuration, prompt inclusion and image ordering,
not real generated likeness or artistic quality. No paid image request is needed
for setup or regression checks.