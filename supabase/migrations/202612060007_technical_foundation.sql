-- Phase 1 is additive: existing queues, carts, snapshots, assets and audit remain
-- authoritative. Run after 001..006. No supplier identifiers or costs are seeded.
begin;

create table public.customer_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text check (length(display_name) <= 80),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.art_styles (
  uuid_id uuid primary key default gen_random_uuid(),
  id text not null unique,
  name text not null,
  metadata jsonb not null default '{}' check (jsonb_typeof(metadata)='object')
);
create table public.designs (
  uuid_id uuid primary key default gen_random_uuid(),
  id text not null unique, -- oil-0..5, character-0..5, sketchbook-0..5 stay unchanged
  style_id text references public.art_styles(id),
  name text not null,
  metadata jsonb not null default '{}' check (jsonb_typeof(metadata)='object')
);
create table public.themes (
  uuid_id uuid primary key default gen_random_uuid(),
  id text not null unique,
  name text not null,
  metadata jsonb not null default '{}' check (jsonb_typeof(metadata)='object')
);
create table public.design_themes (
  uuid_id uuid primary key default gen_random_uuid(),
  design_id text not null references public.designs(id),
  theme_id text not null references public.themes(id),
  metadata jsonb not null default '{}' check (jsonb_typeof(metadata)='object'),
  unique(design_id,theme_id)
);
insert into public.art_styles(id,name) values
  ('oil','Oil'),('character','Character'),('sketchbook','Sketchbook');
insert into public.designs(id,style_id,name,metadata)
select s.id || '-' || n, s.id, s.name || ' ' || (n+1),
  jsonb_build_object('legacyKey',s.id || '-' || n,'compositionIndex',n)
from public.art_styles s cross join generate_series(0,5) n;
-- Preserve any custom historical keys without guessing their style/theme.
insert into public.designs(id,name,metadata)
select key,key,jsonb_build_object('legacyKey',key,'unverified',true)
from (select design_id key from public.artworks union select product_id from public.artwork_versions
  union select product_id from public.cart_items) keys on conflict(id) do nothing;
alter table public.artworks add constraint artworks_design_fk foreign key(design_id) references public.designs(id);
alter table public.artwork_versions add constraint versions_design_fk foreign key(product_id) references public.designs(id);
alter table public.cart_items add constraint cart_items_design_fk foreign key(product_id) references public.designs(id);

create table public.product_sizes (
  uuid_id uuid primary key default gen_random_uuid(),
  id text not null unique,
  legacy_size text not null unique,
  display_name text not null,
  display_order integer not null default 0,
  available boolean not null default true,
  width_inches numeric not null check(width_inches>0),
  height_inches numeric not null check(height_inches>0),
  target_ppi integer not null default 300 check(target_ppi>=300),
  bleed_inches numeric not null default 0.125 check(bleed_inches=0.125),
  safe_margin_inches numeric not null default 0.25 check(safe_margin_inches>=0.25),
  aspect_ratio text not null default '3:4' check(aspect_ratio='3:4'),
  orientation text not null default 'portrait' check(orientation='portrait'),
  is_default boolean not null default false,
  trim_width_px integer generated always as ((width_inches*target_ppi)::integer) stored,
  trim_height_px integer generated always as ((height_inches*target_ppi)::integer) stored,
  canvas_width_px integer generated always as (((width_inches+2*bleed_inches)*target_ppi)::integer) stored,
  canvas_height_px integer generated always as (((height_inches+2*bleed_inches)*target_ppi)::integer) stored,
  safe_width_px integer generated always as (((width_inches-2*safe_margin_inches)*target_ppi)::integer) stored,
  safe_height_px integer generated always as (((height_inches-2*safe_margin_inches)*target_ppi)::integer) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check(width_inches>2*safe_margin_inches and height_inches>2*safe_margin_inches),
  check(width_inches*4=height_inches*3),
  unique(id,width_inches,height_inches,target_ppi,aspect_ratio,orientation,bleed_inches,safe_margin_inches)
);
create unique index product_sizes_one_default on public.product_sizes(is_default) where is_default;
create table public.frame_options (
  uuid_id uuid primary key default gen_random_uuid(),
  id text not null unique, -- existing storefront frame keys
  display_name text not null,
  material text not null,
  finish text not null,
  legacy_tier text not null,
  tier text not null default 'standard' check(tier in ('standard','premium')),
  profile_width_inches numeric check(profile_width_inches>0),
  profile_depth_inches numeric check(profile_depth_inches>0),
  glazing_material text,
  supplier_identifier text,
  production_cost_cents integer check(production_cost_cents>=0),
  currency text check(currency ~ '^[a-z]{3}$'),
  available boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  supplier_spec_verified boolean not null default false,
  check((production_cost_cents is null)=(currency is null)),
  unique(id,material,finish,legacy_tier)
);
create table public.paper_options (
  uuid_id uuid primary key default gen_random_uuid(),
  id text not null unique,
  display_name text not null,
  weight_gsm integer check(weight_gsm>0),
  supplier_identifier text,
  production_cost_cents integer check(production_cost_cents>=0),
  currency text check(currency ~ '^[a-z]{3}$'),
  available boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  legacy_paper_type text not null,
  legacy_mat_configuration text not null,
  specification_status text not null default 'unverified_legacy'
    check(specification_status in ('unverified_legacy','verified')),
  physical_mat_included boolean, -- NULL is unknown, NOT "no mat"
  mat_outer_width_inches numeric check(mat_outer_width_inches>0),
  mat_outer_height_inches numeric check(mat_outer_height_inches>0),
  mat_opening_width_inches numeric check(mat_opening_width_inches>0),
  mat_opening_height_inches numeric check(mat_opening_height_inches>0),
  mat_thickness_inches numeric check(mat_thickness_inches>0),
  verified_at timestamptz,
  check((production_cost_cents is null)=(currency is null)),
  check(mat_opening_width_inches<=mat_outer_width_inches),
  check(mat_opening_height_inches<=mat_outer_height_inches),
  unique(legacy_paper_type,legacy_mat_configuration),
  unique(id,legacy_paper_type,legacy_mat_configuration),
  check(specification_status<>'verified' or (verified_at is not null and physical_mat_included is not null))
);
-- Backfill from the authoritative variants, not a second retail-price catalog.
insert into public.product_sizes(id,legacy_size,display_name,display_order,width_inches,height_inches,target_ppi,aspect_ratio,orientation,bleed_inches,safe_margin_inches,is_default)
select distinct print_width_inches::text || 'x' || print_height_inches::text,size,size,
  dense_rank() over(order by print_width_inches,print_height_inches)::integer,
  print_width_inches,print_height_inches,target_ppi,aspect_ratio,orientation,bleed_inches,safe_margin_inches,
  print_width_inches=12 and print_height_inches=16 from public.product_variants;
insert into public.frame_options(id,display_name,material,finish,legacy_tier)
select distinct frame,initcap(replace(frame,'-',' ')),frame_material,frame_finish,frame_tier from public.product_variants;
insert into public.paper_options(id,display_name,weight_gsm,legacy_paper_type,legacy_mat_configuration)
select 'legacy-' || md5(paper_type || '/' || mat_configuration),paper_type,
  case when paper_type='230 gsm archival matte' then 230 end,paper_type,mat_configuration
from public.product_variants group by paper_type,mat_configuration;

-- These names are aliases, not parallel catalogs or alternative RLS boundaries.
create view public.art_designs with (security_invoker=true) as select * from public.designs;
create view public.art_themes with (security_invoker=true) as select * from public.themes;
create view public.customers with (security_invoker=true) as select * from public.customer_profiles;
create function public.foundation_touch_updated_at() returns trigger language plpgsql set search_path=public as $$
begin
  new.updated_at:=now();
  return new;
end $$;
create trigger product_sizes_updated_at before update on public.product_sizes
for each row execute function public.foundation_touch_updated_at();
create trigger frame_options_updated_at before update on public.frame_options
for each row execute function public.foundation_touch_updated_at();
create trigger paper_options_updated_at before update on public.paper_options
for each row execute function public.foundation_touch_updated_at();

alter table public.product_variants
  -- Internal identity only; the existing generated P-... SKU and retail price
  -- remain untouched. Unknown future material/finish/tier codes yield NULL.
  add column internal_sku text generated always as (
    'GC-' || print_width_inches::text || print_height_inches::text || '-' ||
    case frame_material when 'oak' then 'OAK' when 'metal' then 'MET' end || '-' ||
    case frame_finish when 'natural' then 'NAT' when 'black' then 'BLK' when 'white' then 'WHT'
      when 'dark' then 'DRK' when 'silver' then 'SLV' when 'gold' then 'GLD' end || '-' ||
    case frame_tier when 'wood' then 'STD' when 'metal' then 'STD' when 'standard' then 'STD' when 'premium' then 'PRM' end
  ) stored unique,
  add column product_size_id text,
  add column frame_option_id text,
  add column paper_option_id text,
  add column production_cost_cents integer check(production_cost_cents>=0),
  add column production_cost_currency text check(production_cost_currency ~ '^[a-z]{3}$'),
  add column production_cost_verified_at timestamptz,
  add column shipping_estimate_cents integer check(shipping_estimate_cents>=0),
  add column shipping_estimate_currency text check(shipping_estimate_currency ~ '^[a-z]{3}$'),
  add constraint variant_cost_pair check((production_cost_cents is null)=(production_cost_currency is null)),
  add constraint variant_shipping_pair check((shipping_estimate_cents is null)=(shipping_estimate_currency is null));
-- The old guard permits no configuration edits. Temporarily remove only this
-- trigger inside the migration transaction to populate the new relational keys.
drop trigger immutable_variant_config on public.product_variants;
update public.product_variants v set product_size_id=s.id,frame_option_id=v.frame,paper_option_id=p.id
from public.product_sizes s,public.paper_options p
where s.legacy_size=v.size and p.legacy_paper_type=v.paper_type and p.legacy_mat_configuration=v.mat_configuration;
alter table public.product_variants
  alter column product_size_id set not null,
  alter column frame_option_id set not null,
  alter column paper_option_id set not null,
  add constraint variant_size_fk foreign key(product_size_id,print_width_inches,print_height_inches,target_ppi,aspect_ratio,orientation,bleed_inches,safe_margin_inches)
    references public.product_sizes(id,width_inches,height_inches,target_ppi,aspect_ratio,orientation,bleed_inches,safe_margin_inches),
  add constraint variant_frame_fk foreign key(frame_option_id,frame_material,frame_finish,frame_tier)
    references public.frame_options(id,material,finish,legacy_tier),
  add constraint variant_paper_fk foreign key(paper_option_id,paper_type,mat_configuration)
    references public.paper_options(id,legacy_paper_type,legacy_mat_configuration);
create or replace function public.cart_variant_guard() returns trigger language plpgsql set search_path=public as $$
begin
  if (to_jsonb(new)-array['price_cents','available','supplier_product_id','sku','internal_sku','production_cost_cents',
    'production_cost_currency','production_cost_verified_at','shipping_estimate_cents','shipping_estimate_currency'])
    is distinct from
    (to_jsonb(old)-array['price_cents','available','supplier_product_id','sku','internal_sku','production_cost_cents',
    'production_cost_currency','production_cost_verified_at','shipping_estimate_cents','shipping_estimate_currency'])
  then raise exception 'invalid_variant_change'; end if;
  return new;
end $$;
create trigger immutable_variant_config before update on public.product_variants for each row execute function public.cart_variant_guard();

-- Never round legacy dollar/token costs into cents or turn legacy zero defaults
-- into claimed free production. Explicit new accounting values may remain NULL.
alter table public.cost_reservations
  add column reserved_cost_cents integer check(reserved_cost_cents>=0),
  add column actual_cost_cents integer check(actual_cost_cents>=0),
  add column cost_currency text check(cost_currency ~ '^[a-z]{3}$'),
  add constraint reservation_currency check(
    ((reserved_cost_cents is not null or actual_cost_cents is not null) and cost_currency is not null)
    or (reserved_cost_cents is null and actual_cost_cents is null and cost_currency is null));
alter table public.print_files
  add column processing_cost_cents integer check(processing_cost_cents>=0),
  add column storage_cost_monthly_cents integer check(storage_cost_monthly_cents>=0),
  add column cost_currency text check(cost_currency ~ '^[a-z]{3}$'),
  add constraint print_cost_currency check(
    ((processing_cost_cents is not null or storage_cost_monthly_cents is not null) and cost_currency is not null)
    or (processing_cost_cents is null and storage_cost_monthly_cents is null and cost_currency is null));
alter table public.print_preparation_jobs
  add column processing_cost_cents integer check(processing_cost_cents>=0),
  add column cost_currency text check(cost_currency ~ '^[a-z]{3}$'),
  add constraint job_cost_currency check((processing_cost_cents is null)=(cost_currency is null));

alter table public.artelo_variant_mappings
  add column verification_status text not null default 'unverified'
    check(verification_status in ('unverified','verified','revoked')),
  add column verified_by text,
  add column verification_evidence_sha256 text check(verification_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  add column last_verified_at timestamptz,
  add column verified_until timestamptz,
  add column production_cost_cents integer check(production_cost_cents>=0),
  add column production_cost_currency text check(production_cost_currency ~ '^[a-z]{3}$'),
  add column shipping_estimate_cents integer check(shipping_estimate_cents>=0),
  add column shipping_estimate_currency text check(shipping_estimate_currency ~ '^[a-z]{3}$'),
  add constraint mapping_cost_pair check((production_cost_cents is null)=(production_cost_currency is null)),
  add constraint mapping_shipping_pair check((shipping_estimate_cents is null)=(shipping_estimate_currency is null)),
  add constraint mapping_verified_evidence check(verification_status<>'verified' or
    (nullif(btrim(verified_by),'') is not null and verification_evidence_sha256 is not null
      and last_verified_at is not null and last_verified_at>=verified_at
      and verified_until is not null and verified_until>last_verified_at
      and production_cost_cents is not null and production_cost_currency is not null));
-- Refresh/revoke verification and costs without allowing supplier geometry to
-- change underneath immutable purchase snapshots. A different mapping is a new row.
create function public.foundation_mapping_guard() returns trigger language plpgsql set search_path=public as $$
begin
  if tg_op='DELETE' then raise exception 'artelo_mapping_immutable'; end if;
  if (to_jsonb(new)-array['verification_status','verified_by','verification_evidence_sha256','last_verified_at',
    'verified_until','production_cost_cents','production_cost_currency','shipping_estimate_cents','shipping_estimate_currency'])
    is distinct from (to_jsonb(old)-array['verification_status','verified_by','verification_evidence_sha256','last_verified_at',
    'verified_until','production_cost_cents','production_cost_currency','shipping_estimate_cents','shipping_estimate_currency'])
  then raise exception 'artelo_mapping_immutable'; end if;
  return new;
end $$;
drop trigger immutable_artelo_mapping on public.artelo_variant_mappings;
create trigger immutable_artelo_mapping before update or delete on public.artelo_variant_mappings
for each row execute function public.foundation_mapping_guard();

-- Only clear demonstrably dangling active pointers; do not touch valid pets.
update public.guest_sessions s set active_pet_id=null where active_pet_id is not null
  and not exists(select 1 from public.pets p where p.id=s.active_pet_id);
alter table public.guest_sessions add constraint guest_active_pet_fk foreign key(active_pet_id) references public.pets(id) on delete set null;

-- Stable projection identity: preserve a valid unique purchased line UUID. For
-- missing/invalid/duplicate IDs use a deterministic order+ordinal UUID instead.
-- JSON and its ordering are immutable even on pending legacy orders (guard below).
create function public.foundation_legacy_integer(value text) returns integer language sql immutable as $$
  select case when value ~ '^[0-9]{1,10}$' then
    case when value::bigint<=2147483647 then value::integer end end;
$$;
create function public.foundation_order_item_uuid(order_uuid uuid, ordinal bigint, item jsonb, items jsonb)
returns uuid language sql immutable set search_path=public as $$
  select case when (item->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and (select count(*) from jsonb_array_elements(items) x where lower(x->>'id')=lower(item->>'id'))=1
    then (item->>'id')::uuid else md5('goodcompany/order-item/' || order_uuid::text || '/' || ordinal::text)::uuid end;
$$;
create view public.order_items with (security_invoker=true) as
select public.foundation_order_item_uuid(o.id,i.ordinality,i.value,o.items) id,
  o.id order_id,i.ordinality line_number,o.currency,
  i.value->>'id' legacy_item_id,
  i.value->>'artworkVersionId' artwork_version_id,
  coalesce(i.value->>'variantId',i.value->>'productVariantId') product_variant_id,
  i.value->>'productId' design_id,
  public.foundation_legacy_integer(i.value->>'quantity') quantity,
  public.foundation_legacy_integer(i.value->>'unitPriceCents') unit_price_cents,
  public.foundation_legacy_integer(i.value->>'lineSubtotalCents') subtotal_cents,
  public.foundation_legacy_integer(i.value->>'discountCents') discount_cents,
  public.foundation_legacy_integer(i.value->>'linePayableCents') total_cents,
  i.value snapshot
from public.gallery_orders o cross join lateral jsonb_array_elements(o.items) with ordinality i(value,ordinality);
comment on view public.order_items is 'Read-only immutable JSON projection; legacy reference text may be absent. Identity is scoped to order_id + id; existing line UUIDs may recur across checkout attempts.';
create view public.orders with (security_invoker=true) as select * from public.gallery_orders;
create view public.generation_jobs with (security_invoker=true) as select * from public.artworks;
create view public.fulfillment_jobs with (security_invoker=true) as select * from public.print_preparation_jobs;
create view public.audit_logs with (security_invoker=true) as select * from public.print_fulfillment_audit;
create view public.cost_events with (security_invoker=true) as
  select id,kind,reserved_cost_cents,actual_cost_cents,cost_currency currency,
    reserved_cost legacy_reserved_cost,actual_cost legacy_actual_cost,provider_usage,created_at
  from public.cost_reservations;
comment on view public.cost_events is 'Projection of reservation ledger, not a new append-only ledger; legacy numeric values retain their original units.';
create view public.bundle_rules with (security_invoker=true) as
select 'single'::text id,1 quantity,'12x16'::text product_size_id,null::integer price_cents,'usd'::text currency,
  0::integer discount_cents
from public.cart_settings
union all select 'gallery3',3,'12x16',gallery_three_price_cents,'usd',null::integer
from public.cart_settings
union all select 'duo',2,'12x16',duo_two_price_cents,'usd',null::integer from public.cart_settings where duo_two_price_cents is not null;
comment on view public.bundle_rules is 'Single uses the selected variant retail price with zero discount; bundle totals remain authoritative in cart_settings. Bundle discounts depend on the selected variants and are not independently seeded.';

create table public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null check(provider in ('stripe','artelo')),
  integration_key text not null check(length(btrim(integration_key))>0), -- non-secret account/integration scope
  external_event_id text not null check(length(btrim(external_event_id))>0),
  event_type text not null,
  livemode boolean not null,
  payload jsonb not null check(jsonb_typeof(payload)='object'),
  payload_sha256 text not null check(payload_sha256 ~ '^[a-f0-9]{64}$'),
  signature_verified_at timestamptz not null,
  signature_verifier text not null check(length(btrim(signature_verifier))>0),
  order_id uuid references public.gallery_orders(id),
  status text not null default 'received' check(status in ('received','processing','processed','failed')),
  attempts integer not null default 0 check(attempts>=0),
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_until timestamptz,
  last_error text,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique(provider,integration_key,livemode,external_event_id),
  check((lease_token is null)=(lease_until is null)),
  check(status<>'processed' or processed_at is not null)
);
comment on table public.webhook_events is 'Service-only durable inbox. Trusted ingress MUST verify raw-body signature before insertion and hash the exact received bytes; SQL does not verify external signatures. Never store signing secrets here.';
create index webhook_retry_queue on public.webhook_events(next_attempt_at) where status in ('received','processing','failed');
create function public.foundation_webhook_guard() returns trigger language plpgsql set search_path=public as $$
begin
  if tg_op='DELETE' then raise exception 'webhook_event_immutable'; end if;
  if (to_jsonb(new)-array['status','attempts','next_attempt_at','lease_token','lease_until','last_error','processed_at'])
    is distinct from (to_jsonb(old)-array['status','attempts','next_attempt_at','lease_token','lease_until','last_error','processed_at'])
    or (old.status='processed' and new is distinct from old)
  then raise exception 'webhook_event_immutable'; end if;
  return new;
end $$;
create trigger immutable_webhook_envelope before update or delete on public.webhook_events
for each row execute function public.foundation_webhook_guard();
create table public.shipments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.print_fulfillments(order_id),
  provider text not null default 'artelo',
  integration_key text not null,
  external_shipment_id text not null,
  carrier text,
  tracking_number text,
  tracking_url text check(tracking_url is null or tracking_url ~ '^https://'),
  status text not null default 'pending' check(status in ('pending','shipped','delivered','exception','canceled')),
  shipped_at timestamptz,
  delivered_at timestamptz,
  source_event_id uuid references public.webhook_events(id),
  shipping_cost_cents integer check(shipping_cost_cents>=0),
  shipping_cost_currency text check(shipping_cost_currency ~ '^[a-z]{3}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(provider,integration_key,external_shipment_id),
  check((shipping_cost_cents is null)=(shipping_cost_currency is null)),
  check(delivered_at is null or shipped_at is null or delivered_at>=shipped_at)
);
create index shipments_order on public.shipments(order_id);

create function public.foundation_verify_checkout(items jsonb) returns void
language plpgsql security definer set search_path=public as $$
declare item jsonb; p product_variants; m artelo_variant_mappings;
begin
  if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items)=0 then raise exception 'supplier_mapping_unverified'; end if;
  for item in select value from jsonb_array_elements(items) loop
    -- Row locks make mapping/variant verification and snapshot creation atomic.
    select * into p from product_variants where id::text=coalesce(item->>'variantId',item->>'productVariantId') for share;
    if not found or not p.available or nullif(p.supplier_product_id,'') is null
      or item->>'supplierProductId' is distinct from p.supplier_product_id
    then raise exception 'supplier_mapping_unverified'; end if;
    select * into m from artelo_variant_mappings where product_variant_id=p.id and supplier_product_id=p.supplier_product_id for share;
    if not found or m.verification_status<>'verified' or m.last_verified_at>now() or m.verified_at>now()
      or m.verified_until<=now() or m.production_cost_currency is distinct from p.currency
      or m.product_info->>'catalogProductId' is distinct from m.supplier_product_id
    then raise exception 'supplier_mapping_unverified'; end if;
  end loop;
end $$;
-- Validate fresh inserts AND bindings of pre-foundation pending orders. No
-- default-off switch or caller-supplied bypass can enable unknown products.
alter table public.gallery_orders add column procurement_snapshot jsonb
  check(procurement_snapshot is null or jsonb_typeof(procurement_snapshot)='array');
create function public.foundation_order_guard() returns trigger language plpgsql set search_path=public as $$
begin
  if tg_op='UPDATE' and new.items is distinct from old.items then raise exception 'order_snapshot_immutable'; end if;
  if tg_op='UPDATE' and new.procurement_snapshot is distinct from old.procurement_snapshot then raise exception 'order_snapshot_immutable'; end if;
  -- Non-cart legacy archival rows without variant identities still enter the
  -- existing held/manual-reconciliation path in record_print_payment. They are
  -- NOT checkout snapshots. Explicit unknown variant IDs are never exempt.
  if new.status='pending' and (
    (tg_op='INSERT' and (new.cart_id is not null or new.stripe_session_id is not null
      or exists(select 1 from jsonb_array_elements(new.items) i
        where i ?| array['variantId','productVariantId','supplierProductId'])))
    or (tg_op='UPDATE' and new.stripe_session_id is not null and old.stripe_session_id is null))
  then perform public.foundation_verify_checkout(new.items); end if;
  if tg_op='INSERT' then
    select jsonb_agg(jsonb_build_object('lineNumber',i.ordinality,'variantId',m.product_variant_id,
      'supplierProductId',m.supplier_product_id,'productionCostCents',m.production_cost_cents,
      'productionCostCurrency',m.production_cost_currency,'shippingEstimateCents',m.shipping_estimate_cents,
      'shippingEstimateCurrency',m.shipping_estimate_currency,'lastVerifiedAt',m.last_verified_at,
      'verifiedUntil',m.verified_until,'verificationEvidenceSha256',m.verification_evidence_sha256) order by i.ordinality)
    into new.procurement_snapshot
    from jsonb_array_elements(new.items) with ordinality i(value,ordinality)
    join artelo_variant_mappings m on m.product_variant_id::text=coalesce(i.value->>'variantId',i.value->>'productVariantId')
      and m.supplier_product_id=i.value->>'supplierProductId';
  end if;
  return new;
end $$;
create trigger foundation_checkout_guard before insert or update on public.gallery_orders
for each row execute function public.foundation_order_guard();
-- Keep the existing transactional pricing/idempotency implementation and recheck
-- live verification on receipt/revision reuse as well as new snapshots.
alter function public.snapshot_checkout(uuid,jsonb) rename to foundation_snapshot_checkout_internal;
create function public.snapshot_checkout(owner_id uuid, body jsonb) returns jsonb
language plpgsql security definer set search_path=public as $$
declare snapshot jsonb;
begin
  snapshot:=public.foundation_snapshot_checkout_internal(owner_id,body);
  if snapshot->>'status'='pending' and not (snapshot->>'checkout_expired')::boolean
  then perform public.foundation_verify_checkout(snapshot->'items'); end if;
  return snapshot;
end $$;

-- Paths are object keys, not bytes, base64, data URLs or remote URLs. NOT VALID
-- avoids rewriting immutable legacy rows while enforcing all future writes.
create function public.foundation_storage_key(path text) returns boolean language sql immutable as $$
  select path is null or (length(path) between 1 and 1024 and path !~ '[[:cntrl:]]'
    and path !~* '(^data:|base64|^[a-z][a-z0-9+.-]*://)' and path !~ '(^/|(^|/)\.\.(/|$))'
    and position('/' in path)>0);
$$;
alter table public.pet_photos add constraint photo_object_keys check(
  public.foundation_storage_key(original_storage_path) and public.foundation_storage_key(processed_storage_path)
  and public.foundation_storage_key(thumbnail_storage_path)) not valid;
alter table public.artworks add constraint artwork_object_keys check(
  public.foundation_storage_key(master_storage_path) and public.foundation_storage_key(preview_storage_path)) not valid;
alter table public.artwork_versions add constraint version_object_keys check(
  public.foundation_storage_key(master_storage_path) and public.foundation_storage_key(preview_storage_path)
  and public.foundation_storage_key(original_generated_storage_path) and public.foundation_storage_key(thumbnail_storage_path)) not valid;
alter table public.print_files add constraint print_object_key check(public.foundation_storage_key(storage_path)) not valid;
alter table public.fulfillment_assets add constraint fulfillment_object_key check(public.foundation_storage_key(storage_path)) not valid;
comment on function public.foundation_storage_key is 'Reuse private pet-photos for session/photo originals, processed and thumbnails; artworks for session/artwork/version masters, previews, thumbnails and prints. Prefixes are object namespaces, not new buckets. Existing retention triggers remain authoritative.';

alter table public.customer_profiles enable row level security;
alter table public.art_styles enable row level security;
alter table public.designs enable row level security;
alter table public.themes enable row level security;
alter table public.design_themes enable row level security;
alter table public.product_sizes enable row level security;
alter table public.frame_options enable row level security;
alter table public.paper_options enable row level security;
alter table public.shipments enable row level security;
alter table public.webhook_events enable row level security;
create policy customer_profile_select on public.customer_profiles for select to authenticated using(id=auth.uid());
create policy customer_order_select on public.gallery_orders for select to authenticated using(customer_id=auth.uid());
create policy customer_fulfillment_select on public.print_fulfillments for select to authenticated using(
  exists(select 1 from public.gallery_orders o where o.id=order_id and o.customer_id=auth.uid()));
create policy customer_shipment_select on public.shipments for select to authenticated using(
  exists(select 1 from public.gallery_orders o where o.id=order_id and o.customer_id=auth.uid()));
-- Internal jobs/files/inbox/costs/audit remain service-only: owner SELECTs are
-- deliberately limited to customer-facing records, not provider errors/PII.
revoke all on public.customer_profiles,public.art_styles,public.designs,public.themes,public.design_themes,
  public.product_sizes,public.frame_options,public.paper_options,public.shipments,public.webhook_events,
  public.art_designs,public.art_themes,public.customers,
  public.orders,public.order_items,public.generation_jobs,public.fulfillment_jobs,public.cost_events,public.audit_logs,public.bundle_rules
  from public,anon,authenticated;
grant select on public.customer_profiles,public.gallery_orders,public.print_fulfillments,public.shipments,
  public.customers,public.orders,public.order_items,public.generation_jobs to authenticated;
grant all on public.customer_profiles,public.art_styles,public.designs,public.themes,public.design_themes,
  public.product_sizes,public.frame_options,public.paper_options,public.shipments,public.webhook_events to service_role;
grant select on public.art_designs,public.art_themes,public.customers,
  public.orders,public.order_items,public.generation_jobs,public.fulfillment_jobs,public.cost_events,public.audit_logs,public.bundle_rules to service_role;
revoke execute on function public.foundation_mapping_guard,public.foundation_webhook_guard,public.foundation_order_guard,
  public.foundation_touch_updated_at,
  public.foundation_verify_checkout,public.foundation_snapshot_checkout_internal,public.snapshot_checkout,
  public.foundation_order_item_uuid,public.foundation_legacy_integer,public.foundation_storage_key from public,anon,authenticated;
revoke execute on function public.foundation_snapshot_checkout_internal from service_role;
grant execute on function public.snapshot_checkout to service_role;
grant execute on function public.foundation_order_item_uuid to authenticated,service_role;
grant execute on function public.foundation_legacy_integer to authenticated,service_role;
grant execute on function public.foundation_storage_key to service_role;
-- Migration 001 did not explicitly grant these base tables to service_role.
grant all on public.guest_sessions,public.pets,public.pet_photos,public.artworks,public.cost_reservations to service_role;
commit;