-- Additive audit hardening. No historical files, payments, orders or secrets change.
begin;

-- Only trusted migration operators may create objects in a definer search path.
revoke create on schema public from public, anon, authenticated;
-- Explicit pg_temp last prevents temporary relations shadowing application tables.
-- Preserve function identities, ACLs, bodies and any other runtime configuration.
do $$ declare f record; begin
  for f in select p.oid::regprocedure signature from pg_proc p
    where p.pronamespace='public'::regnamespace and p.prosecdef
      and p.proconfig @> array['search_path=public']
      and not exists(select 1 from pg_depend d where d.classid='pg_proc'::regclass
        and d.objid=p.oid and d.deptype='e')
  loop
    execute format('alter function %s set search_path = public, pg_temp',f.signature);
  end loop;
end $$;

-- Owner RLS remains unchanged; worker capabilities and raw errors are not UI data.
revoke select on public.print_fulfillments from authenticated;
grant select(order_id,shipping_address,livemode,status,manual_hold,supplier_status,created_at)
  on public.print_fulfillments to authenticated;

-- Uploads after sign-in must inherit the verified session owner just like claims.
-- Reject inconsistent trusted writes rather than making RLS and HTTP disagree.
create function public.database_pet_owner() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare owner_customer uuid;
begin
  select customer_id into strict owner_customer from public.guest_sessions where id=new.session_id;
  if new.customer_id is not null and new.customer_id is distinct from owner_customer then
    raise exception 'pet_customer_mismatch';
  end if;
  new.customer_id:=owner_customer;
  return new;
end $$;
create trigger database_pet_owner before insert or update of session_id,customer_id on public.pets
  for each row execute function public.database_pet_owner();
revoke all on function public.database_pet_owner() from public,anon,authenticated;

-- Actual gallery restoration/account/retention predicates (not redundant order PKs).
create index guest_sessions_customer on public.guest_sessions(customer_id,id) where customer_id is not null;
create index guest_sessions_abandoned on public.guest_sessions(expires_at,id) where customer_id is null;
create index pets_session_created on public.pets(session_id,created_at);
create index pets_customer on public.pets(customer_id,id) where customer_id is not null;
create index artworks_session_created on public.artworks(session_id,created_at);
create index artwork_versions_session on public.artwork_versions(session_id,created_at);
create index gallery_orders_session_created on public.gallery_orders(session_id,created_at);
create index gallery_orders_customer_created on public.gallery_orders(customer_id,created_at) where customer_id is not null;
create index refunds_order on public.refunds(order_id);
create index photo_upload_receipts_stranded on public.photo_upload_receipts(expires_at,lease_until)
  where status='processing';

-- A dead processor otherwise leaves quarantine bytes permanently outside the sweep.
-- Both the two-hour upload capability and the processing lease must be expired.
-- Lock and fence BEFORE Storage API removal; never delete storage metadata in SQL.
create function public.recover_expired_photo_uploads() returns integer
language plpgsql security definer set search_path=public,pg_temp as $$
declare recovered integer;
begin
  with expired as (
    select id from public.photo_upload_receipts
    where status='processing' and expires_at<clock_timestamp() and lease_until<clock_timestamp()
    order by expires_at,id limit 100 for update skip locked
  ), fenced as (
    update public.photo_upload_receipts r set status='failed',lease_until=null,updated_at=clock_timestamp()
    from expired e where r.id=e.id returning r.id
  ) select count(*)::integer into recovered from fenced;
  return recovered;
end $$;
revoke all on function public.recover_expired_photo_uploads() from public,anon,authenticated;
grant execute on function public.recover_expired_photo_uploads() to service_role;
comment on function public.recover_expired_photo_uploads() is
  'Bounded lease-fenced quarantine recovery only. Storage API cleanup must succeed before receipt deletion; completed photo records and customer artwork are untouched.';

commit;