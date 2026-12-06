-- Apply after persistent carts. Legacy artwork remains usable, with missing provenance held for review.
update storage.buckets set public=false, allowed_mime_types=array['image/jpeg','image/png','image/webp','image/heic','image/heif']
where id='pet-photos';
update storage.buckets set public=false, allowed_mime_types=array['image/jpeg','image/png','image/webp','application/pdf']
where id='artworks';

alter table public.artworks add column print_source jsonb;
alter table public.artwork_versions
  add column original_generated_storage_path text,
  add column thumbnail_storage_path text,
  add column generation_model text,
  add column mime_type text,
  add column color_profile text,
  add column asset_sizes jsonb,
  add column file_size_bytes bigint check (file_size_bytes > 0),
  add column content_hash text check (content_hash ~ '^[a-f0-9]{64}$'),
  add column crop_configuration jsonb,
  add column normalization_method text,
  add column generation_cost numeric check (generation_cost >= 0),
  add column aspect_ratio text generated always as (case when width_px::bigint * 4 = height_px::bigint * 3 then '3:4' end) stored,
  add column orientation text generated always as (case when height_px > width_px then 'portrait' end) stored;

-- Existing photo_id/product_id/width_px/height_px are the source photo, design and master dimensions.
create or replace function public.cart_validate_version() returns trigger language plpgsql security definer set search_path=public as $$
declare a artworks;
begin
  select * into a from artworks where id=new.artwork_id and generation_status='ready'
    and session_id=new.session_id and pet_id=new.pet_id and pet_photo_id=new.photo_id
    and design_id=new.product_id and prompt_version=new.prompt_version
    and master_storage_path=new.master_storage_path and preview_storage_path=new.preview_storage_path
    and width_px is not distinct from new.width_px and height_px is not distinct from new.height_px;
  if not found then raise exception 'artwork_unavailable'; end if;
  new.generation_model:=a.generation_model;
  new.generation_cost:=a.generation_cost;
  new.original_generated_storage_path:=a.print_source->>'originalGenerated';
  new.thumbnail_storage_path:=a.print_source->>'thumbnail';
  new.mime_type:=a.print_source->>'mime';
  new.color_profile:=a.print_source->>'profile';
  new.asset_sizes:=a.print_source->'assetSizes';
  new.file_size_bytes:=(a.print_source->>'bytes')::bigint;
  new.content_hash:=a.print_source->>'hash';
  new.crop_configuration:=a.print_source->'crop';
  new.normalization_method:=a.print_source->>'normalization';
  return new;
end $$;

create function public.complete_print_artwork(art_uuid uuid, version_uuid uuid, asset jsonb, billed numeric)
returns void language plpgsql security definer set search_path=public as $$
declare a artworks;
begin
  update artworks set master_storage_path=asset->>'master',preview_storage_path=asset->>'preview',
    width_px=(asset->>'width')::integer,height_px=(asset->>'height')::integer,aspect_ratio=0.75,
    print_source=asset || jsonb_build_object('versionId',version_uuid),generation_cost=generation_cost+billed,generation_status='ready',
    error_message=null,updated_at=now()
  where id=art_uuid and generation_status='running' returning * into a;
  if not found then raise exception 'generation_claim_lost'; end if;
  insert into artwork_versions(id,artwork_id,session_id,pet_id,photo_id,product_id,master_storage_path,preview_storage_path,width_px,height_px,prompt_version)
  values(version_uuid,a.id,a.session_id,a.pet_id,a.pet_photo_id,a.design_id,a.master_storage_path,a.preview_storage_path,a.width_px,a.height_px,a.prompt_version);
  insert into artwork_version_availability(artwork_version_id) values(version_uuid);
end $$;

alter table public.product_variants
  add column sku text generated always as ('P-' || print_width_inches::text || 'x' || print_height_inches::text || '-' || frame) stored unique,
  add column target_ppi integer not null default 300 check (target_ppi >= 300),
  add column bleed_inches numeric not null default 0.125 check (bleed_inches=0.125),
  add column safe_margin_inches numeric not null default 0.25 check (safe_margin_inches>=0.25),
  add constraint print_variant_trim check (print_width_inches*4=print_height_inches*3 and orientation='portrait' and aspect_ratio='3:4');

-- Generated columns are populated after BEFORE triggers.
create or replace function public.cart_variant_guard() returns trigger language plpgsql set search_path=public as $$
begin
  if (to_jsonb(new)-'price_cents'-'available'-'supplier_product_id'-'sku') is distinct from
    (to_jsonb(old)-'price_cents'-'available'-'supplier_product_id'-'sku') then raise exception 'invalid_variant_change'; end if;
  return new;
end $$;

-- Mapping rows are deliberately empty. Verified suppliers may have more than one frame/mat geometry.
create table public.artelo_variant_mappings (
  product_variant_id uuid not null references public.product_variants(id),
  supplier_product_id text not null check (length(supplier_product_id)>0),
  product_info jsonb not null check (jsonb_typeof(product_info)='object' and not product_info ? 'designs'
    and product_info ?& array['catalogProductId','size','orientation','frameColor','paperType','includeMats']),
  print_canvas_width_inches numeric not null check (print_canvas_width_inches>0),
  print_canvas_height_inches numeric not null check (print_canvas_height_inches>0),
  frame_outer_width_inches numeric not null check (frame_outer_width_inches>0),
  frame_outer_height_inches numeric not null check (frame_outer_height_inches>0),
  frame_lip_inches numeric not null check (frame_lip_inches>=0),
  mat_opening_width_inches numeric check (mat_opening_width_inches>0),
  mat_opening_height_inches numeric check (mat_opening_height_inches>0),
  max_file_bytes bigint not null default 750000000 check (max_file_bytes between 1 and 750000000),
  verified_at timestamptz not null,
  primary key(product_variant_id,supplier_product_id),
  check (print_canvas_width_inches*4=print_canvas_height_inches*3),
  check ((mat_opening_width_inches is null)=(mat_opening_height_inches is null)),
  check (jsonb_typeof(product_info->'includeMats')='boolean' and
    (product_info->>'includeMats')::boolean = (mat_opening_width_inches is not null))
);
create trigger immutable_artelo_mapping before update or delete on public.artelo_variant_mappings
for each row execute function public.cart_immutable_version();

create table public.print_fulfillments (
  order_id uuid primary key references public.gallery_orders(id),
  shipping_address jsonb,
  livemode boolean not null,
  status text not null default 'preparing' check (status in ('preparing','held','submitting','submitted','supplier_review')),
  error_message text,
  manual_hold boolean not null default false,
  supplier_order_id text unique,
  supplier_integration text,
  submission_started boolean not null default false,
  supplier_status text,
  attempt_count integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_until timestamptz,
  created_at timestamptz not null default now()
);

create table public.print_files (
  id uuid primary key default gen_random_uuid(),
  artwork_version_id uuid not null references public.artwork_versions(id),
  product_variant_id uuid not null references public.product_variants(id),
  storage_path text not null unique,
  cache_key text not null unique,
  trim_width_inches numeric not null,
  trim_height_inches numeric not null,
  trim_width_px integer not null,
  trim_height_px integer not null,
  canvas_width_px integer not null,
  canvas_height_px integer not null,
  bleed_inches numeric not null,
  target_ppi integer not null check(target_ppi>=300),
  effective_ppi numeric not null check(effective_ppi>=target_ppi),
  source_width_px integer not null,
  source_height_px integer not null,
  source_ppi numeric not null,
  mime_type text not null check(mime_type='application/pdf'),
  color_profile text not null check(color_profile='Adobe RGB (1998)'),
  file_size_bytes bigint not null check(file_size_bytes between 1 and 750000000),
  content_hash text not null check(content_hash ~ '^[a-f0-9]{64}$'),
  upscale_factor numeric not null check(upscale_factor>=1),
  upscale_method text not null,
  processing_version text not null,
  print_spec_version text not null,
  validation_status text not null check(validation_status='passed'),
  validation_errors jsonb not null default '[]',
  validation_results jsonb not null,
  processing_cost numeric check(processing_cost>=0),
  storage_cost_monthly numeric check(storage_cost_monthly>=0),
  supplier_artwork_id text,
  created_at timestamptz not null default now(),
  validated_at timestamptz not null default now(),
  unique(id,artwork_version_id),
  check (trim_width_px*4=trim_height_px*3 and canvas_width_px>trim_width_px and canvas_height_px>trim_height_px)
);

-- Artelo artwork IDs and order uniqueness are scoped to the sending integration.
create table public.print_supplier_uploads (
  print_file_id uuid not null references public.print_files(id),
  supplier_integration text not null,
  supplier_artwork_id text,
  started_at timestamptz,
  primary key(print_file_id,supplier_integration)
);

create table public.print_preparation_jobs (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.print_fulfillments(order_id),
  order_item_id uuid not null,
  artwork_version_id uuid not null references public.artwork_versions(id),
  product_variant_id uuid not null references public.product_variants(id),
  cache_group text not null,
  print_file_id uuid,
  status text not null default 'queued' check(status in ('queued','running','review','ready','held','failed')),
  attempt_count integer not null default 0,
  idempotency_key text not null unique,
  error_message text,
  validation_results jsonb not null default '{}',
  processing_cost numeric check(processing_cost>=0),
  reused_print boolean,
  supplier_artwork_id text,
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  unique(order_id,order_item_id),
  foreign key(print_file_id,artwork_version_id) references public.print_files(id,artwork_version_id)
);
create index print_job_queue on public.print_preparation_jobs(next_attempt_at) where status in ('queued','running');
create index print_job_cache_group on public.print_preparation_jobs(cache_group) where status='running';
create index print_fulfillment_queue on public.print_fulfillments(next_attempt_at) where status in ('preparing','submitting','submitted');

create table public.print_fulfillment_audit (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.print_fulfillments(order_id),
  job_id uuid references public.print_preparation_jobs(id),
  actor text not null,
  action text not null,
  reason text,
  created_at timestamptz not null default now()
);
create index print_audit_order on public.print_fulfillment_audit(order_id,created_at);
create trigger immutable_print_audit before update or delete on public.print_fulfillment_audit
for each row execute function public.cart_immutable_version();

create function public.record_print_payment(order_uuid uuid, checkout_id text, total_cents integer,
  merchandise_cents integer, currency_code text, shipping jsonb, stripe_live boolean)
returns void language plpgsql security definer set search_path=public as $$
declare o gallery_orders; item jsonb;
begin
  perform record_gallery_payment(order_uuid,checkout_id,total_cents,merchandise_cents,currency_code);
  select * into strict o from gallery_orders where id=order_uuid;
  insert into print_fulfillments(order_id,shipping_address,livemode,status,error_message)
    values(order_uuid,shipping,stripe_live,
      case when o.cart_id is null then 'held' else 'preparing' end,
      case when o.cart_id is null then 'legacy_order_requires_reconciliation' end)
    on conflict(order_id) do nothing;
  if not found or o.cart_id is null then return; end if;
  begin
    for item in select value from jsonb_array_elements(o.items) loop
      insert into print_preparation_jobs(order_id,order_item_id,artwork_version_id,product_variant_id,cache_group,idempotency_key)
        values(order_uuid,(item->>'id')::uuid,(item->>'artworkVersionId')::uuid,(item->>'variantId')::uuid,
          (item->>'artworkVersionId') || '/' || (item->>'size'),order_uuid::text || '/' || (item->>'id'));
    end loop;
  exception when invalid_text_representation or foreign_key_violation or not_null_violation or unique_violation then
    update print_fulfillments set status='held',error_message='purchase_snapshot_requires_review' where order_id=order_uuid;
    insert into print_fulfillment_audit(order_id,actor,action) values(order_uuid,'stripe','paid_snapshot_held');
    return;
  end;
  insert into print_fulfillment_audit(order_id,actor,action) values(order_uuid,'stripe','paid_jobs_queued');
end $$;

create function public.claim_print_job() returns setof public.print_preparation_jobs
language plpgsql security definer set search_path=public as $$
declare job_uuid uuid;
begin
  -- Serialize the short claim only. Live leases serialize work across compatible finishes/orders.
  perform pg_advisory_xact_lock(610126);
  update print_preparation_jobs set status='failed',error_message='attempt_limit',lease_token=null,lease_until=null
    where status='running' and lease_until<=now() and attempt_count>=5;
  select j.id into job_uuid from print_preparation_jobs j join print_fulfillments f on f.order_id=j.order_id
    where f.status='preparing' and not f.manual_hold
    and ((j.status='queued' and j.next_attempt_at<=now()) or (j.status='running' and j.lease_until<=now()))
    and not exists(select 1 from print_preparation_jobs r where r.cache_group=j.cache_group and r.status='running' and r.lease_until>now())
    order by j.created_at,j.id limit 1 for update of j skip locked;
  return query update print_preparation_jobs set status='running',attempt_count=attempt_count+1,
    lease_token=gen_random_uuid(),lease_until=now()+interval '10 minutes' where id=job_uuid returning *;
end $$;

create function public.claim_print_fulfillment(supplier_mode text) returns setof public.print_fulfillments
language plpgsql security definer set search_path=public as $$
declare order_uuid uuid;
begin
  select f.order_id into order_uuid from print_fulfillments f
  where not f.manual_hold and f.next_attempt_at<=now() and (f.lease_until is null or f.lease_until<=now())
    and (supplier_mode='test' and not f.livemode or supplier_mode='live' and f.livemode)
    and ((f.status in ('submitted','supplier_review') and f.supplier_order_id is not null and f.supplier_status not in ('Delivered','Canceled','Ignored')) or
      (f.status in ('preparing','submitting')
      and exists(select 1 from print_preparation_jobs where order_id=f.order_id)
      and not exists(select 1 from print_preparation_jobs where order_id=f.order_id and status<>'ready')))
    order by f.next_attempt_at,f.created_at limit 1 for update skip locked;
  return query update print_fulfillments set status=case when supplier_order_id is not null then status else 'submitting' end,
    lease_token=gen_random_uuid(),lease_until=now()+interval '10 minutes'
    where order_id=order_uuid returning *;
end $$;

create function public.print_admin_action(order_uuid uuid, job_uuid uuid, admin_actor text, action text, justification text)
returns void language plpgsql security definer set search_path=public as $$
declare f print_fulfillments; j print_preparation_jobs;
begin
  if nullif(btrim(justification),'') is null or length(justification)>1000 then raise exception 'reason_required'; end if;
  select * into strict f from print_fulfillments where order_id=order_uuid for update;
  if f.status in ('submitted','supplier_review') or f.lease_until>now() then raise exception 'fulfillment_already_claimed'; end if;
  if action='hold' then
    update print_fulfillments set manual_hold=true where order_id=order_uuid;
  elsif action='release' then
    update print_fulfillments set manual_hold=false where order_id=order_uuid;
  elsif action='retry-supplier' and f.status in ('held','submitting') and f.supplier_order_id is null then
    update print_fulfillments set status='preparing',next_attempt_at=now(),attempt_count=0,error_message=null
      where order_id=order_uuid;
  else
    select * into strict j from print_preparation_jobs where id=job_uuid and order_id=order_uuid for update;
    if action='approve' and j.status='review' and j.print_file_id is not null then
      if exists (select 1 from gallery_orders o, lateral jsonb_array_elements(o.items) item
        where o.id=order_uuid and item->>'id'=j.order_item_id::text
        and not exists(select 1 from artelo_variant_mappings m where m.product_variant_id=j.product_variant_id
          and m.supplier_product_id=item->>'supplierProductId')) then raise exception 'supplier_mapping_unverified'; end if;
      update print_preparation_jobs set status='ready',completed_at=now() where id=j.id;
    elsif action='retry' and j.status in ('failed','held') then
      update print_preparation_jobs set status='queued',next_attempt_at=now(),attempt_count=0,
        error_message=null,lease_token=null,lease_until=null where id=j.id;
    else raise exception 'invalid_review_action'; end if;
  end if;
  insert into print_fulfillment_audit(order_id,job_id,actor,action,reason) values(order_uuid,job_uuid,admin_actor,action,justification);
end $$;

alter table public.artelo_variant_mappings enable row level security;
alter table public.print_files enable row level security;
alter table public.print_supplier_uploads enable row level security;
alter table public.print_preparation_jobs enable row level security;
alter table public.print_fulfillments enable row level security;
alter table public.print_fulfillment_audit enable row level security;
revoke all on public.artelo_variant_mappings,public.print_files,public.print_supplier_uploads,public.print_preparation_jobs,public.print_fulfillments,
  public.print_fulfillment_audit from public,anon,authenticated;
grant all on public.artelo_variant_mappings,public.print_files,public.print_supplier_uploads,public.print_preparation_jobs,public.print_fulfillments,
  public.print_fulfillment_audit to service_role;
grant usage,select on sequence public.print_fulfillment_audit_id_seq to service_role;
revoke execute on function public.complete_print_artwork,public.record_print_payment,public.claim_print_job,
  public.claim_print_fulfillment,public.print_admin_action from public,anon,authenticated;
grant execute on function public.complete_print_artwork,public.record_print_payment,public.claim_print_job,
  public.claim_print_fulfillment,public.print_admin_action to service_role;

-- Private assets are uploaded once. Storage deletion for abandoned galleries uses the
-- Storage API so the backing object is removed along with its database metadata.
create function public.protect_print_storage() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  if tg_op='UPDATE' and
    (to_jsonb(new)-'last_accessed_at'-'updated_at') is distinct from (to_jsonb(old)-'last_accessed_at'-'updated_at')
    and (old.bucket_id='artworks' and (exists(select 1 from print_files f where old.name=f.storage_path)
      or exists(select 1 from artwork_versions v where old.name in
        (v.master_storage_path,v.preview_storage_path,v.original_generated_storage_path,v.thumbnail_storage_path)))
      or old.bucket_id='pet-photos' and exists(select 1 from pet_photos p where old.name=p.original_storage_path))
    then raise exception 'print_asset_immutable';
  end if;
  if tg_op='DELETE' and (
    old.bucket_id='artworks' and (exists(select 1 from print_files f where old.name=f.storage_path) or
      exists(select 1 from artwork_versions v where old.name in (v.original_generated_storage_path,v.thumbnail_storage_path)
        and (exists(select 1 from gallery_order_versions ov where ov.artwork_version_id=v.id) or
        exists(select 1 from cart_items i join carts c on c.id=i.cart_id where i.artwork_version_id=v.id and c.status='active' and c.expires_at>now()))))
    or old.bucket_id='pet-photos' and exists(select 1 from pet_photos p join artwork_versions v on v.photo_id=p.id
      where old.name in (p.original_storage_path,p.processed_storage_path,p.thumbnail_storage_path)
      and (exists(select 1 from gallery_order_versions ov where ov.artwork_version_id=v.id) or
        exists(select 1 from cart_items i join carts c on c.id=i.cart_id where i.artwork_version_id=v.id and c.status='active' and c.expires_at>now())))
  ) then raise exception 'print_asset_retained'; end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;

do $$ begin
  if to_regclass('storage.objects') is not null then
    execute 'create trigger zz_protected_print_storage before delete or update on storage.objects for each row execute function public.protect_print_storage()';
  end if;
end $$;

create function public.abandoned_print_assets(grace_days integer) returns table(bucket text,path text)
language plpgsql security definer set search_path=public as $$
begin
  if grace_days is null or grace_days<1 then raise exception 'invalid_retention_grace'; end if;
  perform pg_advisory_xact_lock(610125);
  return query
  with abandoned as (
    select s.id from guest_sessions s where s.customer_id is null and s.expires_at<now()-make_interval(days=>grace_days)
      and not exists(select 1 from gallery_orders o where o.session_id=s.id)
      and not exists(select 1 from carts c where c.session_id=s.id and c.status='active' and c.expires_at>now())
      and not exists(select 1 from artwork_versions v where v.session_id=s.id and
        (exists(select 1 from gallery_order_versions ov where ov.artwork_version_id=v.id) or
         exists(select 1 from cart_items i join carts c on c.id=i.cart_id where i.artwork_version_id=v.id and c.status='active' and c.expires_at>now())))
      and not exists(select 1 from artworks a where a.session_id=s.id and a.generation_status in ('queued','running'))
      and not exists(select 1 from pet_photos p where p.session_id=s.id and p.validation_status in ('processing','queued','validating'))
  ), candidates as (
    select 'artworks' k, unnest(array[a.master_storage_path,a.preview_storage_path,a.print_source->>'originalGenerated',a.print_source->>'thumbnail']) p
      from artworks a join abandoned d on d.id=a.session_id
    union
    select 'artworks',unnest(array[v.master_storage_path,v.preview_storage_path,v.original_generated_storage_path,v.thumbnail_storage_path])
      from artwork_versions v join abandoned d on d.id=v.session_id
    union
    select 'pet-photos',unnest(array[p.original_storage_path,p.processed_storage_path,p.thumbnail_storage_path])
      from pet_photos p join abandoned d on d.id=p.session_id
  )
  select c.k,c.p from candidates c join storage.objects obj on obj.bucket_id=c.k and obj.name=c.p order by c.k,c.p limit 100;
end $$;
revoke execute on function public.protect_print_storage,public.abandoned_print_assets from public,anon,authenticated;
grant execute on function public.abandoned_print_assets to service_role;
