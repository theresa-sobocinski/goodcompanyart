-- Repeatable local reference seed. Production migration already backfills the
-- relational catalog. Do not seed customers, private assets, supplier IDs, costs,
-- premium prices, Duo prices or a second bundle configuration.
begin;
-- Omit uuid_id to use the UUID defaults; conflicts target stable legacy text
-- keys so replay never replaces UUID identities or breaks existing references.
-- art_designs/art_themes/customers are invoker aliases, not seed destinations.
insert into public.art_styles(id,name) values
  ('oil','Oil'),('character','Character'),('sketchbook','Sketchbook') on conflict(id) do nothing;
insert into public.designs(id,style_id,name,metadata)
select s.id || '-' || n,s.id,s.name || ' ' || (n+1),
  jsonb_build_object('legacyKey',s.id || '-' || n,'compositionIndex',n)
from public.art_styles s cross join generate_series(0,5) n
where s.id in ('oil','character','sketchbook') on conflict(id) do nothing;
-- Themes/junctions intentionally sparse until curated associations are approved.
-- Existing variant prices and cart_settings are never overwritten by a seed.
-- Size geometry, display order, frame names and the documented 230 gsm archival
-- matte weight are backfilled by 007 from variants. Supplier details, costs,
-- frame profiles/glazing and physical mat geometry stay NULL until verified.
-- internal_sku is generated from configuration; Single derives variant pricing.
-- No public marketing bucket is needed; pet-photos/artworks remain private.
commit;