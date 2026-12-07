-- P0 transactional mail only. Existing payments/refunds remain authoritative.
begin;
create table public.customer_communication_jobs (
  id uuid primary key default gen_random_uuid(),
  order_id uuid references public.gallery_orders(id) on delete restrict,
  refund_id uuid references public.refunds(id) on delete restrict,
  source_job_id uuid references public.customer_communication_jobs(id) on delete restrict,
  kind text not null check(kind in ('confirmation','refund','shipping','delivery','cancellation','operations')),
  source_key text not null unique,
  recipient text check(recipient is null or (length(recipient) between 3 and 254 and recipient !~ '[[:cntrl:]]')),
  livemode boolean not null,
  template_version integer not null default 1 check(template_version=1),
  amount_cents integer check(amount_cents>0),
  provider_request_key text not null unique default ('gc-mail-' || gen_random_uuid()::text),
  provider_id uuid unique,
  request_payload jsonb check(request_payload is null or jsonb_typeof(request_payload)='object'),
  status text not null default 'queued' check(status in ('queued','running','retry','accepted','delivered','bounced','failed','complained','suppressed','review')),
  attempt_count integer not null default 0 check(attempt_count between 0 and 5),
  first_attempt_at timestamptz,
  next_attempt_at timestamptz not null default now(),
  lease_token uuid, lease_until timestamptz,
  failure_code text check(failure_code is null or failure_code ~ '^[a-z0-9_]{1,80}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check((kind='operations' and order_id is null and source_job_id is not null) or (kind<>'operations' and order_id is not null)),
  check(kind<>'refund' or (refund_id is not null and amount_cents is not null))
);
create table public.communication_job_versions (
  job_id uuid not null references public.customer_communication_jobs(id) on delete restrict,
  artwork_version_id uuid not null references public.artwork_versions(id) on delete restrict,
  primary key(job_id,artwork_version_id)
);
create table public.communication_webhook_events (
  event_id text primary key check(length(event_id) between 1 and 200),
  body_hash text not null check(body_hash ~ '^[a-f0-9]{64}$'),
  provider_id uuid not null,
  kind text not null check(kind in ('email.sent','email.delivered','email.bounced','email.failed','email.complained','email.suppressed','email.delivery_delayed')),
  event_at timestamptz not null,
  received_at timestamptz not null default now()
);
create index communication_queue on customer_communication_jobs(livemode,next_attempt_at,created_at) where status in ('queued','retry','running');
create index communication_order on customer_communication_jobs(order_id,created_at);
create index communication_refund on customer_communication_jobs(refund_id);
create index communication_alert_source on customer_communication_jobs(source_job_id);
create index communication_version on communication_job_versions(artwork_version_id);
create index communication_event_provider on communication_webhook_events(provider_id,event_at);

create function public.communications_identity_guard() returns trigger language plpgsql set search_path=public as $$
begin
  if (to_jsonb(new)-array['provider_id','request_payload','status','attempt_count','first_attempt_at','next_attempt_at','lease_token','lease_until','failure_code','updated_at'])
    is distinct from (to_jsonb(old)-array['provider_id','request_payload','status','attempt_count','first_attempt_at','next_attempt_at','lease_token','lease_until','failure_code','updated_at'])
    or (old.request_payload is not null and new.request_payload is distinct from old.request_payload)
    or (old.first_attempt_at is not null and new.first_attempt_at is distinct from old.first_attempt_at)
    or (old.provider_id is not null and new.provider_id is distinct from old.provider_id)
    or new.attempt_count<old.attempt_count then raise exception 'communications_identity_immutable'; end if;
  return new;
end $$;
create trigger communications_identity before update on customer_communication_jobs for each row execute function communications_identity_guard();

create function public.communications_enqueue(order_uuid uuid, mail_kind text, source text, refund_uuid uuid default null, cents integer default null)
returns void language plpgsql security definer set search_path=public as $$
declare p payments; contact text; job_uuid uuid;
begin
  select * into p from payments where order_id=order_uuid;
  if not found then return; end if;
  select recipient into contact from order_email_outbox where order_id=order_uuid and kind='confirmation';
  insert into customer_communication_jobs(order_id,refund_id,kind,source_key,recipient,livemode,amount_cents,status,failure_code)
    values(order_uuid,refund_uuid,mail_kind,source,contact,p.livemode,cents,
      case when contact is null then 'review' else 'queued' end,case when contact is null then 'recipient_missing' end)
    on conflict(source_key) do nothing returning id into job_uuid;
  if job_uuid is not null then
    insert into communication_job_versions(job_id,artwork_version_id)
      select distinct job_uuid,v.id from gallery_orders o cross join lateral jsonb_array_elements(o.items) i
        join artwork_versions v on v.id::text=i->>'artworkVersionId' where o.id=order_uuid;
  end if;
end $$;

-- Deferred settlement trigger sees the contact inserted AFTER payments by the
-- existing commerce RPC. An outbox row alone cannot authorize a confirmation.
create function public.communications_payment_trigger() returns trigger language plpgsql security definer set search_path=public as $$
begin
  perform communications_enqueue(new.order_id,'confirmation','payment:' || new.id::text);
  return new;
end $$;
create constraint trigger communications_settlement after insert on public.payments
  deferrable initially deferred for each row execute function communications_payment_trigger();
create function public.communications_refund_trigger() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.status='succeeded' and new.external_id is not null and (tg_op='INSERT' or old.status is distinct from new.status) then
    perform communications_enqueue(new.order_id,'refund','refund:' || new.id::text,new.id,new.amount_cents);
  end if;
  return new;
end $$;
create trigger communications_refund after insert or update on public.refunds for each row execute function communications_refund_trigger();
create function public.communications_fulfillment_trigger() returns trigger language plpgsql security definer set search_path=public as $$
declare mail_kind text;
begin
  -- Artelo's exact stored values only: Unknown/Ignored/review/held do NOT
  -- imply a cancellation or shipment. Never infer from checkout display state.
  if new.supplier_order_id is null or (tg_op='UPDATE' and new.supplier_status is not distinct from old.supplier_status) then return new; end if;
  mail_kind:=case new.supplier_status when 'Shipped' then 'shipping' when 'Delivered' then 'delivery' when 'Canceled' then 'cancellation' end;
  if mail_kind is not null then
    perform communications_enqueue(new.order_id,mail_kind,'fulfillment:' || new.order_id::text || ':' || mail_kind);
  end if;
  return new;
end $$;
create trigger communications_fulfillment after insert or update on public.print_fulfillments for each row execute function communications_fulfillment_trigger();

create function public.communications_apply_events(email_uuid uuid) returns void
language plpgsql security definer set search_path=public as $$
declare target text;
begin
  -- Deterministic severity order is monotonic under replay/out-of-order events.
  -- Complaints/bounces/suppression remain terminal even after a late delivery.
  select case kind when 'email.complained' then 'complained' when 'email.bounced' then 'bounced'
    when 'email.suppressed' then 'suppressed' when 'email.delivered' then 'delivered'
    when 'email.failed' then 'failed' else 'accepted' end into target
    from communication_webhook_events where provider_id=email_uuid
    order by case kind when 'email.complained' then 6 when 'email.bounced' then 5 when 'email.suppressed' then 4
      when 'email.delivered' then 3 when 'email.failed' then 2 else 1 end desc limit 1;
  if target is not null then
    update customer_communication_jobs set status=target,lease_token=null,lease_until=null,updated_at=now()
      where provider_id=email_uuid;
  end if;
end $$;
create function public.communications_receive_event(event_id text, body_hash text, email_id uuid, event_kind text, event_at timestamptz)
returns void language plpgsql security definer set search_path=public as $$
declare prior text;
begin
  perform pg_advisory_xact_lock(610514,hashtext(email_id::text));
  insert into communication_webhook_events(event_id,body_hash,provider_id,kind,event_at)
    values(event_id,body_hash,email_id,event_kind,event_at) on conflict do nothing;
  select e.body_hash into prior from communication_webhook_events e where e.event_id=communications_receive_event.event_id;
  if prior is distinct from body_hash then raise exception 'communications_event_conflict'; end if;
  -- Lock the job: a concurrent provider acceptance must not erase this receipt.
  perform 1 from customer_communication_jobs where provider_id=email_id for update;
  perform communications_apply_events(email_id);
end $$;

create function public.communications_claim(send_live boolean) returns setof public.customer_communication_jobs
language plpgsql security definer set search_path=public as $$
declare job_uuid uuid;
begin
  update customer_communication_jobs set status='review',failure_code=case when attempt_count>=5 then 'attempt_limit' else 'idempotency_window_expired' end,
    lease_token=null,lease_until=null,updated_at=now()
    where livemode=send_live and status in ('queued','retry','running') and (lease_until is null or lease_until<=now())
      and (attempt_count>=5 or first_attempt_at<=now()-interval '23 hours');
  select id into job_uuid from customer_communication_jobs
    where livemode=send_live and status in ('queued','retry','running') and next_attempt_at<=now()
      and (lease_until is null or lease_until<=now()) and attempt_count<5
    order by created_at,id limit 1 for update skip locked;
  return query update customer_communication_jobs set status='running',attempt_count=attempt_count+1,
    lease_token=gen_random_uuid(),lease_until=now()+interval '2 minutes',updated_at=now()
    where id=job_uuid returning *;
end $$;
create function public.communications_begin_send(job_uuid uuid, fence uuid, payload jsonb)
returns setof public.customer_communication_jobs language plpgsql security definer set search_path=public as $$
begin
  return query update customer_communication_jobs set request_payload=coalesce(request_payload,payload),
    first_attempt_at=coalesce(first_attempt_at,now()),updated_at=now()
    where id=job_uuid and status='running' and lease_token=fence and lease_until>now()
      and (first_attempt_at is null or first_attempt_at>now()-interval '23 hours')
      and (request_payload is null or request_payload=payload) returning *;
end $$;
create function public.communications_finish(job_uuid uuid, fence uuid, result text, provider_id uuid default null, failure_code text default null)
returns boolean language plpgsql security definer set search_path=public as $$
declare j customer_communication_jobs;
begin
  if result not in ('accepted','retry','failed','review') or (result='accepted' and provider_id is null) then raise exception 'communications_result_invalid'; end if;
  if provider_id is not null then perform pg_advisory_xact_lock(610514,hashtext(provider_id::text)); end if;
  select * into j from customer_communication_jobs where id=job_uuid and status='running' and lease_token=fence and lease_until>now() for update;
  if not found then return false; end if;
  update customer_communication_jobs set status=case when result='retry' and (attempt_count>=5 or first_attempt_at<=now()-interval '23 hours') then 'review' else result end,
    provider_id=communications_finish.provider_id,failure_code=communications_finish.failure_code,
    next_attempt_at=now()+make_interval(secs=>least(3600,30*power(2,attempt_count)::integer)),lease_token=null,lease_until=null,updated_at=now()
    where id=j.id;
  if provider_id is not null then perform communications_apply_events(provider_id); end if;
  return true;
end $$;
create function public.communications_queue_alerts(owner_email text, send_live boolean) returns void
language plpgsql security definer set search_path=public as $$
begin
  if owner_email is null or length(owner_email)>254 or owner_email !~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[^[:space:]@<>]+$' then raise exception 'communications_owner_invalid'; end if;
  insert into customer_communication_jobs(kind,source_key,source_job_id,recipient,livemode)
    select 'operations','alert:' || id::text,id,owner_email,livemode from customer_communication_jobs
      where kind<>'operations' and livemode=send_live and status in ('review','failed','bounced','complained','suppressed')
      on conflict(source_key) do nothing;
end $$;

-- No historical bulk sends. Backfill/recovery requires a separate approved P1
-- policy. Financial jobs and their referenced paid artwork are deletion-restricted.
alter table customer_communication_jobs enable row level security;
alter table communication_job_versions enable row level security;
alter table communication_webhook_events enable row level security;
revoke all on customer_communication_jobs,communication_job_versions,communication_webhook_events from public,anon,authenticated;
grant all on customer_communication_jobs,communication_job_versions,communication_webhook_events to service_role;
revoke execute on function communications_identity_guard,communications_enqueue,communications_payment_trigger,communications_refund_trigger,communications_fulfillment_trigger,
  communications_apply_events,communications_receive_event,communications_claim,communications_begin_send,communications_finish,communications_queue_alerts from public,anon,authenticated;
grant execute on function communications_identity_guard,communications_enqueue,communications_payment_trigger,communications_refund_trigger,communications_fulfillment_trigger,
  communications_apply_events,communications_receive_event,communications_claim,communications_begin_send,communications_finish,communications_queue_alerts to service_role;
commit;