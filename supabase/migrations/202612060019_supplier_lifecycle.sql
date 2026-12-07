-- Read-only supplier status foundation. Never creates, sends, cancels or refunds an order.
begin;
create table public.supplier_order_progress (
  order_id uuid primary key references public.print_fulfillments(order_id),
  snapshot jsonb not null default '{}'::jsonb,
  last_checked_at timestamptz,
  next_poll_at timestamptz not null default now(),
  requested_revision bigint not null default 0,
  claimed_revision bigint,
  claimed_supplier_order_id text,
  lease_token uuid, lease_until timestamptz,
  attempts integer not null default 0,
  last_error text,
  check((lease_token is null)=(lease_until is null))
);
create table public.supplier_status_history (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.print_fulfillments(order_id),
  observed_at timestamptz not null default now(),
  snapshot jsonb not null,
  source text not null default 'artelo_api_poll'
);
create index supplier_history_order on public.supplier_status_history(order_id,observed_at desc);
create function public.supplier_history_guard() returns trigger language plpgsql as $$
begin raise exception 'supplier_history_immutable'; end $$;
create trigger supplier_history_immutable before update or delete on public.supplier_status_history for each row execute function public.supplier_history_guard();
create function public.supplier_seed_progress() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.supplier_order_id is not null then insert into supplier_order_progress(order_id) values(new.order_id) on conflict do nothing; end if;
  return new;
end $$;
create trigger supplier_progress_seed after insert or update of supplier_order_id on public.print_fulfillments for each row execute function public.supplier_seed_progress();
insert into supplier_order_progress(order_id) select order_id from print_fulfillments where supplier_order_id is not null;

create function public.supplier_receive_event(integration text,live boolean,event_id text,supplier_id text,event_status text,body_hash text) returns void
language plpgsql security definer set search_path=public as $$
declare o uuid; saved webhook_events; begin
  if live is null or nullif(btrim(integration),'') is null or nullif(event_id,'') is null or length(event_id)>255 or body_hash is null or body_hash !~ '^[a-f0-9]{64}$'
    or event_status is null or event_status not in ('Received','ImagesProcessing','PendingFulfillmentAction','InProduction','Shipped','Delivered','Canceled','Ignored') then raise exception 'supplier_event_invalid'; end if;
  select order_id into o from print_fulfillments where supplier_order_id=supplier_id and supplier_integration=integration and livemode=live;
  if o is null then raise exception 'supplier_binding_not_found_retry'; end if;
  insert into webhook_events(provider,integration_key,external_event_id,event_type,livemode,payload,payload_sha256,signature_verified_at,signature_verifier,order_id)
    values('artelo',integration,event_id,'OrderStatusChange',live,jsonb_build_object('supplierOrderId',supplier_id,'status',event_status),body_hash,now(),'artelo_hmac_sha256_v1',o)
    on conflict(provider,integration_key,livemode,external_event_id) do nothing;
  select * into saved from webhook_events where provider='artelo' and integration_key=integration and livemode=live and external_event_id=event_id;
  if saved.payload_sha256<>body_hash or saved.order_id<>o then raise exception 'supplier_event_hash_conflict'; end if;
  if saved.status='processed' then return; end if;
  insert into supplier_order_progress(order_id) values(o) on conflict do nothing;
  update supplier_order_progress set next_poll_at=now(),requested_revision=requested_revision+1 where order_id=o;
end $$;

create function public.supplier_claim_status(integration text,live boolean,batch_size integer default 10) returns jsonb
language plpgsql security definer set search_path=public as $$
declare rows jsonb; begin
  if live is null or batch_size is null or batch_size<1 or batch_size>25 or nullif(btrim(integration),'') is null then raise exception 'supplier_invalid_batch'; end if;
  with candidates as (
    select s.order_id from supplier_order_progress s join print_fulfillments f using(order_id)
    where f.supplier_integration=integration and f.livemode=live and f.supplier_order_id is not null
      and s.next_poll_at<=now() and (s.lease_until is null or s.lease_until<now())
    order by s.next_poll_at limit batch_size for update of s skip locked
  ), leased as (
    update supplier_order_progress s set lease_token=gen_random_uuid(),lease_until=now()+interval '2 minutes',claimed_revision=requested_revision,
      claimed_supplier_order_id=(select supplier_order_id from print_fulfillments where order_id=s.order_id)
      from candidates c where s.order_id=c.order_id returning s.*
  ) select coalesce(jsonb_agg(jsonb_build_object('orderId',l.order_id,'supplierOrderId',f.supplier_order_id,'token',l.lease_token)), '[]'::jsonb)
    into rows from leased l join print_fulfillments f using(order_id);
  return rows;
end $$;

create function public.supplier_finish_status(order_uuid uuid,token uuid,integration text,live boolean,observed_at timestamptz,result jsonb,failed boolean,retry_after_seconds integer default 0) returns void
language plpgsql security definer set search_path=public as $$
declare s supplier_order_progress; f print_fulfillments; item jsonb; ship_state text; begin
  select * into s from supplier_order_progress where order_id=order_uuid for update;
  if token is null or s.lease_until is null or s.lease_token is distinct from token or s.lease_until<now() then raise exception 'supplier_lease_lost'; end if;
  select * into f from print_fulfillments where order_id=order_uuid for update;
  if f.supplier_integration is distinct from integration or f.livemode is distinct from live or f.supplier_order_id is null or f.supplier_order_id is distinct from s.claimed_supplier_order_id then raise exception 'supplier_binding_mismatch'; end if;
  if failed then
    update supplier_order_progress set attempts=attempts+1,last_error='supplier_status_check_failed',next_poll_at=now()+greatest(least(3600,30*power(2,least(attempts,7))),least(86400,greatest(0,retry_after_seconds))) * interval '1 second',lease_token=null,lease_until=null where order_id=order_uuid;
    return;
  end if;
  if result is null or jsonb_typeof(result)<>'object' or jsonb_typeof(result->'shipments') is distinct from 'array' or jsonb_array_length(result->'shipments')>100 or nullif(result->>'status','') is null
    or observed_at is null or observed_at>now()+interval '1 minute' then raise exception 'supplier_snapshot_invalid'; end if;
  -- Delivery cannot be undone by a late/out-of-order notification; notifications
  -- only schedule a fresh GET, never directly change state.
  if s.snapshot->>'status'='Delivered' and result->>'status'<>'Delivered' then result:=s.snapshot; end if;
  if s.last_checked_at is null or observed_at>=s.last_checked_at then
    if result is distinct from s.snapshot then insert into supplier_status_history(order_id,observed_at,snapshot) values(order_uuid,observed_at,result); end if;
    update supplier_order_progress set snapshot=result,last_checked_at=observed_at,last_error=null,attempts=0 where order_id=order_uuid;
    update print_fulfillments set supplier_status=result->>'status' where order_id=order_uuid;
    ship_state:=case when result->>'status'='Delivered' then 'delivered' when result->>'shippingStatus' in ('Delivery Issue','Shipment Error') then 'exception'
      when result->>'status'='Shipped' then 'shipped' when result->>'status'='Canceled' then 'canceled' else 'pending' end;
    for item in select value from jsonb_array_elements(result->'shipments') loop
      if item->>'key' is null or (item->>'key') !~ '^[a-f0-9]{64}$' or nullif(item->>'trackingNumber','') is null then raise exception 'supplier_shipment_invalid'; end if;
      if exists(select 1 from shipments where provider='artelo' and integration_key=integration and external_shipment_id=item->>'key' and order_id<>order_uuid) then raise exception 'supplier_shipment_binding_conflict'; end if;
      insert into shipments(order_id,provider,integration_key,external_shipment_id,carrier,tracking_number,tracking_url,status,shipped_at,delivered_at)
        values(order_uuid,'artelo',integration,item->>'key',item->>'carrier',item->>'trackingNumber',item->>'trackingUrl',ship_state,
          case when ship_state in ('shipped','delivered') then observed_at end,case when ship_state='delivered' then observed_at end)
        on conflict(provider,integration_key,external_shipment_id) do update set status=case when shipments.status='delivered' then 'delivered' else excluded.status end,tracking_url=excluded.tracking_url,updated_at=now(),
          shipped_at=coalesce(shipments.shipped_at,excluded.shipped_at),delivered_at=coalesce(shipments.delivered_at,excluded.delivered_at)
        where shipments.order_id=order_uuid;
    end loop;
    -- Artelo may omit old package details in a later Delivered response.
    if result->>'status'='Delivered' then
      update shipments set status='delivered',delivered_at=coalesce(delivered_at,observed_at),updated_at=now()
        where order_id=order_uuid and provider='artelo' and integration_key=integration;
    end if;
  end if;
  update webhook_events set status='processed',processed_at=now() where provider='artelo' and integration_key=integration and livemode=live and order_id=order_uuid and status<>'processed' and received_at<=s.lease_until-interval '2 minutes';
  update supplier_order_progress set next_poll_at=case when requested_revision<>s.claimed_revision then now() when result->>'status' in ('Delivered','Canceled','Ignored') then now()+interval '24 hours' else now()+interval '15 minutes' end,lease_token=null,lease_until=null where order_id=order_uuid;
end $$;
alter table supplier_order_progress enable row level security;
alter table supplier_status_history enable row level security;
revoke all on supplier_order_progress,supplier_status_history from public,anon,authenticated;
grant select on supplier_order_progress,supplier_status_history to service_role;
revoke all on function supplier_receive_event(text,boolean,text,text,text,text),supplier_claim_status(text,boolean,integer),supplier_finish_status(uuid,uuid,text,boolean,timestamptz,jsonb,boolean,integer),supplier_seed_progress(),supplier_history_guard() from public,anon,authenticated;
grant execute on function supplier_receive_event(text,boolean,text,text,text,text),supplier_claim_status(text,boolean,integer),supplier_finish_status(uuid,uuid,text,boolean,timestamptz,jsonb,boolean,integer) to service_role;
commit;