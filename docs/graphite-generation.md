# The Graphite

- Style identifier `graphite` maps to the existing stable design `sketchbook-0`
  in Sketchbook. No product, cart or purchased-version IDs are renamed.
- `graphite-template.mjs` owns the complete supplied Graphite prompt, independently
  versioned as `graphite-pencil-v2`. It never substitutes the Study wax-crayon prompt.
- Sunburst is copied from the existing server-only model configuration at template
  creation. Preview quality is medium, PNG, n=1, portrait `1024x1536` normalized
  without cropping/stretching to exact 3:4 using subtly off-white `#FAF9F5` paper.
- Image A (Image 1) is the exact supplied `graphite2-reference.png`;
  Image B (Image 2) is the customer pet. Private content-addressed reference bytes are decoded
  and SHA-256 checked before any edit request. Reference signatures are explicitly
  excluded from generated output. The illustrative sample retains the reference
  artwork and is not an example of generated customer likeness.
- The new template uses the existing style-first validation from migration021.
  The prior customer-first v1 snapshots remain valid under migration022. Legacy
  prompts and other designs remain unchanged. No applied migrations are edited.
- Provision using `scripts/setup-graphite.mjs`: read-only by default, explicit
  `--apply --approve --activate` publishes the private template. Reserve comes from
  `GRAPHITE_ESTIMATED_COST` or the existing `SKETCHBOOK_ESTIMATED_COST`.
- Queue, regeneration, receipt/cache identity, attempts, quotas and private asset
  persistence reuse the existing infrastructure. Different prompt/reference/quality
  templates have different cache identities. Revisiting ready artwork reuses it.
- Purchases retain their exact `artworkVersionId`. Existing print preparation reads
  that immutable master; no post-purchase composition generation is introduced.
- High final configuration is stored separately as `graphite-pencil-v2-final`,
  with identical prompt, reference and ordering, but **inactive**. The public queue
  selects the active Medium template. There is currently no separate final-quality
  generation/approval stage: printable masters still come from the Medium preview.
  Automatic High finals are NOT implemented or advertised. Connecting High finals
  requires a pre-purchase approval/version-selection workflow, explicit cost
  reservation and an immutable final version, not replacing purchased artwork.
- Live Graphite likeness/style and physical-print QA remain necessary; offline tests
  verify transport, input roles, snapshot integrity and print/version compatibility,
  not artistic acceptance. No paid generation is performed by provisioning.