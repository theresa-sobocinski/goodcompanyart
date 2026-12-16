-- Additive P0 snapshots only: no historical enqueue or timestamp backfill.
-- Existing provider payload, retry budget, idempotency and lease RPCs stay intact.
begin;

-- Record the digital component at checkout, not from a later pricing setting.
-- The legacy renderer already includes it in unitPriceCents but omitted the
-- per-item evidence needed for safe digital entitlement. No historical repair.
do $$ declare definition text; needle text := '''digitalAddon'',i.digital_addon,''bundle'',i.bundle'; begin
  select pg_get_functiondef('public.commerce_legacy_cart_render_internal(uuid)'::regprocedure) into definition;
  if strpos(definition,needle)=0 then raise exception 'digital_snapshot_renderer_changed'; end if;
  execute replace(definition,needle,
    '''digitalAddon'',i.digital_addon,''digitalAddonPriceCents'',case when i.digital_addon then (select digital_addon_price_cents from public.cart_settings) else null end,''bundle'',i.bundle');
end $$;

alter table public.customer_communication_jobs
  add column email_data jsonb not null default '{}'::jsonb check(jsonb_typeof(email_data)='object'),
  add column accepted_at timestamptz,
  add column delivered_at timestamptz,
  add column failed_at timestamptz;

-- Drop only the original kind check; preserve refund and operations origins.
do $$ declare constraint_name text; begin
  for constraint_name in select conname from pg_constraint
    where conrelid='public.customer_communication_jobs'::regclass and contype='c'
      and pg_get_constraintdef(oid) like '%confirmation%'
  loop execute format('alter table public.customer_communication_jobs drop constraint %I',constraint_name); end loop;
end $$;
alter table public.customer_communication_jobs add constraint communication_kind
  check(kind in ('confirmation','refund','shipping','delivery','cancellation','operations','digital'));
alter table public.customer_communication_jobs drop constraint communication_template_version;
alter table public.customer_communication_jobs add constraint communication_template_version check(
  template_version=1 or (template_version=2 and kind='operations' and source_key like 'business-alert:%'
    and source_job_id is null and order_id is null)
  or (template_version=3 and kind in ('confirmation','shipping','digital')));

create or replace function public.communications_identity_guard() returns trigger
language plpgsql set search_path=public as $$
begin
  -- email_data is deliberately NOT in this mutable-field allowlist.
  if (to_jsonb(new)-array['provider_id','request_payload','status','attempt_count','first_attempt_at','next_attempt_at','lease_token','lease_until','failure_code','updated_at','accepted_at','delivered_at','failed_at'])
    is distinct from (to_jsonb(old)-array['provider_id','request_payload','status','attempt_count','first_attempt_at','next_attempt_at','lease_token','lease_until','failure_code','updated_at','accepted_at','delivered_at','failed_at'])
    or (old.request_payload is not null and new.request_payload is distinct from old.request_payload)
    or (old.first_attempt_at is not null and new.first_attempt_at is distinct from old.first_attempt_at)
    or (old.provider_id is not null and new.provider_id is distinct from old.provider_id)
    or (old.accepted_at is not null and new.accepted_at is distinct from old.accepted_at)
    or (old.delivered_at is not null and new.delivered_at is distinct from old.delivered_at)
    or (old.failed_at is not null and new.failed_at is distinct from old.failed_at)
    or new.attempt_count<old.attempt_count then raise exception 'communications_identity_immutable'; end if;
  return new;
end $$;

create function public.communications_timestamp_trigger() returns trigger
language plpgsql security definer set search_path=public as $$
declare sent timestamptz; delivered timestamptz; failed timestamptz;
begin
  select min(event_at) filter(where kind in ('email.sent','email.delivered')),
    min(event_at) filter(where kind='email.delivered'),
    min(event_at) filter(where kind in ('email.failed','email.bounced','email.complained','email.suppressed'))
    into sent,delivered,failed from communication_webhook_events where provider_id=new.provider_id;
  -- Write once, including early receipts applied at provider acceptance. Never
  -- erase delivery when a higher-severity receipt wins the existing status rule.
  new.accepted_at:=coalesce(old.accepted_at,sent,
    case when new.status in ('accepted','delivered') then now() end);
  new.delivered_at:=coalesce(old.delivered_at,
    case when delivered is not null or new.status='delivered'
      then greatest(coalesce(delivered,now()),new.accepted_at) end);
  new.failed_at:=coalesce(old.failed_at,
    case when failed is not null or new.status in ('failed','bounced','complained','suppressed')
      then greatest(coalesce(failed,now()),new.accepted_at) end);
  return new;
end $$;
create trigger communications_timestamps before update on public.customer_communication_jobs
  for each row execute function public.communications_timestamp_trigger();

-- Purchased means an explicit boolean opt-in with an explicitly positive price
-- in the immutable paid item, never today's cart_settings price. Preview presence
-- is irrelevant to digital delivery; the immutable master must actually exist.
create function public.communications_digital_ready(order_uuid uuid) returns boolean
language sql stable security definer set search_path=public as $$
  with purchased as (
    select i from gallery_orders o cross join lateral jsonb_array_elements(o.items) i
    where o.id=order_uuid and i->'digitalAddon'='true'::jsonb
      and case when jsonb_typeof(i->'digitalAddonPriceCents')='number'
        then (i->>'digitalAddonPriceCents')::numeric>0 else false end
  )
  select exists(select 1 from payments where order_id=order_uuid and status='paid')
    and exists(select 1 from purchased)
    and not exists(select 1 from purchased p where not exists(
      select 1 from artwork_versions v join artwork_version_availability a on a.artwork_version_id=v.id and a.available
        join storage.objects s on s.bucket_id='artworks' and s.name=v.master_storage_path
      where v.id::text=p.i->>'artworkVersionId'));
$$;

create or replace function public.communications_enqueue(order_uuid uuid, mail_kind text, source text, refund_uuid uuid default null, cents integer default null)
returns void language plpgsql security definer set search_path=public as $$
declare p payments; o gallery_orders; contact text; job_uuid uuid; data jsonb:='{}'; packages jsonb;
begin
  select * into p from payments where order_id=order_uuid;
  if not found then return; end if;
  if mail_kind='digital' and not communications_digital_ready(order_uuid) then return; end if;
  select * into strict o from gallery_orders where id=order_uuid;
  select recipient into contact from order_email_outbox where order_id=order_uuid and kind='confirmation';
  if mail_kind in ('confirmation','shipping','digital') then
    -- Curate packages; no supplier raw body, internal key or signed asset URLs.
    select coalesce(jsonb_agg(package order by package->>'trackingNumber',package->>'carrier',package->>'trackingUrl'),'[]')
      into packages from (
      select distinct jsonb_build_object('carrier',i->>'carrier','trackingNumber',i->>'trackingNumber','trackingUrl',i->>'trackingUrl') package
      from supplier_order_progress s join print_fulfillments f using(order_id)
        cross join lateral jsonb_array_elements(case when jsonb_typeof(s.snapshot->'shipments')='array' then s.snapshot->'shipments' else '[]'::jsonb end) i
      where s.order_id=order_uuid and s.last_checked_at is not null
        and s.claimed_supplier_order_id=f.supplier_order_id
        and nullif(btrim(i->>'trackingNumber'),'') is not null
      union
      select jsonb_build_object('carrier',s.carrier,'trackingNumber',s.tracking_number,'trackingUrl',s.tracking_url)
      from shipments s join print_fulfillments f using(order_id)
      where s.order_id=order_uuid and s.provider='artelo' and s.integration_key=f.supplier_integration
        and nullif(btrim(s.tracking_number),'') is not null
    ) curated;
    -- Even service callers cannot authorize shipping from a direct status write.
    if mail_kind='shipping' and (packages='[]'::jsonb or not exists(
      select 1 from supplier_order_progress s join print_fulfillments f using(order_id)
      where s.order_id=order_uuid and s.last_checked_at is not null
        and s.snapshot->>'status' in ('Shipped','Delivered')
        and f.supplier_order_id is not null and s.claimed_supplier_order_id=f.supplier_order_id
        and nullif(f.supplier_integration,'') is not null and f.livemode=p.livemode)) then return; end if;
    data:=jsonb_build_object(
      'items',(select coalesce(jsonb_agg(i || jsonb_build_object('designName',coalesce(d.name,i->>'designName',i->>'designId',i->>'productId')) order by n),'[]')
        from jsonb_array_elements(o.items) with ordinality line(i,n)
        left join designs d on d.id=coalesce(i->>'designId',i->>'productId')),
      'orderNumber','GC-'||upper(left(o.id::text,8)), 'createdAt',o.created_at,
      'subtotalCents',o.subtotal_cents,'discountCents',o.discount_cents,
      'shippingCents',p.shipping_cents,'taxCents',p.tax_cents,'totalCents',p.settled_cents,'currency',p.currency,
      'shippingAddress',(select shipping_address from print_fulfillments where order_id=order_uuid),
      'shipments',packages);
  end if;
  insert into customer_communication_jobs(order_id,refund_id,kind,source_key,recipient,livemode,amount_cents,status,failure_code,template_version,email_data)
    values(order_uuid,refund_uuid,mail_kind,
      case mail_kind when 'digital' then 'digital:'||order_uuid::text
        when 'shipping' then 'fulfillment:'||order_uuid::text||':shipping' else source end,
      contact,p.livemode,cents,case when contact is null then 'review' else 'queued' end,
      case when contact is null then 'recipient_missing' end,
      case when mail_kind in ('confirmation','shipping','digital') then 3 else 1 end,data)
    on conflict(source_key) do nothing returning id into job_uuid;
  if job_uuid is not null then
    insert into communication_job_versions(job_id,artwork_version_id)
      select distinct job_uuid,v.id from jsonb_array_elements(o.items) i
        join artwork_versions v on v.id::text=i->>'artworkVersionId'
      where mail_kind<>'digital' or (i->'digitalAddon'='true'::jsonb
        and case when jsonb_typeof(i->'digitalAddonPriceCents')='number'
          then (i->>'digitalAddonPriceCents')::numeric>0 else false end);
  end if;
end $$;

create function public.communications_enqueue_digital(order_uuid uuid) returns void
language plpgsql security definer set search_path=public as $$
begin
  if communications_digital_ready(order_uuid) then
    perform communications_enqueue(order_uuid,'digital','digital:'||order_uuid::text);
  end if;
end $$;

create or replace function public.communications_payment_trigger() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  -- Existing deferred INSERT trigger remains independent of print fulfillment.
  perform communications_enqueue(new.order_id,'confirmation','payment:'||new.id::text);
  perform communications_enqueue_digital(new.order_id);
  return new;
end $$;

create or replace function public.communications_fulfillment_trigger() returns trigger
language plpgsql security definer set search_path=public as $$
declare mail_kind text;
begin
  if new.supplier_order_id is null or (tg_op='UPDATE' and new.supplier_status is not distinct from old.supplier_status) then return new; end if;
  mail_kind:=case new.supplier_status when 'Delivered' then 'delivery' when 'Canceled' then 'cancellation' end;
  if mail_kind is not null then
    perform communications_enqueue(new.order_id,mail_kind,'fulfillment:'||new.order_id::text||':'||mail_kind);
  end if;
  return new;
end $$;

create function public.communications_supplier_trigger() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  -- Re-read at commit: the finish RPC has now persisted shipments, and a stale
  -- deferred NEW record must not authorize a revoked/rebound supplier snapshot.
  perform communications_enqueue(new.order_id,'shipping','fulfillment:'||new.order_id::text||':shipping');
  return new;
end $$;
create constraint trigger communications_supplier_snapshot after insert or update on public.supplier_order_progress
  deferrable initially deferred for each row
  when (new.last_checked_at is not null and new.snapshot->>'status' in ('Shipped','Delivered'))
  execute function public.communications_supplier_trigger();

create function public.communications_availability_trigger() returns trigger
language plpgsql security definer set search_path=public as $$
declare order_uuid uuid;
begin
  for order_uuid in select distinct o.id from gallery_orders o join payments p on p.order_id=o.id and p.status='paid'
    cross join lateral jsonb_array_elements(o.items) i
    where i->>'artworkVersionId'=new.artwork_version_id::text
  loop perform communications_enqueue_digital(order_uuid); end loop;
  return new;
end $$;
create constraint trigger communications_digital_availability after insert or update on public.artwork_version_availability
  deferrable initially deferred for each row execute function public.communications_availability_trigger();

create function public.communications_storage_trigger() returns trigger
language plpgsql security definer set search_path=public as $$
declare order_uuid uuid;
begin
  for order_uuid in select distinct o.id from artwork_versions v
    join gallery_orders o on exists(select 1 from jsonb_array_elements(o.items) i where i->>'artworkVersionId'=v.id::text)
    join payments p on p.order_id=o.id and p.status='paid'
    where v.master_storage_path=new.name
  loop perform communications_enqueue_digital(order_uuid); end loop;
  return new;
end $$;
create constraint trigger communications_digital_storage after insert or update on storage.objects
  deferrable initially deferred for each row when (new.bucket_id='artworks')
  execute function public.communications_storage_trigger();

-- Existing tables retain service-only grants and RLS; new functions default to
-- PUBLIC execute in PostgreSQL, so explicitly close every added entry point.
revoke all on public.customer_communication_jobs from public,anon,authenticated;
grant all on public.customer_communication_jobs to service_role;
revoke execute on function public.communications_identity_guard(),public.communications_timestamp_trigger(),
  public.communications_digital_ready(uuid),public.communications_enqueue(uuid,text,text,uuid,integer),
  public.communications_enqueue_digital(uuid),public.communications_payment_trigger(),public.communications_fulfillment_trigger(),
  public.communications_supplier_trigger(),public.communications_availability_trigger(),public.communications_storage_trigger()
  from public,anon,authenticated;
grant execute on function public.communications_identity_guard(),public.communications_timestamp_trigger(),
  public.communications_digital_ready(uuid),public.communications_enqueue(uuid,text,text,uuid,integer),
  public.communications_enqueue_digital(uuid),public.communications_payment_trigger(),public.communications_fulfillment_trigger(),
  public.communications_supplier_trigger(),public.communications_availability_trigger(),public.communications_storage_trigger()
  to service_role;
commit;