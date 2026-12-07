# Phase 2 — Personalization implementation report

## Status

**Local implementation and mocked integration tests pass. Production acceptance
is blocked; no hosted Supabase, live OpenAI artwork, real payment or supplier
order was tested in this phase.** The read-only configuration check reports
missing Supabase/API/database connection, session/provider configuration and
invalid environment setup. Hosted schema inspection cannot run without those
credentials. The existing local homepage still renders and correctly reports
that private storage is unavailable.

No final prompts, approved designs, reference artwork, supplier identifiers or
provider token prices were invented. The template catalog starts empty. Launch
personalization remains unavailable until approved sample/reference artwork and
three distinct launch styles are configured. The preserved legacy collections
are not relabeled as Classic/Abstract/Editorial without creative approval.

## 1. Existing functionality reused

- Original storefront, marketing assets, collection navigation, frame and size UI.
- Supabase guest sessions, HttpOnly cookies, authenticated claims/logout and RLS.
- Pets, photos, artworks, favorites, immutable artwork versions and cost ledger.
- Byte validation, EXIF orientation, HEIC/HEIF decoding, private originals,
  metadata-stripped generation inputs and thumbnails.
- Existing OpenAI vision validation and image-edit SDK adapters.
- Persistent, revision-locked carts; exact version/order snapshots and checkout.
- Print geometry, master normalization, PDF/ICC validation, paid preparation,
  supplier verification gates and protected print-admin bearer allowlist.

## 2. Services and components

- [artwork-templates.mjs](../artwork-templates.mjs): public metadata projection,
  approved initial selection and identity-versus-style prompt composition.
- [direct-photo-upload.mjs](../direct-photo-upload.mjs): signed exact-path uploads,
  durable ownership receipts, processing leases, content processing and cleanup.
- [personalization-admin.mjs](../personalization-admin.mjs): protected jobs,
  version inspection, costs, safe retries, reconciliation, template lifecycle and
  limit configuration. This is a deliberately basic **API administration surface**,
  not a new management dashboard. It reuses the print-admin auth infrastructure.
- Existing gallery API/worker: approved template snapshots, concurrent durable
  claims, safe bounded retries, redacted customer responses and account-linked
  gallery restoration across browser sessions without changing historical assets.
- Existing client/styles: progressive galleries, style/theme filters, history,
  exact-version selection, favorites, pet switching, multi-piece cart selection,
  regeneration, direct-upload receipt retries and bounded image URL refresh.
- Approved designs added through database records appear in the gallery and
  product experience without editing the generation pipeline. Metadata renders
  as text, including hostile HTML fixtures. Original legacy samples remain intact.

## 3. Database migrations

Apply all migrations in order using the existing inspection/checksum-ledger
setup workflow, not by replacing a populated schema.

- [008 personalization](../supabase/migrations/202612060008_personalization.sql):
  versioned `artwork_templates`, singleton `personalization_settings`, immutable
  generation request receipts; extensions to existing artworks, versions,
  favorites, costs and analytics. Locked queue/claim/retry RPCs; protected prompt
  snapshots and template assets; customer-linked photo reuse; service-only
  economics views. `generation_jobs` remains a view over `artworks`, not a
  duplicate queue. Native statuses remain queued/running/ready/failed/canceled,
  corresponding to queued/processing/completed/failed/canceled.
- [009 direct uploads](../supabase/migrations/202612060009_direct_uploads.sql):
  private upload receipts, owner-scoped atomic leases and replayable completion.

New configuration and RPCs are service-only. Existing owner RLS remains.
Authenticated direct SQL must select the allowed legacy columns, not `SELECT *`
from artworks/versions: private generation instructions are not public fields.

## 4. Generation model and settings

Vision default remains `gpt-4o-mini`, configurable through the existing setting.
The legacy image default is `gpt-image-1`, but **does not activate any Phase 2
template**. Every approved template specifies its model, quality, provider size,
3:4 target, instructions, references and estimated reservation cost. Image calls
use the queued immutable snapshot, not the latest editable catalog record.

Image 1 is the customer pet and sole identity reference; subsequent images are
approved visual references, explicitly not pet-identity sources. No generic
invented composition substitutes for missing approved instructions. References
are byte-sniffed before provider calls; approval through the admin API also checks
sample/reference existence and decoding. Important facial features are kept
inside the central composition and text, extra animals and mockups prohibited.

The SDK has no automatic retries. Known 429 rejections and settled transient
pre-provider failures use durable delayed retries, up to three attempts. Unknown
timeouts/5xx/interrupted requests retain reservations and require reconciliation.
Failures after the provider returns an image require review, not a new AI image.
Postgres caps concurrent work across worker processes; a local cycle claims up to
three jobs and processes them concurrently. Browser navigation is irrelevant to
job execution. A dedicated supervised worker deployment is still required.

## 5. Private storage architecture

- Original upload: `pet-photos/<pet-id>/<photo-id>/original`, unchanged original
  camera bytes at original resolution/proportions, with its sniffed MIME type.
- Preparation: sibling `processed.jpg` and `thumbnail.webp`, stripped of private
  metadata; preparation fits within 1536 pixels without enlarging the photo.
- Temporary direct upload: `pet-photos/quarantine/<session>/<receipt>/source`;
  signed non-upsert capability, never a public bucket or user-selected path.
  Completion downloads and validates actual bytes before admitting a pet photo.
- Generated assets: `artworks/<artwork-id>/<version-id>/generated`, `master.png`,
  `preview.webp`, `thumbnail.webp`. Master is normalized and immutable; stored
  provenance includes dimensions, bytes, sRGB profile, hashes and normalization.
- Preview fits approximately 750×1000 when source resolution permits; no forced
  enlargement. Normalization uses controlled edge-copy canvas extension, not
  stretching or clipping pet features. Creative approval of edge treatment is
  still necessary with real provider images.
- Existing private size-specific print PDFs derive only from retained masters,
  normally after verified payment. No image binaries/base64 are stored in rows.

Guest/customer ownership is checked before signing. URLs last five minutes;
the client refreshes them without regenerating and bounds missing-image retries.
A missing individual preview does not invalidate the entire gallery snapshot.
Upload capabilities expire after two hours; receipts allow a small cleanup grace.
Expired pending/failed staging objects are swept. Interrupted processing receipts
can be reclaimed while still live; expired processing receipts require reviewed
maintenance rather than blindly deleting potentially in-flight bytes.

## 6. Caching and versioning

Canonical server keys include owner/session, source photo ID/hash, design,
immutable template version, model, quality, provider size, ratio and relevant
instructions/references. Postgres canonical JSON and unique cache/request indexes,
under advisory transaction locks, prevent duplicate concurrent reservations.
Size/frame/quantity are deliberately absent. Matching pending/successful artwork
is reused; verified linked customer sessions can reuse prior matching artwork.
Anonymous sessions cannot reuse another guest's photo/artwork.

Regeneration creates a new artwork row and immutable asset/version identity with
a durable request UUID. Older ready versions cannot be rewritten or deleted.
Newer work never automatically replaces a customer's selected version. Favorites
pin exact versions; cart lines explicitly use `artworkVersionId`.

## 7. Configured free-preview limits

| Setting | Default |
| --- | ---: |
| Initial complimentary previews | 3 |
| Additional free previews | 6 |
| Successful/pending regenerations per session | 2 |
| Daily successful/pending jobs per guest | 12 |
| Global concurrent generation jobs | 3 |
| Session reservation/spend budget | 12 legacy USD units |
| Global rolling daily reservation/spend budget | 25 legacy USD units |
| Maximum attempts per generation job | 3 |
| Photo upload limit | 20 MiB; configurable downwards |

Initial IDs default to an empty array: no final launch design is assumed.
Configure one approved featured design per enabled launch style. Product uploads
prioritize that design **as one of three**, not as the only preview. Jobs finish
independently; failures preserve successes. Additional previews remain free.

Preview/regeneration allowances count successful or pending work, not technical
failures. Budgets still count actual/estimated spent money and unresolved charges,
including validation and visitors who never purchase. Limits are enforced in
locked server RPCs; client controls are only presentation. Legacy compatibility
RPCs cannot bypass Phase 2 quotas. Provider-side project spending limits remain
necessary because reservations cannot guarantee the final provider invoice.

## 8. Costs and analytics

**No live generation cost or real artwork quality was measured.** Template
reservation estimates and provider token rates must be supplied/confirmed before
activation. Automated fixture values are not production measurements.

Returned token usage × configured token rates is labeled `token-rate-estimate`,
not falsely described as a provider-reported dollar charge. Reservations retain
unknown calls; repeated matching settlement cannot double-count an attempt.
Conflicting settlement amounts fail closed. Provider request IDs, completion
timestamps and processing duration support reconciliation.

The requested generation/upload/gallery/favorite/cart events are recorded with
opaque allowlisted metadata, never photographs, emails or private storage URLs.
Service-only `personalization_session_economics`, `personalization_metrics` and
`personalization_style_economics` expose costs including nonpurchasers, durations,
success/cache rates, funnel conversion, revenue per gallery, cost per paying
customer and style purchase conversion. USD cent fields remain separate from
legacy sub-cent units; missing provider-reported costs remain missing, not zero.
Client engagement events are best effort and should not be treated as an audited
financial ledger; existing payment/cost records are authoritative.

## 9. Executed validation

| Command | Result |
| --- | --- |
| `npm test` | 177 passed, zero failed |
| `npm run test:browser` | 86 passed, desktop + mobile |
| `npm run test:next` | 86 passed, desktop + mobile |
| `npm run build` | Passed, optimized Next.js build |
| `npm run typecheck` | Passed |
| `git diff --check` | Passed |
| `npm run check:configuration` | Ran; environment invalid, cloud configuration missing |

Coverage includes real HEIC conversion, byte validation/orientation/metadata,
Postgres RLS, guest restoration/private access, three initial previews/product
priority, on-demand requests, cache/deduplication, quotas/retries/concurrency,
immutable versions, account-linked recovery, pets/favorites/history, exact multi-
piece cart selections, normalization/print dimensions, configuration changes
without generation, template metadata XSS and missing signed images.

PGlite verifies transactional SQL behavior, not simultaneous connections to a
hosted Postgres instance. Browser and provider adapters use no-cost mocks.
Existing local print tests validate all three PDF sizes, ICC, bleed and 300 PPI;
they do not establish Artelo upload/API acceptance or acceptable physical quality.

## 10. Blockers and manual setup

1. Reset the previously exposed development database password **privately**, as
   documented in Phase 1; supply local secret/API/DB credentials and environment
   labels. Inspect hosted schema/storage and apply the checksum-ledger migrations.
2. Supply approved templates, actual sample/reference images, styles/themes and
   initial featured selections. Approve reference rights and pet identity,
   palette/composition and edge-extension quality. No live templates are seeded.
3. Confirm current image/vision models, supported settings and per-model pricing;
   use an isolated OpenAI project and test validation plus real artwork under a
   small explicit budget. No keys, secrets or final creative prompts were guessed.
4. Deploy supervised gallery/print workers and verify recovery with real database
   locks. Configure HTTPS, storage CORS and edge abuse limits. Smoke-test a real
   near-20 MiB direct upload on the selected serverless platform, plus an iPhone
   library/camera HEIC upload. Large uploads bypass the function request body,
   but server download/processing memory/time must be verified in hosting.
5. Reconcile provider-unknown jobs manually; do not release money or regenerate
   while the provider may already have completed/charged. Establish retention
   maintenance for expired processing receipts and abandoned assets without
   weakening cart/order/template retention protections.
6. Artelo's current official guidelines were fetched on 2026-12-06: flattened
   JPG/PNG/TIFF/PDF (PDF recommended), 300+ PPI recommended, 150 minimum, Adobe
   RGB (1998) for RGB, GRACoL2006_Coated1v2 for CMYK, 750 MB maximum, 1/8-inch
   bleed and 1/4-inch safe area, no crop marks. Product/API-specific dimensions,
   frames, mats, ICC, PDF acceptance and physical QA still need verification.
   Source: https://help.artelo.com/en/articles/11943177-artelo-printing-file-guidelines
7. Auth and management UI integration remains with existing infrastructure:
   account creation is never required for initial previews. Administration is
   API-only; integrate a small staff UI if nontechnical operators require it.

## 11. Phase 3 — Commerce next steps

- Verify every Artelo variant and physical mockup, supplier costs and print QA.
- Complete isolated Stripe Checkout/webhook/payment-return smoke tests, including
  exact purchased-version print preparation and supplier reconciliation.
- Confirm tax registrations, shipping, bundle/add-on pricing and refunds before
  production payments; do not introduce paid previews.
- Add deployment/queue monitoring, provider invoice reconciliation, retention
  automation and audited commerce conversion/revenue reporting.
- Roll out real artwork gradually after reference-quality and identity approval,
  keeping cost limits conservative and all production switches explicit.