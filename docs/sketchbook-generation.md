# Sketchbook reference-based generation

## Implementation and scope

This extends the existing OpenAI Image Edits / Supabase / personalization worker
pipeline. It does not introduce a second generation endpoint or change UI,
checkout, pricing, print specifications, supplier calls, or fulfillment gates.

- `sketchbook-template.mjs` contains the complete supplied master prompt and a
  server-side template factory. It is used at provisioning time only.
- `artwork_templates.id` identifies an immutable configuration; `style_id` is the
  existing collection ID, inherited from `designs.style_id`. `designs.name` is the
  design name. Additional designs can supply their own private reference,
  complete prompt, versions, and generation settings through the existing admin
  API, without adding branches to the worker.
- New template fields: `generation_prompt`, `input_order`, `reference_version`,
  `reference_hashes`, `output_format`, `normalization_background`. Existing fields
  already cover model, quality, output ratio, prompt version, approval and active
  status. Prompt and reference versions can be released independently; the unique
  version identity is `(design_id, prompt_version, reference_version)`.
- Style-first templates require exactly one reference and a verified SHA-256.
  Image A / image 1 is artwork-only style; Image B / image 2 is the processed
  customer pet photo. The complete master prompt is included without the legacy
  instruction to retain literal fur colors, which conflicts with black drawing.
  Customer identity is never taken from the style animal.
- `generatePetArtwork()` uses the installed OpenAI SDK's `images.edit()`:
  `POST /v1/images/edits`, pinned model `gpt-image-2.6-sunburst`, quality `high`,
  output `png`, `n: 1`. Legacy templates retain customer-first input ordering.
- Use the documented recommended portrait size `1024x1536`. The existing
  processing pipeline contains the entire generated image within an exact
  `1152x1536` 3:4 master by adding `#FAF9F5` paper, without cropping, scaling or
  stretching source pixels. An already-exact 3:4 result needs no extension.
  Transparency is flattened onto the same paper. The prompt controls the full
  source background and marks; normalization is not a simulated drawing filter.
- Normalized masters are upright PNG/sRGB; preview and thumbnail remain private
  optimized WebP. The original returned generation is retained separately.

OpenAI's current documentation lists the requested model and portrait size:
https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst and
https://developers.openai.com/api/docs/guides/image-generation.
Documentation availability does not establish this project's entitlement.

## Persistence, privacy, and reuse

Original upload bytes, normalized photo and processing thumbnails stay in the
private `pet-photos` bucket. Generated originals, masters, previews, thumbnails
and approved template references stay in private `artworks` storage. Public
storefront samples are illustrative assets only, never customer photographs.

Existing artwork rows and immutable `artwork_versions.generation_parameters`
retain template ID, complete prompt, prompt/reference versions, reference keys
and hashes, model, quality, ratio, input ordering and normalization configuration.
Original-photo ID/hash, generation status, completion timestamp, processing
duration, provider request ID, usage ledger and generation cost are already
stored by this pipeline. There is no client API key or public prompt disclosure.

The database's canonical cache includes all new configuration fields. Revisiting
the same owned photo and template returns ready/pending artwork rather than
generating again. Releasing another reference/template invalidates only the new
request's cache. Existing purchased versions stay unchanged. Stable request UUID
receipts prevent retries/replays from opening additional reservations.
The queue's read-side comparison normalizes only exact legacy-default values for
the new fields. This also reuses pre-migration queued/running/ready snapshots
without rewriting their immutable parameters or needing the original request
UUID. Real style/prompt/reference changes are never normalized away.

`artwork_generation_attempts` is a new service-only audit table, not another cost
ledger. Claiming work records its attempt/model/prompt/reference/estimate; ready,
failed, canceled or stale outcomes close the attempt. It records provider usage,
request ID, safe error code, per-attempt accounted cost and timestamps. Unknown
charges remain NULL, never assumed zero. Failed attempts survive subsequent
retries. Historical attempts are not fabricated or backfilled.

Admin attempt inspection: authenticated allowlisted
`GET /api/admin/personalization/artworks/{artworkUUID}/attempts`.
The existing inspector also exposes the retained version's reference version.
Photo hashes/full prompt snapshots are not added to its response.

## Errors and controlled retries

Uploaded images retain existing byte-sniffing, decode, pixel/size limits and pet
quality validation. Approved style references are independently bounded,
sniffed, fully decoded and compared against the snapshot checksum before billing.
Missing/corrupt/changed references fail closed; there is no text-only generation.

SDK retries remain disabled (`maxRetries: 0`, 180-second timeout). Only confirmed
zero-cost transient preflight failures or genuine 429 rate limits can enter the
existing delayed, locked retry RPC, with exponential backoff and at most three
attempts (or the lower configured database limit). Quota/billing 429 errors are
not transient. Unsupported/inaccessible model rejections, including 404, are
recorded without substituting a model. Timeouts, 5xx and unknown-charge responses
are conservatively held for reconciliation rather than blindly charging again.
Post-provider asset failures also require review, retaining request identity and
settled spend. No automatic regeneration follows subjective style dissatisfaction.

## Deployment and required configuration

1. Apply `supabase/migrations/202612080020_sketchbook_generation.sql` through the
   existing migration workflow to the intended environment. It is additive and
  extends only the queue's cache comparison for legacy-default compatibility;
  it keeps original locking, ownership, receipt, budget, RLS, print/version and
  storage guard behavior.
2. Configure server-only `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and existing
   environment isolation (`APP_ENV`, `SUPABASE_ENV`, `OPENAI_ENV`). Keep both
   artwork/photo buckets private.
3. Set `SKETCHBOOK_IMAGE_MODEL=gpt-image-2.6-sunburst` (default). This variable is
   copied into new templates during provisioning. Changing it never silently
   overrides a queued snapshot: release a new configuration version instead.
4. Set `SKETCHBOOK_ESTIMATED_COST` to a reviewed conservative per-attempt reserve;
   it is required even for dry-run provisioning. Confirm the current model's
   account-specific token rates in `IMAGE_TEXT_INPUT_USD_PER_MILLION`,
   `IMAGE_INPUT_USD_PER_MILLION`, `IMAGE_OUTPUT_USD_PER_MILLION`; configure existing
   `VISION_INPUT_USD_PER_MILLION`, `VISION_OUTPUT_USD_PER_MILLION`,
   `PHOTO_VALIDATION_MODEL` and set `AI_PRICING_CONFIRMED=true` only after review.
   Usage-derived costs are estimates, not claims of exact invoice charges. Pricing
   must correspond to every active model on this worker; use an isolated worker
   environment or deactivate differently priced models rather than mixing rates.
5. Provision The Study with `scripts/setup-sketchbook.mjs`. Default is dry-run;
   `--apply` uploads immutable content-addressed reference/sample PNGs and creates
   an inactive, unapproved template. `--apply --approve --activate` is an explicit
   publication decision, not the default. Review the artwork-only reference and
   sample before approval. Never use a product mockup. The script reuses matching
   existing objects and never overwrites approved storage assets. If insertion
   fails, immutable uploaded objects remain available for a corrected provisioning
   attempt; an already-created identical template must be managed via its ID.
6. Default design is `sketchbook-1`; reference version `study-v1`; prompt version
   `sketchbook-wax-crayon-v1`. Optional `SKETCHBOOK_REFERENCE_FILE` and
   `SKETCHBOOK_SAMPLE_FILE` choose local PNGs; defaults are the supplied reference
   and 3:4 storefront sample. Independent Ink/Gesture references are not invented:
   provision each separately once supplied and approved.
7. Configure existing database `personalization_settings` initial designs,
   preview/regeneration quotas, budgets, concurrency and `max_attempts` as needed.
   Opt in with `GENERATION_ENABLED=true` and run the existing gallery worker.
   `GALLERY_WORKER_ENABLED=true` enables the server's existing in-process worker;
   otherwise use the existing separate `worker` package script.
8. Keep `OPENAI_API_KEY` in the server environment only. Verify project access to
   the requested model and organization verification where required. No key is
   requested through chat or browser.

No hosted migration, live generation, template activation, or paid manufacturing
has been performed by this implementation.

## Six-breed acceptance testing

Use owned, successfully validated photos of **golden retriever, schnauzer,
dachshund, poodle, French bulldog, Dalmatian**. Do not reuse one photo with six
breed labels. Keep test photos private and obtain permission to use them.

`scripts/evaluate-sketchbook.mjs` accepts a local JSON manifest with `templateId`
and six `cases`, each containing `breed` (one of those exact labels), `photoId`,
`sessionId`, and a stable `requestId` UUID. Its default performs read-only batch
preflight. `--queue` explicitly queues billable work through the existing
idempotent/cache-aware RPC, with `regenerate: false`. Let the existing worker
process the queue; the evaluator does not bypass claims or quotas. Re-run with
the same manifest to confirm reuse. Inspect jobs/attempts and signed private
previews in the existing personalization admin workflow.

For every real result, record a human review against:

- recognizable breed/individual, ears/muzzle/proportions/distinctive markings;
- no reference-animal identity transfer;
- coarse, dry, broken wax-crayon marks; limited stroke count, consistent density,
  abstraction and subject scale across all six;
- black marks, warm `#FAF9F5` surrounding paper, negative space and no objects,
  realism, fine fur, hatching, smooth vector outlines, text or mockup;
- decoded 3:4 opaque PNG master, private preview, correct template provenance;
- repeated queue request returns the same artwork/version and makes no new
  provider attempt/reservation;
- render through existing print pipeline for each offered size and inspect PDF
  trim/bleed/profile/quality flags. Perform physical Artelo QA before live sales.

Technical automation covers actual SDK multipart transport using intercepted
fetch, A/B image bytes/order, supplied prompt, model pinning, n/format/quality,
checksums, cache/version releases, private attempt history, failure/retry paths,
pixel-preserving paper normalization, private admin approval and print PDF
compatibility. Test fixtures are synthetic technical images, **not evidence of
breed likeness or visual style acceptance**. Real six-breed visual acceptance
remains a release gate until the private photos and actual outputs are reviewed.

The print renderer retains its existing Lanczos resizing, embedded Adobe RGB
profile, bleed and 300-PPI PDF validation. A 1152x1536 native generation can carry
`low_native_detail` at larger print sizes; embedding it in a 300-PPI PDF does not
create native detail. No resolution/quality/physical-QA guard is bypassed, and
Artelo fulfillment remains unchanged.