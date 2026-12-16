-- Owner-approved single framed artwork pricing, identical across frame finishes.
-- Existing order/checkout snapshots, bundles, shipping and supplier costs are untouched.
begin;
update public.product_variants
set price_cents = case size
  when '9 × 12' then 6900
  when '12 × 16' then 8900
  when '18 × 24' then 13900
end
where currency='usd' and size in ('9 × 12','12 × 16','18 × 24')
  and price_cents is distinct from case size
    when '9 × 12' then 6900
    when '12 × 16' then 8900
    when '18 × 24' then 13900
  end;
commit;