# Performance and scalability audit

Audit: December 15, 2026; measurements December 16 UTC. Currency: USD, excluding taxes.

## Executive verdict

**Do not scale advertising to 1,000–10,000 daily visitors on the current settings.** Static HTML delivery is healthy, but it is not the complete loading path. Heavy public samples, sequential script loading, gallery bootstrap, globally shared request limits, restricted generation capacity and a small shared budget are the first constraints. Increasing Vercel capacity alone will not fix them.

| Traffic | Assessment under the audited architecture |
| --- | --- |
| 100 visitors/day | Small daily generation demand is plausible with one continuously supervised worker. Mobile loading is already poor; even a small campaign needs asset and request-limit fixes. |
| 1,000 visitors/day | Daily generation volume is manageable after configuration review, but a short campaign burst overwhelms a one-slot worker and the current shared session/upload rate limits. Three initial previews would exceed the $25 rolling-day budget in the central model. |
| 10,000 visitors/day | One slot cannot finish the modeled daily workload even running 24 hours. Budget, analytics delivery, polling amplification and public image transfer become material constraints. Requires independently hosted workers, admission control, budget approval, database load validation and traffic shaping. |

No customer uploads, paid generations, payments, supplier submissions, emails, deployment, migration application, plan purchases or infrastructure configuration changes were made for this audit. Two audit scripts and this report are local additions; existing working-tree changes were preserved.

## 1. Method and evidence boundaries

- Fresh production build: Next.js **16.5.0**. Build explicitly classifies the homepage as **static/prerendered**, not per-request SSR. The async filesystem loader does not itself make it dynamic. The asset and API routes are dynamic. Existing sandbox filesystem tracing warnings remain.
- [scripts/audit-performance.mjs](../scripts/audit-performance.mjs) measures HTML/asset HTTP timing, compression sizes, fresh Chromium contexts and browser LCP/CLS/long tasks. Three samples per route/device, not sufficient for a real-user percentile claim. Paths: homepage and product query `/?product=oil-0` (Martini), which share the same HTML and choose their UI client-side.
- Desktop: 1440×900, DPR 1, no artificial CPU/network slowdown. Mobile: 390×844, DPR 2, 4× CPU slowdown, 1.6 Mbps download, 750 Kbps upload, 150 ms added request latency. Cache disabled; same-origin requests intercepted for safety; this can differ from a normal browser's caching/priority behavior. No scrolling or interaction during the sample.
- Browser gallery/cart replies are **successful empty fixtures**; analytics and other API activity are stubbed/blocked. Product gallery presence is asserted. No real session is created by the benchmark. Results measure the actual rendered public UI but **exclude real gallery latency and third-party opt-in traffic**. Earlier error-fixture trials rendered a fallback homepage and are excluded from page-specific results.
- Local preview: isolated production server on loopback, not a cloud load test. Hosted: https://thecompanionpiece.com from this Mac/network, not a global multi-region test. Observed served legacy script payloads match between these runs; Next framework chunks differ between deployed and local builds. The workspace may contain newer changes than the deployed release; no deployment was performed.
- HTTP tests use real safe GETs, including the database-backed catalog script; no authorization headers/cookies or credentials are logged. Reported HTTP times include network/runtime work, not isolated database execution time. Compressed sizes are calculated from decoded response bodies; browser `encodedBodySize` is separately measured.
- Development-only read: settings, approved-template model/quality/reserve, aggregate costs and elapsed artwork timestamps. This is **not separately verified production configuration or production billing**. Prior [database audit](database-supabase-audit.md) found a ~20 MB development database with five ready artworks and no orders/payments/fulfillments. This cannot establish query throughput at customer scale.

## 2. Homepage and product loading

### Cold-browser measurements

| Environment / route | Desktop median LCP | Mobile median LCP | Desktop / mobile shell-ready | Resource bytes after idle |
| --- | ---: | ---: | ---: | ---: |
| Local homepage | 0.404 s | 35.732 s | 0.338 / 6.135 s | 16.21 MB |
| Local Martini product | 0.384 s | 54.000 s | 0.302 / 6.172 s | 11.02 MB |
| Hosted homepage | 2.980 s | **36.264 s** | 2.017 / 6.481 s | 16.22 MB |
| Hosted Martini product | 2.696 s | **56.280 s** | 2.082 / 6.651 s | 11.03 MB |

Local mobile LCP ranges: homepage **35.612–35.808 s**, product **53.876–54.880 s**. Hosted mobile ranges: homepage **36.232–36.480 s**, product **54.452–57.980 s**. Hosted desktop ranges: homepage **2.156–4.312 s**, product **2.392–6.600 s**. Variability is substantial; do not report these medians as field p75, or assume the product is consistently faster than the homepage.

Browser CLS is approximately **0.250 desktop / 0.604 mobile** in these fixtures, above the good threshold of 0.1. Total observed long-task blocking beyond 50 ms is about **38–46 ms** in local mobile samples and zero in local desktop samples. This is a diagnostic across the observation window, **not Lighthouse's standardized TBT or measured INP**. Main-thread work is not the dominant cause of the 35–54 s LCP. Mobile first paint is ~0.66 s, but the main app is hidden until ~6.1 s and its main image can arrive much later. A quick `load` event (~1.9 s) is therefore misleading.

Loading chain: [app/page.tsx](../app/page.tsx#L4-L8) hides `#app` while `data-ready=false`; [app/storefront-client.tsx](../app/storefront-client.tsx#L6-L25) loads five scripts **sequentially**, then awaits `goodcompanyGallery.ready`. [Gallery bootstrap](../gallery-client.js#L1545-L1575) loads the complete gallery and cart before marking the UI ready. Public browsing unnecessarily depends on customer-data availability. The legacy script can render an intermediate homepage before product rendering; bytes requested during that phase still count.

Recommended goals: real-user p75 LCP ≤2.5 s, CLS ≤0.1, INP ≤200 ms; public content visible without waiting for private gallery restoration. These goals are **not achieved or field-validated** here.

### Images, compression, sizing and lazy loading

| Public asset | Original bytes / dimensions | In-memory WebP quality-80 experiment |
| --- | --- | --- |
| No-mat room hero | 983,810; 3000×1000 | 480 px: 4,668 B; 960 px: 12,484 B; 1440 px: 23,210 B |
| Martini sample | 3,533,712; 1086×1448 | 480 px: 37,596 B; 960 px: 157,472 B; original-width cap: 198,076 B |
| Bath sample | 4,040,163; 1086×1448 | 480 px: 42,868 B; 960 px: 143,052 B; original-width cap: 172,610 B |

Experiments used Sharp in memory, ~50–150 ms per variant on this Mac; **no assets were overwritten**. Large reductions are feasible, but confirm visual detail/color on customer-facing artwork samples before replacement. Do not apply lossy compression to purchased masters or production PDFs.

- Homepage visible hero: rendered 936 px desktop / 390 px mobile, but always downloads the 3000 px file. Martini image: about 308 px desktop / 191 px mobile, while requesting the 3.53 MB PNG. No visible images have `srcset` or `sizes` in these samples. DPR-aware choices should use displayed size × DPR, not blindly serve a 480 px image to every device.
- Largest homepage downloads include Bath **4.04 MB**, Martini **3.53 MB**, portrait **2.99 MB** and Boop **2.66 MB**. Product loading also fetched the unrelated Bath sample and a **2.45 MB** second Martini PNG. Changing routes and rendering hidden/intermediate DOM can initiate unnecessary requests.
- Some home grid/quality images get `loading=lazy` in the [home transformation](../gallery-client.js#L225-L234), while stage/product markup uses ordinary images. Native lazy loading is proximity-based, not “never fetch below the fold”; after all resources settle the homepage still transfers 16.2 MB. Avoid creating eager `src` attributes in detached/hidden templates and below-fold related products before they are needed.
- Keep the actual LCP image eager with reserved aspect-ratio geometry and appropriate priority. Lazy-load lower sections, alternate product views, unrelated samples and frame chooser images; load the selected product directly, not a homepage-first transition.
- Generated customer assets are already separated correctly: [photo-processing.mjs](../photo-processing.mjs#L37-L46) makes a 1536 px JPEG q88 and 240 px WebP q75 for photos; [artwork previews](../photo-processing.mjs#L67-L82) are at most 750×1000 WebP q85 and 240×320 q76, with original/master retained. Use the thumbnail for small cards and preview for detail; do not fetch PNG masters for browsing.
- HEIC conversion is [loaded on selection](../gallery-client.js#L1663-L1685), not every initial page load. Server HEIC decode and 64 MP inputs remain significant memory/CPU work even with a 20 MiB compressed-file cap.

## 3. JavaScript and server response times

### Served script sizes

| Script | Decoded bytes | gzip bytes | Brotli estimate |
| --- | ---: | ---: | ---: |
| Storefront legacy script | 400,185 | 281,848 | 275,937 |
| Lucide all-icons UMD | 522,304 | 122,548 | 89,677 |
| Gallery client | 175,973 | 43,413 | 34,963 |
| Stripe client glue | 21,800 | 7,002 | 6,007 |
| Database-projected product catalog | 14,336 | 3,056 | 2,513 |

These are **served artifacts at measurement time**, not all current source-file lengths. Total initial script bodies including Next/React/PostHog chunks are about **0.730 MB local / 0.738 MB hosted** in the measured browser. The entire installed icon library is far larger than the few icons used. [app/analytics-client.tsx](../app/analytics-client.tsx#L1-L5) statically imports PostHog, so opting out does not avoid downloading its application bundle. Session replay is explicitly disabled in [initialization](../app/analytics-client.tsx#L119-L124); do not budget for recording every visitor as current behavior.

[index.html](../index.html) is 521,502 B in the source snapshot, with **26 embedded images / 470,608 base64 characters**. Hero externalization shrinks the served script, but remaining base64 assets explain its poor compression ratio. Extract public display samples/frame swatches into versioned cacheable files, replace all-icons UMD with just used icons, and load analytics/checkout code only when appropriate. Respect script dependencies rather than indiscriminately parallelizing all five.

### Safe HTTP samples

Initial hosted three-request probe (before corrected browser fixtures):

| Route | Median header time | Observed range | Cache evidence |
| --- | ---: | ---: | --- |
| Homepage HTML | 98 ms | 45–238 ms | `x-vercel-cache: HIT` |
| Product-query HTML | 55 ms | 48–58 ms | `HIT`, same ~48 KB decoded shell |
| Health | 127 ms | 127–1721 ms | `MISS`, `no-store` |
| Storefront script | 142 ms | 140–142 ms | `MISS`, `no-store` |
| Gallery script | 124 ms | 124–125 ms | `MISS`, `no-store` |
| Catalog script | 601 ms | 597–740 ms | `MISS`, `no-store`, database work |

The slow first health sample is consistent with cold-start/network variability but is **not proven isolated cold-start time**. Catalog generation [runs five queries in parallel](../catalog.mjs#L35-L45), reads/executes shared definitions and returns the projection on every request. There is no separate public catalog API: the measured public entry is the script.

Local bounded health smoke test, four GETs per lane: 1/10/25 concurrent lanes, **4/40/100 requests**, no failures, p95 **11.9/15.1/28.8 ms**. Health does not execute the gallery/database/provider pipeline. This proves only a small local HTTP sanity check, **not a 10,000-visitor cloud stress certification**.

## 4. Database query efficiency and caching

### Efficient foundations

- Queue, deduplication, active-cart and payment/order identity indexes exist; generation [claims](../supabase/migrations/202612060008_personalization.sql#L333-L345) use row locks/`SKIP LOCKED` and a shared concurrency guard. No need to replace Postgres queues solely because they use the database.
- Customer ownership scopes queries; ready versions and source keys prevent repeat generation/payment/fulfillment work. [Direct-photo upload](../gallery.mjs#L154-L167) reserves by source hash before storage writes; [generation insertion](../supabase/migrations/202612060008_personalization.sql#L254-L275) handles request identity and cache identity.
- Print rendering has a content/spec/profile-based cache; supplier upload identity is retained. Reuse saves rendering/provider work without loosening purchase/ownership checks.

### Scaling risks

1. [gallerySnapshot](../gallery.mjs#L130-L151) performs pets/photos/artworks/favorites reads, personalization catalog, cart restoration and signing. [personalizationCatalog](../artwork-templates.mjs#L4-L24) performs **six sequential reads** and signs each current sample. Every snapshot repeats public catalog work and can make many signing calls; the photos/artwork collections are not paginated.
2. [guestSession](../gallery.mjs#L66-L87) reads and **updates session expiry on every authenticated guest request**, including polls. This creates avoidable writes/hot rows. Refresh expiry less often, with safe semantics and tests.
3. [Browser polling](../gallery-client.js#L2235-L2239) checks every five seconds while work is pending and refreshes idle gallery/cart about every two minutes. Queues delayed by ads therefore increase database load precisely when the service is stressed. Use a small job-status endpoint, adaptive backoff/jitter, and stop when hidden/terminal; do not repeatedly restore the whole catalog/gallery just to check progress.
4. [Worker sweep](../gallery-worker.mjs#L173-L199) selects **all failed/invalid photos on every cycle**, then updates queued artwork per photo. This unbounded historical scan/N+1 cleanup becomes expensive as failed photos accumulate. Bound/index due cleanup and record completion or target only photos with queued dependents. Safe retries are bounded per attempt, but this sweep is not.
5. The global advisory lock **610120** serializes reserve/queue/retry/claim/settings operations and global budget scans. A correct safety boundary can still become a throughput bottleneck. Measure lock waits and aggregate query plans before narrowing it; never remove financial/budget serialization for speed.
6. Catalog/templates, linked customer sessions, rate-limit keys and operational histories grow without a universal retention timetable. Offset-based admin order search can degrade at deep offsets; use keyset pagination before a large order history. No measured production `EXPLAIN (ANALYZE, BUFFERS)` at representative cardinalities exists.
7. The [pending hardening migration](../supabase/migrations/202612150001_database_hardening.sql) adds gallery/ownership/retention indexes and crash recovery, but previous hosted verification found it **not applied**. Local SQL tests are not proof of deployed index gains.

### Current cache strategy / recommended boundary

| Data | Current behavior | Recommendation |
| --- | --- | --- |
| Homepage HTML | Prerendered; hosted CDN HIT; ~8.5 KB gzip | Preserve static shell; render useful public content immediately. |
| Next hashed chunks | Framework immutable caching | Preserve. |
| Legacy JS/CSS/catalog | [Static dispatcher](../server.mjs#L311-L322) and [storefront route](../app/[asset]/route.ts#L4-L9) use `no-store`; repeated function calls | Version/hash public code; long immutable cache for versioned assets. |
| Public PNGs / WebPs | Public assets; response policy depends on Next public serving versus dispatcher (dispatcher WebP 1 hour, PNG no-store) | Versioned compressed variants in public static storage with verified CDN headers. |
| Public catalog/settings | Rebuilt/read repeatedly | Short shared cache (proposed 30–60 s), invalidation on changes; authoritative checkout must revalidate current prices/approval. Never cache purchasing approval indefinitely. |
| Private gallery/cart/order responses | `no-store`; signed images expire in 300 s | Preserve private response isolation; batch signing and reuse valid image URLs within an owned view. No shared customer-response CDN cache. |
| Generated/print assets | Immutable identity / print cache | Preserve exact master bytes, ownership and purchase gates; optimize only derivative display files. |

Storage signed-URL expiry is **not deletion or a storage-retention policy**. Do not make customer buckets public to improve caching.

## 5. Generation concurrency, API deadlines and background reliability

### Verified settings versus defaults

| Setting | Migration/code default | Read-only development observation |
| --- | --- | --- |
| Initial free previews | 3 | **1** |
| Global generation concurrency | 3 | **1** |
| Local worker parallel claims | 3, hard-clamped 1–3 | Running worker configuration/availability not verified |
| Global rolling-day budget | $25 | **$25** |
| Session budget / daily requests / max attempts | $12 / 12 / 3 | Same |
| Additional previews / regenerations | 6 / 2 | Same |
| Approved active templates | Template-specific | Eight; medium quality, `gpt-image-2.6-sunburst`, **$1 reservation each** |

[Worker](../gallery-worker.mjs#L205-L228) awaits one photo validation **before** claiming a batch of artworks, then waits for the **entire batch** using `Promise.all`. Busy state prevents the three-second timer overlapping. Three slots do **not** mean three completions every three seconds: the slowest generation plus validation/storage determines the batch cycle. Multiple worker processes still respect the database's global cap. Merely setting a process variable to 20 does not provide 20 slots; local code clamps to three and the DB independently controls claims.

No authenticated generation scheduler endpoint exists in this Next deployment. [Standalone legacy startup](../server.mjs#L350-L355) starts workers only when that file is executed as the main program; the Next adapter merely imports it. Hosted gallery/print/supplier-status processing requires independently deployed, continuously supervised workers. Local npm watch is not durable hosting. An HTTP-200 health response does not prove any worker is processing jobs.

### Deadlines and failures

| Path | Verified policy | Risk / action |
| --- | --- | --- |
| Next catchall API | [60 s maxDuration](../app/api/[...segments]/route.ts#L1-L7) | Applies despite higher current provider plan ceilings. Keep AI out of request path. |
| OpenAI validation/generation | [180 s, SDK retries off](../artwork-provider.mjs#L1-L7) | A provider timeout can be billed/ambiguous; do not blindly retry. |
| Normal gallery browser fetch | [No explicit abort deadline](../gallery-client.js#L508-L512) | Hanging bootstrap can keep main UI hidden; add bounded deadlines and state-specific recovery. |
| Main Supabase client | [No global explicit fetch deadline](../gallery.mjs#L28-L32) | Chain can consume the API's whole 60 s; establish per-call and total budgets. |
| Direct upload completion | [Downloads, decodes and reuploads synchronously](../direct-photo-upload.mjs#L81-L112) | Direct ingress avoids function body cap but completion can exceed time/memory limits. Queue CPU-heavy normalization independently if measured necessary. |
| Artelo transport | [30 s](../artelo.mjs#L46-L53) | Unknown writes held/reconciled rather than blindly retried. |
| Email/analytics scheduler | [40 s total / 10 s per request](../email-scheduler.mjs#L73-L86), [analytics equivalent](../analytics-scheduler.mjs#L49-L60) | Bounded, awaited, durable fenced jobs; maintain headroom inside 60 s. |
| Analytics provider calls | [5 s / no SDK retries](../analytics.mjs#L108-L151) | Independent PostHog/Meta acknowledgments preserve partial-success recovery. |

Photo limits: **20 MiB / 64 MP**; generated input **50 MiB**. A 64 MP RGBA image alone is ~256 MB before clones/decoder/output buffers; HEIC and concurrent normalization can use much more. Large 18×24 print canvases are ~40 MP before processing buffers. Benchmark worst-case images and peak RSS, not just median JPEGs. No CPU/memory saturation test was performed.

Generation safety: stale running jobs become failed after **20 minutes**; explicit rate-limit/unbilled preflight failures can retry after **30/60 s**, at most three attempts. Completed/billed processing failures and unknown charges stay in review. This trades automatic availability for billing correctness. [Provider identity, settlement and multi-object persistence](../gallery-worker.mjs#L98-L152) are durable but not one atomic storage transaction; a crash between uploads/metadata completion needs reconciliation and orphan-safe cleanup. Generic console errors are privacy-safe but insufficient operational diagnosis without structured error code/worker heartbeat/job-age metrics.

Observed previous hosted schedules: email/analytics once per minute; these are development-backed integrations, not evidence of live generation workers. Their caps are **1 email/minute = 1,440/day** and **3 analytics jobs/minute = 4,320/day**, ideal ceilings before retries/outages. Standalone workers can process larger bounded batches, but need actual hosting/scheduling. Analytics calls `flush()` per claimed event, not a single batch per invocation, despite a `flushAt=100` option.

For the model's 2,500 durable events/day at 10,000 visitors, analytics is below its daily ceiling but bursts can backlog: 500 jobs in ten minutes, only 30 scheduler jobs served. For an alternative **all four browser events/visitor** entering that queue, demand is **40,000/day**, creating at least **35,680 jobs/day backlog**. Distinguish browser direct tracking, consent and database-triggered jobs; instrument actual accepted queue arrivals before selecting a batch size. Email at 600/day fits daily volume, but a 120-email/10-minute burst can drain over ~120 minutes at one/minute. Retries/other notices reduce headroom.

Alert on worker heartbeat absent >2 minutes, queue oldest age >5–10 minutes, expired claims, retry/unknown-charge counts, database errors/lock waits, provider 429s, scheduler HTTP failures and backlog trend. Thresholds are proposals, not installed alerts. Deploy restart/release procedures, immutable template snapshots, graceful drain and reconciliation runbooks; retain the existing safe-retry protections.

## 6. Infrastructure limits and a critical admission-control issue

**High priority: storefront-wide IP fallback.** [lib/server/http-adapter.ts](../lib/server/http-adapter.ts#L9-L15) sets every request's `socket.remoteAddress` to **`next-platform`**. [Session creation](../gallery.mjs#L79-L81) limits `session:${remoteAddress}` to **30/hour**, and [upload admission](../gallery.mjs#L218-L239) limits `upload:${remoteAddress}` to **12/hour**. In the Next path these are effectively shared across all anonymous visitors, not per real IP. This is code-verified, **not a production counter-exhaustion experiment**. It can fail well before compute capacity: up to 720 new sessions/day if spread perfectly, and a 200-new-visitor burst can admit at most 30 with an unused hourly window. One uploader may consume more than one attempt. Preserve bot protections; use trusted platform provenance or an explicitly designed global-versus-session admission system, never arbitrary client-supplied IP headers.

Other infrastructure constraints:

- Current published Vercel standard function limits: **250 MB uncompressed package**, **4.5 MB default request/response bodies**, **1,024 shared file descriptors**. Larger request bodies/large functions have opt-in beta requirements; not verified enabled here. Direct Supabase uploads already avoid normal ingress limits; do not rely on fallback 20 MiB proxy uploads working on every plan. The adapter buffers response bodies, so do not assume large private PDF/download responses are automatically streamed.
- Current Fluid defaults: 300 s default, Hobby maximum 300 s, Pro generally 800 s, 2 GB default memory / up to 4 GB Pro; this project's API explicitly chooses **60 s**. No old “Hobby 10/60 s” assumptions should override current docs or code. Actual team plan, Fluid enablement, function region/memory and invoice are unverified.
- Local `.nft.json` traced API/asset dependency files sum to ~**120.9 MB**; homepage ~23 MB. These are macOS trace totals, **not final Linux Vercel bundles**; native dependencies and broad asset inclusions need deployment-level inspection. The build warning is worth fixing before adding large image/model dependencies.
- Supabase Pro Micro published compute: 1 GB RAM, 60 direct / 200 pooler connections; Small 2 GB / 90 / 400; Medium 4 GB / 120 / 600. Supabase JS REST calls do not each open a direct Postgres connection from the browser. Limits still matter inside PostgREST/DB under lock contention and many concurrent requests.
- Provider image RPM/TPM and spending tier, Artelo throughput, Resend team rate limits, regional latency and deploy concurrency are **account-specific/unverified**. A paid plan upgrade does not automatically raise all provider rate limits.
- Free Supabase storage/egress and pause behavior are poor production planning foundations. Vercel Hobby is not assumed appropriate for this commercial storefront. Budget separate production isolation and backups rather than treating the observed development project as production-certified.

## 7. Explicit behavior and costing assumptions

[scripts/model-performance-costs.mjs](../scripts/model-performance-costs.mjs) implements these inputs and arithmetic assertions. This is a **demand model assuming approved budgets/capacity**, not a forecast that current admission controls will actually serve everyone. A lower bill caused by refusing uploads is not successful scalability.

1. 30-day month; visitors mean daily visits/sessions, not distinct authenticated MAUs. No credit/annual discount, VAT, promotional credits or multiple developer seats. Purchases convert **1.5%** of visits; one physical item/PDF per order; four transactional messages per order on average. These are planning inputs, not historical conversion data.
2. **12%** upload, with **1.15 photos/uploader** including replacements/second pets; **90%** of unique submitted photos pass validation. Average source ~5 MB plus processed derivatives => **6 MB stored/photo**. Some users upload 12 MP HEIC/JPEG; p95 input up to the 20 MiB cap. Do not assume every visitor uploads or buys.
3. **One initial preview per valid photo** (matching observed development setting), **25%** request two extra designs, **10%** request one regeneration => **1.6 requested artworks/valid photo**. This is conservative for multiple photos because the initial grant is actually session-global. Photo hashes/design/template identities avoid charging twice for identical restored work; model treats these submitted photos as new unique inputs, so no unsupported cross-user cache benefit is assumed.
4. Add **5% billable attempt overhead** for explicit regeneration/rework/failure risk beyond the requested mix. Actual automatic 429 retries may be unbilled; this is a conservative contingency, not a claim that the worker blindly retries paid failures. Successful retained artwork quantity excludes that contingency.
5. **$0.06 per image** central estimate, **$0.03–$0.20** sensitivity; validation **$0.0005/photo**. Five development settled image estimates were **$0.054943–$0.058413** (median $0.056133); five validation estimates were **$0.0004665** each. These are token-ledger estimates, not invoice reconciliation. All eight approved active templates currently reserve **$1**, not $0.06.
6. Current published Standard image rates for `gpt-image-2.6-sunburst`: text input **$5/M**, image input **$8/M**, image output **$30/M**. Central example 800 text + 1,750 image input + 1,400 image output tokens gives $0.060. Exact tokens vary by references/model/quality. [Provider calculation](../artwork-provider.mjs#L91-L97) uses configured token rates; confirm rates per active model before mixed-model deployments. Do not assume cached-image discounts with the current Images edit API.
7. Generation batch cycle **80 s**: ~10 s validation, ~65 s generation/download/normalization/storage, plus ~5 s polling/DB overhead. This is a cautious **assumption**, not measured p95. Development created-to-completed times were 24.617, 26.071, 34.878, 37.340 and 312.074 s, including queue/recovery; cannot isolate provider time. A 140 s cycle sensitivity lowers capacity by ~43%.
8. **8 MB retained per successful artwork** includes provider original, normalized PNG master, preview and thumbnail; **8 MB/PDF** per order. Storage model shows an explicitly proposed **30-day rolling retention**, not current implemented retention. Keep paid assets according to approved entitlement/audit terms. Additional backups, versions, quarantine and failures may add bytes. Also show a **180-day** sensitivity reflecting long-lived guest retention; this is not an enforced upper bound.
9. Public transfer **18 MB/visit** central: 60/40 homepage/product landings (~16.2/~11 MB) plus ~30% additional product views and repeat/overfetch overhead. Optimized target **2 MB/visit**, not measured achieved. Assumes mostly cold ad traffic, no large browser-cache benefit. Private/provider/Supabase egress **3 MB/visit** averaged across uploaders and downloads, conservatively all uncached for pricing; includes references/downloads/poll image churn. This separate bucket must not be added to Vercel public transfer a second time.
10. **40 Vercel CDN requests/visit**, **17 API requests/visit**, **five dynamic legacy assets/visit**, plus two minute schedulers (**86,400 calls/month**) for function estimates. Seventeen APIs roughly includes eight ordinary reads/events and `12% × 1.15 × 60` five-second polls during a five-minute uploader dwell. Actual queue stalls can make this dramatically larger.
11. Database **260 REST/RPC/signing calls per visit** rough envelope, **not 260 SQL statements or measured plans**: catalog five reads, gallery ~15 base reads/writes plus ~8 template signatures, ordinary cart/events, and ~8.28 extra full-gallery polls per averaged visit. Estimate 25 network calls/snapshot. Use actual telemetry to replace this; exact counts depend on signed assets, ownership and cart state.
12. 50% analytics consent × eight permitted browser events => **four events/visit**. Durable worker queue planning input **0.25 events/visit**; a separate all-browser-events durable-queue sensitivity is required. Current replay disabled; no automatic per-visitor replay bill. Authenticated MAU assumed below included quota; guest cookies are not Supabase Auth MAUs. If 300,000 visits become >100,000 billable Auth MAUs, add the published $0.00325 excess-MAU rate.
13. Advertising burst: **20% of a day's visitors in ten minutes**, optionally 25% upload sensitivity. Generation arrivals follow the same central behavior. A five-minute average browsing session implies up to ~10/100/1,000 concurrent visitors during that burst, before long generator waits increase dwell.

Formulas with $V$ daily visitors:

$$P=V\times0.12\times1.15=0.138V$$
$$G=P\times0.90\times(1+0.25\times2+0.10)\times1.05=0.208656V$$
$$C_{AI,month}=30(P\times0.0005+G\times0.06)=0.3776508V$$
$$S_{30,GB}=30(6P+8G/1.05+8\times0.015V)/1000=0.0761328V$$

## 8. Demand, infrastructure cost and bottlenecks by traffic level

### Daily/monthly demand

| Metric | 100/day | 1,000/day | 10,000/day |
| --- | ---: | ---: | ---: |
| Visits/month | 3,000 | 30,000 | 300,000 |
| Photos/day | 13.8 | 138 | 1,380 |
| Requested artworks/day | 19.9 | 198.7 | 1,987.2 |
| Billable image attempts/day | 20.9 | 208.7 | 2,086.6 |
| Orders/day / emails/day | 1.5 / 6 | 15 / 60 | 150 / 600 |
| Public delivery/month, current model | 54 GB | 540 GB | 5.4 TB |
| Public delivery/month, optimized target | 6 GB | 60 GB | 600 GB |
| Private/provider egress/month | 9 GB | 90 GB | 900 GB |
| Assets retained at 30 days | 7.6 GB | 76.1 GB | 761.3 GB |
| Assets retained at 180 days | 45.7 GB | 456.8 GB | 4.57 TB |
| CDN requests/month | 120,000 | 1.2 M | 12 M |
| Estimated function calls/month | 152,400 | 746,400 | 6.686 M |
| Estimated DB/storage network calls/month | 0.78 M | 7.8 M | 78 M |
| Browser analytics events/month | 12,000 | 120,000 | 1.2 M |

### Monthly central cost model

| Item | 100/day | 1,000/day | 10,000/day |
| --- | ---: | ---: | ---: |
| Vercel one Pro developer seat | $20 | $20 | $20 |
| Flat Rate CDN capacity tier | $0 | $20 | $100 |
| Supabase Pro + assumed compute | $25 Micro | $30 Small | $75 Medium |
| Independent worker hosting allowance | $20 | $40 | $120 |
| Resend transactional | $0 | $0 | $20 |
| PostHog anonymous product events | $0 | $0 | $10 |
| Backup/monitoring allowance | $10 | $20 | $60 |
| Storage above 100 GB (30-day retention) | $0 | $0 | $14.09 |
| Uncached egress above 250 GB | $0 | $0 | $58.50 |
| Function/origin/build contingency | $10 | $25 | $100 |
| **Infrastructure subtotal** | **$85** | **$155** | **$578** |
| AI images + validation | $37.77 | $377.65 | $3,776.51 |
| **Central total/month** | **$123** | **$533** | **$4,354** |
| Planning range: infra + $0.03–$0.20 image sensitivity | **$84–$245** | **$320–$1,554** | **$2,399–$13,540** |

Range uses infra allowances **$65–$120 / $130–$300 / $500–$1,000**, not probabilistic confidence bounds. Worker/monitoring/function contingency are **budget allowances, not provider quotations**. They do not promise the 80-slot instantaneous burst capacity below. At 1,000/day Resend Free fits 60/day and 1,800/month, but Pro **+$20/month** is sensible for ad spikes and operational headroom. The 10,000/day model exceeds Free's 100/day and 3,000/month.

Pricing source checks (accessed during audit): [Vercel pricing](https://vercel.com/pricing), [Flat Rate CDN tiers](https://vercel.com/docs/pricing/flat-rate-cdn), [function limits](https://vercel.com/docs/functions/limitations), [Supabase pricing](https://supabase.com/pricing), [Resend pricing](https://resend.com/pricing), [PostHog pricing](https://posthog.com/pricing), [OpenAI detailed pricing](https://developers.openai.com/api/docs/pricing).

Important billing qualifications:

- Flat Rate CDN model assumes eligible enrollment: Pro includes **1 M requests/1 TB**, next **$20 for 10 M/50 TB**, **$100 for 50 M/50 TB**. **Not verified enabled on this team.** If on-demand billing applies, replace these rows with actual regional request/transfer rates and credits. Public artwork supporting a storefront is different from a bulk-download service; eligibility remains subject to provider terms. CDN caching saves compute, not transfer bytes.
- Vercel compute starting prices: active CPU **$0.128/hour**, memory **$0.0106/GB-hour**, invocations **$0.60/M**, origin transfer from **$0.06/GB**. Pro credits, shared Fluid instance occupancy, regions and builds affect the bill; do not bill all AI wall-clock latency as CPU. The contingency is not an exact calculated invoice. With 6.686 M function calls, the gross invocation component alone is only ~$4.01; network/memory/bundle/queue behavior is more important.
- Supabase Pro $25 includes $10 compute credit. Small $15 compute makes total $30; Medium $60 makes total $75. Compute choice is a proposed load-validation starting point, **not certified sufficient hardware**. A second Micro environment adds ~$10/month in the same Pro organization; dedicated higher compute, PITR (~$100/month per seven-day window), offsite private-object backup copies and restore drills are extra. DB backups do not contain stored photo bytes.
- Storage $0.0213/GB-month beyond 100 GB; uncached egress $0.09/GB beyond 250 GB (cached $0.03 with a separate allowance). Apply organization-wide quotas, not a fresh quota per project. 180-day retention at 10,000/day raises storage overage from ~$14 to **~$95/month** before backups. With no reliable purge policy, retention can exceed 180 days.
- PostHog first 1 M product events free; next tier $0.00005/event => **about $10/month** at the modeled 1.2 M anonymous events, included in the central subtotal assuming all are ingested. Identified-event add-ons and extra server identity/durable events can cost more. Recordings remain $0 in the current disabled-replay configuration. Enabling 100% replay would be a new, substantially different cost/security decision.
- Excludes advertising spend, Stripe fees, Artelo manufacturing/shipping/tax, refunds/replacements, human QA/support, domains, developer labor and paid image enhancement. These can exceed infrastructure costs. This is infrastructure plus AI inference, not contribution margin or complete business operating expense.

### Budget / behavior sensitivity

At the central one-preview behavior daily AI spend is **$1.26 / $12.59 / $125.88**. The shared **$25** rolling-day gate supports roughly **1,986 visits/day** on average under central cost assumptions, **before unresolved $1 reservations** reduce admission. With three initial previews: **46.9 / 469.5 / 4,694.8 images/day**, AI **$84.71 / $847.13 / $8,471.27 per month**, daily spend **$2.82 / $28.24 / $282.38**. The gate would bind already near 885 daily visits in that alternative.

Reservations, not just actual inference costs, matter: **25 unresolved $1 image reservations** can exhaust a $25 budget immediately even if each later settles near $0.06. Unresolved charges count indefinitely. At scale, approve budget headroom for expected daily spend **plus outstanding reservations and uncertainty**, and rate-limit admission before expensive processing. Do not simply switch off caps.

The executable model labels its comparison `dailyActualAiWithinBudget`, **not capacity or admission sufficiency**. A separate conservative snapshot gives entire-burst image reservations of **$4.17 / $41.73 / $417.31**; adding daily central AI spend gives **$5.43 / $54.32 / $543.20**. Only the first fits $25. This assumes the whole burst is outstanding at once; actual ten-minute admission depends on settlements, other validation reserves and earlier unresolved work. At 1,000/day only ~$12.41 headroom remains after daily actual spend. Do not treat the day's 209 image reservations as permanently outstanding: successfully settled jobs release unused reserve. No live arrival/settlement queue simulation or cap-exhaustion test was performed.

If 25% rather than 12% upload, image/photo/AI/storage demand is ~**2.08×** at equal visits, excluding fixed order assumptions. One initial preview on the selected design, progressive paid-intent additional generation, reuse of exact approved results and smoother ad pacing are the largest controllable inference-cost levers. Changing output quality requires visual approval, not only a cost comparison.

## 9. Advertising spikes and queue capacity

For an 80 s batch cycle, ideal service capacity is **45 images/hour at one slot** or **135/hour at three**, before outages/provider limits and failed-photo sweep overhead. At a 140 s cycle those fall to **25.7/77.1 per hour**. Budget/RPM constraints can lower them further.

| Central model | 100/day | 1,000/day | 10,000/day |
| --- | ---: | ---: | ---: |
| One-slot processing hours/day | 0.46 h | 4.64 h | **46.37 h** |
| Image arrivals in 20%/10-minute burst | 4.2 | 41.7 | 417.3 |
| Arrival rate in burst | 0.42/min | 4.17/min | 41.73/min |
| Entire burst's service time, one slot | 5.6 min | 55.6 min | 556.4 min |
| Entire burst's service time, three slots | 1.9 min | 18.5 min | 185.5 min |
| Slot equivalents for ≤70% utilization during burst | 1 | 8 | 80 |

Service time above is work-to-drain from an empty queue, **not each user's queue wait**. Arrivals spread over ten minutes overlap processing; after the burst, approximate additional drain time is service time minus ten minutes when positive. At 10,000/day three slots leave ~**175 minutes** of extra drain after the ten-minute burst, if admission/budget allowed all jobs. Stale-job detection applies to running jobs, not necessarily queued users, so the queue can stay slow rather than automatically recover.

For steady load over an eight-hour active window, one-slot utilization is ~6% / 58% / 580%. At 10,000/day a **nine-slot** global cap across at least three three-claim workers gives ~405/hour, ~64% utilization under the 80 s assumption. That is a reasonable **test candidate for daily workload**, not enough for a concentrated 41.7/min ad burst. Eight-slot equivalent at 1,000/day and 80 at 10,000/day are mathematical burst requirements, not recommendations to immediately buy/enable those slots. Validate provider RPM/TPM and per-worker memory first.

Illustrative unshaped 80-slot burst hosting: at least **27 three-claim workers**; assuming $40/month each => **$1,080/month worker allowance**, versus $120 central. That adds ~$960/month but does not remove global locks, budget reservation limits or provider RPM. A queue with clear wait estimates, early backpressure and campaign pacing is preferable to funding idle burst capacity before conversion is established.

Under the rough network-call model, 10,000/day is ~**30 DB/storage network calls/s daily average**, but 20% in ten minutes is ~**867/s**; function demand is ~73/s in that burst before static cache effects. No database benchmark demonstrates that shared Micro/Medium hardware or the global lock can sustain this. Public transfer at 18 MB/visit × 2,000 visits is ~36 GB in ten minutes; the CDN can distribute bytes, but users on slow mobile links still suffer large downloads.

Expected first failures, in order: **shared session/upload admission → user-visible mobile loading → reservation/daily budget → absent or saturated generation workers → full-gallery polling/signing/session writes → durable analytics/email backlog → memory/cold-start/package limits**. Database ordering can vary by deployment/provider tier; these are reasoned bottlenecks, not observed production incidents.

## 10. Prioritized actions and validation gates

### Before more advertising

1. Correct the shared IP admission design with trusted platform/session controls and regression tests; keep separate deliberate global bot/spend protection.
2. Produce visually approved responsive public WebP/AVIF variants, remove embedded image payloads and unrelated eager requests; cache versioned assets. Target public bytes ≤2 MB/visit and confirm actual selected LCP priority/geometry.
3. Unhide/render public homepage/product content before gallery restoration; preserve a separately loading bag/session state. Avoid homepage-first image requests on direct product landings. Validate product selection, checkout and no stale cross-customer UI regressions.
4. Deploy supervised gallery/print/status workers and confirm environment isolation, generation provider rates, approved templates, global cap and reservation headroom. The current one-slot/$25 settings are not a 10,000/day setup.

### Before 1,000/day

5. Narrow/adapt polling, cache public catalog with safe invalidation, batch owned signing and throttle session renewal. Bound failed-photo maintenance. Recheck the pending migration rollout separately.
6. Instrument RUM, p95 API/DB/provider latency, peak RSS/CPU, queue arrival/completion/age, lock waits, 429/timeout rates and cost-per-uploader; test representative 5/20 MiB JPEG/HEIC, validation rejects and slow providers in an isolated environment.
7. Stage a ten-minute 200-visitor synthetic campaign with providers stubbed and budget controls enabled, then a small explicitly approved provider throughput sample. Never load-test the live paid-generation endpoint indiscriminately.

### Before 10,000/day

8. Test 2,000-visitor/10-minute burst and an eight-hour steady workload against representative indexed DB volumes; verify backpressure/recovery and provider-approved concurrency. Include outages, lease expiry, worker deploys, unknown charges and queue draining after restart.
9. Approve retention/offsite backup/restore, compute and delivery plans, spend alerts and capacity limits; verify actual billing/usage across organizations. Increase scheduler throughput only after measuring accepted durable events and maintaining fences/idempotency.
10. Accept scale only with observed queue stability, p75 web vitals, API p95 targets (proposed ≤500 ms ordinary reads / ≤1 s snapshot), bounded memory, no lost/duplicated jobs and tested recovery. **None of these production-scale acceptance tests has been completed in this audit.**

## Reproducibility

- [scripts/audit-performance.mjs](../scripts/audit-performance.mjs): safe synthetic browser/HTTP benchmark, configurable base URL and 1–10 repetitions; default isolated local preview. Outputs JSON lines to stdout. Keep long runs out of the normal unit suite.
- [scripts/model-performance-costs.mjs](../scripts/model-performance-costs.mjs): prints assumptions, central scenarios and three-initial-preview sensitivity; pure arithmetic, no network or credentials.
- [test/performance-cost-model.test.mjs](../test/performance-cost-model.test.mjs): guards scaling arithmetic and explicitly distinguishes demand from current budget/capacity.
- Measurements are snapshots. Repeat after asset/loading/deployment changes with the same fixture/device conditions and a separate authorized end-to-end gallery latency test. Do not substitute stubbed gallery times for real customer p95.

Validation completed: fresh production build passes (pre-existing sandbox tracing warning retained); **24 successful cold-browser samples** across two environments, two routes and two device profiles; **five model regression tests pass, zero skips**; TypeScript, both script syntax checks, editor diagnostics and whitespace checks pass; **44 local report links/line ranges validated**. No full production database/provider load test, real-user percentile measurement or live generation throughput certification is implied.