# Email-only scheduler deployment

For the current fixed root sender/Gmail-only test exception, activation cutoff,
exact environment and blockers, see [email readiness](transactional-email-readiness.md).
Production now also requires verified reply-to receipt, the exact branded sender,
canonical HTTPS origin, webhook secret and `COMMUNICATIONS_PRODUCTION_NOT_BEFORE`.

## Status and scope

This change adds code, not an active scheduler or production approval. Deployment
is required before `/api/internal/email-worker` exists on a hosted storefront.
`EMAIL_WORKER_ENABLED` defaults off; only the exact value `true` enables it.
No hosting configuration, credentials, databases, provider settings or production
flags have been changed. No active Vercel cron configuration is committed.

The GET handler in [email-scheduler.mjs](../email-scheduler.mjs) is dispatched first
by [server.mjs](../server.mjs). The existing Node.js
[API catchall](../app/api/%5B...segments%5D/route.ts) already dispatches GET and has
`maxDuration = 60`. No new Next route is required. A static export cannot run this
worker; deploy the server-capable Next application or the existing Node server.

The handler awaits `runCommunicationsWorkerOnce` with **one job** per request.
It never invokes `runOperationsWorkerOnce`, finance reconciliation, Artelo APIs,
supplier status polling or manufacturing. The communications worker can queue
already-detected owner alerts when its existing owner policy approves them; this
does not refresh financial/supplier incidents.

## Secure configuration

Set these values privately in the hosting environment, never in source control,
public `NEXT_PUBLIC_*` variables, URLs, logs or screenshots:

- `CRON_SECRET`: a newly generated cryptographically random token, at least 32
  printable ASCII characters, at most 512, without whitespace. Prefer 32 random
  bytes encoded as 64 hexadecimal characters. Generate/store it outside an
  agent-visible browser. Use a dedicated secret, not a service/API key. Rotate
  immediately if exposed. The only accepted header is
  `Authorization: Bearer <CRON_SECRET>` with the exact configured token.
- `EMAIL_WORKER_ENABLED=true`: explicit opt-in **after** validation. Leave unset
  or `false` on other deployments. This flag does not itself approve live sends.
- `SUPABASE_URL` (or `NEXT_PUBLIC_SUPABASE_URL`) and `SUPABASE_SECRET_KEY` (or
  `SUPABASE_SERVICE_ROLE_KEY`): URL and server-only privileged key for the intended
  project. Public/anonymous keys are not a replacement for the privileged key.
  If both URL variables exist, they must identify the same origin.
- Set `APP_ENV` and `SUPABASE_ENV` to the intended environment. Hosted URLs must
  be HTTPS, without embedded credentials, query strings or non-root paths.
  `SUPABASE_ENV` must match the effective app environment. Vercel's injected
  `VERCEL_ENV=preview` overrides the effective app environment to preview.
- Set `SUPABASE_PRODUCTION_PROJECT_REF` on nonproduction deployments to the real
  production project ref, so the existing safeguard rejects accidental access
  to that project. Nonproduction credentials must belong to an isolated project;
  environment labels alone are not proof of isolation.

Authentication happens before disabled checks. Missing/invalid secret returns
503; missing/invalid Bearer header returns 401. Comparison uses constant-time
equal-length SHA-256 digests, including unequal-length supplied tokens. Only GET
is supported (405 otherwise). All handler responses use `Cache-Control: no-store`.
Authenticated disabled/unapproved configurations return 200 with
`{"ok":true,"disabled":true,"processed":0}` without constructing a scheduler
client, claiming jobs or making database calls. The existing server imports still
perform their normal startup configuration validation independently.

For enabled, approved work, `assertSupabaseEnvironment` runs before client
construction or worker execution. Unsafe/missing database configuration, client
failures and worker failures return only
`{"error":"email_worker_unavailable"}` with 503, never raw errors or PII.
Successful responses contain only `ok`, `disabled` and a bounded `processed`
count; processed is not a guarantee of provider delivery.

## Validate sandbox before approving production

Use an isolated, nonproduction deployment and Supabase project, with
`APP_ENV=preview`, `SUPABASE_ENV=preview` on a Vercel Preview deployment (or matching
development/test settings on a nonproduction Node host). Set:

- `COMMUNICATIONS_MODE=sandbox`.
- `RESEND_API_KEY`, `RESEND_FROM_EMAIL` on a dedicated sandbox sender domain,
  `RESEND_DOMAIN_VERIFIED=true` only after verifying that domain with Resend.
- `RESEND_SANDBOX_ALLOWLIST_VERIFIED=true` only after approving a test allowlist;
  `RESEND_SANDBOX_RECIPIENTS` and `RESEND_TEST_RECIPIENT` to the explicitly approved
  test mailbox. The latter is required for newer transactional sandbox jobs.
- `RESEND_NONPRODUCTION_DOMAINS` containing that sender domain and
  `RESEND_PRODUCTION_DOMAIN` identifying the real production sender domain.
- `RESEND_REPLY_TO_EMAIL`, `COMMERCE_SUPPORT_EMAIL`, `APP_ORIGIN` identifying this
  deployment, and the existing private `SESSION_HMAC_SECRET` (at least 32
  characters) required for confirmation links and email assets.

Install the project's required communications/transactional migrations before
running jobs. Validate rendering, secure asset/link access, frozen retries,
lease fencing and signed Resend delivery webhooks on the test deployment. An
accepted send is not a delivered email. Do not log response payloads or recipients.
Vercel Cron runs on production deployments, not Preview: use an authenticated
manual request or a separately managed sandbox scheduler for Preview validation.

Production requires a separate explicit operator approval and deployment:
`APP_ENV=production`, `SUPABASE_ENV=production`, the intended production database,
and on Vercel `VERCEL_ENV=production` (platform supplied). Only after verifying the
production sender/domain, templates, links, webhook and monitoring, approve
`COMMUNICATIONS_MODE=production`, `RESEND_ALLOW_PRODUCTION_SEND=true` and
`EMAIL_WORKER_ENABLED=true`. Existing policy also requires live-mode jobs. Preview
deployments cannot bypass production send safeguards by setting `APP_ENV` alone.
Do not copy these live flags to development/Preview. This implementation does not
set any of them or authorize live emails, payments, refunds or fulfillment.

## Optional Vercel Cron: Pro or higher required for every minute

Vercel Hobby allows daily cron schedules, not an every-minute cadence; daily
execution cannot meet a prompt transactional-email SLA. Committing a per-minute
schedule to a Hobby project can fail deployment validation, even when the runtime
worker is disabled. The hosting plan is not established by this repository, so no
active cron file is added. Confirm the current plan and limits in Vercel before
enabling the following **optional configuration example** on Pro or higher:

```json
{
  "crons": [
    { "path": "/api/internal/email-worker", "schedule": "* * * * *" }
  ]
}
```

This is a proposed root Vercel configuration, not an installed file. Merge its
cron entry with any existing configuration; preserve all other keys and schedules.
Configure the private `CRON_SECRET` in the Vercel project's production environment:
Vercel supplies the matching Bearer header on cron GET requests. Deploy after
setting configuration; editing local code or hosting environment settings alone
does not activate a new deployment. Check redirects, canonical domain, deployment
protection and function duration limits so authenticated cron requests actually
reach the handler. Do not disable deployment protection globally as a workaround.

Cron delivery is not an exact-time or exactly-once guarantee. The 60-second
catchall execution allowance must be supported by the plan/platform. The scheduler
shares a 40-second transport deadline across database and provider calls, caps each
transport request at 10 seconds, and preserves any stricter upstream abort signal.
One job limits work, but CPU rendering/cold starts/platform overhead still require
measurement; this is not a hard end-to-end wall-clock guarantee. No detached
`Promise.race` work continues after a successful response. A platform kill or
ambiguous provider timeout is recovered by the existing durable job leases,
persisted request/idempotency keys and retry/review policy, not by blind resending.

At one job per minute, capacity is at most 60 processing attempts per hour, reduced
by retries/empty claims. Monitor queue age/backlog, cron failures and delivery
webhooks. A per-minute cron alone is not proof of an email SLA. For higher load or
strict latency, provision an appropriately frequent authenticated external
scheduler or a dedicated email worker with validated capacity; Hobby's daily cron
is not an acceptable substitute. External schedulers must keep the Bearer secret
private, use HTTPS GET without redirects, and target only the approved deployment.

## Overlap, testing and rollout

Overlapping invocations deliberately delegate to existing database claims,
lease tokens and fenced begin/finish RPCs. There is no process-local lock (which
cannot protect multiple serverless instances), no new queue, and no database
lease bypass. Do not also run an unbounded scheduler without capacity review.

[Scheduler tests](../test/email-scheduler.test.mjs) use only synthetic environment
objects, injected transports/workers and stubbed RPCs, including concurrent actual
communications-worker delegation. They require no secrets or external calls.
Run them with dotenv disabled using `DOTENV_CONFIG_PATH=/dev/null` and Node's test
runner targeting that test file. Before rollout, verify authenticated disabled
responses, unauthenticated rejection, safe error responses and cache headers on
the intended deployed endpoint. Then approve sandbox sends, monitor, and obtain
separate production approval. Roll back delivery by setting
`EMAIL_WORKER_ENABLED=false` and redeploying as required; disable the schedule too
if requests should stop. Already accepted/in-flight sends are not recalled.