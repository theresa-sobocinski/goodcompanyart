-- All cart writes are serialized, including claims, snapshots and payment webhooks.
-- RPC callers are trusted service code: owner_id is a verified guest session, not client input.
create table public.artwork_versions (
  id uuid primary key default gen_random_uuid(),
  artwork_id uuid not null references public.artworks(id) on delete restrict,
  session_id uuid not null references public.guest_sessions(id) on delete restrict,
  pet_id uuid not null references public.pets(id) on delete restrict,
  photo_id uuid not null references public.pet_photos(id) on delete restrict,
  product_id text not null,
  master_storage_path text not null check (master_storage_path <> ''),
  preview_storage_path text not null check (preview_storage_path <> ''),
  width_px integer, height_px integer, prompt_version text not null,
  created_at timestamptz not null default now(),
  unique (artwork_id, master_storage_path, preview_storage_path)
);
create table public.artwork_version_availability (
  artwork_version_id uuid primary key references public.artwork_versions(id) on delete restrict,
  available boolean not null default true
);
create table public.product_variants (
  id uuid primary key default gen_random_uuid(),
  size text not null, frame text not null,
  currency text not null default 'usd' check (currency = 'usd'),
  price_cents integer not null check (price_cents > 0),
  print_width_inches numeric not null check(print_width_inches > 0),
  print_height_inches numeric not null check(print_height_inches > 0),
  aspect_ratio text not null default '3:4',
  orientation text not null default 'portrait',
  frame_material text not null,
  frame_finish text not null,
  frame_tier text not null,
  paper_type text not null default '230 gsm archival matte',
  mat_configuration text not null default 'generous white mat',
  -- No verified supplier mapping exists yet: null requires manual fulfillment review.
  supplier_product_id text,
  available boolean not null default true,
  unique(size, frame)
);
insert into public.product_variants(size,frame,price_cents,print_width_inches,print_height_inches,frame_material,frame_finish,frame_tier)
select s.size,f.frame,s.price,s.width,s.height,
  case when f.frame like 'metal-%' then 'metal' else 'oak' end,
  case when f.frame='oak' then 'natural' else replace(f.frame,'metal-','') end,
  case when f.frame like 'metal-%' then 'metal' else 'wood' end
from (values ('9 × 12',6900,9,12),('12 × 16',8900,12,16),('18 × 24',14900,18,24)) s(size,price,width,height)
cross join (values ('oak'),('black'),('white'),('dark'),('metal-white'),('metal-black'),('metal-silver'),('metal-gold')) f(frame);
create table public.cart_settings (
  singleton boolean primary key default true check(singleton),
  digital_addon_price_cents integer check(digital_addon_price_cents > 0),
  gallery_three_price_cents integer not null default 21900 check(gallery_three_price_cents > 0),
  duo_two_price_cents integer check(duo_two_price_cents > 0),
  standard_shipping_cents integer not null default 750 check(standard_shipping_cents >= 0),
  free_shipping_threshold_cents integer not null default 9900 check(free_shipping_threshold_cents >= 0)
);
insert into public.cart_settings default values;
create table public.carts (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.guest_sessions(id) on delete restrict,
  customer_id uuid references auth.users(id) on delete restrict,
  guest_session_id uuid references public.guest_sessions(id) on delete restrict,
  expires_at timestamptz not null default (now() + interval '180 days'),
  status text not null default 'active' check(status in ('active','merged','converted','expired')),
  merged_into uuid references public.carts(id) on delete restrict,
  revision integer not null default 0 check(revision >= 0),
  currency text not null default 'usd' check(currency = 'usd'),
  pricing_signature jsonb,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create unique index carts_active_customer on public.carts(customer_id) where status='active' and customer_id is not null;
create unique index carts_active_guest on public.carts(session_id) where status='active' and customer_id is null;
create table public.cart_items (
  id uuid primary key default gen_random_uuid(),
  cart_id uuid not null references public.carts(id) on delete restrict,
  artwork_version_id uuid not null references public.artwork_versions(id) on delete restrict,
  variant_id uuid not null references public.product_variants(id) on delete restrict,
  artwork_id uuid not null references public.artworks(id) on delete restrict,
  pet_id uuid not null references public.pets(id) on delete restrict,
  photo_id uuid not null references public.pet_photos(id) on delete restrict,
  product_id text not null,
  design_id text generated always as (product_id) stored not null,
  product_variant_id uuid generated always as (variant_id) stored not null,
  print_width_inches numeric not null check(print_width_inches > 0),
  print_height_inches numeric not null check(print_height_inches > 0),
  aspect_ratio text not null,
  orientation text not null,
  frame_material text not null,
  frame_finish text not null,
  frame_tier text not null,
  paper_type text not null,
  mat_configuration text not null,
  supplier_product_id text,
  unit_price_cents integer not null check(unit_price_cents > 0),
  bundle_id uuid,
  pet_name text not null default '' check(length(pet_name) <= 80),
  digital_addon boolean not null default false,
  bundle text not null default 'auto' check(bundle in ('auto','gallery3','duo','none')),
  quantity integer not null check(quantity between 1 and 99),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(cart_id,artwork_version_id,variant_id,digital_addon,bundle,pet_name)
);
create table public.cart_mutations (
  session_id uuid not null references public.guest_sessions(id) on delete restrict,
  mutation_id uuid not null, kind text not null check(kind in ('mutation','checkout')),
  request jsonb not null, response jsonb not null,
  created_at timestamptz not null default now(), primary key(session_id,mutation_id)
);
-- Line IDs survive moves; this ledger follows IDs consolidated during a claim.
-- No line FK: the source is deliberately removed and targets may later be paid.
create table public.cart_item_merges (
  source_item_id uuid primary key,
  target_item_id uuid not null,
  source_cart_id uuid not null references public.carts(id) on delete restrict,
  target_cart_id uuid not null references public.carts(id) on delete restrict
);
alter table public.gallery_orders add column cart_id uuid references public.carts(id) on delete restrict;
alter table public.gallery_orders add column customer_id uuid references auth.users(id) on delete restrict;
alter table public.gallery_orders add column cart_revision integer;
alter table public.gallery_orders add column currency text not null default 'usd' check(currency='usd');
alter table public.gallery_orders add column subtotal_cents integer;
alter table public.gallery_orders add column discount_cents integer;
alter table public.gallery_orders add column total_cents integer;
alter table public.gallery_orders add column shipping_cents integer;
-- amount_cents remains the immutable expected baseline for cart snapshots.
-- Verified Stripe amount_total is stored separately; its excess over total_cents
-- is shipping/tax combined, NOT an invented shipping or tax breakdown.
alter table public.gallery_orders add column settled_amount_cents integer check(settled_amount_cents >= 0);
alter table public.gallery_orders add column checkout_expired boolean not null default false;
alter table public.gallery_orders add column retention_required_until timestamptz not null default (now() + interval '180 days');
-- All snapshot RPCs share the advisory lock; this index also guards direct writes.
create unique index gallery_orders_pending_cart_revision on public.gallery_orders(cart_id,cart_revision)
  where cart_id is not null and status='pending' and not checkout_expired;
-- Relational references enforce retention even for service-role writes; JSON alone cannot.
create table public.gallery_order_versions (
  order_id uuid not null references public.gallery_orders(id) on delete restrict,
  artwork_version_id uuid not null references public.artwork_versions(id) on delete restrict,
  primary key(order_id,artwork_version_id)
);
create index cart_items_version on public.cart_items(artwork_version_id);
create index gallery_order_versions_version on public.gallery_order_versions(artwork_version_id);
create index artwork_versions_master on public.artwork_versions(master_storage_path);
create index artwork_versions_preview on public.artwork_versions(preview_storage_path);

-- A single artwork may have multiple purchased versions at the same print size.
alter table public.fulfillment_assets add column id uuid not null default gen_random_uuid();
alter table public.fulfillment_assets add column artwork_version_id uuid references public.artwork_versions(id) on delete restrict;
alter table public.fulfillment_assets drop constraint fulfillment_assets_pkey;
alter table public.fulfillment_assets add primary key(id);
create unique index fulfillment_version_asset on public.fulfillment_assets(order_id,artwork_id,print_size,artwork_version_id) where artwork_version_id is not null;
create unique index fulfillment_legacy_asset on public.fulfillment_assets(order_id,artwork_id,print_size) where artwork_version_id is null;

create function public.cart_immutable_version() returns trigger language plpgsql set search_path=public as $$
begin raise exception 'artwork_version_immutable'; end $$;
create trigger immutable_artwork_version before update on public.artwork_versions for each row execute function public.cart_immutable_version();
create trigger immutable_cart_mutation before update or delete on public.cart_mutations for each row execute function public.cart_immutable_version();
create trigger immutable_cart_item_merge before update or delete on public.cart_item_merges for each row execute function public.cart_immutable_version();
create function public.cart_variant_guard() returns trigger language plpgsql set search_path=public as $$
begin
  if (to_jsonb(new)-'price_cents'-'available'-'supplier_product_id') is distinct from
    (to_jsonb(old)-'price_cents'-'available'-'supplier_product_id') then raise exception 'invalid_variant_change'; end if;
  return new;
end $$;
create trigger immutable_variant_config before update on public.product_variants for each row execute function public.cart_variant_guard();
create function public.cart_owner_fields() returns trigger language plpgsql set search_path=public as $$
begin
  new.guest_session_id:=case when new.customer_id is null then new.session_id else null end;
  return new;
end $$;
create trigger cart_owner_fields before insert or update on public.carts for each row execute function public.cart_owner_fields();
create function public.cart_validate_version() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if not exists(select 1 from artworks a where a.id=new.artwork_id and a.generation_status='ready'
    and a.session_id=new.session_id and a.pet_id=new.pet_id and a.pet_photo_id=new.photo_id
    and a.design_id=new.product_id and a.prompt_version=new.prompt_version
    and a.master_storage_path=new.master_storage_path and a.preview_storage_path=new.preview_storage_path
    and a.width_px is not distinct from new.width_px and a.height_px is not distinct from new.height_px)
  then raise exception 'artwork_unavailable'; end if;
  return new;
end $$;
create trigger validate_artwork_version before insert on public.artwork_versions for each row execute function public.cart_validate_version();
create function public.cart_validate_item() returns trigger language plpgsql security definer set search_path=public as $$
declare p product_variants;
begin
  if not exists(select 1 from artwork_versions v join guest_sessions s on s.id=v.session_id join carts c on c.id=new.cart_id
    where v.id=new.artwork_version_id and v.artwork_id=new.artwork_id and v.pet_id=new.pet_id
    and v.photo_id=new.photo_id and v.product_id=new.product_id
    and (v.session_id=c.session_id or (c.customer_id is not null and s.customer_id=c.customer_id)))
  then raise exception 'artwork_not_found'; end if;
  if tg_op='INSERT' or new.variant_id is distinct from old.variant_id then
    select * into strict p from product_variants where id=new.variant_id;
    new.print_width_inches:=p.print_width_inches; new.print_height_inches:=p.print_height_inches;
    new.aspect_ratio:=p.aspect_ratio; new.orientation:=p.orientation;
    new.frame_material:=p.frame_material; new.frame_finish:=p.frame_finish; new.frame_tier:=p.frame_tier;
    new.paper_type:=p.paper_type; new.mat_configuration:=p.mat_configuration; new.supplier_product_id:=p.supplier_product_id;
  end if;
  if tg_op='INSERT' or new.variant_id is distinct from old.variant_id or new.digital_addon is distinct from old.digital_addon then
    new.unit_price_cents:=(select price_cents from product_variants where id=new.variant_id)
      + case when new.digital_addon then coalesce((select digital_addon_price_cents from cart_settings),0) else 0 end;
  end if;
  new.updated_at:=now();
  return new;
end $$;
create trigger validate_cart_item before insert or update on public.cart_items for each row execute function public.cart_validate_item();

create function public.cart_resolve(owner_id uuid) returns public.carts language plpgsql security definer set search_path=public as $$
declare s guest_sessions; c carts;
begin
  perform pg_advisory_xact_lock(610125);
  select * into s from guest_sessions where id=owner_id and expires_at>now() for update;
  if not found then raise exception 'session_expired'; end if;
  update carts set status='expired',revision=revision+1,updated_at=now() where status='active' and expires_at<=now();
  select * into c from carts where status='active' and
    ((s.customer_id is not null and customer_id=s.customer_id) or (s.customer_id is null and session_id=owner_id and customer_id is null)) for update;
  if not found then
    -- Adopt a cart left by the older attach_guest RPC without discarding its contents.
    select * into c from carts where status='active' and session_id=owner_id and customer_id is null for update;
    if found then update carts set customer_id=s.customer_id where id=c.id returning * into c;
    else insert into carts(session_id,customer_id) values(owner_id,s.customer_id) returning * into c; end if;
  end if;
  return c;
end $$;

-- Price each physical unit, then allocate non-overlapping Gallery 3/Duo discounts in
-- stable line-id/unit order. This also gives Stripe exact integer payable amounts.
create function public.cart_version_available(version_uuid uuid) returns boolean language plpgsql stable security definer set search_path=public as $$
declare v artwork_versions; present boolean;
begin
  select * into v from artwork_versions where id=version_uuid;
  if not found or not coalesce((select available from artwork_version_availability where artwork_version_id=version_uuid),false) then return false; end if;
  if to_regclass('storage.objects') is not null then
    execute 'select exists(select 1 from storage.objects where bucket_id=''artworks'' and name=$1)
      and exists(select 1 from storage.objects where bucket_id=''artworks'' and name=$2)'
      into present using v.master_storage_path,v.preview_storage_path;
    return present;
  end if;
  return true;
end $$;
create function public.cart_render(cart_uuid uuid) returns jsonb language sql security definer set search_path=public as $$
with physical as (
  select i.*,p.size,i.unit_price_cents -
    case when i.digital_addon then coalesce(s.digital_addon_price_cents,0) else 0 end as price_cents
  from cart_items i join product_variants p on p.id=i.variant_id cross join cart_settings s
  where i.cart_id=cart_uuid
), units as (
  select i.id,i.pet_id,i.bundle,i.digital_addon,i.size,i.price_cents,
    row_number() over(partition by i.pet_id,i.digital_addon,i.bundle,i.size order by i.id,g.n) as rn,
    count(*) over(partition by i.pet_id,i.digital_addon,i.bundle,i.size) as cnt,
    min(i.price_cents) over(partition by i.pet_id,i.digital_addon,i.bundle,i.size) as min_price
  from physical i cross join lateral generate_series(1,i.quantity) g(n)
), priced as (
  select u.*,case when size='12 × 16' and bundle in ('auto','gallery3') and rn <= (cnt/3)*3
      and min_price*3>s.gallery_three_price_cents
    then price_cents - (s.gallery_three_price_cents/3 + case when (rn-1)%3 < s.gallery_three_price_cents%3 then 1 else 0 end)
    when size='12 × 16' and bundle in ('auto','duo') and s.duo_two_price_cents is not null
      and min_price*2>s.duo_two_price_cents
      and rn>case when bundle='auto' then (cnt/3)*3 else 0 end
      and rn<=case when bundle='auto' then (cnt/3)*3+((cnt%3)/2)*2 else (cnt/2)*2 end
    then price_cents - (s.duo_two_price_cents/2 + case when (rn-1)%2 < s.duo_two_price_cents%2 then 1 else 0 end)
    else 0 end as discount
  from units u cross join cart_settings s
), lines as (
  select id,sum(discount)::integer discount from priced group by id
), items as (
  select i.id,jsonb_build_object('id',i.id,'artworkId',i.artwork_id,'artworkVersionId',v.id,
    'productId',i.product_id,'petId',i.pet_id,'photoId',i.photo_id,'petName',i.pet_name,
    'designId',i.design_id,'productVariantId',i.product_variant_id,
    'printWidthInches',i.print_width_inches,'printHeightInches',i.print_height_inches,
    'aspectRatio',i.aspect_ratio,'orientation',i.orientation,'frameMaterial',i.frame_material,
    'frameFinish',i.frame_finish,'frameTier',i.frame_tier,'paperType',i.paper_type,
    'matConfiguration',i.mat_configuration,'supplierProductId',i.supplier_product_id,
    'bundleId',i.bundle_id,'updatedAt',i.updated_at,
    'size',p.size,'frame',p.frame,'variantId',p.id,'quantity',i.quantity,'digitalAddon',i.digital_addon,'bundle',i.bundle,
    'unitPriceCents',i.unit_price_cents,
    'lineSubtotalCents',i.unit_price_cents*i.quantity,
    'discountCents',l.discount,
    'linePayableCents',i.unit_price_cents*i.quantity-l.discount,
    'masterStoragePath',v.master_storage_path,'previewStoragePath',v.preview_storage_path,
    'artworkAvailable',cart_version_available(v.id),'variantAvailable',p.available,
    'available',p.available and cart_version_available(v.id) and (not i.digital_addon or s.digital_addon_price_cents is not null)) as item
  from cart_items i join artwork_versions v on v.id=i.artwork_version_id join product_variants p on p.id=i.variant_id
  join lines l on l.id=i.id left join artwork_version_availability a on a.artwork_version_id=v.id cross join cart_settings s
  where i.cart_id=cart_uuid
), totals as (
  select coalesce(jsonb_agg(item order by id),'[]') as items,
    coalesce(sum((item->>'lineSubtotalCents')::integer),0)::integer subtotal,
    coalesce(sum((item->>'discountCents')::integer),0)::integer discount,
    coalesce(jsonb_agg(jsonb_build_object('code','item_unavailable','itemId',id)) filter(where not (item->>'available')::boolean),'[]') notices
  from items
)
select jsonb_build_object('id',c.id,'revision',c.revision,'currency',c.currency,'items',t.items,
  'guestSessionId',c.guest_session_id,'customerId',c.customer_id,'expiresAt',c.expires_at,'status',c.status,
  'subtotalCents',t.subtotal,'discountCents',t.discount,'totalCents',t.subtotal-t.discount,
  'digitalAddonPriceCents',s.digital_addon_price_cents,
  'freeShippingEligible',t.subtotal-t.discount>s.free_shipping_threshold_cents,'notices',t.notices)
from carts c cross join totals t cross join cart_settings s where c.id=cart_uuid;
$$;
-- Revalidation is a write: retained retail prices make restore notices possible.
-- Catalog/bundle/shipping changes also invalidate previously seen revisions.
create function public.cart_reprice(cart_uuid uuid) returns jsonb language plpgsql security definer set search_path=public as $$
declare notices jsonb; signature jsonb; previous jsonb;
begin
  select to_jsonb(s) into signature from cart_settings s;
  select pricing_signature into previous from carts where id=cart_uuid for update;
  select coalesce(jsonb_agg(jsonb_build_object('code','price_changed','itemId',i.id,
    'previousUnitPriceCents',i.unit_price_cents,'unitPriceCents',p.price_cents+
      case when i.digital_addon then coalesce(s.digital_addon_price_cents,0) else 0 end)),'[]') into notices
  from cart_items i join product_variants p on p.id=i.variant_id cross join cart_settings s
  where i.cart_id=cart_uuid and i.unit_price_cents is distinct from
    p.price_cents+case when i.digital_addon then coalesce(s.digital_addon_price_cents,0) else 0 end;
  update cart_items i set unit_price_cents=p.price_cents+
    case when i.digital_addon then coalesce(s.digital_addon_price_cents,0) else 0 end
  from product_variants p,cart_settings s where i.cart_id=cart_uuid and p.id=i.variant_id
    and i.unit_price_cents is distinct from p.price_cents+case when i.digital_addon then coalesce(s.digital_addon_price_cents,0) else 0 end;
  if previous is not null and previous is distinct from signature and notices='[]'::jsonb
    and exists(select 1 from cart_items where cart_id=cart_uuid) then
    notices:=jsonb_build_array(jsonb_build_object('code','price_changed'));
  end if;
  update carts set pricing_signature=signature,
    revision=revision+case when notices<>'[]'::jsonb then 1 else 0 end,
    updated_at=case when notices<>'[]'::jsonb then now() else updated_at end where id=cart_uuid;
  return notices;
end $$;
create function public.get_cart(owner_id uuid) returns jsonb language plpgsql security definer set search_path=public as $$
declare c carts; notices jsonb; rendered jsonb;
begin c:=cart_resolve(owner_id); notices:=cart_reprice(c.id); rendered:=cart_render(c.id);
  return rendered || jsonb_build_object('notices',(rendered->'notices') || notices); end $$;

create function public.cart_put_item(cart_uuid uuid, owner_id uuid, selection jsonb, line_uuid uuid default null)
returns void language plpgsql security definer set search_path=public as $$
declare v artwork_versions; a artworks; p product_variants; old_item cart_items; other cart_items;
  qty integer; addon boolean; b text; petname text; chosen uuid;
begin
  if jsonb_typeof(selection) is distinct from 'object' then raise exception 'invalid_item'; end if;
  if selection ? 'petName' and jsonb_typeof(selection->'petName') is distinct from 'string' then raise exception 'invalid_pet_name'; end if;
  if line_uuid is not null then
    select * into old_item from cart_items where id=line_uuid and cart_id=cart_uuid;
    if not found then raise exception 'item_not_found'; end if;
    selection:=jsonb_build_object('artworkId',old_item.artwork_id,'artworkVersionId',old_item.artwork_version_id,
      'quantity',old_item.quantity,'digitalAddon',old_item.digital_addon,'bundle',old_item.bundle,'petName',old_item.pet_name,
      'size',(select size from product_variants where id=old_item.variant_id),'frame',(select frame from product_variants where id=old_item.variant_id)) || selection;
    if (selection->>'artworkId')::uuid<>old_item.artwork_id or (selection->>'artworkVersionId')::uuid<>old_item.artwork_version_id
    then raise exception 'artwork_identity_immutable'; end if;
  end if;
  if not (selection ? 'artworkVersionId' or selection ? 'artworkId') then raise exception 'invalid_item'; end if;
  if selection ? 'artworkVersionId' then
    select * into v from artwork_versions where id=(selection->>'artworkVersionId')::uuid;
    if not found or (selection ? 'artworkId' and (selection->>'artworkId')::uuid<>v.artwork_id) then raise exception 'artwork_not_found'; end if;
  else
    select * into a from artworks where id=(selection->>'artworkId')::uuid;
    if not found then raise exception 'artwork_not_found'; end if;
    if not exists(select 1 from guest_sessions s join carts c on c.id=cart_uuid where s.id=a.session_id
      and (a.session_id=owner_id or (c.customer_id is not null and s.customer_id=c.customer_id))) then raise exception 'artwork_not_found'; end if;
    if a.generation_status<>'ready' or nullif(a.master_storage_path,'') is null or nullif(a.preview_storage_path,'') is null then raise exception 'artwork_unavailable'; end if;
    insert into artwork_versions(artwork_id,session_id,pet_id,photo_id,product_id,master_storage_path,preview_storage_path,width_px,height_px,prompt_version)
    values(a.id,a.session_id,a.pet_id,a.pet_photo_id,a.design_id,a.master_storage_path,a.preview_storage_path,a.width_px,a.height_px,a.prompt_version)
    on conflict(artwork_id,master_storage_path,preview_storage_path) do nothing;
    select * into v from artwork_versions where artwork_id=a.id and master_storage_path=a.master_storage_path and preview_storage_path=a.preview_storage_path;
    insert into artwork_version_availability(artwork_version_id) values(v.id) on conflict do nothing;
  end if;
  if not exists(select 1 from guest_sessions s join carts c on c.id=cart_uuid where s.id=v.session_id
    and (v.session_id=owner_id or (c.customer_id is not null and s.customer_id=c.customer_id))) then raise exception 'artwork_not_found'; end if;
  select * into p from product_variants where size=selection->>'size' and frame=selection->>'frame';
  if not found then raise exception 'invalid_variant'; end if;
  if jsonb_typeof(selection->'quantity')<>'number' or (selection->>'quantity') !~ '^[0-9]+$' then raise exception 'invalid_quantity'; end if;
  qty:=(selection->>'quantity')::integer;
  if qty is null or qty not between 1 and 99 then raise exception 'invalid_quantity'; end if;
  if selection ? 'digitalAddon' and jsonb_typeof(selection->'digitalAddon')<>'boolean' then raise exception 'invalid_addon'; end if;
  addon:=coalesce((selection->>'digitalAddon')::boolean,false); b:=coalesce(selection->>'bundle','auto');
  if b not in ('auto','gallery3','duo','none') then raise exception 'invalid_bundle'; end if;
  petname:=coalesce(selection->>'petName',(select name from pets where id=v.pet_id),'');
  if length(petname)>80 then raise exception 'invalid_pet_name'; end if;
  select * into other from cart_items where cart_id=cart_uuid and artwork_version_id=v.id and variant_id=p.id
    and digital_addon=addon and bundle=b and pet_name=petname and (line_uuid is null or id<>line_uuid);
  if found then
    update cart_items set quantity=quantity+qty where id=other.id;
    if line_uuid is not null then delete from cart_items where id=line_uuid; end if;
  elsif line_uuid is not null then
    update cart_items set variant_id=p.id,quantity=qty,digital_addon=addon,bundle=b,pet_name=petname where id=line_uuid;
  else
    insert into cart_items(cart_id,artwork_version_id,variant_id,artwork_id,pet_id,photo_id,product_id,pet_name,digital_addon,bundle,quantity)
    values(cart_uuid,v.id,p.id,v.artwork_id,v.pet_id,v.photo_id,v.product_id,petname,addon,b,qty);
  end if;
  if (select count(*) from cart_items where cart_id=cart_uuid)>30 then raise exception 'cart_limit'; end if;
end $$;

create function public.mutate_cart(owner_id uuid, body jsonb) returns jsonb language plpgsql security definer set search_path=public as $$
declare c carts; receipt cart_mutations; result jsonb; mid uuid; entry jsonb; notices jsonb; previous jsonb;
begin
  c:=cart_resolve(owner_id); mid:=(body->>'mutationId')::uuid;
  if mid is null then raise exception 'invalid_mutation'; end if;
  select * into receipt from cart_mutations where session_id=owner_id and mutation_id=mid;
  if found then
    if receipt.kind<>'mutation' or receipt.request<>body then raise exception 'idempotency_conflict'; end if;
    return receipt.response;
  end if;
  if jsonb_typeof(body->'revision')<>'number' or (body->>'revision') !~ '^[0-9]+$' then raise exception 'invalid_revision'; end if;
  if (body->>'revision')::integer is distinct from c.revision then raise exception 'revision_conflict'; end if;
  notices:=cart_reprice(c.id);
  previous:=cart_render(c.id);
  case body->>'type'
    when 'add' then perform cart_put_item(c.id,owner_id,body->'item');
    when 'update' then
      if body->>'itemId' is null then raise exception 'item_not_found'; end if;
      perform cart_put_item(c.id,owner_id,body->'item',(body->>'itemId')::uuid);
    when 'remove' then
      delete from cart_items where cart_id=c.id and id=(body->>'itemId')::uuid;
      if not found then raise exception 'item_not_found'; end if;
    when 'replace' then
      if jsonb_typeof(body->'items') is distinct from 'array' or jsonb_array_length(body->'items')>30 then raise exception 'invalid_item'; end if;
      delete from cart_items where cart_id=c.id;
      for entry in select value from jsonb_array_elements(body->'items') loop perform cart_put_item(c.id,owner_id,entry); end loop;
    else raise exception 'invalid_mutation';
  end case;
  update carts set revision=revision+1,updated_at=now() where id=c.id;
  result:=cart_render(c.id);
  result:=result || jsonb_build_object('notices',(result->'notices') || notices);
  insert into cart_mutations(session_id,mutation_id,kind,request,response) values(owner_id,mid,'mutation',body,result);
  -- Emit only applied line deltas, in the same transaction as the receipt.
  -- Ignore timestamps and price/availability rendering: those are not user edits.
  insert into analytics_events(session_id,event_name)
  select distinct owner_id,case
    when b.item is null then 'add_to_cart'
    when a.item is null then 'remove_from_cart'
    when body->>'type'='add' then 'add_to_cart'
    else 'cart_item_updated' end
  from jsonb_array_elements(previous->'items') b(item)
  full join jsonb_array_elements(result->'items') a(item) on b.item->>'id'=a.item->>'id'
  where (b.item - array['updatedAt','discountCents','linePayableCents','available']) is distinct from
    (a.item - array['updatedAt','discountCents','linePayableCents','available']);
  if (result->>'discountCents')::integer > (previous->>'discountCents')::integer then
    insert into analytics_events(session_id,event_name) values(owner_id,'bundle_discount_applied');
  end if;
  return result;
end $$;

create function public.claim_cart(owner_id uuid, verified_customer uuid) returns jsonb language plpgsql security definer set search_path=public as $$
declare s guest_sessions; target carts; source carts; line cart_items; match_id uuid;
begin
  perform pg_advisory_xact_lock(610125);
  select * into s from guest_sessions where id=owner_id and expires_at>now() for update;
  if not found then raise exception 'session_expired'; end if;
  if verified_customer is null or not exists(select 1 from auth.users where id=verified_customer) then raise exception 'customer_not_found'; end if;
  if s.customer_id is not null and s.customer_id<>verified_customer then raise exception 'already_claimed'; end if;
  update carts set status='expired',revision=revision+1,updated_at=now() where status='active' and expires_at<=now();
  select * into source from carts where session_id=owner_id and customer_id is null and status='active' for update;
  select * into target from carts where customer_id=verified_customer and status='active' for update;
  update guest_sessions set customer_id=verified_customer where id=owner_id;
  update pets set customer_id=verified_customer,updated_at=now() where session_id=owner_id and customer_id is distinct from verified_customer;
  if target.id is null then
    if source.id is not null then
      update carts set customer_id=verified_customer,revision=revision+1,updated_at=now() where id=source.id returning * into target;
    else insert into carts(session_id,customer_id) values(owner_id,verified_customer) returning * into target; end if;
  elsif source.id is not null then
    for line in select * from cart_items where cart_id=source.id order by id loop
      select id into match_id from cart_items where cart_id=target.id and artwork_version_id=line.artwork_version_id
        and variant_id=line.variant_id and digital_addon=line.digital_addon and bundle=line.bundle and pet_name=line.pet_name;
      if match_id is not null then
        update cart_items set quantity=quantity+line.quantity where id=match_id;
        insert into cart_item_merges(source_item_id,target_item_id,source_cart_id,target_cart_id)
          values(line.id,match_id,source.id,target.id);
        delete from cart_items where id=line.id;
      else update cart_items set cart_id=target.id where id=line.id; end if;
    end loop;
    if (select count(*) from cart_items where cart_id=target.id)>30 then raise exception 'cart_limit'; end if;
    update carts set status='merged',merged_into=target.id,customer_id=verified_customer,
      revision=revision+1,updated_at=now() where id=source.id;
    update carts set revision=revision+1,updated_at=now() where id=target.id;
  end if;
  return get_cart(owner_id);
end $$;

create function public.snapshot_checkout(owner_id uuid, body jsonb) returns jsonb language plpgsql security definer set search_path=public as $$
declare c carts; receipt cart_mutations; mid uuid; rendered jsonb; o gallery_orders; response jsonb; shipping integer;
begin
  c:=cart_resolve(owner_id); mid:=(body->>'mutationId')::uuid;
  if mid is null then raise exception 'invalid_mutation'; end if;
  select * into receipt from cart_mutations where session_id=owner_id and mutation_id=mid;
  if found then
    if receipt.kind<>'checkout' or receipt.request<>body then raise exception 'idempotency_conflict'; end if;
    -- Receipts pin identity, not state. Binding, expiry and settlement are live.
    select * into o from gallery_orders where id=(receipt.response->>'id')::uuid;
    if not found then raise exception 'order_not_found'; end if;
    return to_jsonb(o);
  end if;
  if jsonb_typeof(body->'revision')<>'number' or (body->>'revision') !~ '^[0-9]+$' then raise exception 'invalid_revision'; end if;
  if (body->>'revision')::integer is distinct from c.revision then raise exception 'revision_conflict'; end if;
  if cart_reprice(c.id)<>'[]'::jsonb then raise exception 'revision_conflict'; end if;
  select * into o from gallery_orders where cart_id=c.id and cart_revision=c.revision
    and status='pending' and not checkout_expired for update;
  if found then
    response:=to_jsonb(o);
    insert into cart_mutations(session_id,mutation_id,kind,request,response) values(owner_id,mid,'checkout',body,response);
    return response;
  end if;
  rendered:=cart_render(c.id);
  if jsonb_array_length(rendered->'items')=0 then raise exception 'cart_empty'; end if;
  if jsonb_array_length(rendered->'notices')>0 then raise exception 'cart_unavailable'; end if;
  shipping:=case when (rendered->>'freeShippingEligible')::boolean then 0 else (select standard_shipping_cents from cart_settings) end;
  insert into gallery_orders(session_id,cart_id,customer_id,cart_revision,currency,items,subtotal_cents,discount_cents,total_cents,shipping_cents,amount_cents)
  values(owner_id,c.id,c.customer_id,c.revision,c.currency,rendered->'items',(rendered->>'subtotalCents')::integer,
    (rendered->>'discountCents')::integer,(rendered->>'totalCents')::integer,shipping,(rendered->>'totalCents')::integer+shipping) returning * into o;
  insert into gallery_order_versions(order_id,artwork_version_id)
    select distinct o.id,(value->>'artworkVersionId')::uuid from jsonb_array_elements(o.items);
  response:=to_jsonb(o);
  insert into cart_mutations(session_id,mutation_id,kind,request,response) values(owner_id,mid,'checkout',body,response);
  insert into analytics_events(session_id,event_name) values(owner_id,'cart_checkout_snapshotted');
  return response;
end $$;

-- Trusted caller must GET the bound Stripe session and verify status=expired
-- before invoking this RPC. Never expire an open/complete session from client JSON.
create function public.expire_cart_checkout(owner_id uuid, order_uuid uuid, checkout_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare s guest_sessions; o gallery_orders;
begin
  perform pg_advisory_xact_lock(610125);
  select * into s from guest_sessions where id=owner_id and expires_at>now() for update;
  if not found then raise exception 'session_expired'; end if;
  select * into o from gallery_orders where id=order_uuid for update;
  if not found or o.cart_id is null or nullif(checkout_id,'') is null
    or o.stripe_session_id is distinct from checkout_id
    or not (o.session_id=owner_id or (s.customer_id is not null and
      (o.customer_id=s.customer_id or exists(select 1 from guest_sessions original
        where original.id=o.session_id and original.customer_id=s.customer_id))))
    then raise exception 'order_not_found'; end if;
  if o.status='paid' or o.checkout_expired then return to_jsonb(o); end if;
  update gallery_orders set checkout_expired=true where id=o.id returning * into o;
  return to_jsonb(o);
end $$;

create function public.cart_order_guard() returns trigger language plpgsql set search_path=public as $$
begin
  if tg_op='DELETE' then raise exception 'order_immutable'; end if;
  if old.status='paid' and new is distinct from old then raise exception 'order_immutable'; end if;
  if old.cart_id is not null and
    (to_jsonb(new)-'status'-'stripe_session_id'-'checkout_expired'-case when old.status<>'paid' and new.status='paid' then 'settled_amount_cents' else 'status' end)
    is distinct from
    (to_jsonb(old)-'status'-'stripe_session_id'-'checkout_expired'-case when old.status<>'paid' and new.status='paid' then 'settled_amount_cents' else 'status' end)
    then raise exception 'order_snapshot_immutable'; end if;
  if old.checkout_expired and not new.checkout_expired then raise exception 'checkout_binding_immutable'; end if;
  if new.checkout_expired and new.stripe_session_id is null then raise exception 'payment_mismatch'; end if;
  if old.cart_id is not null and new.status='paid' and
    (new.settled_amount_cents is null or new.settled_amount_cents<old.total_cents) then raise exception 'payment_mismatch'; end if;
  if old.stripe_session_id is not null and new.stripe_session_id is distinct from old.stripe_session_id then raise exception 'checkout_binding_immutable'; end if;
  return new;
end $$;
create trigger immutable_gallery_order before update or delete on public.gallery_orders for each row execute function public.cart_order_guard();
create function public.cart_order_link_guard() returns trigger language plpgsql set search_path=public as $$
begin
  if tg_op<>'INSERT' then raise exception 'order_snapshot_immutable'; end if;
  if not exists(select 1 from gallery_orders o cross join lateral jsonb_array_elements(o.items) i
    where o.id=new.order_id and i->>'artworkVersionId'=new.artwork_version_id::text)
  then raise exception 'invalid_order_version'; end if;
  return new;
end $$;
create trigger immutable_order_version before insert or update or delete on public.gallery_order_versions for each row execute function public.cart_order_link_guard();

-- Replace the old signature so defaulted three-argument calls are unambiguous.
drop function public.record_gallery_payment(uuid,text,integer);
create function public.record_gallery_payment(order_uuid uuid, checkout_id text, total_cents integer,
  merchandise_cents integer default null, currency_code text default null)
returns void language plpgsql security definer set search_path=public as $$
declare o gallery_orders; entry jsonb; line cart_items; changed boolean:=false;
  paid_cart uuid; paid_line uuid; visited uuid[]; next_cart uuid; next_line uuid;
begin
  -- Call only after signature verification and payment_status verification. New
  -- snapshots MUST first be bound to the Stripe session returned by session.create.
  perform pg_advisory_xact_lock(610125);
  select * into o from gallery_orders where id=order_uuid for update;
  if not found or nullif(checkout_id,'') is null or (o.stripe_session_id is not null and o.stripe_session_id<>checkout_id)
    then raise exception 'order_not_found'; end if;
  if total_cents is null or total_cents<0 then raise exception 'payment_mismatch'; end if;
  if merchandise_cents is not null or currency_code is not null then
    -- Values MUST come from a signature-verified paid Checkout Session:
    -- amount_subtotal, currency and amount_total, never metadata/client JSON.
    if currency_code is distinct from 'usd' or merchandise_cents is null or merchandise_cents<0
      or total_cents<merchandise_cents or (o.cart_id is not null and merchandise_cents is distinct from o.total_cents)
      then raise exception 'payment_mismatch'; end if;
  elsif o.cart_id is not null and total_cents is distinct from o.amount_cents then
    raise exception 'payment_mismatch';
  end if;
  if o.cart_id is not null and o.stripe_session_id is null then raise exception 'payment_mismatch'; end if;
  if o.status='paid' then
    if total_cents is distinct from coalesce(o.settled_amount_cents,o.amount_cents) then raise exception 'payment_mismatch'; end if;
    return;
  end if;
  update gallery_orders set status='paid',
    amount_cents=case when o.cart_id is null then record_gallery_payment.total_cents else amount_cents end,
    settled_amount_cents=record_gallery_payment.total_cents,stripe_session_id=checkout_id where id=o.id;
  if o.cart_id is null then
    update guest_sessions set cart='[]' where id=o.session_id and cart=o.items;
  else
    paid_cart:=o.cart_id; visited:=array[paid_cart];
    loop
      select merged_into into next_cart from carts where id=paid_cart and status='merged';
      exit when next_cart is null;
      if next_cart=any(visited) then raise exception 'invalid_cart_merge'; end if;
      paid_cart:=next_cart; visited:=array_append(visited,paid_cart);
    end loop;
    for entry in select value from jsonb_array_elements(o.items) loop
      paid_line:=(entry->>'id')::uuid; visited:=array[paid_line];
      loop
        select target_item_id into next_line from cart_item_merges where source_item_id=paid_line;
        exit when next_line is null;
        if next_line=any(visited) then raise exception 'invalid_cart_merge'; end if;
        paid_line:=next_line; visited:=array_append(visited,paid_line);
      end loop;
      select * into line from cart_items where cart_id=paid_cart and id=paid_line for update;
      if found and line.artwork_version_id=(entry->>'artworkVersionId')::uuid and line.variant_id=(entry->>'variantId')::uuid
        and line.digital_addon=(entry->>'digitalAddon')::boolean and line.bundle=entry->>'bundle' and line.pet_name=entry->>'petName' then
        if line.quantity>(entry->>'quantity')::integer then
          update cart_items set quantity=quantity-(entry->>'quantity')::integer where id=line.id;
        else delete from cart_items where id=line.id; end if;
        changed:=true;
      end if;
    end loop;
    if changed then update carts set revision=revision+1,updated_at=now(),
      status=case when exists(select 1 from cart_items where cart_id=paid_cart) then status else 'converted' end where id=paid_cart; end if;
  end if;
  insert into analytics_events(session_id,event_name,amount_cents)
    values(o.session_id,'gallery_revenue',total_cents),(o.session_id,'purchase',total_cents);
end $$;

-- Existing JSON bags are converted once, never mapped to a different design.
-- Unready legacy artworks abort migration rather than silently losing a selection.
do $$
declare s guest_sessions; c carts; entry jsonb;
begin
  for s in select * from guest_sessions where jsonb_array_length(cart)>0 order by created_at,id loop
    select * into c from carts where status='active' and
      ((s.customer_id is not null and customer_id=s.customer_id) or (s.customer_id is null and session_id=s.id));
    if not found then insert into carts(session_id,customer_id) values(s.id,s.customer_id) returning * into c; end if;
    for entry in select value from jsonb_array_elements(s.cart) loop
      perform cart_put_item(c.id,s.id,entry || jsonb_build_object('quantity',coalesce(entry->'quantity','1'::jsonb)));
    end loop;
    update carts set revision=revision+1 where id=c.id;
    -- Keep legacy JSON for rollback/audit. It is no longer the cart source of truth.
  end loop;
end $$;

-- Protect physical objects against deletion/rename even with BYPASSRLS. A trigger
-- cannot protect deletion directly through an external object-store administrator.
-- Paid objects are retained indefinitely. Unpaid orders retain only until their
-- deadline while unexpired; an expired attempt alone never pins physical storage.
-- Metadata/FKs/receipts may remain indefinitely after unpaid storage cleanup.
-- Privileged relational cleanup requires an audited maintenance migration to
-- disable immutable receipt/order/link triggers and delete dependants in FK order;
-- ordinary service RPCs intentionally cannot purge that audit trail.
create function public.cart_storage_retention() returns trigger language plpgsql security definer set search_path=public as $$
begin
  if old.bucket_id='artworks' and (tg_op='DELETE' or
    (to_jsonb(new)-'last_accessed_at'-'updated_at') is distinct from (to_jsonb(old)-'last_accessed_at'-'updated_at'))
    and exists(select 1 from artwork_versions v where old.name in (v.master_storage_path,v.preview_storage_path) and
      (exists(select 1 from cart_items i join carts c on c.id=i.cart_id where i.artwork_version_id=v.id and c.status='active' and c.expires_at>now())
       or exists(select 1 from gallery_order_versions ov join gallery_orders o on o.id=ov.order_id
         where ov.artwork_version_id=v.id and (o.status='paid' or
           (o.status='pending' and not o.checkout_expired and o.retention_required_until>now())))))
  then raise exception 'artwork_storage_retained'; end if;
  if tg_op='DELETE' then return old; end if; return new;
end $$;
do $$ begin
  if to_regclass('storage.objects') is not null then
    execute 'create trigger retained_cart_artwork before delete or update on storage.objects for each row execute function public.cart_storage_retention()';
  end if;
end $$;

create function public.cart_analytics(owner_id uuid, event text, artwork_uuid uuid default null) returns void
language plpgsql security definer set search_path=public as $$
begin
  if event is null or event not in ('cart_restored','cart_viewed','begin_checkout','checkout_abandoned') then raise exception 'invalid_event'; end if;
  perform cart_resolve(owner_id);
  if artwork_uuid is not null and not exists(select 1 from artworks a join guest_sessions s on s.id=a.session_id
    join guest_sessions owner on owner.id=owner_id where a.id=artwork_uuid and
    (a.session_id=owner_id or (owner.customer_id is not null and owner.customer_id=s.customer_id))) then raise exception 'artwork_not_found'; end if;
  insert into analytics_events(session_id,event_name,artwork_id) values(owner_id,event,artwork_uuid);
end $$;

alter table public.artwork_versions enable row level security;
alter table public.artwork_version_availability enable row level security;
alter table public.product_variants enable row level security;
alter table public.cart_settings enable row level security;
alter table public.carts enable row level security;
alter table public.cart_items enable row level security;
alter table public.cart_mutations enable row level security;
alter table public.cart_item_merges enable row level security;
alter table public.gallery_order_versions enable row level security;
create policy customer_carts on public.carts for select to authenticated using(customer_id=auth.uid());
create policy customer_cart_items on public.cart_items for select to authenticated using(exists(select 1 from carts c where c.id=cart_items.cart_id and c.customer_id=auth.uid()));
-- guest_sessions is intentionally not readable by authenticated callers.
create function public.cart_version_owned(version_uuid uuid) returns boolean language sql stable security definer set search_path=public as $$
  select exists(select 1 from artwork_versions v join guest_sessions s on s.id=v.session_id where v.id=version_uuid and s.customer_id=auth.uid());
$$;
create policy customer_versions on public.artwork_versions for select to authenticated using(public.cart_version_owned(id));
revoke all on public.artwork_versions,public.artwork_version_availability,public.product_variants,public.cart_settings,
  public.carts,public.cart_items,public.cart_mutations,public.cart_item_merges,public.gallery_order_versions from anon,authenticated;
grant select on public.carts,public.cart_items,public.artwork_versions to authenticated;
grant all on public.artwork_versions,public.artwork_version_availability,public.product_variants,public.cart_settings,
  public.carts,public.cart_items,public.cart_mutations,public.cart_item_merges,public.gallery_order_versions,public.gallery_orders to service_role;
revoke execute on function public.cart_resolve,public.cart_render,public.get_cart,public.cart_put_item,public.mutate_cart,
  public.claim_cart,public.snapshot_checkout,public.expire_cart_checkout,public.record_gallery_payment,public.cart_analytics,
  public.cart_immutable_version,public.cart_validate_version,public.cart_validate_item,public.cart_order_guard,
  public.cart_order_link_guard,public.cart_storage_retention,public.cart_version_owned,public.cart_version_available,
  public.cart_variant_guard from public,anon,authenticated;
revoke execute on function public.cart_reprice,public.cart_owner_fields from public,anon,authenticated;
grant execute on function public.get_cart,public.mutate_cart,public.claim_cart,public.snapshot_checkout,public.expire_cart_checkout,
  public.record_gallery_payment,public.cart_analytics to service_role;
grant execute on function public.cart_version_owned to authenticated;