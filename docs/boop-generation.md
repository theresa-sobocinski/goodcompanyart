# The Boop — Character

Replaces The Peek under stable design ID `character-1`, returning it to Character. Other designs and historical artwork/cart/order versions remain unchanged.

- Complete master prompt: `character-boop-v1` in [boop-template.mjs](../boop-template.mjs). High configuration: `character-boop-v1-final`.
- Fixed Image A: exact supplied `Boop-Reference.png` bytes (the workspace filename), privately checksum-pinned as `character-boop-reference-v1`. Customer Image B is always the second image and sole identity source. No transfer of Dalmatian markings.
- Existing configured Sunburst identifier, Medium preview, separate High final configuration; PNG 1024×1536 normalized to exact 3:4 on #FFFFFF without stretching or cropping. Uniform white is requested for generated output; normalization does not erase painted background pixels.
- Deliberate close-up exception to generic central-80%/whole-subject instructions applies only to the exact Boop design/prompt/reference tuple. Enlarged lower-center nose, both eyes visible, natural bottom crop, 20–25% upper negative space.
- Public cover `public/artwork/boop-example-v1.png` is a no-crop copy of the supplied reference, not a generated example. Its original painted paper color is retained; generation explicitly requests pure white.
- Provisioning: `scripts/setup-boop.mjs` defaults to dry-run. `--publish-sample` exports the supplied cover; `--apply --approve --activate` uploads immutable private assets and approves/activates Medium only, retiring only prior `character-1` templates. Apply migration 026 first. Cost comes from `BOOP_ESTIMATED_COST` or existing `SKETCHBOOK_ESTIMATED_COST`.
- Old Peek/Lounger selections cannot masquerade as Boop. One-time design-scoped selection reset leaves other designs and historical gallery versions intact.

## High final limitation

The existing queue has no separate Medium preview approval → High final stage. High configuration is saved approved but inactive, not silently used as a preview. This change does not implement automatic High final generation or replace purchased artwork. Print masters currently derive from the approved generated version (Medium for this active template). A separate customer-approved finalization workflow is required before promising High production output.