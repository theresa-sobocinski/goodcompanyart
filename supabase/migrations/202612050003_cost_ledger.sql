alter table public.cost_reservations add column spent_cost numeric not null default 0;
create function public.settle_gallery_cost(work_id uuid, billed_cost numeric, usage jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if billed_cost < 0 then raise exception 'invalid_cost'; end if;
  update cost_reservations set spent_cost = spent_cost + billed_cost,
    actual_cost = spent_cost + billed_cost, provider_usage = usage where id = work_id;
end $$;
revoke execute on function public.settle_gallery_cost from public, anon, authenticated;
grant execute on function public.settle_gallery_cost to service_role;