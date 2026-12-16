-- Email-only local sandbox evidence. Never create gallery orders/payments:
-- those feed finance/analytics and production fulfillment workflows.
-- Requires 202612130001. No backfill, sender call or manufacturing trigger.
begin;

create table public.sandbox_email_orders (
  id uuid primary key,
  owner_id uuid not null references public.guest_sessions(id) on delete restrict,
  checkout_session_id text not null unique check(checkout_session_id ~ '^cs_test_[a-zA-Z0-9]+$'),
  payment_intent_id text not null unique check(payment_intent_id ~ '^pi_[a-zA-Z0-9]+$'),
  integration_key text not null check(integration_key='local-sandbox-email'),
  livemode boolean not null check(livemode=false),
  signature_verified boolean not null check(signature_verified=true),
  recipient text not null check(length(recipient) between 3 and 254 and recipient ~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[^[:space:]@<>]+$' and recipient !~ '[[:cntrl:]]'),
  email_data jsonb not null check(jsonb_typeof(email_data)='object'),
  items jsonb not null check(jsonb_typeof(items)='array' and jsonb_array_length(items) between 1 and 50),
  created_at timestamptz not null default now(),
  check(items=email_data->'items' and email_data->'sandbox'='true'::jsonb)
);
create table public.sandbox_email_events (
  event_id text primary key check(event_id ~ '^evt_[a-zA-Z0-9_]+$' and length(event_id)<=200),
  sandbox_order_id uuid not null references public.sandbox_email_orders(id) on delete restrict,
  body_hash text not null check(body_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz not null default now()
);
create function public.sandbox_email_immutable() returns trigger language plpgsql set search_path=public as $$
begin raise exception 'sandbox_email_snapshot_immutable'; end $$;
create trigger sandbox_email_orders_immutable before update or delete on public.sandbox_email_orders
  for each row execute function public.sandbox_email_immutable();
create trigger sandbox_email_events_immutable before update or delete on public.sandbox_email_events
  for each row execute function public.sandbox_email_immutable();

alter table public.customer_communication_jobs add column sandbox_order_id uuid
  references public.sandbox_email_orders(id) on delete restrict;
alter table public.customer_communication_jobs drop constraint communication_operations_origin;
alter table public.customer_communication_jobs add constraint communication_operations_origin check(
  (sandbox_order_id is null and ((kind='operations' and order_id is null and
    (source_job_id is not null or (source_key like 'business-alert:%' and template_version=2)))
    or (kind<>'operations' and order_id is not null)))
  or (sandbox_order_id is not null and order_id is null and source_job_id is null and refund_id is null
    and amount_cents is null and kind='confirmation' and template_version=3 and livemode=false
    and source_key='sandbox-email:'||sandbox_order_id::text));
create unique index communication_sandbox_confirmation on public.customer_communication_jobs(sandbox_order_id)
  where sandbox_order_id is not null;

-- Service direct job writes cannot forge another snapshot or bind a live job.
create function public.sandbox_email_job_guard() returns trigger language plpgsql set search_path=public as $$
begin
  if new.sandbox_order_id is not null and not exists(select 1 from sandbox_email_orders o
    where o.id=new.sandbox_order_id and o.email_data=new.email_data and o.recipient=new.recipient
      and not o.livemode and o.signature_verified and o.integration_key='local-sandbox-email')
    then raise exception 'sandbox_email_job_binding_invalid'; end if;
  return new;
end $$;
create trigger sandbox_email_job_binding before insert or update on public.customer_communication_jobs
  for each row execute function public.sandbox_email_job_guard();

create function public.communications_record_sandbox(order_uuid uuid, owner_uuid uuid, session_id text, intent_id text,
  event_id text, body_hash text, recipient_email text, snapshot jsonb, integration text,
  send_live boolean, signature_verified boolean)
returns setof public.customer_communication_jobs language plpgsql security definer set search_path=public as $$
declare o sandbox_email_orders; prior sandbox_email_events; job_uuid uuid;
begin
  -- ACL is authoritative; the additional role/evidence gates make the trusted
  -- service-only contract explicit. Stripe retrieval/signature and env approvals
  -- are performed by the server; SQL cannot independently verify Stripe.
  if (current_setting('role',true) is distinct from 'service_role' and session_user<>'service_role')
    or integration is distinct from 'local-sandbox-email' or send_live is distinct from false
    or signature_verified is distinct from true or order_uuid is null or owner_uuid is null
    or session_id is null or intent_id is null or event_id is null or body_hash is null or recipient_email is null
    or snapshot is null or jsonb_typeof(snapshot) is distinct from 'object'
    or snapshot->'sandbox' is distinct from 'true'::jsonb or snapshot->>'currency' is distinct from 'usd'
    or jsonb_typeof(snapshot->'items') is distinct from 'array'
    or jsonb_array_length(snapshot->'items') not between 1 and 50
    or nullif(snapshot->>'createdAt','') is null
    or jsonb_typeof(snapshot->'totalCents') is distinct from 'number'
    then raise exception 'sandbox_email_evidence_invalid'; end if;
  if (snapshot->>'totalCents')::numeric not between 1 and 100000
    or (snapshot->>'totalCents')::numeric<>trunc((snapshot->>'totalCents')::numeric)
    then raise exception 'sandbox_email_amount_invalid'; end if;
  perform (snapshot->>'createdAt')::timestamptz;
  -- Every immutable personalized version must belong to this guest/artwork.
  if exists(select 1 from jsonb_array_elements(snapshot->'items') i where not exists(
    select 1 from artwork_versions v where v.id::text=i->>'artworkVersionId'
      and v.artwork_id::text=i->>'artworkId' and v.session_id=owner_uuid))
    then raise exception 'sandbox_email_artwork_binding_invalid'; end if;
  perform pg_advisory_xact_lock(613002,hashtext(order_uuid::text));
  insert into sandbox_email_orders(id,owner_id,checkout_session_id,payment_intent_id,integration_key,livemode,
    signature_verified,recipient,email_data,items)
    values(order_uuid,owner_uuid,session_id,intent_id,integration,false,true,recipient_email,snapshot,snapshot->'items')
    on conflict(id) do nothing;
  select * into strict o from sandbox_email_orders where id=order_uuid;
  if o.owner_id is distinct from owner_uuid or o.checkout_session_id is distinct from session_id
    or o.payment_intent_id is distinct from intent_id or o.recipient is distinct from recipient_email
    or o.email_data is distinct from snapshot then raise exception 'sandbox_email_snapshot_conflict'; end if;
  insert into sandbox_email_events(event_id,sandbox_order_id,body_hash)
    values(event_id,order_uuid,body_hash) on conflict on constraint sandbox_email_events_pkey do nothing;
  select * into strict prior from sandbox_email_events e where e.event_id=communications_record_sandbox.event_id;
  if prior.sandbox_order_id is distinct from order_uuid or prior.body_hash is distinct from body_hash
    then raise exception 'sandbox_email_event_conflict'; end if;
  insert into customer_communication_jobs(sandbox_order_id,kind,source_key,recipient,livemode,template_version,email_data)
    values(order_uuid,'confirmation','sandbox-email:'||order_uuid::text,recipient_email,false,3,snapshot)
    on conflict(source_key) do nothing;
  select id into strict job_uuid from customer_communication_jobs where sandbox_order_id=order_uuid;
  insert into communication_job_versions(job_id,artwork_version_id)
    select distinct job_uuid,v.id from jsonb_array_elements(o.items) i join artwork_versions v on v.id::text=i->>'artworkVersionId'
    on conflict do nothing;
  return query select * from customer_communication_jobs where id=job_uuid;
end $$;

alter table public.sandbox_email_orders enable row level security;
alter table public.sandbox_email_events enable row level security;
revoke all on public.sandbox_email_orders,public.sandbox_email_events from public,anon,authenticated,service_role;
grant select on public.sandbox_email_orders,public.sandbox_email_events to service_role;
revoke execute on function public.sandbox_email_immutable(),public.sandbox_email_job_guard(),
  public.communications_record_sandbox(uuid,uuid,text,text,text,text,text,jsonb,text,boolean,boolean) from public,anon,authenticated;
grant execute on function public.sandbox_email_immutable(),public.sandbox_email_job_guard(),
  public.communications_record_sandbox(uuid,uuid,text,text,text,text,text,jsonb,text,boolean,boolean) to service_role;
commit;