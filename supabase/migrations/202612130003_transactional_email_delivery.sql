-- Durable per-version delivery. No historical enqueue, backfill or provider call.
begin;

create table public.communication_digital_deliveries (
  order_id uuid not null references public.gallery_orders(id) on delete restrict,
  version_id uuid not null references public.artwork_versions(id) on delete restrict,
  job_id uuid not null references public.customer_communication_jobs(id) on delete restrict,
  channel text not null check(channel in ('confirmation','digital')),
  status text not null default 'pending' check(status in ('pending','accepted','delivered')),
  created_at timestamptz not null default now(),
  primary key(order_id,version_id)
);
alter table public.communication_digital_deliveries enable row level security;
revoke all on public.communication_digital_deliveries from public,anon,authenticated;
grant select,insert,update on public.communication_digital_deliveries to service_role;

-- claimed_supplier_order_id changes on CLAIM, not just successful GET. Keep
-- separate completed-check evidence so a rebind/claim cannot authorize an old
-- snapshot under a new supplier identity. No historical evidence backfill.
alter table public.supplier_order_progress
  add column communication_checked_supplier_id text,
  add column communication_checked_integration text,
  add column communication_checked_livemode boolean,
  add column communication_checked_at timestamptz;
alter function public.supplier_finish_status(uuid,uuid,text,boolean,timestamptz,jsonb,boolean,integer)
  rename to communications_supplier_finish_internal;
create function public.supplier_finish_status(order_uuid uuid,token uuid,integration text,live boolean,
  observed_at timestamptz,result jsonb,failed boolean,retry_after_seconds integer default 0) returns void
language plpgsql security definer set search_path=public as $$
begin
  perform communications_supplier_finish_internal(order_uuid,token,integration,live,observed_at,result,failed,retry_after_seconds);
  if failed is distinct from false then return; end if;
  update supplier_order_progress s set communication_checked_supplier_id=f.supplier_order_id,
    communication_checked_integration=f.supplier_integration,communication_checked_livemode=f.livemode,
    communication_checked_at=s.last_checked_at from print_fulfillments f
    where s.order_id=order_uuid and f.order_id=s.order_id and s.last_checked_at=observed_at
      and s.claimed_supplier_order_id=f.supplier_order_id and f.supplier_integration=integration and f.livemode=live;
end $$;

create function public.communications_ready_versions(order_uuid uuid) returns table(version_id uuid)
language sql stable security definer set search_path=public as $$
  select distinct v.id from gallery_orders o
    cross join lateral jsonb_array_elements(o.items) i
    join artwork_versions v on v.id::text=i->>'artworkVersionId' and v.session_id=o.session_id
    join artwork_version_availability a on a.artwork_version_id=v.id and a.available
    join storage.objects s on s.bucket_id='artworks' and s.name=v.master_storage_path
  where o.id=order_uuid and exists(select 1 from payments p where p.order_id=o.id and p.status='paid')
    and i->'digitalAddon'='true'::jsonb
    and case when jsonb_typeof(i->'digitalAddonPriceCents')='number'
      then (i->>'digitalAddonPriceCents')::numeric>0 else false end;
$$;

-- Explicit activation boundary: do not release historical live queue entries.
create function public.communications_claim_production(not_before timestamptz)
returns setof public.customer_communication_jobs language plpgsql security definer set search_path=public as $$
declare chosen uuid;
begin
  if not_before is null or not_before>now() then return; end if;
  update customer_communication_jobs set status='review',failure_code='idempotency_window_expired',
    lease_token=null,lease_until=null,updated_at=now()
    where livemode and template_version=4 and created_at>=not_before and status in ('queued','retry','running')
      and (lease_until is null or lease_until<=now())
      and (attempt_count>=5 or first_attempt_at<=now()-interval '23 hours');
  select id into chosen from customer_communication_jobs
    where livemode and template_version=4 and created_at>=not_before
      and kind in ('confirmation','shipping','delivery','digital')
      and status in ('queued','retry','running') and next_attempt_at<=now()
      and (lease_until is null or lease_until<=now()) and attempt_count<5
    order by created_at,id for update skip locked limit 1;
  return query update customer_communication_jobs set status='running',attempt_count=attempt_count+1,lease_token=gen_random_uuid(),
    lease_until=now()+interval '2 minutes',updated_at=now() where id=chosen returning *;
end $$;

create function public.communications_digital_delivery_guard() returns trigger
language plpgsql set search_path=public as $$
begin
  if tg_op='INSERT' then
    if new.status<>'pending' or not exists(select 1 from customer_communication_jobs j
      join communications_ready_versions(new.order_id) r on r.version_id=new.version_id
      where j.id=new.job_id and j.order_id=new.order_id and j.template_version=4 and j.kind=new.channel
        and j.status='running' and j.lease_token is not null and j.lease_until>now()
        and j.request_payload is null and not (j.email_data ? 'readyDigitalVersionIds'))
      then raise exception 'communications_digital_reservation_invalid'; end if;
  elsif (to_jsonb(new)-'status') is distinct from (to_jsonb(old)-'status')
    or (old.status='delivered' and new.status<>'delivered')
    or (old.status='accepted' and new.status='pending') then
    raise exception 'communications_digital_reservation_immutable';
  end if;
  return new;
end $$;
create trigger communications_digital_delivery_identity before insert or update on public.communication_digital_deliveries
  for each row execute function public.communications_digital_delivery_guard();

alter table public.customer_communication_jobs drop constraint communication_template_version;
alter table public.customer_communication_jobs add constraint communication_template_version check(
  template_version=1 or (template_version=2 and kind='operations' and source_key like 'business-alert:%'
    and source_job_id is null and order_id is null)
  or (template_version=3 and kind in ('confirmation','shipping','digital'))
  or (template_version=4 and sandbox_order_id is null and kind in ('confirmation','shipping','delivery','digital')));

-- Only one narrowly checked transition adds prepared IDs. All other identity,
-- snapshot and provider-payload fields keep the original immutability contract.
create or replace function public.communications_identity_guard() returns trigger
language plpgsql set search_path=public as $$
declare prior jsonb:=to_jsonb(old); ids jsonb;
begin
  if new.email_data is distinct from old.email_data then
    select coalesce(jsonb_agg(version_id::text order by version_id),'[]'::jsonb) into ids
      from communication_digital_deliveries where job_id=old.id;
    if old.template_version<>4 or old.status<>'running' or old.lease_token is null or old.lease_until<=now()
      or old.request_payload is not null or old.email_data ? 'readyDigitalVersionIds'
      or new.email_data is distinct from old.email_data||jsonb_build_object('readyDigitalVersionIds',ids)
      then raise exception 'communications_identity_immutable'; end if;
    prior:=jsonb_set(prior,'{email_data}',new.email_data);
  end if;
  if (to_jsonb(new)-array['provider_id','request_payload','status','attempt_count','first_attempt_at','next_attempt_at','lease_token','lease_until','failure_code','updated_at','accepted_at','delivered_at','failed_at'])
    is distinct from (prior-array['provider_id','request_payload','status','attempt_count','first_attempt_at','next_attempt_at','lease_token','lease_until','failure_code','updated_at','accepted_at','delivered_at','failed_at'])
    or (old.request_payload is not null and new.request_payload is distinct from old.request_payload)
    or (old.first_attempt_at is not null and new.first_attempt_at is distinct from old.first_attempt_at)
    or (old.provider_id is not null and new.provider_id is distinct from old.provider_id)
    or (old.accepted_at is not null and new.accepted_at is distinct from old.accepted_at)
    or (old.delivered_at is not null and new.delivered_at is distinct from old.delivered_at)
    or (old.failed_at is not null and new.failed_at is distinct from old.failed_at)
    or new.attempt_count<old.attempt_count then raise exception 'communications_identity_immutable'; end if;
  return new;
end $$;

-- Retain the existing curated enqueue implementation, upgrading only NEW rows.
alter function public.communications_enqueue(uuid,text,text,uuid,integer) rename to communications_enqueue_internal;
do $$ declare definition text; needle text := 'case when mail_kind in (''confirmation'',''shipping'',''digital'') then 3 else 1 end'; begin
  select pg_get_functiondef('public.communications_enqueue_internal(uuid,text,text,uuid,integer)'::regprocedure) into definition;
  if strpos(definition,needle)=0 then raise exception 'communications_enqueue_definition_changed'; end if;
  definition:=replace(definition,needle,'case when mail_kind in (''confirmation'',''shipping'',''delivery'',''digital'') then 4 else 1 end');
  definition:=replace(definition,'if mail_kind in (''confirmation'',''shipping'',''digital'') then',
    'if mail_kind in (''confirmation'',''shipping'',''delivery'',''digital'') then');
  definition:=replace(definition,'and f.livemode=p.livemode)) then return; end if;',
    'and f.livemode=p.livemode and s.communication_checked_supplier_id=f.supplier_order_id
      and s.communication_checked_integration=f.supplier_integration and s.communication_checked_livemode=f.livemode
      and s.communication_checked_at=s.last_checked_at)) then return; end if;');
  execute definition;
end $$;

create function public.communications_enqueue(order_uuid uuid, mail_kind text, source text,
  refund_uuid uuid default null, cents integer default null) returns void
language plpgsql security definer set search_path=public as $$
begin
  if mail_kind in ('confirmation','shipping','delivery','digital') and not exists(
    select 1 from payments where order_id=order_uuid and status='paid') then return; end if;
  if mail_kind='digital' then perform communications_enqueue_digital(order_uuid); return; end if;
  if mail_kind='delivery' and not exists(
    select 1 from supplier_order_progress s join print_fulfillments f using(order_id)
      join payments p using(order_id)
    where s.order_id=order_uuid and s.last_checked_at is not null and s.snapshot->>'status'='Delivered'
      and f.supplier_order_id is not null and s.claimed_supplier_order_id=f.supplier_order_id
      and nullif(f.supplier_integration,'') is not null and f.livemode=p.livemode
      and s.communication_checked_supplier_id=f.supplier_order_id
      and s.communication_checked_integration=f.supplier_integration
      and s.communication_checked_livemode=f.livemode and s.communication_checked_at=s.last_checked_at)
    then return; end if;
  perform communications_enqueue_internal(order_uuid,mail_kind,source,refund_uuid,cents);
end $$;

create or replace function public.communications_enqueue_digital(order_uuid uuid) returns void
language plpgsql security definer set search_path=public as $$
declare c customer_communication_jobs; ids jsonb; key text; j uuid;
begin
  perform pg_advisory_xact_lock(613003,hashtext(order_uuid::text));
  -- V4 confirmation is the opt-in anchor: no legacy/historical bulk sends.
  select * into c from customer_communication_jobs where order_id=order_uuid and kind='confirmation'
    and template_version=4 and status in ('accepted','delivered') and provider_id is not null
    order by created_at,id limit 1;
  if not found then return; end if;
  -- One active fallback at a time. Review/failed pending reservations are retained
  -- for same-job operator recovery, never silently freed after an ambiguous send.
  if exists(select 1 from customer_communication_jobs where order_id=order_uuid and kind='digital'
    and template_version=4 and status in ('queued','running','retry')) then return; end if;
  select jsonb_agg(r.version_id::text order by r.version_id) into ids from communications_ready_versions(order_uuid) r
    where not exists(select 1 from communication_digital_deliveries d where d.order_id=order_uuid and d.version_id=r.version_id);
  if ids is null then return; end if;
  -- Queue identity is distinct from entitlement identity. An empty preparation
  -- (readiness revoked between enqueue and claim) must not tombstone a version
  -- forever via an old source_key. The order lock/active-job gate dedups queues;
  -- the ledger dedups every actual inclusion, including ambiguous retries.
  key:='digital:'||order_uuid::text||':'||gen_random_uuid()::text;
  insert into customer_communication_jobs(order_id,kind,source_key,recipient,livemode,template_version,email_data)
    values(order_uuid,'digital',key,c.recipient,c.livemode,4,c.email_data-'readyDigitalVersionIds')
    on conflict(source_key) do nothing returning id into j;
  if j is not null then
    insert into communication_job_versions(job_id,artwork_version_id)
      select distinct j,v.id from gallery_orders o cross join lateral jsonb_array_elements(o.items) i
        join artwork_versions v on v.id::text=i->>'artworkVersionId' where o.id=order_uuid;
  end if;
end $$;

create function public.communications_prepare_transactional(job_uuid uuid,fence uuid)
returns setof public.customer_communication_jobs language plpgsql security definer set search_path=public as $$
declare j customer_communication_jobs; ids jsonb;
begin
  -- Finish/receipt also lock the job before the per-order enqueue lock.
  select * into j from customer_communication_jobs where id=job_uuid and template_version=4
    and status='running' and lease_token=fence and lease_until>now() for update;
  if not found then return; end if;
  perform pg_advisory_xact_lock(613003,hashtext(j.order_id::text));
  if not exists(select 1 from payments where order_id=j.order_id and status='paid') then
    return query update customer_communication_jobs set status='review',failure_code='payment_not_paid',
      lease_token=null,lease_until=null,updated_at=now() where id=j.id returning *;
    return;
  end if;
  if j.email_data ? 'readyDigitalVersionIds' then
    -- Retain frozen inclusion and key, but defer while an included master is
    -- temporarily unavailable. Lease expiry enables the same-job recovery.
    if exists(select 1 from jsonb_array_elements_text(j.email_data->'readyDigitalVersionIds') id
      where not exists(select 1 from communications_ready_versions(j.order_id) r where r.version_id::text=id))
      then return; end if;
    return next j; return;
  end if;
  if j.request_payload is not null then raise exception 'communications_unprepared_payload'; end if;
  if j.kind='digital' and not exists(select 1 from customer_communication_jobs where order_id=j.order_id
    and kind='confirmation' and template_version=4 and status in ('accepted','delivered') and provider_id is not null)
    then return; end if;
  if j.kind in ('confirmation','digital') then
    insert into communication_digital_deliveries(order_id,version_id,job_id,channel)
      select j.order_id,r.version_id,j.id,j.kind from communications_ready_versions(j.order_id) r
      on conflict(order_id,version_id) do nothing;
  end if;
  select coalesce(jsonb_agg(version_id::text order by version_id),'[]'::jsonb) into ids
    from communication_digital_deliveries where job_id=j.id;
  return query update customer_communication_jobs set email_data=email_data||jsonb_build_object('readyDigitalVersionIds',ids),
    status=case when j.kind='digital' and ids='[]'::jsonb then 'review' else status end,
    failure_code=case when j.kind='digital' and ids='[]'::jsonb then 'digital_file_not_ready' else failure_code end,
    lease_token=case when j.kind='digital' and ids='[]'::jsonb then null else lease_token end,
    lease_until=case when j.kind='digital' and ids='[]'::jsonb then null else lease_until end,updated_at=now()
    where id=j.id returning *;
end $$;

-- Enforce prepare even for service callers using the old begin_send RPC.
create function public.communications_prepared_payload_guard() returns trigger
language plpgsql set search_path=public as $$
begin
  if new.template_version=4 and new.request_payload is not null
    and (not (new.email_data ? 'readyDigitalVersionIds')
      or (new.kind='digital' and new.email_data->'readyDigitalVersionIds'='[]'::jsonb))
    then raise exception 'communications_prepare_required'; end if;
  return new;
end $$;
create trigger communications_prepared_payload before insert or update on public.customer_communication_jobs
  for each row execute function public.communications_prepared_payload_guard();

create function public.communications_durable_receipt_trigger() returns trigger
language plpgsql security definer set search_path=public as $$
declare j customer_communication_jobs;
begin
  -- Re-read after finish + early receipt severity reconciliation at commit.
  select * into j from customer_communication_jobs where id=new.id;
  if j.template_version=4 and j.provider_id is not null and j.status in ('accepted','delivered') then
    update communication_digital_deliveries set status=case when j.delivered_at is not null then 'delivered' else 'accepted' end
      where job_id=j.id and status<>'delivered';
    if j.kind in ('confirmation','digital') then perform communications_enqueue_digital(j.order_id); end if;
  end if;
  return new;
end $$;
create constraint trigger communications_durable_receipt after update on public.customer_communication_jobs
  deferrable initially deferred for each row
  when (new.template_version=4 and new.provider_id is not null and new.status in ('accepted','delivered'))
  execute function public.communications_durable_receipt_trigger();

-- A direct fulfillment status write cannot authorize delivery; checked snapshot
-- completion occurs later in the supplier finish transaction.
create or replace function public.communications_supplier_trigger() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  perform communications_enqueue(new.order_id,'shipping','fulfillment:'||new.order_id::text||':shipping');
  perform communications_enqueue(new.order_id,'delivery','fulfillment:'||new.order_id::text||':delivery');
  return new;
end $$;

revoke execute on function public.communications_claim_production(timestamptz),public.communications_ready_versions(uuid),public.communications_enqueue_internal(uuid,text,text,uuid,integer),
  public.communications_enqueue(uuid,text,text,uuid,integer),public.communications_prepare_transactional(uuid,uuid),
  public.communications_prepared_payload_guard(),public.communications_durable_receipt_trigger(),
  public.communications_digital_delivery_guard() from public,anon,authenticated;
revoke execute on function public.communications_supplier_finish_internal(uuid,uuid,text,boolean,timestamptz,jsonb,boolean,integer)
  from public,anon,authenticated,service_role;
revoke execute on function public.supplier_finish_status(uuid,uuid,text,boolean,timestamptz,jsonb,boolean,integer)
  from public,anon,authenticated;
grant execute on function public.supplier_finish_status(uuid,uuid,text,boolean,timestamptz,jsonb,boolean,integer) to service_role;
-- Internal enqueue is callable only by security-definer wrappers, not service RPC.
revoke execute on function public.communications_enqueue_internal(uuid,text,text,uuid,integer) from service_role;
grant execute on function public.communications_claim_production(timestamptz),public.communications_ready_versions(uuid),public.communications_enqueue(uuid,text,text,uuid,integer),
  public.communications_prepare_transactional(uuid,uuid),public.communications_prepared_payload_guard(),
  public.communications_durable_receipt_trigger(),public.communications_digital_delivery_guard() to service_role;
commit;