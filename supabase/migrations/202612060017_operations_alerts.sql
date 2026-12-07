-- P0 service-only runtime AI provenance and durable operational incidents.
-- No settlement, supplier submission, second AI ledger, or historical sends.
begin;

create function public.operations_classify_ai_runtime() returns trigger
language plpgsql security definer set search_path=public as $$
declare provenance jsonb:=new.provider_usage->'_goodcompany_environment'; mode boolean; prior boolean;
begin
  if new.kind not in ('generation','validation') or provenance is null then return new; end if;
  if jsonb_typeof(provenance) is distinct from 'object'
    or provenance->'version' is distinct from '1'::jsonb
    or coalesce(provenance->>'environment','') not in ('production','development','test','preview')
    then raise exception 'operations_ai_provenance_invalid'; end if;
  mode:=provenance->>'environment'='production';
  insert into operations_ai_scope(reservation_id,livemode,evidence)
    values(new.id,mode,'Trusted gallery worker runtime v1: '||(provenance->>'environment'))
    on conflict(reservation_id) do nothing;
  select livemode into prior from operations_ai_scope where reservation_id=new.id;
  if prior is distinct from mode then raise exception 'operations_ai_scope_conflict'; end if;
  return new;
end $$;
-- INSERTs intentionally remain unknown; only trusted settlement UPDATEs carry
-- provenance. Existing scopes and legacy reservations are never guessed/backfilled.
create trigger operations_ai_runtime after update of provider_usage on public.cost_reservations
  for each row execute function public.operations_classify_ai_runtime();
revoke execute on function public.operations_classify_ai_runtime() from public,anon,authenticated;
grant execute on function public.operations_classify_ai_runtime() to service_role;

create or replace view public.operations_ai_costs with(security_invoker=true) as
select r.id,r.created_at,s.livemode,
  coalesce(r.actual_cost_cents,r.actual_cost*100,r.reserved_cost_cents,r.reserved_cost*100) amount_cents,
  case when (r.actual_cost is not null or r.actual_cost_cents is not null)
    and r.provider_usage->>'cost_basis' is distinct from 'token-rate-estimate'
    then 'actual' else 'estimate' end basis,
  coalesce(r.cost_currency,'usd') currency
from cost_reservations r left join operations_ai_scope s on s.reservation_id=r.id
where r.kind in ('generation','validation');

alter table public.operations_alerts add column livemode boolean;
create index operations_alert_active_mode on public.operations_alerts(livemode,alert_key) where active;
create index operations_paid_age on public.payments(livemode,created_at,order_id) where status in ('paid','partially_refunded','disputed');
create index operations_print_age on public.print_fulfillments(livemode,status,created_at);
create index operations_print_review on public.print_preparation_jobs(order_id,status) where status in ('held','review','failed');
create index operations_refund_unresolved on public.refunds(order_id,created_at) where status in ('requested','pending','requires_action','failed');
create index operations_artwork_failed on public.artworks(id,session_id) where generation_status='failed';
create index operations_ai_scope_mode on public.operations_ai_scope(livemode,reservation_id);
create index operations_shipment_exception on public.shipments(order_id,status,shipped_at) where status in ('exception','shipped');

-- Complete set-based snapshots, not a truncated page: a missing candidate really
-- means resolution. Prefix ownership prevents touching reconciliation incidents.
-- Thresholds: paid/no fulfillment 30m; preparation/submission 24h; transit or
-- unshipped supplier order 14d; requested/pending refund 24h. Review/failure immediate.
create function public.operations_alert_candidates(live boolean)
returns table(alert_key text,order_id uuid,code text)
language sql stable security definer set search_path=public as $$
  select 'business:paid-not-fulfilling:'||p.order_id,p.order_id,'paid-not-fulfilling'
    from payments p where p.livemode=live and p.status in ('paid','partially_refunded','disputed')
      and p.created_at<=now()-interval '30 minutes'
      and not exists(select 1 from print_fulfillments f where f.order_id=p.order_id)
  union all
  select 'business:print-held-or-review:'||f.order_id,f.order_id,'print-held-or-review'
    from print_fulfillments f where f.livemode=live and (f.manual_hold or f.status in ('held','supplier_review'))
  union all
  select 'business:print-job-review:'||j.id,j.order_id,'print-job-review'
    from print_preparation_jobs j join print_fulfillments f using(order_id)
    where f.livemode=live and j.status in ('review','held','failed')
  union all
  select 'business:supplier-submission-failed:'||f.order_id,f.order_id,'supplier-submission-failed'
    from print_fulfillments f where f.livemode=live and f.supplier_order_id is null
      and f.submission_started and (f.status in ('held','supplier_review') or f.error_message is not null)
  union all
  select 'business:fulfillment-delayed:'||f.order_id,f.order_id,'fulfillment-delayed'
    from print_fulfillments f where f.livemode=live and not f.manual_hold
      and ((f.status in ('preparing','submitting') and f.created_at<=now()-interval '24 hours')
        or (f.status='submitted' and f.created_at<=now()-interval '14 days'
          and coalesce(f.supplier_status,'') not in ('Shipped','Delivered','Canceled')))
  union all
  select 'business:shipment-delayed:'||s.id,s.order_id,'shipment-delayed'
    from shipments s join print_fulfillments f using(order_id) where f.livemode=live
      and (s.status='exception' or (s.status='shipped' and s.shipped_at<=now()-interval '14 days'))
  union all
  select 'business:refund-unresolved:'||r.id,r.order_id,'refund-unresolved'
    from refunds r join payments p using(order_id) where p.livemode=live
      and (r.status in ('requires_action','failed') or (r.status in ('requested','pending') and r.created_at<=now()-interval '24 hours'))
  union all
  -- Reservation identity + actual owner session, never an arbitrary buyer/order.
  select 'business:artwork-generation-failed:'||a.id,null::uuid,'artwork-generation-failed'
    from artworks a join cost_reservations r on r.id=a.id and r.kind='generation'
      join operations_ai_scope s on s.reservation_id=r.id
      join guest_sessions owner_session on owner_session.id=a.session_id
    where s.livemode=live and a.generation_status='failed';
$$;

create function public.operations_refresh_alerts(live boolean) returns void
language plpgsql security definer set search_path=public as $$
begin
  if live is null then raise exception 'operations_environment_required'; end if;
  perform pg_advisory_xact_lock(610517,case when live then 1 else 0 end);
  with candidates as materialized (select * from operations_alert_candidates(live)),
  refreshed as (
    insert into operations_alerts(alert_key,order_id,code,livemode)
      select alert_key,order_id,code,live from candidates
      on conflict(alert_key) do update set active=true,last_seen_at=now(),
        first_seen_at=case when operations_alerts.active then operations_alerts.first_seen_at else clock_timestamp() end
      returning alert_key
  )
  update operations_alerts a set active=false,last_seen_at=now()
    where a.active and a.livemode=live and a.alert_key like 'business:%'
      and not exists(select 1 from candidates c where c.alert_key=a.alert_key);
end $$;

-- Extend only the two existing checks that encode operations origin/version.
do $$ declare constraint_name text; begin
  for constraint_name in select conname from pg_constraint
    where conrelid='public.customer_communication_jobs'::regclass and contype='c'
      and (pg_get_constraintdef(oid) like '%source_job_id%' or pg_get_constraintdef(oid) like '%template_version%')
  loop execute format('alter table public.customer_communication_jobs drop constraint %I',constraint_name); end loop;
end $$;
alter table public.customer_communication_jobs add constraint communication_operations_origin check(
  (kind='operations' and order_id is null and
    (source_job_id is not null or (source_key like 'business-alert:%' and template_version=2)))
  or (kind<>'operations' and order_id is not null));
alter table public.customer_communication_jobs add constraint communication_template_version check(
  template_version=1 or (template_version=2 and kind='operations' and source_key like 'business-alert:%'
    and source_job_id is null and order_id is null));

create or replace function public.communications_queue_alerts(owner_email text, send_live boolean) returns void
language plpgsql security definer set search_path=public as $$
begin
  if owner_email is null or length(owner_email)>254 or owner_email !~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[^[:space:]@<>]+$' then raise exception 'communications_owner_invalid'; end if;
  -- Original transactional-alert behavior and version 1 remain unchanged.
  insert into customer_communication_jobs(kind,source_key,source_job_id,recipient,livemode)
    select 'operations','alert:' || id::text,id,owner_email,livemode from customer_communication_jobs
      where kind<>'operations' and livemode=send_live and status in ('review','failed','bounced','complained','suppressed')
      on conflict(source_key) do nothing;
  insert into customer_communication_jobs(kind,source_key,recipient,livemode,template_version)
    select 'operations','business-alert:'||a.alert_key||':'||
      (extract(epoch from a.first_seen_at)*1000000)::bigint::text,owner_email,send_live,2
    from operations_alerts a where a.active and a.livemode=send_live and a.alert_key like 'business:%'
    on conflict(source_key) do nothing;
end $$;

-- Preserve current/previous/daily metrics (including migration 016), sync and
-- blockers, while surfacing scoped nonbuyer incidents without a payments join.
create or replace function public.operations_dashboard(start_at timestamptz,end_at timestamptz,live boolean) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare daily jsonb; business jsonb; fresh jsonb;
begin
  if start_at is null or end_at is null or end_at<=start_at or end_at-start_at>interval '93 days' then raise exception 'invalid_date_range'; end if;
  select jsonb_agg(jsonb_build_object('date',d::date,'metrics',operations_period(d,least(d+interval '1 day',end_at),live)) order by d)
    into daily from generate_series(start_at,end_at-interval '1 microsecond',interval '1 day') d;
  select coalesce(jsonb_agg(to_jsonb(x)),'[]') into business from (
    select 'payment-disputed' code,p.order_id,null::text alert_key,null::timestamptz first_seen_at,null::timestamptz last_seen_at
      from payments p where p.livemode=live and p.status='disputed'
    union select 'shipping-or-risk-review',c.order_id,null,null,null from checkout_sessions c join payments p using(order_id)
      where p.livemode=live and (c.shipping_review or c.risk_hold)
    union select 'print-held-or-failed',f.order_id,null,null,null from print_fulfillments f where f.livemode=live and (f.manual_hold or f.status in ('held','supplier_review'))
    union select 'print-job-review',j.order_id,null,null,null from print_preparation_jobs j join print_fulfillments f using(order_id)
      where f.livemode=live and j.status in ('review','held','failed')
    union select 'stripe-webhook-failed',w.order_id,null,null,null from webhook_events w where w.provider='stripe' and w.livemode=live and w.status='failed'
    union select a.code,a.order_id,a.alert_key,a.first_seen_at,a.last_seen_at from operations_alerts a where a.active and
      (a.livemode=live or (a.livemode is null and exists(select 1 from payments p where p.order_id=a.order_id and p.livemode=live)))
    order by code,order_id nulls first,alert_key limit 100) x;
  select to_jsonb(s)-array['lease_token'] into fresh from operations_sync s where livemode=live;
  return jsonb_build_object('currency','usd','livemode',live,'current',operations_period(start_at,end_at,live),
    'previous',operations_period(start_at-(end_at-start_at),start_at,live),'daily',daily,'alerts',business,'sync',fresh,
    'blockers',jsonb_build_array('Profit is provisional: supplier actuals, storage/other expenses and AI provenance may be incomplete.',
      'Partial-refund tax allocation is unknown; revenue is conservatively reduced before tax.',
      'Artelo financial semantics require a verified explicit mapping. No supplier submissions are performed.'));
end $$;

revoke execute on function public.operations_alert_candidates(boolean),public.operations_refresh_alerts(boolean),
  public.communications_queue_alerts(text,boolean),public.operations_dashboard(timestamptz,timestamptz,boolean) from public,anon,authenticated;
grant execute on function public.operations_alert_candidates(boolean),public.operations_refresh_alerts(boolean),
  public.communications_queue_alerts(text,boolean),public.operations_dashboard(timestamptz,timestamptz,boolean) to service_role;
commit;