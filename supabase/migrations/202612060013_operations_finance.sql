-- Phase 5 P0. Additive service-only finance; no payment/refund/fulfillment writes.
begin;
create table public.operations_admin_roles (
  user_id uuid primary key references auth.users(id),
  role text not null check(role in ('reader','operator','finance'))
);
create table public.operations_cost_ledger (
  id uuid primary key default gen_random_uuid(),
  cost_key text not null unique check(length(cost_key) between 1 and 255),
  order_id uuid references public.gallery_orders(id),
  category text not null check(category in ('supplier_production','supplier_shipping','stripe_fee','print_processing','storage','advertising','other')),
  amount_cents numeric(20,6) not null check(amount_cents between -100000000 and 100000000 and (amount_cents>=0 or category='stripe_fee')),
  currency text not null check(currency='usd'),
  livemode boolean not null,
  basis text not null check(basis in ('estimate','actual')),
  occurred_at timestamptz not null,
  evidence jsonb not null check(jsonb_typeof(evidence)='object'),
  revision integer not null default 1,
  updated_at timestamptz not null default now()
);
create table public.operations_cost_history (
  event_key text primary key check(length(event_key) between 1 and 255),
  cost_id uuid not null references public.operations_cost_ledger(id),
  revision integer not null,
  snapshot jsonb not null,
  actor text not null,
  created_at timestamptz not null default now(),
  unique(cost_id,revision)
);
-- Identity registry only, never settlement. Prevent a fee transaction from
-- being booked on two different orders or categories in the same integration.
create table public.operations_stripe_fee_refs (
  integration text not null,
  livemode boolean not null,
  transaction_id text not null check(transaction_id ~ '^txn_[A-Za-z0-9_]+$'),
  order_id uuid not null references public.gallery_orders(id),
  primary key(integration,livemode,transaction_id)
);
create table public.operations_audit (
  id bigint generated always as identity primary key,
  actor uuid not null references auth.users(id),
  request_id uuid not null unique,
  action text not null check(action in ('advertising','note','resync','ai-scope')),
  payload jsonb not null,
  created_at timestamptz not null default now()
);
-- Legacy reservations have no trustworthy test/production provenance. Never infer
-- it from an order allocation: unpaid visitors incur costs too.
create table public.operations_ai_scope (
  reservation_id uuid primary key references public.cost_reservations(id),
  livemode boolean not null,
  evidence text not null check(length(btrim(evidence)) between 1 and 1000)
);
create table public.operations_alerts (
  alert_key text primary key,
  order_id uuid references public.gallery_orders(id),
  code text not null,
  active boolean not null default true,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create table public.operations_sync (
  livemode boolean primary key,
  cursor uuid,
  lease_token uuid,
  lease_until timestamptz,
  last_success_at timestamptz,
  last_batch_at timestamptz,
  requested_at timestamptz,
  cycle integer not null default 0
);
insert into public.operations_sync(livemode) values(false),(true);
create index operations_cost_date on public.operations_cost_ledger(livemode,occurred_at);
create index operations_payment_cursor on public.payments(livemode,order_id);
create trigger operations_history_immutable before update or delete on public.operations_cost_history
  for each row execute function public.cart_immutable_version();
create trigger operations_audit_immutable before update or delete on public.operations_audit
  for each row execute function public.cart_immutable_version();

create function public.operations_write_cost(entry jsonb, event_id text, writer text) returns uuid
language plpgsql security definer set search_path=public as $$
declare old operations_cost_ledger; prior operations_cost_history; result uuid; ref jsonb; bound_order uuid;
begin
  if length(writer) not between 1 and 255 then raise exception 'invalid_writer'; end if;
  perform pg_advisory_xact_lock(610513);
  if entry->>'category'='stripe_fee' and entry->>'basis'='actual' then
    if entry->>'cost_key'<>'stripe_fee:'||(entry->>'order_id')
      or jsonb_typeof(entry->'evidence'->'balanceTransactions') is distinct from 'array'
      or jsonb_array_length(entry->'evidence'->'balanceTransactions')<1
      or not exists(select 1 from payments p where p.order_id=(entry->>'order_id')::uuid
        and p.integration_key=entry->'evidence'->>'integration' and p.livemode=(entry->>'livemode')::boolean)
    then raise exception 'operations_stripe_binding_invalid'; end if;
    if (select count(distinct value->>'id') from jsonb_array_elements(entry->'evidence'->'balanceTransactions'))
        <>jsonb_array_length(entry->'evidence'->'balanceTransactions')
      or (select sum((value->>'feeCents')::numeric) from jsonb_array_elements(entry->'evidence'->'balanceTransactions'))
        is distinct from (entry->>'amount_cents')::numeric then raise exception 'operations_stripe_duplicate_or_amount'; end if;
    for ref in select value from jsonb_array_elements(entry->'evidence'->'balanceTransactions') loop
      insert into operations_stripe_fee_refs values(entry->'evidence'->>'integration',(entry->>'livemode')::boolean,
        ref->>'id',(entry->>'order_id')::uuid) on conflict do nothing;
      select order_id into bound_order from operations_stripe_fee_refs where integration=entry->'evidence'->>'integration'
        and livemode=(entry->>'livemode')::boolean and transaction_id=ref->>'id';
      if bound_order is distinct from (entry->>'order_id')::uuid then raise exception 'operations_stripe_duplicate'; end if;
    end loop;
  end if;
  select * into prior from operations_cost_history where event_key=event_id;
  if found then
    if prior.snapshot is distinct from entry then raise exception 'operations_idempotency_conflict'; end if;
    return prior.cost_id;
  end if;
  select * into old from operations_cost_ledger where cost_key=entry->>'cost_key' for update;
  if found then
    if old.order_id is distinct from (entry->>'order_id')::uuid or old.category<>entry->>'category'
      or old.currency<>entry->>'currency' or old.livemode<>(entry->>'livemode')::boolean
      or old.occurred_at<>(entry->>'occurred_at')::timestamptz then raise exception 'operations_identity_conflict'; end if;
    if old.basis='actual' and entry->>'basis'='estimate' then return old.id; end if;
    if old.amount_cents=(entry->>'amount_cents')::numeric and old.basis=entry->>'basis' and old.evidence=entry->'evidence' then return old.id; end if;
    update operations_cost_ledger set amount_cents=(entry->>'amount_cents')::numeric,
      basis=entry->>'basis',evidence=entry->'evidence',revision=revision+1,updated_at=now()
      where id=old.id returning id into result;
  else
    insert into operations_cost_ledger(cost_key,order_id,category,amount_cents,currency,livemode,basis,occurred_at,evidence)
      values(entry->>'cost_key',(entry->>'order_id')::uuid,entry->>'category',(entry->>'amount_cents')::numeric,
        entry->>'currency',(entry->>'livemode')::boolean,entry->>'basis',(entry->>'occurred_at')::timestamptz,entry->'evidence') returning id into result;
  end if;
  insert into operations_cost_history(event_key,cost_id,revision,snapshot,actor)
    select event_id,id,revision,entry,writer from operations_cost_ledger where id=result;
  return result;
end $$;

create function public.operations_claim_batch(live boolean, batch_limit integer default 20) returns jsonb
language plpgsql security definer set search_path=public as $$
declare state operations_sync; token uuid:=gen_random_uuid(); rows jsonb;
begin
  if batch_limit not between 1 and 50 then raise exception 'invalid_batch_limit'; end if;
  select * into state from operations_sync where livemode=live for update;
  if state.lease_until>now() then return null; end if;
  if state.requested_at is not null then state.cursor:=null; end if;
  select coalesce(jsonb_agg(to_jsonb(p) order by p.order_id),'[]') into rows from
    (select * from payments where livemode=live and (state.cursor is null or order_id>state.cursor)
      order by order_id limit batch_limit) p;
  update operations_sync set cursor=state.cursor,requested_at=null,lease_token=token,lease_until=now()+interval '10 minutes' where livemode=live;
  return jsonb_build_object('token',token,'payments',rows,'cursor',state.cursor,'cycle',state.cycle);
end $$;

create function public.operations_commit_batch(live boolean, token uuid, next_cursor uuid,
  entries jsonb, alerts jsonb, complete boolean) returns void
language plpgsql security definer set search_path=public as $$
declare state operations_sync; e jsonb; a jsonb;
begin
  select * into state from operations_sync where livemode=live for update;
  if state.lease_token is distinct from token or state.lease_until<=now() then raise exception 'operations_lease_lost'; end if;
  if jsonb_array_length(entries)>500 or jsonb_array_length(alerts)>250 then raise exception 'invalid_batch_size'; end if;
  for e in select value from jsonb_array_elements(entries) loop
    if (e->'entry'->>'livemode')::boolean is distinct from live then raise exception 'operations_environment_mismatch'; end if;
    perform operations_write_cost(e->'entry',e->>'event_key','reconciliation');
  end loop;
  for a in select value from jsonb_array_elements(alerts) loop
    insert into operations_alerts(alert_key,order_id,code,active)
      values(a->>'key',(a->>'order_id')::uuid,a->>'code',(a->>'active')::boolean)
      on conflict(alert_key) do update set active=excluded.active,last_seen_at=now();
  end loop;
  update operations_sync set cursor=case when complete then null else next_cursor end,
    cycle=cycle+case when complete then 1 else 0 end,lease_token=null,lease_until=null,
    last_batch_at=now(),last_success_at=case when complete then now() else last_success_at end
    where livemode=live;
end $$;

create function public.operations_admin_action(admin_actor uuid, request_uuid uuid, action_name text, input jsonb) returns jsonb
language plpgsql security definer set search_path=public as $$
declare access_role text; prior operations_audit; entry jsonb; live boolean;
begin
  select role into access_role from operations_admin_roles where user_id=admin_actor;
  if access_role is null or access_role='reader' or (action_name in ('advertising','ai-scope') and access_role<>'finance') then raise exception 'operations_forbidden'; end if;
  perform pg_advisory_xact_lock(610514);
  select * into prior from operations_audit where request_id=request_uuid;
  if found then
    if prior.actor<>admin_actor or prior.action<>action_name or prior.payload<>input then raise exception 'operations_idempotency_conflict'; end if;
    return jsonb_build_object('ok',true,'replayed',true);
  end if;
  if request_uuid is null or jsonb_typeof(input)<>'object' then raise exception 'invalid_action'; end if;
  if action_name='advertising' then
    if input->>'currency'<>'usd' or (input->>'amountCents') !~ '^[0-9]+$'
      or (input->>'amountCents')::numeric not between 1 and 100000000
      or length(btrim(input->>'campaign')) not between 1 and 120
      or length(btrim(input->>'reason')) not between 1 and 1000
      or input->>'date' !~ '^\d{4}-\d{2}-\d{2}$'
      or (input->>'date')::date not between date '2000-01-01' and current_date
      or jsonb_typeof(input->'livemode')<>'boolean'
      or not (input ?& array['currency','amountCents','campaign','reason','date','livemode']) then raise exception 'invalid_advertising'; end if;
    entry:=jsonb_build_object('cost_key','advertising:'||request_uuid,'category','advertising','amount_cents',input->'amountCents',
      'currency','usd','livemode',input->'livemode','basis','actual','occurred_at',(input->>'date')::date::timestamptz,
      'evidence',jsonb_build_object('campaign',input->>'campaign','reason',input->>'reason','actor',admin_actor));
    perform operations_write_cost(entry,'advertising:'||request_uuid,admin_actor::text);
  elsif action_name='resync' then
    if jsonb_typeof(input->'livemode') is distinct from 'boolean' then raise exception 'invalid_action'; end if;
    update operations_sync set requested_at=now(),cursor=case when lease_until>now() then cursor else null end
      where livemode=(input->>'livemode')::boolean;
  elsif action_name='note' then
    if not exists(select 1 from gallery_orders where id=(input->>'orderId')::uuid)
      or length(btrim(input->>'note')) not between 1 and 1000 or input->>'note' is null then raise exception 'invalid_note'; end if;
  elsif action_name='ai-scope' then
    if jsonb_typeof(input->'livemode') is distinct from 'boolean' or length(btrim(input->>'evidence')) not between 1 and 1000
      or input->>'evidence' is null then raise exception 'invalid_scope'; end if;
    insert into operations_ai_scope values((input->>'reservationId')::uuid,(input->>'livemode')::boolean,input->>'evidence');
  else raise exception 'invalid_action'; end if;
  insert into operations_audit(actor,request_id,action,payload) values(admin_actor,request_uuid,action_name,input);
  return jsonb_build_object('ok',true);
end $$;

-- One revenue row/payment; no refund or item join multiplication. Partial refunds
-- reduce non-tax revenue first, proportional shipping allocation. Tax uncertain.
create view public.operations_order_finance with(security_invoker=true) as
select p.order_id,p.livemode,p.currency,p.created_at,p.status,o.session_id,
  p.merchandise_cents+coalesce(o.discount_cents,0) gross_merchandise_cents,coalesce(o.discount_cents,0) discount_cents,
  p.merchandise_cents,p.shipping_cents,p.tax_cents,p.settled_cents,p.refunded_cents,
  least(p.refunded_cents,p.merchandise_cents+p.shipping_cents) revenue_refund_cents,
  case when p.refunded_cents=p.settled_cents then p.tax_cents else 0 end known_tax_refund_cents,
  p.refunded_cents>0 and p.refunded_cents<p.settled_cents and p.tax_cents>0 tax_allocation_uncertain,
  case when p.merchandise_cents+p.shipping_cents=0 then 0 else
    floor(least(p.refunded_cents,p.merchandise_cents+p.shipping_cents)::numeric*p.shipping_cents/
      (p.merchandise_cents+p.shipping_cents)) end shipping_refund_cents,
  p.merchandise_cents+p.shipping_cents-least(p.refunded_cents,p.merchandise_cents+p.shipping_cents) net_revenue_cents
from payments p join gallery_orders o on o.id=p.order_id;
create view public.operations_ai_costs with(security_invoker=true) as
select r.id,r.created_at,s.livemode,
  coalesce(r.actual_cost_cents, r.actual_cost*100, r.reserved_cost_cents, r.reserved_cost*100) amount_cents,
  case when r.actual_cost is not null or r.actual_cost_cents is not null then 'actual' else 'estimate' end basis,
  coalesce(r.cost_currency,'usd') currency
from cost_reservations r left join operations_ai_scope s on s.reservation_id=r.id
where r.kind in ('generation','validation');

create function public.operations_period(start_at timestamptz,end_at timestamptz,live boolean) returns jsonb
language sql stable security definer set search_path=public as $$
with revenue as (select count(*) orders,coalesce(sum(gross_merchandise_cents),0) gross,
  coalesce(sum(discount_cents),0) discounts,coalesce(sum(revenue_refund_cents),0) refunds,
  coalesce(sum(refunded_cents),0) total_refunds,coalesce(sum(revenue_refund_cents-shipping_refund_cents),0) merchandise_refunds,
  coalesce(sum(tax_cents-known_tax_refund_cents),0) tax,coalesce(sum(shipping_cents-shipping_refund_cents),0) shipping,
  coalesce(sum(net_revenue_cents),0) net,count(*) filter(where tax_allocation_uncertain) uncertain
  from operations_order_finance where livemode=live and created_at>=start_at and created_at<end_at),
costs as (select coalesce(sum(amount_cents) filter(where category<>'advertising'),0) variable,
  coalesce(sum(amount_cents) filter(where category='advertising'),0) ads,count(*) filter(where basis='estimate') estimates
  from operations_cost_ledger where livemode=live and occurred_at>=start_at and occurred_at<end_at),
ai as (select coalesce(sum(amount_cents) filter(where livemode=live and currency='usd'),0) amount,
  coalesce(sum(amount_cents) filter(where livemode is null and currency='usd'),0) unknown_amount,
  count(*) filter(where livemode is null) unknown,
  count(*) filter(where livemode=live and basis='estimate') estimates
  from operations_ai_costs where created_at>=start_at and created_at<end_at)
select jsonb_build_object('orders',orders,'grossMerchandiseCents',gross,'discountCents',discounts,
  'revenueRefundCents',refunds,'taxLiabilityCents',tax,'netShippingRevenueCents',shipping,'netRevenueCents',net,
  'totalRefundCents',total_refunds,'merchandiseRefundCents',merchandise_refunds,
  'variableCostCents',variable+ai.amount,'aiCostCents',ai.amount,'advertisingCents',ads,
  'profitBeforeAdsCents',net-variable-ai.amount,'profitAfterAdsCents',net-variable-ai.amount-ads,
  'marginPercent',case when net>0 then (net-variable-ai.amount-ads)*100/net else null end,
  'aovCents',case when orders>0 then net::numeric/orders else null end,'taxAllocationUncertainOrders',uncertain,
  'estimateCount',costs.estimates+ai.estimates,'unclassifiedAiReservations',ai.unknown,
  'unclassifiedAiCostCents',ai.unknown_amount,'profitIsComplete',false) from revenue,costs,ai;
$$;

create function public.operations_dashboard(start_at timestamptz,end_at timestamptz,live boolean) returns jsonb
language plpgsql stable security definer set search_path=public as $$
declare daily jsonb; business jsonb; fresh jsonb;
begin
  if start_at is null or end_at is null or end_at<=start_at or end_at-start_at>interval '93 days' then raise exception 'invalid_date_range'; end if;
  select jsonb_agg(jsonb_build_object('date',d::date,'metrics',operations_period(d,least(d+interval '1 day',end_at),live)) order by d)
    into daily from generate_series(start_at,end_at-interval '1 microsecond',interval '1 day') d;
  select coalesce(jsonb_agg(to_jsonb(x)),'[]') into business from (
    select 'payment-disputed' code,p.order_id from payments p where p.livemode=live and p.status='disputed'
    union select 'shipping-or-risk-review',c.order_id from checkout_sessions c join payments p using(order_id)
      where p.livemode=live and (c.shipping_review or c.risk_hold)
    union select 'print-held-or-failed',f.order_id from print_fulfillments f where f.livemode=live and (f.manual_hold or f.status in ('held','failed','supplier_review'))
    union select 'print-job-review',j.order_id from print_preparation_jobs j join print_fulfillments f using(order_id)
      where f.livemode=live and j.status in ('review','held','failed')
    union select 'stripe-webhook-failed',w.order_id from webhook_events w where w.provider='stripe' and w.livemode=live and w.status='failed'
    union select a.code,a.order_id from operations_alerts a join payments p using(order_id) where a.active and p.livemode=live
    limit 100) x;
  select to_jsonb(s)-array['lease_token'] into fresh from operations_sync s where livemode=live;
  return jsonb_build_object('currency','usd','livemode',live,'current',operations_period(start_at,end_at,live),
    'previous',operations_period(start_at-(end_at-start_at),start_at,live),'daily',daily,'alerts',business,'sync',fresh,
    'blockers',jsonb_build_array('Profit is provisional: supplier actuals, storage/other expenses and AI provenance may be incomplete.',
      'Partial-refund tax allocation is unknown; revenue is conservatively reduced before tax.',
      'Artelo financial semantics require a verified explicit mapping. No supplier submissions are performed.'));
end $$;

-- No client-side SQL authority; API verifies Supabase user + allowlist + role.
do $$ declare n text; begin
  foreach n in array array['operations_admin_roles','operations_cost_ledger','operations_cost_history','operations_stripe_fee_refs','operations_audit','operations_ai_scope','operations_alerts','operations_sync'] loop
    execute format('alter table public.%I enable row level security',n);
    execute format('revoke all on public.%I from public,anon,authenticated',n);
    execute format('grant select on public.%I to service_role',n);
  end loop;
end $$;
grant select on public.operations_order_finance,public.operations_ai_costs to service_role;
revoke all on public.operations_order_finance,public.operations_ai_costs from anon,authenticated;
revoke execute on function public.operations_write_cost,public.operations_claim_batch,public.operations_commit_batch,
  public.operations_admin_action,public.operations_period,public.operations_dashboard from public,anon,authenticated;
grant execute on function public.operations_write_cost,public.operations_claim_batch,public.operations_commit_batch,
  public.operations_admin_action,public.operations_period,public.operations_dashboard to service_role;
commit;