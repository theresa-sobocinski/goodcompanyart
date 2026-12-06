create extension if not exists pgcrypto;

create table public.guest_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  customer_id uuid references auth.users(id),
  cart jsonb not null default '[]',
  active_pet_id uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '180 days'
);
create table public.pets (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references auth.users(id),
  session_id uuid not null references public.guest_sessions(id),
  name text check (length(name) <= 80),
  species text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.pet_photos (
  id uuid primary key default gen_random_uuid(),
  pet_id uuid not null references public.pets(id),
  session_id uuid not null references public.guest_sessions(id),
  original_storage_path text,
  processed_storage_path text,
  thumbnail_storage_path text,
  original_width_px integer not null,
  original_height_px integer not null,
  processed_width_px integer not null,
  processed_height_px integer not null,
  aspect_ratio numeric not null,
  mime_type text not null,
  file_size_bytes integer not null check (file_size_bytes between 1 and 20971520),
  content_hash text not null,
  validation_status text not null default 'processing' check (validation_status in ('processing','queued','validating','valid','invalid','failed')),
  validation_result jsonb,
  warnings jsonb not null default '[]',
  error_code text,
  error_message text,
  validation_cost numeric not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (session_id, content_hash)
);
create table public.artworks (
  id uuid primary key default gen_random_uuid(),
  pet_id uuid not null references public.pets(id),
  pet_photo_id uuid not null references public.pet_photos(id),
  session_id uuid not null references public.guest_sessions(id),
  design_id text not null,
  prompt_version text not null,
  generation_model text not null,
  master_storage_path text,
  preview_storage_path text,
  width_px integer,
  height_px integer,
  aspect_ratio numeric check (aspect_ratio = 0.75),
  generation_cost numeric not null default 0,
  generation_status text not null default 'queued' check (generation_status in ('queued','running','ready','failed')),
  attempts integer not null default 0,
  error_message text,
  retry_safe boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (pet_photo_id, design_id, prompt_version)
);
create table public.cost_reservations (
  id uuid primary key,
  kind text not null,
  reserved_cost numeric not null check (reserved_cost > 0),
  actual_cost numeric,
  provider_usage jsonb,
  created_at timestamptz not null default now()
);
create table public.favorites (
  session_id uuid not null references public.guest_sessions(id),
  artwork_id uuid not null references public.artworks(id),
  primary key (session_id, artwork_id)
);
create table public.analytics_events (
  id bigint generated always as identity primary key,
  session_id uuid not null references public.guest_sessions(id),
  event_name text not null,
  artwork_id uuid references public.artworks(id),
  amount_cents integer,
  created_at timestamptz not null default now()
);
create table public.gallery_orders (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.guest_sessions(id),
  stripe_session_id text unique,
  items jsonb not null,
  status text not null default 'pending' check (status in ('pending','paid')),
  amount_cents integer,
  created_at timestamptz not null default now()
);
create table public.fulfillment_assets (
  order_id uuid not null references public.gallery_orders(id),
  artwork_id uuid not null references public.artworks(id),
  print_size text not null,
  storage_path text not null,
  width_px integer not null,
  height_px integer not null,
  approval_status text not null default 'requires_artelo_review',
  primary key (order_id, artwork_id, print_size)
);
create index artwork_queue on public.artworks (created_at) where generation_status = 'queued';
create index photo_queue on public.pet_photos (created_at) where validation_status = 'queued';
create index analytics_session on public.analytics_events(session_id, created_at);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('pet-photos','pet-photos',false,104857600,array['image/jpeg','image/webp']),
       ('artworks','artworks',false,209715200,array['image/png','image/webp','image/jpeg'])
on conflict (id) do update set public = false;

alter table public.guest_sessions enable row level security;
alter table public.pets enable row level security;
alter table public.pet_photos enable row level security;
alter table public.artworks enable row level security;
alter table public.cost_reservations enable row level security;
alter table public.favorites enable row level security;
alter table public.analytics_events enable row level security;
alter table public.gallery_orders enable row level security;
alter table public.fulfillment_assets enable row level security;
create policy customer_pets on public.pets for select to authenticated using (customer_id = auth.uid());
create policy customer_photos on public.pet_photos for select to authenticated using (
  exists (select 1 from public.pets where pets.id = pet_photos.pet_id and pets.customer_id = auth.uid())
);
create policy customer_artworks on public.artworks for select to authenticated using (
  exists (select 1 from public.pets where pets.id = artworks.pet_id and pets.customer_id = auth.uid())
);
revoke all on public.guest_sessions, public.pets, public.pet_photos, public.artworks,
  public.cost_reservations, public.favorites, public.analytics_events, public.gallery_orders,
  public.fulfillment_assets from anon, authenticated;
grant select on public.pets, public.pet_photos, public.artworks to authenticated;

create function public.reserve_photo(owner_id uuid, photo_hash text, pet_name text, info jsonb, validation_reserve numeric, daily_budget numeric)
returns public.pet_photos language plpgsql security definer set search_path = public as $$
declare existing public.pet_photos; pet_uuid uuid; photo_uuid uuid := gen_random_uuid();
begin
  perform pg_advisory_xact_lock(610120);
  select * into existing from pet_photos where session_id = owner_id and content_hash = photo_hash;
  if found then return existing; end if;
  if (select count(*) from pet_photos where session_id = owner_id) >= 10 then raise exception 'photo_limit'; end if;
  if validation_reserve <= 0 or daily_budget <= 0 then raise exception 'invalid_budget'; end if;
  if coalesce((select sum(coalesce(actual_cost, reserved_cost)) from cost_reservations where actual_cost is null or created_at > now() - interval '24 hours'),0) + validation_reserve > daily_budget then raise exception 'generation_limit'; end if;
  insert into pets(session_id, name) values(owner_id, nullif(pet_name,'')) returning id into pet_uuid;
  insert into pet_photos(id, pet_id, session_id, content_hash, original_width_px, original_height_px,
    processed_width_px, processed_height_px, aspect_ratio, mime_type, file_size_bytes, warnings)
  values(photo_uuid, pet_uuid, owner_id, photo_hash, (info->>'width')::int, (info->>'height')::int,
    (info->>'processedWidth')::int, (info->>'processedHeight')::int, (info->>'width')::numeric/(info->>'height')::numeric,
    info->>'mimeType',(info->>'fileSize')::int, info->'warnings') returning * into existing;
  insert into cost_reservations(id,kind,reserved_cost) values(photo_uuid,'validation',validation_reserve);
  return existing;
end $$;

create function public.queue_artwork(owner_id uuid, photo_uuid uuid, design text, version text, model text,
  max_cost numeric, daily_budget numeric, daily_quota integer, lifetime_quota integer)
returns public.artworks language plpgsql security definer set search_path = public as $$
declare photo public.pet_photos; artwork public.artworks;
begin
  perform pg_advisory_xact_lock(610120);
  select * into photo from pet_photos where id = photo_uuid and session_id = owner_id;
  if not found or photo.validation_status in ('invalid','failed','processing') then raise exception 'photo_unavailable'; end if;
  select * into artwork from artworks where pet_photo_id = photo_uuid and design_id = design and prompt_version = version;
  if found then return artwork; end if;
  if max_cost <= 0 or daily_budget <= 0 then raise exception 'invalid_budget'; end if;
  if (select count(*) from artworks where session_id = owner_id) >= lifetime_quota or
     (select count(*) from artworks where session_id = owner_id and created_at > now() - interval '24 hours') >= daily_quota or
    coalesce((select sum(coalesce(actual_cost,reserved_cost)) from cost_reservations where actual_cost is null or created_at > now() - interval '24 hours'),0) + max_cost > daily_budget
  then raise exception 'generation_limit'; end if;
  insert into artworks(pet_id,pet_photo_id,session_id,design_id,prompt_version,generation_model)
    values(photo.pet_id,photo.id,owner_id,design,version,model) returning * into artwork;
  insert into cost_reservations(id,kind,reserved_cost) values(artwork.id,'generation',max_cost);
  return artwork;
end $$;

create function public.claim_photo() returns setof public.pet_photos language sql security definer set search_path = public as $$
  update pet_photos set validation_status = 'validating', updated_at = now()
  where id = (select id from pet_photos where validation_status = 'queued' order by created_at for update skip locked limit 1)
  returning *;
$$;
create function public.claim_artwork() returns setof public.artworks language sql security definer set search_path = public as $$
  update artworks set generation_status = 'running', attempts = attempts + 1, updated_at = now()
  where id = (select artworks.id from artworks join pet_photos on pet_photos.id = artworks.pet_photo_id
    where artworks.generation_status = 'queued' and pet_photos.validation_status = 'valid'
    order by artworks.created_at for update of artworks skip locked limit 1)
  returning *;
$$;
create function public.retry_artwork(owner_id uuid, artwork_uuid uuid, max_cost numeric, daily_budget numeric)
returns public.artworks language plpgsql security definer set search_path = public as $$
declare artwork public.artworks;
begin
  perform pg_advisory_xact_lock(610120);
  select * into artwork from artworks where id = artwork_uuid and session_id = owner_id for update;
  if not found or artwork.generation_status <> 'failed' or not artwork.retry_safe or artwork.attempts >= 2 then raise exception 'retry_unavailable'; end if;
  if coalesce((select sum(coalesce(actual_cost,reserved_cost)) from cost_reservations where actual_cost is null or created_at > now() - interval '24 hours'),0) + max_cost > daily_budget then raise exception 'generation_limit'; end if;
  update cost_reservations set reserved_cost = reserved_cost + max_cost, actual_cost = null, created_at = now() where id = artwork_uuid;
  update artworks set generation_status = 'queued', error_message = null, updated_at = now() where id = artwork_uuid returning * into artwork;
  return artwork;
end $$;
create function public.attach_guest(owner_id uuid, verified_customer uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  if exists(select 1 from guest_sessions where id = owner_id and customer_id is not null and customer_id <> verified_customer) then raise exception 'already_claimed'; end if;
  update guest_sessions set customer_id = verified_customer where id = owner_id;
  update pets set customer_id = verified_customer, updated_at = now() where session_id = owner_id;
end $$;
revoke execute on function public.reserve_photo, public.queue_artwork, public.claim_photo,
  public.claim_artwork, public.retry_artwork, public.attach_guest from public, anon, authenticated;
grant execute on function public.reserve_photo, public.queue_artwork, public.claim_photo,
  public.claim_artwork, public.retry_artwork, public.attach_guest to service_role;