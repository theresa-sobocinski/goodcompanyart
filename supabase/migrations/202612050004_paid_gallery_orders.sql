create function public.record_gallery_payment(order_uuid uuid, checkout_id text, total_cents integer)
returns void language plpgsql security definer set search_path = public as $$
declare paid_order public.gallery_orders;
begin
  select * into paid_order from gallery_orders where id = order_uuid for update;
  if not found or (paid_order.stripe_session_id is not null and paid_order.stripe_session_id <> checkout_id) then raise exception 'order_not_found'; end if;
  if paid_order.status = 'paid' then return; end if;
  update gallery_orders set status = 'paid', amount_cents = total_cents, stripe_session_id = checkout_id where id = order_uuid;
  update guest_sessions set cart = '[]' where id = paid_order.session_id and cart = paid_order.items;
  insert into analytics_events(session_id,event_name,amount_cents) values(paid_order.session_id,'gallery_revenue',total_cents);
end $$;
revoke execute on function public.record_gallery_payment from public, anon, authenticated;
grant execute on function public.record_gallery_payment to service_role;