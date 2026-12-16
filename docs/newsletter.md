# Newsletter signup

The footer uses single opt-in. Submitting an email is the subscription consent;
no verification email, Resend configuration, or confirmation link is required.

`POST /api/newsletter/subscribe` validates and normalizes the email and calls the
service-only `newsletter_subscribe` RPC. The form shows “You've been added to the
newsletter.” only after storage succeeds. Failures retain the email for retry.

Supabase stores the normalized email, active/unsubscribed status, signup source,
consent/subscription timestamps, creation/update timestamps, and unsubscribe time.
Repeated active signups keep one row and preserve original consent. A new signup
after unsubscribing records renewed consent. Subscriber rows are not public.

## Deployment

Apply both newsletter migrations in order:

- `202612120001_newsletter.sql` creates the private subscriber table.
- `202612120002_newsletter_single_opt_in.sql` enables active single-opt-in
  subscriptions and creates the atomic signup RPC. Historical confirmation
  columns remain for compatibility but are not used by new signups.

The verified development project is `navlopvvtvpgbxhcdjyk`. Both newsletter
migrations are installed there: 32 applied migrations and zero pending.
All 30 historical migrations were checked against the ledger's recorded SQL.
Six had missing hashes because the CLI stored individual statements without
their delimiters. Each statement matched its local source byte-for-byte;
only semicolon separators and surrounding whitespace differed. Their hashes
were restored under an atomic ledger guard. No historical SQL was replayed.
Production was not modified.

Set `APP_URL` to the exact storefront origin for same-origin signup checks.
Rate limits use the existing service-side gallery limiter. Newsletter signup
does not create a gallery or require a customer account.

This change collects subscriptions; campaign sending remains separate. Include
unsubscribe links when implementing campaigns. The signed unsubscribe endpoint
remains available and requires the server-side `SESSION_HMAC_SECRET`.

## Verification

- Unit tests exercise validation, immediate storage, throttling, signed
  unsubscribe, and actual SQL migration/deduplication/access control with PGlite.
- Browser tests exercise inline success and retry on desktop and mobile using
  intercepted requests, without subscribing real addresses.
- An actual browser signup against hosted development Supabase verified active
  storage, consent/source timestamps, duplicate prevention, signed unsubscribe,
  and resubscribe with renewed consent. The synthetic test subscriber was removed.