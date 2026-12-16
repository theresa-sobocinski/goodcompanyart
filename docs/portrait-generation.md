# The Portrait — Character

Replaces **At Rest** under stable design ID `oil-2`, moving that slot into Character. The separate existing Oil design `oil-0` also named The Portrait is not modified. No unrelated designs, historical artwork, cart items, purchased versions, or orders are rewritten.

- Complete versioned master: `character-portrait-v1` in [portrait-template.mjs](../portrait-template.mjs). Separate High version: `character-portrait-v1-final`.
- Fixed Image A: exact supplied `The-Portrait-Reference.png` bytes, privately checksum-pinned as `character-portrait-reference-v1`. Customer Image B always follows and is the sole identity reference. Reference markings must not transfer.
- Existing configured Sunburst identifier; Medium preview, separate High configuration. PNG 1024×1536 normalized without cropping/stretching to exact 3:4 on #FFFFFF. The prompt explicitly overrides the reference's cream paper with uniform pure white; padding/flattening does not recolor opaque generated pixels.
- Head and upper chest, both eyes visible, natural proportions and calm balanced pose. No Boop perspective or generic whole-subject framing override.
- Cover: `public/artwork/character-portrait-example-v1.png`, a no-crop copy of the supplied reference, retaining its original painted paper. It is not a generated example or proof of pure-white generation.
- Provisioning: [scripts/setup-portrait.mjs](../scripts/setup-portrait.mjs) defaults to dry-run. `--publish-sample` exports the supplied cover; `--apply --approve --activate` uploads immutable private assets and approves/activates only Medium, retiring only previous `oil-2` templates. Apply migration 027 first. Cost comes from `PORTRAIT_ESTIMATED_COST` or existing `SKETCHBOOK_ESTIMATED_COST`.
- Version gating and a one-time design-specific selection reset prevent historical At Rest artwork from appearing as a Portrait preview. Historical saved artwork remains retained.
- The old Oil trio is no longer offered because its third member moved to Character; no other design is silently substituted into that set. Existing purchased sets remain immutable. Character curated sets are unchanged.

## High final limitation

The existing infrastructure does not implement a separate Medium approval → High final stage. The High template is saved approved but inactive. No automatic final generation or replacement of purchased artwork is introduced; print masters currently derive from the approved version (Medium for this active template). A separate customer-approved finalization workflow is needed before promising High production output.