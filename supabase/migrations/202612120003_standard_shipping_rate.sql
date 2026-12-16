begin;

-- Owner-approved retail rate. Historical orders and reserved Stripe Checkout
-- attempts retain their immutable shipping snapshots.
alter table public.cart_settings alter column standard_shipping_cents set default 695;
update public.cart_settings set standard_shipping_cents = 695
  where standard_shipping_cents is distinct from 695;

commit;