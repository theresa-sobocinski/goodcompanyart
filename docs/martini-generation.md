# The Martini — Lifestyle

Replaces only the original Oil Portrait, stable design `oil-0`. The Character
Portrait (`oil-2`), other designs, historical artwork and orders remain unchanged.
Migration 029 creates Lifestyle and moves only this design. No new sets are invented.

- Model: existing configured Sunburst identifier.
- Image A: exact supplied Martini-reference.png, private content-addressed SHA-256 reference.
- Image B: customer photo, second in the existing image-edit request.
- Master: complete supplied prompt in martini-template.mjs, version lifestyle-martini-v1.
- Reference version: lifestyle-martini-reference-v1.
- Medium preview; separate approved inactive High configuration (-final).
- PNG portrait output, existing no-stretch normalization to exact 3:4.
- Preserve the painted bar scene: the normalization color #FAF9F5 is a technical
  padding setting, not a request for a flat or white scene background.
- Fixed public cover: original artwork, no crop or recoloring, padded only if
  necessary for exact 3:4. Public artwork/martini-example-v1.png.

The scoped prompt supplement avoids the generic whole-subject central-80% framing
instruction conflicting with the large face, lower crop and tabletop in this scene.
Old Oil Portrait selections cannot masquerade as Martini previews. Historical
versions remain available in the gallery and existing purchases are not rewritten.

Setup uses scripts/setup-martini.mjs with .env.local loaded explicitly. Dry-run is
the default; --publish-sample exports the cover; --apply --approve --activate
requires verified development credentials and migration 029. Reference uploads
are immutable and downloaded bytes are compared before reusing an existing key.

The existing pipeline does not implement automatic Medium-to-High finalization.
High is saved but inactive; current print masters still derive from the approved
preview. Do not silently regenerate or substitute artwork into paid orders.
Offline tests do not establish real generated likeness or artistic quality.