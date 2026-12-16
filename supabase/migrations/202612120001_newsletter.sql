begin;

create table public.newsletter_subscribers (
  id uuid primary key default gen_random_uuid(),
  email text not null check(length(email) between 3 and 254 and email = lower(email) and email ~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[^[:space:]@<>]+$'),
  status text not null default 'pending' check(status in ('pending','confirmed','unsubscribed')),
  source text not null default 'storefront-footer',
  consented_at timestamptz not null default now(),
  confirmation_sent_at timestamptz,
  confirmed_at timestamptz,
  unsubscribed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index newsletter_subscriber_email_unique on public.newsletter_subscribers(email);
create index newsletter_subscriber_status on public.newsletter_subscribers(status,updated_at);

alter table public.newsletter_subscribers enable row level security;
revoke all on public.newsletter_subscribers from anon,authenticated;
grant all on public.newsletter_subscribers to service_role;

commit;
