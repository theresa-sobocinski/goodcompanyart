# SEO and discoverability audit

## Scope and verdict

Requested December 15, 2026; live observations collected December 16, 2026 UTC. Audited the apex and www production domains, source, both application runtimes, and a read-only synthetic desktop/mobile browser session. **The deployed site is not SEO-ready.** Local metadata and privacy fixes are complete, but are **not deployed**. Product discoverability, Search Console ownership, and mobile performance remain launch priorities.

No deployment, DNS/account configuration, database writes, customer-photo reads, checkout creation, paid-provider activity, or customer emails were performed. Browser audits stubbed gallery/cart/analytics APIs and blocked other customer APIs and external tracking. An API checkout probe omitted the session ID and returned 400; it did not retrieve a real checkout. No private credentials were inspected.

## Checklist

| Area | Production observation | Local change / remaining action |
| --- | --- | --- |
| Titles and descriptions | Homepage has a branded title and a useful description. Product view uses the identical homepage title/description. | Preserved homepage copy and aligned legacy title. Unique product/category metadata requires independent public routes. |
| Canonicals | Neither apex nor www emitted a canonical; both serve the same homepage with HTTP 200. | Added apex canonical to the homepage in both runtimes. Next normalizes the root URL without a trailing slash. A www → apex permanent redirect remains recommended; no hosting/DNS settings changed. |
| XML sitemap | Both domains returned 404. | Added a valid sitemap. Only the canonical public homepage is listed. Preview/local scopes return an empty sitemap. No invented product URLs, private tokens, customer identifiers, or artificial last-modified dates. |
| Robots | Both domains returned 404 outside prelaunch mode. | Added production crawl rules, protected-route exclusions, and canonical sitemap reference. All preview/development/prelaunch scopes disallow all crawling. |
| Production indexing | Public homepage had no explicit indexing metadata. Synthetic order-query page had neither HTTP noindex nor private cache policy. Admin HTML had meta noindex but no HTTP noindex. | Added environment-aware meta robots and centralized HTTP noindex for APIs, admin, private/unknown routes, non-marketing queries and noncanonical deployment hosts. |
| Organization schema | No JSON-LD found in live homepage HTML. | Added minimal truthful Organization JSON-LD with public name, URL and image. No invented address, social profiles, legal identity, reviews or contact details. |
| Product schema | No Product JSON-LD found. | **Deferred** until products have crawlable canonical pages and server-visible product copy. Offers must use current validated retail data; availability must respect checkout verification. Do not fabricate InStock, reviews, ratings, offer validity, shipping or returns to gain rich results. |
| Open Graph | No OG tags in live HTML. | Added website/site-name/title/description/canonical URL/public image/alt and Twitter large-image metadata. Current share image is a public lifestyle image, not an uploaded photo. Dedicated 1200×630 artwork remains recommended for consistent cropping. |
| Image alt | Hydrated homepage and Martini product view had zero images missing alt on both desktop/mobile. Product view contained 10 empty alternatives. | Empty alternatives are intentional on named finish controls and aria-hidden decoration; not automatically failures. Public share image has descriptive alt. New regression checks homepage alt presence. Private originals must never become SEO images. |
| Semantic headings | Initial homepage HTML had no h1. Hydrated homepage had one h1; Martini had one h1. Four footer headings use h4. | Added public heading/copy fallback in server HTML with an explicit no-JS message. In Next, fallback remains hidden during startup but is visible without scripting; this is not full SSR of the catalog. Footer heading skips are a minor remaining semantic cleanup, not the major indexing blocker. |
| Search-friendly URLs | Product selected with `?product=oil-0`; collections/info use SPA state/buttons. No `#app a[href]` links in sampled homepage/product views. | Query-driven product/collection URLs now conservatively receive noindex rather than a misleading independent listing. Add real server-rendered product/collection/info paths and normal anchor links before advertising these in a sitemap. |
| Duplicate content | Apex/www and product query return the same initial HTML and homepage metadata. | Apex canonical reduces homepage duplication. Query views excluded from index; do not treat them as canonical product pages. www redirect and true route-specific content still needed. |
| Search Console | No public Google domain-verification TXT record found. Dashboard access required an account sign-in/verification step. | Ownership, existing properties, submissions, indexing reports and Core Web Vitals reports **unverified**. Optional public URL-prefix verification metadata is supported, but no token or DNS record was invented. |
| Core Web Vitals | Synthetic mobile LCP/CLS poor; see measurements below. | No field-pass claim. RUM/CrUX/Search Console 28-day p75 and INP require verification. Existing local performance work is not evidence of a production improvement. |
| Mobile search | 390px-wide sampled homepage and product had no horizontal overflow; metadata and crawlability still deficient. | Browser SEO regressions cover desktop and mobile in both runtimes. Poor LCP/CLS and absent product routes remain mobile search risks. |

## Privacy and indexing policy

Implementation: [shared SEO policy](../seo.mjs), [Next proxy](../proxy.ts), [legacy entry point](../server.mjs), [client navigation protection](../gallery-client.js), [robots route](../app/robots.ts), [sitemap route](../app/sitemap.ts).

- Preview/local/prelaunch scopes: all responses receive `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet, noimageindex`; robots disallows crawling and sitemap contains no URLs. Existing prelaunch authentication remains intact. Noindex is **not** password protection; normal preview authentication should remain enabled in hosting.
- Vercel deployment scope takes precedence over application/payment/database mode. A production deployment can run sandbox services without turning its public marketing homepage into a preview. Explicit `SEO_INDEXING_ENABLED=false` disables indexing everywhere. A `true` value cannot override a preview scope.
- Only the public homepage on the canonical apex/www hosts is eligible for HTML indexing. Unknown routes, admin pages, all APIs, checkout/order/account/upload/preview paths and the legacy index alias receive restrictive headers. Production deployment aliases on other hosts remain noindexed.
- Query keys are an allowlist of standard marketing attribution parameters. All other keys—including order, session ID, confirmation, token, photo, product and collection—trigger HTTP noindex and private no-store. This is deliberately conservative until public product routes exist. Marketing values must never be used to carry customer data.
- Fragment credentials are not sent to the server and are not separate crawlable pages. Client hash/popstate/render protection adds restrictive metadata for credential-bearing fragments, nonpublic SPA views and personalized state. It does not mutate React-owned public metadata. If multiple robots tags exist, crawlers use the restrictive directive; server headers remain the primary policy for requests they can inspect.
- Generated previews, photos, paid downloads and checkout/order API responses are not in the sitemap, canonical URLs, share metadata or Organization data. Authentication/ownership/payment checks and private Storage buckets remain the actual access controls; this audit does not weaken them.
- The application does **not** control headers on direct Supabase signed Storage URLs. Existing private buckets and short expiry are important, but signed URLs are bearer capabilities: intentional sharing or previously downloaded copies cannot be made private by robots rules. `noimageindex` discourages indexing from the containing application page; it is not universal revocation. Never publish a photo/token in a crawlable public link. See [prior security/privacy audit](security-privacy-audit.md) and [digital delivery audit](digital-artwork-delivery-audit.md).
- Robots disallows protected API/admin paths to reduce discovery; that does not itself remove already indexed URLs. Sensitive query pages are not disallowed by query pattern, allowing crawlers to see their noindex response. If any sensitive URL is already indexed, use Search Console removal plus access controls and token rotation/revocation where supported; do not submit a private live token for URL Inspection.

## Performance evidence

Fresh production sample using [read-only performance script](../scripts/audit-performance.mjs), one run per view/device, empty successful gallery/cart fixtures, analytics blocked, cold browser contexts. Mobile: 390×844, DPR 2, 4× CPU slowdown, 1.6 Mbps down/750 Kbps up, 150ms added latency. These are **lab observations, not real-user p75**, and exclude real gallery latency.

| View | Desktop LCP | Mobile LCP | Desktop CLS | Mobile CLS | Mobile encoded resources |
| --- | ---: | ---: | ---: | ---: | ---: |
| Homepage | 3.316 s | 33.932 s | 0.250 | 0.604 | 16.22 MB |
| Martini product query | 2.308 s | 54.160 s | 0.250 | 0.604 | 11.03 MB |

Mobile JS transferred roughly 738 KB. Largest public PNGs were 2.66–4.04 MB; the lifestyle WebP was about 984 KB. Sampled live hero/product images had no srcset. Homepage startup-ready was about 6.57 s mobile; product about 6.37 s. Lab long-task blocking totals were only 1/10 ms; **TBT is not INP**, and no meaningful user interaction distribution was measured.

Google's good thresholds at field p75 are LCP ≤2.5 s, INP ≤200 ms, CLS ≤0.1. The mobile lab result is far outside LCP/CLS targets. Prioritize responsive compressed public display images, avoid offscreen artwork downloads, reserve layout space, and reduce startup script/catalog work and the initial hidden-app transition. Do not resize private photos or production masters through a public optimization endpoint. Local responsive-image/startup work already exists, but this report does not claim it is deployed or measured as improved. See [performance/scalability audit](performance-scalability-audit.md).

## Search Console owner handoff

1. Complete Google sign-in/verification in the owner's own browser. No account-security settings were changed here.
2. Confirm whether the `thecompanionpiece.com` Domain property already exists. A missing Google TXT does not prove there is no URL-prefix verification or prior ownership.
3. Prefer a Domain property covering apex/www/HTTPS. Add the exact Google-issued TXT in DNS and verify; alternatively configure the exact public `GOOGLE_SITE_VERIFICATION` token for the canonical HTTPS URL-prefix property and deploy.
4. Deploy the reviewed source; verify the production homepage is indexable, protected URLs have noindex, and discovery files return 200. Ensure `PRELAUNCH_MODE` and any indexing kill switch are intentionally set.
5. Submit the canonical sitemap URL. Inspect **public** homepage rendering, canonical selection and indexing eligibility. Monitor Page Indexing, Sitemaps, Crawl Stats, Manual Actions and Security Issues. Use temporary removal for accidentally indexed private URLs; maintain access controls as the permanent fix.
6. Read mobile/desktop Core Web Vitals field reports. Validate public Product pages with Google's Rich Results Test only after those pages and truthful schema exist. Do not expect Product rich results from Organization markup alone.

## Validation and outstanding priorities

- [SEO unit policy tests](../test/seo.test.mjs) cover deployment scope, noncanonical hosts, private URLs/query keys, sitemap allowlisting and safe JSON-LD serialization.
- [SEO browser tests](../test/browser/seo.spec.mjs) cover actual HTTP metadata/headers/discovery routes, fragment navigation, heading/alt and mobile overflow in legacy and Next runtimes. [Catalog tests](../test/catalog.test.mjs) preserve all other marketing markup/assets while accepting the deliberate fallback.
- Full unit suite: **728 passed, zero failed/skipped**. Focused SEO/catalog/prelaunch: **26 passed**. Final browser validation: **24 passed** across both runtimes/devices, including production-head-emulation private hash navigation. All **13 local report links** resolved.
- Typecheck and production build passed. Existing sandbox-commerce dynamic-file tracing warning remains; not introduced by SEO. No live deployment was performed.

**P0:** deploy and reverify private noindex + public metadata/discovery routes; complete Search Console ownership. **P1:** crawlable product/collection/info routes with server-visible content, normal links, unique metadata and truthful Product schema; responsive public assets and layout/startup performance. **P2:** permanent www canonical-host redirect, dedicated social crop, footer heading cleanup and ongoing field monitoring.