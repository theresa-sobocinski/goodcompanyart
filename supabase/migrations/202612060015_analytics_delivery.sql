-- Delivery infrastructure, not a behavioral analytics warehouse. Payloads are
-- erased after delivery; authoritative IDs remain as deduplication receipts.
begin;
alter table public.guest_sessions add column analytics_context jsonb not null default '{}';
create table public.order_marketing_attribution (
  order_id uuid primary key references public.gallery_orders(id),
  context jsonb not null,
  created_at timestamptz not null default now()
);
create table public.analytics_delivery_jobs (
  id uuid primary key default gen_random_uuid(),
  event_id text not null unique,
  session_id uuid not null references public.guest_sessions(id),
  order_id uuid references public.gallery_orders(id),
  event_name text not null,
  properties jsonb not null,
  context jsonb not null,
  environment text not null check(environment in ('development','test','preview','production')),
  status text not null default 'queued' check(status in ('queued','running','delivered','failed','revoked')),
  attempts integer not null default 0,
  posthog_sent boolean not null default false,
  meta_sent boolean not null default false,
  lease_token uuid,
  lease_until timestamptz,
  next_attempt_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index analytics_due_jobs on public.analytics_delivery_jobs(environment,next_attempt_at) where status in ('queued','running');
create index analytics_daily_limit on public.analytics_delivery_jobs(environment,created_at);
create function public.analytics_set_context(owner_id uuid,input jsonb) returns void
language plpgsql security definer set search_path=public as $$
declare prior jsonb; merged jsonb;
begin
  select analytics_context into prior from guest_sessions where id=owner_id for update;
  if not found or jsonb_typeof(input)<>'object' or input->>'environment' not in ('development','test','preview','production') then raise exception 'analytics_context_invalid'; end if;
  if input->>'analytics_consent'='true' and (input->>'visitor_id') ~ '^[a-fA-F0-9-]{36}$' then
    merged:=(input-'touch') || jsonb_build_object('first_touch',coalesce(prior->'first_touch',input->'touch','{}'),
      'last_non_direct',case when input->'touch' ? 'utm_source' or input->'touch' ? 'referrer' then input->'touch'
        else coalesce(prior->'last_non_direct',input->'touch','{}') end);
  else
    merged:=jsonb_build_object('analytics_consent',false,'advertising_consent',false,'environment',input->>'environment');
    update analytics_delivery_jobs set status='revoked',properties='{}',context='{}',lease_token=null,lease_until=null
      where session_id=owner_id and status in ('queued','running');
  end if;
  update guest_sessions set analytics_context=merged where id=owner_id;
end $$;

create function public.analytics_enqueue(owner_id uuid,event_name text,properties jsonb default '{}',event_key text default null) returns void
language plpgsql security definer set search_path=public as $$
declare ctx jsonb; customer uuid;
begin
  select analytics_context,customer_id into ctx,customer from guest_sessions where id=owner_id;
  if ctx->>'analytics_consent' is distinct from 'true' or ctx->>'visitor_id' is null then return; end if;
  perform pg_advisory_xact_lock(610515);
  if (select count(*) from analytics_delivery_jobs where environment=ctx->>'environment' and created_at>=date_trunc('day',now()))
    >=least(100000,greatest(100,coalesce((ctx->>'daily_event_limit')::integer,10000))) then return; end if;
  if customer is not null then ctx:=ctx || jsonb_build_object('customer_id',customer); end if;
  insert into analytics_delivery_jobs(event_id,session_id,event_name,properties,context,environment)
    values(coalesce(event_key,gen_random_uuid()::text),owner_id,event_name,properties,ctx,ctx->>'environment') on conflict(event_id) do nothing;
end $$;

create function public.analytics_claim(environment_name text) returns setof public.analytics_delivery_jobs
language plpgsql security definer set search_path=public as $$
declare job analytics_delivery_jobs; current_context jsonb;
begin
  update analytics_delivery_jobs set status='failed',lease_token=null,lease_until=null
    where environment=environment_name and status='running' and lease_until<now() and attempts>=5;
  update analytics_delivery_jobs set properties='{}',context='{}'
    where environment=environment_name and status in ('failed','revoked') and created_at<now()-interval '7 days'
      and (properties<>'{}' or context<>'{}');
  select * into job from analytics_delivery_jobs where environment=environment_name and attempts<5
    and (status='queued' or (status='running' and lease_until<now())) and next_attempt_at<=now()
    order by created_at for update skip locked limit 1;
  if not found then return; end if;
  select analytics_context into current_context from guest_sessions where id=job.session_id;
  if current_context->>'analytics_consent' is distinct from 'true' then
    update analytics_delivery_jobs set status='revoked',context='{}',properties='{}' where id=job.id; return;
  end if;
  if current_context->>'advertising_consent' is distinct from 'true' then
    job.context:=job.context || jsonb_build_object('advertising_consent',false);
  end if;
  update analytics_delivery_jobs set status='running',attempts=attempts+1,lease_token=gen_random_uuid(),
    context=job.context,lease_until=now()+interval '2 minutes' where id=job.id returning * into job;
  return next job;
end $$;

create function public.analytics_finish(job_uuid uuid,fence uuid,posthog_done boolean,meta_done boolean) returns void
language plpgsql security definer set search_path=public as $$
begin
  update analytics_delivery_jobs set posthog_sent=posthog_sent or posthog_done,meta_sent=meta_sent or meta_done,
    status=case when (posthog_sent or posthog_done) and (meta_sent or meta_done) then 'delivered' when attempts>=5 then 'failed' else 'queued' end,
    properties=case when posthog_done and meta_done then '{}'::jsonb else properties end,
    context=case when posthog_done and meta_done then '{}'::jsonb else context end,
    next_attempt_at=now()+make_interval(secs=>least(3600,30*power(2,attempts)::integer)),lease_token=null,lease_until=null
    where id=job_uuid and status='running' and lease_token=fence and lease_until>now();
  if not found then raise exception 'analytics_lease_lost'; end if;
end $$;

-- Snapshot attribution alongside the immutable order, without altering checkout
-- guards. The snapshot contains no shipping/customer contact information.
create function public.analytics_checkout_attribution() returns trigger
language plpgsql security definer set search_path=public as $$
declare ctx jsonb;
begin
  select analytics_context into ctx from guest_sessions where id=new.session_id;
  if ctx->>'analytics_consent'='true' then
    insert into order_marketing_attribution(order_id,context) values(new.id,ctx) on conflict do nothing;
  end if;
  return new;
exception when others then return new;
end $$;
create trigger analytics_order_attribution after insert on public.gallery_orders for each row execute function public.analytics_checkout_attribution();

-- Verified payments/refunds are queued transactionally. The browser cannot
-- create purchases. Exceptions are swallowed so analytics cannot block payment.
create function public.analytics_payment_events() returns trigger
language plpgsql security definer set search_path=public as $$
declare owner uuid; props jsonb; key text; event text; ids jsonb; units integer;
begin
  if tg_table_name='payments' then
    if tg_op<>'INSERT' then return new; end if;
    event:='purchase'; key:='purchase:'||new.order_id;
    props:=jsonb_build_object('value',new.settled_cents::numeric/100,'currency',new.currency);
  else
    if new.status<>'succeeded' or (tg_op='UPDATE' and old.status='succeeded') then return new; end if;
    event:='refund'; key:='refund:'||coalesce(new.external_id,new.id::text);
    props:=jsonb_build_object('value',new.amount_cents::numeric/100,'currency',new.currency);
  end if;
  select session_id into owner from gallery_orders where id=new.order_id;
  -- Test payments must never enter a production analytics project, even if a
  -- production deployment is intentionally using Stripe sandbox keys.
  if tg_table_name='payments' then
    if new.livemode is distinct from ((select analytics_context->>'environment' from guest_sessions where id=owner)='production') then return new; end if;
  elsif (select livemode from payments where order_id=new.order_id) is distinct from
    ((select analytics_context->>'environment' from guest_sessions where id=owner)='production') then return new;
  end if;
  select coalesce(jsonb_agg(distinct item->>'productVariantId') filter(where item->>'productVariantId' is not null),'[]'),
    coalesce(sum(coalesce((item->>'quantity')::integer,1)),0) into ids,units
    from gallery_orders o cross join lateral jsonb_array_elements(o.items) item where o.id=new.order_id;
  props:=props || jsonb_build_object('product_ids',ids,'quantity',units,'bundle_type',case when units=1 then 'single' when units=2 then 'duo' else 'gallery' end);
  perform analytics_enqueue(owner,event,props,key);
  update analytics_delivery_jobs set order_id=new.order_id where event_id=key;
  return new;
exception when others then return new;
end $$;
create trigger analytics_verified_purchase after insert on public.payments for each row execute function public.analytics_payment_events();
create trigger analytics_verified_refund after insert or update on public.refunds for each row execute function public.analytics_payment_events();

-- Existing worker event receipts are reused; no second generation handler.
create function public.analytics_forward_worker_event() returns trigger
language plpgsql security definer set search_path=public as $$
declare event text; props jsonb:=new.metadata; artwork artworks;
begin
  event:=case new.event_name when 'preview_generation_completed' then 'generation_completed'
    when 'preview_generation_failed' then 'generation_failed'
    when 'personalized_artwork_added_to_cart' then 'add_to_cart'
    when 'bundle_builder_opened' then 'gallery_builder_opened' else new.event_name end;
  if new.artwork_id is not null then
    select * into artwork from artworks where id=new.artwork_id;
    props:=props || jsonb_build_object('design_id',artwork.design_id,'template_version',artwork.prompt_version,
      'duration_ms',artwork.processing_duration_ms);
  end if;
  if new.amount_cents is not null then props:=props || jsonb_build_object('value',new.amount_cents::numeric/100,'currency','usd'); end if;
  if event in ('generation_completed','generation_failed','add_to_cart','remove_from_cart','bundle_discount_applied') then
    perform analytics_enqueue(new.session_id,event,props,'legacy:'||new.id);
  end if;
  return new;
exception when others then return new;
end $$;
create trigger analytics_worker_delivery after insert on public.analytics_events for each row execute function public.analytics_forward_worker_event();

create function public.analytics_artwork_outcome() returns trigger
language plpgsql security definer set search_path=public as $$
declare event text;
begin
  if new.generation_status is not distinct from old.generation_status or new.generation_status not in ('ready','failed') then return new; end if;
  event:=case when new.generation_status='ready' then 'generation_completed' else 'generation_failed' end;
  perform analytics_enqueue(new.session_id,event,jsonb_build_object('design_id',new.design_id,'template_version',new.prompt_version,
    'duration_ms',new.processing_duration_ms,'cache_hit',false),event||':'||new.id||':'||new.attempts);
  return new;
exception when others then return new;
end $$;
create trigger analytics_artwork_completed after update on public.artworks for each row execute function public.analytics_artwork_outcome();
create function public.analytics_photo_outcome() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  if new.validation_status='queued' and old.validation_status='processing' then
    perform analytics_enqueue(new.session_id,'photo_upload_completed','{}','photo_upload_completed:'||new.id);
  end if;
  return new;
exception when others then return new;
end $$;
create trigger analytics_photo_uploaded after update on public.pet_photos for each row execute function public.analytics_photo_outcome();

alter table public.order_marketing_attribution enable row level security;
alter table public.analytics_delivery_jobs enable row level security;
revoke all on public.order_marketing_attribution,public.analytics_delivery_jobs from anon,authenticated;
grant all on public.order_marketing_attribution,public.analytics_delivery_jobs to service_role;
revoke all on function public.analytics_set_context(uuid,jsonb),public.analytics_enqueue(uuid,text,jsonb,text),public.analytics_claim(text),
  public.analytics_finish(uuid,uuid,boolean,boolean),public.analytics_checkout_attribution(),public.analytics_payment_events(),public.analytics_forward_worker_event(),
  public.analytics_artwork_outcome(),public.analytics_photo_outcome() from public,anon,authenticated;
grant execute on function public.analytics_set_context(uuid,jsonb),public.analytics_enqueue(uuid,text,jsonb,text),public.analytics_claim(text),
  public.analytics_finish(uuid,uuid,boolean,boolean) to service_role;
commit;