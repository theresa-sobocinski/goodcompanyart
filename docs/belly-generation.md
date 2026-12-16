# The Belly — Character

Replaces The Observer under stable design ID `character-0`. Other designs, Character set membership, historical artwork, carts and purchased print versions are not rewritten.

- Complete versioned master: `character-belly-v1` in [belly-template.mjs](../belly-template.mjs); separate High version `character-belly-v1-final`.
- Exact supplied `The-Belly-Reference.png` is privately checksum-pinned as `character-belly-reference-v1`, always Image A before customer Image B. Only Image B defines identity and markings.
- Existing Sunburst identifier. Medium preview; separate High final configuration. PNG 1024×1536 normalized to exact 3:4 on #FFFFFF without stretching/cropping.
- Compact diagonal full-body belly-up pose, head upper left, both eyes visible, two curled front paws, two raised hind paws with pads, curved tail and comfortable margins. Pure-white instruction overrides the reference's warm paper; flattening/padding does not recolor opaque generated background pixels.
- Cover [public/artwork/belly-example-v1.png](../public/artwork/belly-example-v1.png) is a no-crop display copy of the supplied artwork, retaining its original painted paper. It is not a generated example.
- [scripts/setup-belly.mjs](../scripts/setup-belly.mjs) defaults to dry-run. `--publish-sample` exports the cover; `--apply --approve --activate` uploads immutable private assets and activates Medium only, retiring only prior `character-0` templates. Apply migration 028 first. Cost uses `BELLY_ESTIMATED_COST` or existing `SKETCHBOOK_ESTIMATED_COST`.
- Version gating and one-time design-specific selection reset prevent Observer artwork from appearing as a Belly preview. Historical saved versions remain retained.

## High final limitation

The existing queue has no separate Medium preview approval → High final stage. High configuration is saved approved but inactive, not used as a preview or substituted into purchased artwork. Print masters currently derive from the approved version (Medium for this active template). A separate customer-approved finalization workflow is required before promising High production output. No paid generation is required for setup or offline tests.