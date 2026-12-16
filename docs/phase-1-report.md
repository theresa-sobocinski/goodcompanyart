# Phase 1 implementation report

## Status

**Local foundation implemented and tested; hosted integration not yet complete.**
Do not represent this as a verified production launch. No real payment,
manufacturing order, production photo access, or customer email was executed.

Supabase `goodcompany-development` was created directly in the Wallace organization
on the free plan, in Americas (`us-west-2`), with Data API enabled and automatic RLS enabled.
Project reference: `navlopvvtvpgbxhcdjyk`. The user explicitly authorized pausing
`wallace-production` to free the slot. Dashboard status confirms it is paused; that app's
database/API will be unavailable while paused. The personal project and already
paused billing sandbox were not changed. No production companion piece project exists yet.

**Reset the new database password privately before use:** the dashboard-generated
password appeared in browser automation output. Do not copy it into the app or
reuse it. Set a fresh password through Supabase database settings, outside chat.
No credentials were committed or inserted into local environment files.

## 1. Reused functionality

- Original branding, HTML storefront, frame swatches and embedded marketing images.
- Existing photo validation/processing, HEIC conversion and OpenAI adapters.
- Guest cookie sessions, customer claim/logout, saved galleries and favorites.
- SQL-owned persistent carts, UUID mutation receipts, revision conflict handling,
  immutable artwork versions and exact purchased snapshots.
- Existing Checkout Sessions, raw Stripe signature verification and payment RPCs.
- Existing print preparation, PDF validation, admin allowlist, asset retention,
  supplier upload reconciliation and bounded worker retry logic.
- Existing cost reservations, price configuration and all six historical migrations.

## 2. New and changed modules

- `app/`: typed App Router storefront/admin pages, API and allowlisted asset routes.
- `lib/server/`: server-only HTML source and streaming HTTP compatibility adapters.
- `next.config.ts`, `tsconfig.json`: framework/build/security/tracing configuration.
- `environment.mjs`: deployment-aware safety checks; NODE_ENV never enables real operations.
- `catalog.mjs`: public projection of database retail prices, no supplier costs/secrets.
- `product-catalog.js`: shared dimensions, frames, defaults and offline marketing catalog.
- `heic-assets.mjs`: isolated decoder worker; unsafe-eval is confined to that worker,
  which has no network access, not enabled for the storefront.
- `scripts/`: read-only-first database setup and secret-safe configuration checks.
- `supabase/config.toml`, `supabase/seed.sql`: reproducible development configuration.
- New catalog, isolation, database and migration-tool tests; Next.js browser harness.

The business modules remain `.mjs` and the preserved client remains JavaScript.
TypeScript checks the new framework boundary. A full business/client TypeScript
rewrite was intentionally avoided, rather than claiming it has already occurred.

## 3–4. Database changes

Migration: `supabase/migrations/202612060007_technical_foundation.sql` (after 001–006).

New relational tables: `customer_profiles`, `art_styles`, `designs`, `themes`,
`design_themes`, `product_sizes`, `frame_options`, `paper_options`, `shipments`,
`webhook_events`. New catalog entities have UUID primary keys and preserve unique
legacy string keys for existing references.

Security-invoker compatibility views: `customers`, `art_designs`, `art_themes`,
`orders`, `order_items`, `generation_jobs`, `fulfillment_jobs`, `audit_logs`,
`cost_events`, `bundle_rules`. These reuse existing authoritative entities rather
than duplicating orders, queues or cost ledgers. Order item projection IDs are
deterministic when legacy JSON lacks a valid unique line UUID; references in old
snapshots remain text, not falsely asserted relational foreign keys.

Extended existing variants, mappings, cost records, print jobs/files and order
snapshots with metadata, accounting and procurement verification. Unknown supplier
costs remain NULL, not zero. Legacy sub-cent token accounting is preserved alongside
explicit integer-cent accounting fields, not rounded away.

RLS, FK/geometry/monetary constraints, protected snapshot triggers and current
Artelo verification gates are tested with PGlite. **The hosted schema has not
been inspected or migrated**: credentials/connection are still required. Setup
refuses an unrelated or unbaselined existing database and applies each pending
migration atomically with a SHA256 ledger.

## 5. Environment requirements

See `.env.example` for names, disabled defaults and descriptions.

- App: `APP_ENV`, `APP_URL`; Vercel supplies `VERCEL_ENV`.
- Database: `SUPABASE_URL`, `SUPABASE_ENV`, `SUPABASE_SECRET_KEY` or legacy
  `SUPABASE_SERVICE_ROLE_KEY`, `SESSION_HMAC_SECRET` (at least 32 random characters).
- Public auth: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
- Isolation: `SUPABASE_PRODUCTION_PROJECT_REF`, `SUPABASE_PROJECT_REF`.
- Migrations: `SUPABASE_DB_URL` or libpq environment/service settings, never CLI arguments.
- Generation: `OPENAI_API_KEY`, `OPENAI_ENV`, `GENERATION_ENABLED`, confirmed
  pricing rates, reservation budgets and session quotas.
- Checkout: sandbox restricted/secret key, publishable key, verified webhook secret,
  shipping rate IDs; tax remains off until registrations/product tax code are confirmed.
- Fulfillment: Artelo credentials/integration, ICC profile, PDF confirmation and QA;
  all production switches must be enabled explicitly. Development/preview use mocks.

Create separate development/test/preview/production Supabase projects and Stripe
sandboxes; use separate OpenAI keys/budgets. Declaring environment labels does not
replace physically separate provider resources. Set Vercel secrets as sensitive
environment variables and do not expose them with NEXT_PUBLIC prefixes.

## 6. Catalog and Artelo verification

- Launch sizes: 9×12, 12×16 (default), 18×24; portrait 3:4 at 300 PPI.
- Computed trim pixels: 2700×3600, 3600×4800, 5400×7200.
- Preserved retail cents: 6900 / 8900 / 14900; Gallery three 21900. Duo is disabled
  until approved pricing exists; Single has no bundle discount.
- Eight existing oak/metal finishes retained, with standard/premium-ready metadata.
- Retail pricing is projected from existing database variants/settings. Offline
  prices are marketing only and carry no purchasing/supplier verification.
- No Artelo IDs or costs were invented. **All new Artelo configurations remain
  unverified**, and checkout rejects missing/stale/revoked evidence-backed mappings.
- Existing paper/mat descriptions are explicitly unverified legacy specifications.
  Physical mat inclusion, openings, frame profiles and supplier costs remain unknown.
  The simulated storefront mat is not asserted to be a purchased physical mat.
- The existing Artelo adapter's test flag is not assumed to be a safe sandbox.
  Development uses no-network mocks instead of creating supplier test orders.

## 7. Validation

- `npm run build`: successful optimized Next.js production build, no tracing warnings.
- `npm run typecheck`: passed.
- `npm test`: 100 passed, zero failed (local PGlite and isolated API fakes).
- `npm run test:next`: 58 passed, desktop/mobile against Next.js production server.
- `npm run test:browser`: 58 passed, preserved Node regression server.
- `git diff --check`: passed. Editor diagnostics: no errors.
- Eight build-tracing manifests audited: no local `.env`, vault or local-output paths.

These results do not establish hosted Supabase, OpenAI, Stripe, Artelo or Vercel
integration success. No cloud deployment or live supplier catalog verification ran.

## 8. Remaining blockers

1. Privately reset the newly generated database password; supply development keys
   and connection locally, inspect hosted schema, then apply all seven migrations.
2. Connect approved OpenAI pricing/keys and run real development validation/generation
   within a budget. Missing configuration continues to block uploads safely.
3. Verify Artelo catalog, each supplier cost, physical geometry, paper and mat specs;
   approve mappings with evidence and expiration. Supplier testing mechanism unverified.
4. Use a dedicated worker deployment: Next.js routes do not start interval workers.
   Choose queue/cron/worker hosting before claiming background generation is deployed.
5. Vercel functions have request-body limits below the legacy 20 MB upload allowance.
   Large uploads require a signed direct-storage upload/validation flow; current
   server upload routes cannot claim 20 MB support on Vercel.
6. Configure separate production/preview projects, HTTPS origins, trusted edge rate
   limiting, Vercel environment settings and a real preview deployment.
7. Webhook inbox infrastructure exists, but existing Stripe verified payment RPC
   remains the active receipt path. Artelo webhook verification is not implemented
   without documented signing semantics. Refund workflows are not Phase 1 features.
8. Administrative HTML is a data-free shell; protected data/actions require the
   existing bearer verification and explicit Supabase user-ID allowlist.
9. Customer contact remains authoritative in Supabase Auth; profile view does not
   duplicate email. Broader audit and finalized processing-cost feeds remain later work.

## 9. Phase 2 — Personalization

First connect/test private storage and workers. Then build Vercel-compatible direct
uploads, budgeted real generation, stable art style/theme metadata and persisted
customer auth; verify mockup versus physical geometry before enabling purchases.
Keep exact artwork versions independent of size/frame changes. Complete sandbox
Checkout/webhook and mocked fulfillment end-to-end before any production enablement.