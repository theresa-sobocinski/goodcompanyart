-- Do not rewrite applied migrations or replay historical notifications.
begin;

-- Guard the internal enqueue too: all callers must use a checked Shipped state,
-- never infer an on-the-way notification from a first-observed Delivered state.
do $$ declare definition text;
  needle text := 's.snapshot->>''status'' in (''Shipped'',''Delivered'')';
begin
  select pg_get_functiondef('public.communications_enqueue_internal(uuid,text,text,uuid,integer)'::regprocedure)
    into definition;
  if strpos(definition,needle)=0 then raise exception 'communications_shipping_definition_changed'; end if;
  execute replace(definition,needle,'s.snapshot->>''status'' = ''Shipped''');
end $$;

create or replace function public.communications_supplier_trigger() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  -- Deferred NEW may be stale; re-read completed, bound evidence at commit.
  -- Retire only never-attempted shipping jobs. An ambiguous provider attempt
  -- keeps its original payload/key and requires normal reconciliation.
  if exists(select 1 from supplier_order_progress s join print_fulfillments f using(order_id)
    join payments p using(order_id)
    where s.order_id=new.order_id and s.snapshot->>'status'='Delivered'
      and s.last_checked_at is not null and f.supplier_order_id is not null
      and s.claimed_supplier_order_id=f.supplier_order_id
      and nullif(f.supplier_integration,'') is not null and f.livemode=p.livemode
      and s.communication_checked_supplier_id=f.supplier_order_id
      and s.communication_checked_integration=f.supplier_integration
      and s.communication_checked_livemode=f.livemode
      and s.communication_checked_at=s.last_checked_at) then
    update customer_communication_jobs set status='review',failure_code='shipping_superseded_by_delivery',
      lease_token=null,lease_until=null,updated_at=now()
      where order_id=new.order_id and kind='shipping' and template_version=4
        and status in ('queued','retry','running') and first_attempt_at is null
        and request_payload is null and provider_id is null;
  end if;
  perform communications_enqueue(new.order_id,'shipping','fulfillment:'||new.order_id::text||':shipping');
  perform communications_enqueue(new.order_id,'delivery','fulfillment:'||new.order_id::text||':delivery');
  return new;
end $$;

-- CREATE OR REPLACE retains the existing grants; keep internal enqueue private.
revoke execute on function public.communications_enqueue_internal(uuid,text,text,uuid,integer)
  from public,anon,authenticated,service_role;
revoke execute on function public.communications_supplier_trigger() from public,anon,authenticated;
grant execute on function public.communications_supplier_trigger() to service_role;
commit;