# Public test-mode hosting

## Current public status (2026-12-14)

The owner requested public customer access, superseding the private-access plan
below. Hosted `PRELAUNCH_MODE=false`; **no preview password or tester allowlist
is required** for the homepage, collections, products, personalization or cart.
Admin authentication, guest order ownership, signed download capabilities,
webhook signatures and worker Bearer authorization remain unchanged.

- Both https://thecompanionpiece.com and https://www.thecompanionpiece.com return
   HTTPS 200 without authorization when tested against DNS-published addresses.
   This is not proof of ordinary www access on every network. Vercel verified the www CNAME
   `d9a8e041a3d0d6d1.vercel-dns-017.com`; Namecheap email DNS and forwarding stayed
   unchanged. TLS verification was not bypassed.
- Ordinary www access remains blocked on the owner's network: both the router
   at 192.168.1.1 and its IPv6 resolver return NXDOMAIN. Both Namecheap
   authoritative nameservers and Google DNS return the correct www CNAME; the
   CNAME target resolves even through the owner's resolver. Clearing the Mac's
   local DNS cache did not fix it. This isolates an upstream negative DNS result,
   not a deployment, password, TLS or missing alias error. Cache expiry timing is
   not known. Do not mark www ordinary-access verification complete or require
   customers to change browser settings as a launch solution.
- A Namecheap support chat was opened at 08:24 UTC on 2026-12-14 with the exact
   DNS results and a request to investigate cross-network NXDOMAIN. The automated
   assistant agreed the records are correct; human DNS-specialist transfer was
   requested. Its account/hold assertions are not independent human verification.
   No purchases, nameserver changes, or email DNS changes were authorized.
- Hosted development labels, Stripe test credentials, `ARTELO_MODE=test`,
   `FULFILLMENT_MODE=disabled`, production fulfillment/payment/email approvals
   false, `COMMUNICATIONS_MODE=off`, and `EMAIL_WORKER_ENABLED=false` retained.
- `GENERATION_ENABLED=false` remains deliberate to avoid paid generation costs.
   The public upload dialog explains generation is not available. A new generated
   preview/add-to-bag/checkout was not tested; no claim of full purchase readiness.
- Public browser checks: homepage, catalog, Character collection, Boop product,
   personalization upload dialog and empty cart open without password or login.
- Four explicitly fictional emails sent only from orders@thecompanionpiece.com
   to goodcompanyorders@gmail.com, with hello@thecompanionpiece.com reply-to.
   Resend reports all four delivered. The actual-domain signed webhook recorded
   four email.sent and four email.delivered events. This confirms Gmail server
   acceptance, not inbox placement, visual rendering or reply-forwarding receipt.
- The isolated CLI uses existing four v4-branded templates and sender gates,
   frozen requests/keys in an ignored private local test record, one send per
   invocation and a lock. It never loads customer orders or supplier clients.
   Fictional order/address/totals/tracking/delivery are disclosed; test download
   links open the public Boop sample, not a fabricated purchased entitlement.
   These inbox tests do not replace real-order queue/download lifecycle tests.
- No subscription upgrades, trials, paid generation, live charges or real
   manufacturing were started. 587 unit tests and TypeScript checks pass.

### Actual test deliveries

| Template | Resend ID | Provider result / signed receipt |
| --- | --- | --- |
| Confirmation | 01a27397-0fb4-7197-9d96-e5a518fef721 | delivered / email.delivered |
| Shipping | 01a27397-872e-7a18-b3df-e098a9d06697 | delivered / email.delivered |
| Delivery | 01a27397-8917-7bfa-8137-633bbee177dd | delivered / email.delivered |
| Digital ready | 01a27397-8b18-7460-a291-0cc3b5a55884 | delivered / email.delivered |

Everything below is historical private-setup context, not current access policy.

## Deployment update

The owner elected to proceed on the existing Hobby plan for private testing.
This is not a claim of Vercel commercial-use approval; the documented Hobby
terms caveat remains. No purchase, trial, upgrade or paid build machine was used.

- Existing project deployed with the Basic plan-default build machine. Current
   deployment: `dpl_BZm8oDKNJNhrR1f4VB6igYqgJ9rd`, READY, custom alias
   https://thecompanionpiece.com. Hosting target Production uses **development**
   application/Supabase labels and test-only Stripe credentials.
- Namecheap apex A records: `216.198.79.1` and `64.29.17.1`, copied from this
   project's Vercel verification output. BasicDNS nameservers retained. No Resend
   TXT/CNAME, DMARC, forwarding SPF/MX or hello forwarding changes.
- Vercel issued the TLS certificate. HTTPS was verified against the DNS-published
   address with certificate validation enabled. Public resolver returns both A
   records; the local macOS resolver still had a negative cached result.
- PRELAUNCH_MODE enabled, GENERATION_ENABLED=false, live payment/email/fulfillment
   approvals false, worker disabled. **Preview password not yet entered**, so
   the storefront fails closed with 503; it is not yet a usable authenticated
   preview. Once a private password is entered and redeployed, expect unauthorized
   401 and authenticated access.
- Actual-domain Resend webhook created through the API. Its signing secret was
   passed directly to the hosted secret store, never printed or committed.
   Invalid unsigned POST to `/api/resend/webhook` returns 400 `invalid_webhook`.
- Dedicated random cron secret stored directly in Vercel and development Vault.
   Existing development `pg_cron` and `pg_net` enabled; one-minute job
   `companion-development-email-worker` installed and active. Its HTTP target is
   the actual HTTPS domain, Bearer key resolved from Vault. No Vercel cron used.
   Worker and communications remain disabled, so the schedule does not authorize
   sending. Two scheduled invocations completed successfully and their HTTP
   responses were 200 with no timeout or transport error. A cron invocation alone
   is not inbox verification.
- `/api/internal/email-worker` rejects unauthenticated requests with 401.
   `/robots.txt` returns 200 and `Disallow: /`; headers contain noindex/nofollow.
- Vercel CLI's protected deployment check created a project automation-bypass
   secret automatically. No secret value was printed. Custom-domain requests
   reach the application's own cryptographic guards without this bypass.

Next private step: enter PRELAUNCH_PASSWORD in the existing project's Production
hosting environment (server-only Secret), at least 32 characters, then redeploy.
Never send the password through chat or an agent-visible browser.
All four actual Gmail tests remain **not sent/not verified**. After private
access works, qualify isolated v4 test orders before enabling the fixed-inbox
sandbox worker. Production sending and fulfillment must stay disabled.

The following original audit sections describe the pre-deployment state; this
update supersedes their “no deployments / no schedule” statements.

## Checked status

Vercel CLI authenticated as the existing account, active team Wallace
(`wallace-2f6b`), **Hobby** plan. Project `goodcompanyart` exists, Next.js,
root directory `.`, GitHub repository connected, production branch `main`.
CLI reports **no deployments**. No upgrade, purchase, deploy or website DNS
change has been made.

Hobby technically includes custom domains and automatic HTTPS, but Vercel's
[Terms section 4](https://vercel.com/legal/terms#hobby-plan) restrict Hobby to
personal/non-commercial use. This business's pre-launch testing is not confirmed
eligible. Obtain Vercel confirmation or approve a suitable alternative before
deployment; test-mode payments alone do not establish plan eligibility.

## Private access

`prelaunch.mjs` is used by the Next `proxy.ts` and legacy server. Configure
`PRELAUNCH_MODE=true` and a privately generated `PRELAUNCH_PASSWORD` of 32–512
characters (no CR/LF), never public/client configuration. HTTP Basic username
is `preview`. Enter credentials only in an unshared browser over HTTPS.

Without valid authorization pages, assets and mutation APIs return 401; missing
password fails closed with 503. All responses have noindex/nofollow/noarchive;
robots disallows every path. Search robots directives are not access control.
Exact POST Resend/Stripe/Artelo webhooks, authenticated GET worker and scoped
email thumbnails bypass Basic auth only because their handlers verify signatures,
Bearer token or image capability independently. Order/download pages still
require preview access during private testing. Do not disable platform protection
globally without checking webhook/worker accessibility and app guard coverage.

Required safe runtime: `APP_ENV=development`, `SUPABASE_ENV=development`, isolated
development Supabase project, `GENERATION_ENABLED=false`, Stripe test key only,
all live payment/Artelo/fulfillment/email gates disabled. Vercel Production alias
is a hosting target, not permission for business-production integrations; retain
development runtime labels. `VERCEL_ENV=production` alone does not enable live
services. Preview aliases require matching preview Supabase environment labels.

## No Vercel cron upgrade: Supabase scheduler

Read-only inspection of development `navlopvvtvpgbxhcdjyk` confirmed:
`pg_cron` 1.6.4 available/not enabled; `pg_net` 0.20.4 available/not enabled;
`supabase_vault` 0.3.2 already installed. No extension/schedule was activated.
Use existing database capacity; no separate scheduler subscription is required.
Existing project/compute limits still apply; a paused Free project cannot run jobs.

Once eligible hosting and HTTPS endpoint are ready:
1. Privately create a dedicated `CRON_SECRET` (not the Supabase service key).
2. Save the same secret in hosting and Supabase Vault, without agent-visible
   browser/SQL output. Use a dedicated Vault name `companion_email_cron_secret`.
3. Enable `pg_cron`/`pg_net` in development with explicit target verification.
4. Schedule every minute an HTTP GET to
   `https://thecompanionpiece.com/api/internal/email-worker`, Authorization Bearer
   secret read from Vault, HTTP timeout long enough for the bounded worker.
   `net.http_get` sends asynchronously; Cron success does not prove HTTP success.
5. Inspect HTTP status/body and Cron run history with credentials redacted.
   pg_net temporarily holds decrypted Authorization in its request queue; restrict
   database login/admin access. Vault is not protection from DB administrators.
6. Enable sandbox worker only after exact Gmail allowlist/root-domain/v4 approvals;
   never enable production sending. Disable/unschedule after testing if not needed.

## Domain and webhook sequence

After plan eligibility and a protected deployment are verified, add apex domain
to project and use its **actual** A/CNAME values. Keep Namecheap BasicDNS;
replace only root parking/redirect and optional www website record. Preserve
DKIM, rsend/send CNAMEs, DMARC, forwarding SPF and MX records and hello forwarder.
Validate TLS, unauthorized 401, noindex, signed thumbnail and secured worker
before sending test emails. Then configure actual-domain Resend webhook and
privately enter its signing secret. Do not expose signing-secret creation UI.

All four real email tests remain blocked until deployment, private secrets and
actual inbox receipt are available. Do not seed fake paid records into business
tables or run live Artelo submissions to generate emails. Use isolated test-mode
fixtures and server-enforced Artelo test orders or authenticated simulations.

## Next manual step

Confirm with Vercel whether private, password-protected pre-launch testing of
this commercial store is permitted on the existing Hobby plan. Do not click
Upgrade, start a paid trial or enter payment details. Resolve this first; secrets
and domain edits come later, one step at a time.