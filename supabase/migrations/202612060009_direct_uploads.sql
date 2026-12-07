begin;

create table public.photo_upload_receipts (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.guest_sessions(id),
  path text not null unique,
  status text not null default 'pending' check (status in ('pending','processing','completed','failed')),
  declared_size integer not null check (declared_size between 1 and 20971520),
  mime_type text not null check (mime_type in ('image/jpeg','image/png','image/webp','image/heic','image/heif')),
  pet_name text not null default '' check (length(pet_name) <= 80),
  photo_id uuid references public.pet_photos(id),
  lease_until timestamptz,
  expires_at timestamptz not null default now() + interval '121 minutes',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (path = 'quarantine/' || session_id::text || '/' || id::text || '/source'),
  check ((status = 'processing') = (lease_until is not null)),
  check (status <> 'completed' or photo_id is not null)
);
create index photo_upload_receipts_expiry on public.photo_upload_receipts(expires_at)
  where status in ('pending','failed');
alter table public.photo_upload_receipts enable row level security;
revoke all on public.photo_upload_receipts from public, anon, authenticated;
grant all on public.photo_upload_receipts to service_role;

create function public.claim_photo_upload(owner_id uuid, upload_uuid uuid)
returns public.photo_upload_receipts language plpgsql security definer set search_path = public as $$
declare receipt public.photo_upload_receipts;
begin
  select * into receipt from public.photo_upload_receipts
    where id = upload_uuid and session_id = owner_id for update;
  if not found then raise exception 'upload_unavailable'; end if;
  if receipt.status = 'completed' then
    if not exists (select 1 from public.pet_photos where id = receipt.photo_id and session_id = owner_id) then
      raise exception 'upload_unavailable';
    end if;
    return receipt;
  end if;
  if receipt.status = 'failed' then raise exception 'upload_failed'; end if;
  if receipt.status = 'processing' and receipt.lease_until > clock_timestamp() then
    raise exception 'upload_processing';
  end if;
  if receipt.expires_at <= clock_timestamp() then raise exception 'upload_expired'; end if;
  update public.photo_upload_receipts set status = 'processing',
    lease_until = clock_timestamp() + interval '20 minutes', updated_at = clock_timestamp()
    where id = upload_uuid returning * into receipt;
  return receipt;
end;
$$;
revoke all on function public.claim_photo_upload(uuid,uuid) from public, anon, authenticated;
grant execute on function public.claim_photo_upload(uuid,uuid) to service_role;

-- Metadata remains private; upload tokens alone authorize writes to one exact path.
-- Do not add an INSERT/SELECT policy on storage.objects for guests.
update storage.buckets set public = false, file_size_limit = 20971520,
  allowed_mime_types = array['image/jpeg','image/png','image/webp','image/heic','image/heif']
  where id = 'pet-photos';

commit;