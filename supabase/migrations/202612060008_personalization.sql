-- Service-only personalization. No prompts, approved templates or references are seeded.
-- Legacy numeric ledger units are retained; budgets/estimated_cost use those same
-- units, NOT the optional cents columns introduced in 007.
begin;

create table public.artwork_templates (
  id uuid primary key default gen_random_uuid(),
  design_id text not null references public.designs(id),
  prompt_version text not null check(length(btrim(prompt_version))>0),
  style_id text not null references public.art_styles(id),
  base_prompt text not null check(length(btrim(base_prompt))>0),
  design_prompt text not null check(length(btrim(design_prompt))>0),
  composition text not null,
  palette text not null,
  positioning text not null,
  background text not null,
  negative_constraints text not null,
  sample_path text,
  reference_paths text[] not null default '{}',
  target_ratio text not null default '3:4' check(target_ratio='3:4'),
  model text not null check(length(btrim(model))>0),
  quality text not null check(length(btrim(quality))>0),
  size text not null check(length(btrim(size))>0),
  estimated_cost numeric not null check(estimated_cost>0),
  display_order integer not null default 0,
  featured boolean not null default false,
  active boolean not null default false,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  unique(design_id,prompt_version),
  check(not active or approved_at is not null),
  check(approved_at is null or (sample_path is not null and cardinality(reference_paths)>0)),
  check(public.foundation_storage_key(sample_path))
);
comment on table public.artwork_templates is 'Immutable prompt/configuration versions. style_id is inherited at insertion; only approval and merchandising lifecycle fields can change. Paths are object keys in the existing PRIVATE artworks bucket.';
create function public.personalization_template_guard() returns trigger
language plpgsql security definer set search_path=public as $$
declare inherited text; path text;
begin
  if tg_op='DELETE' then raise exception 'template_immutable'; end if;
  if tg_op='UPDATE' then
    if (to_jsonb(new)-array['active','featured','display_order','approved_at']) is distinct from
       (to_jsonb(old)-array['active','featured','display_order','approved_at'])
       or (old.approved_at is not null and new.approved_at is distinct from old.approved_at)
    then raise exception 'template_immutable'; end if;
  else
    select style_id into inherited from designs where id=new.design_id for share;
    if inherited is null then raise exception 'template_style_unavailable'; end if;
    if new.style_id is not null and new.style_id<>inherited then raise exception 'template_style_mismatch'; end if;
    new.style_id:=inherited;
  end if;
  if new.approved_at>now() then raise exception 'template_approval_invalid'; end if;
  foreach path in array new.reference_paths loop
    if path is null or not public.foundation_storage_key(path) then raise exception 'template_reference_invalid'; end if;
  end loop;
  if not exists(select 1 from storage.buckets where id='artworks' and not public)
    then raise exception 'artworks_bucket_not_private'; end if;
  return new;
end $$;
create trigger validate_artwork_template before insert or update or delete on public.artwork_templates
for each row execute function public.personalization_template_guard();
create index approved_template_design on public.artwork_templates(design_id,approved_at desc,created_at desc)
where active and approved_at is not null;

create table public.personalization_settings (
  singleton boolean primary key default true check(singleton),
  initial_design_ids text[] not null default '{}',
  initial_previews integer not null default 3 check(initial_previews between 0 and 3),
  additional_previews integer not null default 6 check(additional_previews>=0),
  regenerations integer not null default 2 check(regenerations>=0),
  daily_requests integer not null default 12 check(daily_requests>=0),
  concurrency integer not null default 3 check(concurrency>0),
  session_budget numeric not null default 12 check(session_budget>0),
  daily_budget numeric not null default 25 check(daily_budget>0),
  max_attempts integer not null default 3 check(max_attempts between 1 and 3)
);
insert into public.personalization_settings default values;
create function public.personalization_settings_guard() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  perform pg_advisory_xact_lock(610120);
  if tg_op='DELETE' then raise exception 'settings_required'; end if;
  if exists(select 1 from unnest(new.initial_design_ids) d where d is null or
    not exists(select 1 from designs where id=d)) then raise exception 'initial_design_invalid'; end if;
  return new;
end $$;
create trigger validate_personalization_settings before insert or update or delete on public.personalization_settings
for each row execute function public.personalization_settings_guard();

alter table public.artworks
  add column template_id uuid references public.artwork_templates(id),
  add column generation_parameters jsonb not null default '{}' check(jsonb_typeof(generation_parameters)='object'),
  add column cache_key text,
  add column regeneration_index integer not null default 0 check(regeneration_index>=0),
  add column request_key uuid,
  add column provider_request_id text,
  add column completed_at timestamptz,
  add column processing_duration_ms bigint check(processing_duration_ms>=0),
  add column error_code text;
-- Drop ONLY the original three-column unique constraint; actual prompt_version
-- remains the approved template version, never a synthetic regeneration suffix.
alter table public.artworks drop constraint artworks_pet_photo_id_design_id_prompt_version_key;
create unique index artworks_legacy_photo_design_prompt on public.artworks(pet_photo_id,design_id,prompt_version)
where template_id is null;
create unique index artworks_personalized_cache on public.artworks(cache_key) where template_id is not null;
create unique index artworks_personalized_request on public.artworks(session_id,request_key) where request_key is not null;
-- Cache hits can have many request UUIDs. Keep receipts separate so a replay
-- still returns the exact original artwork after a settings/template release.
create table public.personalization_requests (
  session_id uuid not null references public.guest_sessions(id),
  request_key uuid not null,
  photo_id uuid not null references public.pet_photos(id),
  design_id text not null references public.designs(id),
  regenerate boolean not null,
  artwork_id uuid not null references public.artworks(id),
  created_at timestamptz not null default now(),
  primary key(session_id,request_key)
);
create trigger immutable_personalization_request before update or delete on public.personalization_requests
for each row execute function public.cart_immutable_version();
alter table public.artworks drop constraint artworks_generation_status_check;
alter table public.artworks add constraint artworks_generation_status_check
check(generation_status in ('queued','running','ready','failed','canceled'));
alter table public.artworks add constraint personalized_identity check(template_id is null or
  (cache_key is not null and generation_parameters ? 'canonical_cache_key'));
alter table public.artwork_versions
  add column template_id uuid references public.artwork_templates(id),
  add column generation_parameters jsonb not null default '{}' check(jsonb_typeof(generation_parameters)='object');

create function public.personalization_artwork_guard() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  -- Leave historical mutable artwork behavior untouched. New successful jobs are
  -- immutable: regeneration is always a different artwork AND version identity.
  if old.template_id is not null then
    if tg_op='DELETE' or old.generation_status='ready' then raise exception 'personalized_artwork_immutable'; end if;
    if (to_jsonb(new)-array['generation_status','attempts','error_message','error_code','retry_safe',
      'provider_request_id','completed_at','processing_duration_ms','updated_at','master_storage_path',
      'preview_storage_path','width_px','height_px','aspect_ratio','print_source','generation_cost']) is distinct from
      (to_jsonb(old)-array['generation_status','attempts','error_message','error_code','retry_safe',
      'provider_request_id','completed_at','processing_duration_ms','updated_at','master_storage_path',
      'preview_storage_path','width_px','height_px','aspect_ratio','print_source','generation_cost'])
    then raise exception 'personalized_identity_immutable'; end if;
    if new.generation_status in ('ready','failed','canceled') then
      new.completed_at:=coalesce(new.completed_at,now());
      if old.generation_status='running' then
        new.processing_duration_ms:=coalesce(new.processing_duration_ms,
          greatest(0,floor(extract(epoch from (new.completed_at-old.updated_at))*1000))::bigint);
      end if;
    end if;
  elsif tg_op='DELETE' then return old;
  elsif new.template_id is not null then raise exception 'personalized_identity_immutable'; end if;
  return new;
end $$;
create trigger immutable_personalized_artwork before update or delete on public.artworks
for each row execute function public.personalization_artwork_guard();
create function public.personalization_insert_guard() returns trigger
language plpgsql security definer set search_path=public as $$
declare t artwork_templates; p pet_photos; expected jsonb; canonical text;
begin
  if new.template_id is null then return new; end if;
  perform pg_advisory_xact_lock(610120);
  select * into t from artwork_templates where id=new.template_id and active and approved_at<=now() for share;
  if not found or t.design_id<>new.design_id or t.prompt_version<>new.prompt_version or t.model<>new.generation_model
    then raise exception 'template_identity_mismatch'; end if;
  select * into p from pet_photos where id=new.pet_photo_id and pet_id=new.pet_id and
    (session_id=new.session_id or exists(select 1 from guest_sessions source join guest_sessions current_owner
      on current_owner.customer_id=source.customer_id where source.id=pet_photos.session_id
      and current_owner.id=new.session_id and current_owner.customer_id is not null));
  if not found or p.validation_status not in ('valid','queued','validating')
    then raise exception 'photo_unavailable'; end if;
  expected:=to_jsonb(t)-array['active','featured','display_order','approved_at','created_at','estimated_cost','sample_path'];
  expected:=expected || jsonb_build_object('session_id',new.session_id,'photo_id',p.id,'photo_hash',p.content_hash,
    'settings',jsonb_build_object('quality',t.quality,'size',t.size,'target_ratio',t.target_ratio));
  canonical:=md5(expected::text);
  if new.generation_parameters is distinct from (expected || jsonb_build_object('canonical_cache_key',canonical))
    or new.generation_status<>'queued' or new.attempts<>0 or new.cache_key is null
    or (new.regeneration_index>0 and new.cache_key<>canonical || '/regeneration/' || new.regeneration_index)
    or (new.regeneration_index=0 and new.cache_key<>canonical
      and new.cache_key !~ ('^' || canonical || '/replacement/[a-f0-9-]{36}$'))
  then raise exception 'personalized_parameters_invalid'; end if;
  return new;
end $$;
create trigger validate_personalized_artwork before insert on public.artworks
for each row execute function public.personalization_insert_guard();

-- Extend, rather than bypass, all existing exact-asset/provenance checks.
create or replace function public.cart_validate_version() returns trigger language plpgsql security definer set search_path=public as $$
declare a artworks;
begin
  select * into a from artworks where id=new.artwork_id and generation_status='ready'
    and session_id=new.session_id and pet_id=new.pet_id and pet_photo_id=new.photo_id
    and design_id=new.product_id and prompt_version=new.prompt_version
    and master_storage_path=new.master_storage_path and preview_storage_path=new.preview_storage_path
    and width_px is not distinct from new.width_px and height_px is not distinct from new.height_px;
  if not found then raise exception 'artwork_unavailable'; end if;
  new.template_id:=a.template_id; new.generation_parameters:=a.generation_parameters;
  new.generation_model:=a.generation_model; new.generation_cost:=a.generation_cost;
  new.original_generated_storage_path:=a.print_source->>'originalGenerated';
  new.thumbnail_storage_path:=a.print_source->>'thumbnail';
  new.mime_type:=a.print_source->>'mime'; new.color_profile:=a.print_source->>'profile';
  new.asset_sizes:=a.print_source->'assetSizes'; new.file_size_bytes:=(a.print_source->>'bytes')::bigint;
  new.content_hash:=a.print_source->>'hash'; new.crop_configuration:=a.print_source->'crop';
  new.normalization_method:=a.print_source->>'normalization';
  return new;
end $$;
create trigger immutable_personalized_version_delete before delete on public.artwork_versions
for each row execute function public.cart_immutable_version();

create function public.personalization_check_limits(owner_id uuid, reserve numeric, preview boolean,
  regeneration boolean, photo_uuid uuid, design text) returns void
language plpgsql security definer set search_path=public as $$
declare settings personalization_settings; live_count integer; initial_count integer; additional_count integer;
begin
  perform pg_advisory_xact_lock(610120);
  select * into strict settings from personalization_settings;
  if reserve is null or reserve<=0 then raise exception 'invalid_budget'; end if;
  -- Count successful/pending work only, across ALL photos/templates in a session.
  -- The initial grant is global (at most three), not three per upload/design.
  select count(*) into live_count from artworks where session_id=owner_id
    and generation_status in ('queued','running','ready') and created_at>now()-interval '24 hours';
  if photo_uuid is not null and live_count>=settings.daily_requests then raise exception 'daily_request_limit'; end if;
  if preview then
    select count(*) filter(where cardinality(settings.initial_design_ids)=0 or design_id=any(settings.initial_design_ids)),
      count(*) filter(where cardinality(settings.initial_design_ids)>0 and not design_id=any(settings.initial_design_ids))
    into initial_count,additional_count from artworks where session_id=owner_id and regeneration_index=0
      and generation_status in ('queued','running','ready');
    if initial_count+additional_count>=settings.initial_previews+settings.additional_previews
      or (cardinality(settings.initial_design_ids)>0 and not design=any(settings.initial_design_ids)
        and additional_count+greatest(initial_count-settings.initial_previews,0)>=settings.additional_previews)
    then raise exception 'preview_limit'; end if;
  end if;
    -- Regeneration allowance is global per session, independent of photo/design
    -- and template releases. Failed/canceled jobs do not consume it. The per-design
    -- index is an identity, not an allowance counter, and never repeats.
  if regeneration and (select count(*) from artworks where session_id=owner_id
      and regeneration_index>0
      and generation_status in ('queued','running','ready'))>=settings.regenerations
    then raise exception 'regeneration_limit'; end if;
  if coalesce((select sum(case when c.actual_cost is null then greatest(c.reserved_cost,c.spent_cost)
        else greatest(c.actual_cost,c.spent_cost) end)
      from cost_reservations c where exists(select 1 from artworks a where a.id=c.id and a.session_id=owner_id)
        or exists(select 1 from pet_photos p where p.id=c.id and p.session_id=owner_id)),0)+reserve>settings.session_budget
    then raise exception 'session_budget_limit'; end if;
  -- Unresolved charges count forever, including validation and failed retries.
  if coalesce((select sum(case when actual_cost is null then greatest(reserved_cost,spent_cost)
        else greatest(actual_cost,spent_cost) end) from cost_reservations
      where actual_cost is null or created_at>now()-interval '24 hours'),0)+reserve>settings.daily_budget
    then raise exception 'daily_budget_limit'; end if;
end $$;

create function public.queue_personalized_artwork(owner_id uuid, photo_uuid uuid, design text,
  request_uuid uuid default null, regenerate boolean default false) returns public.artworks
language plpgsql security definer set search_path=public as $$
declare photo pet_photos; template artwork_templates; artwork artworks; parameters jsonb;
  canonical text; chosen_cache text; next_index integer:=0; settings personalization_settings;
  receipt personalization_requests;
begin
  perform pg_advisory_xact_lock(610120);
  if regenerate is null then raise exception 'invalid_regenerate'; end if;
  if not exists(select 1 from guest_sessions where id=owner_id and expires_at>now()) then raise exception 'session_expired'; end if;
  select * into photo from pet_photos p where p.id=photo_uuid
    and (p.session_id=owner_id or exists(select 1 from guest_sessions source join guest_sessions current_owner
      on current_owner.customer_id=source.customer_id where source.id=p.session_id
      and current_owner.id=owner_id and current_owner.customer_id is not null))
    and exists(select 1 from pets where id=p.pet_id and session_id=p.session_id);
  if not found or photo.validation_status not in ('valid','queued','validating') then raise exception 'photo_unavailable'; end if;
  if request_uuid is not null then
    select * into receipt from personalization_requests where session_id=owner_id and request_key=request_uuid;
    if found then
      if receipt.photo_id<>photo_uuid or receipt.design_id<>design or receipt.regenerate<>regenerate
        then raise exception 'idempotency_conflict'; end if;
      select * into strict artwork from artworks where id=receipt.artwork_id;
      return artwork;
    end if;
  end if;
  select * into template from artwork_templates where design_id=design and active and approved_at<=now()
    order by approved_at desc,created_at desc,id desc limit 1 for share;
  if not found then raise exception 'template_unavailable'; end if;
  select * into strict settings from personalization_settings;
  parameters:=to_jsonb(template)-array['active','featured','display_order','approved_at','created_at','estimated_cost','sample_path'];
  parameters:=parameters || jsonb_build_object('session_id',owner_id,'photo_id',photo.id,'photo_hash',photo.content_hash,
    'settings',jsonb_build_object('quality',template.quality,'size',template.size,'target_ratio',template.target_ratio));
  -- Operational allowance/concurrency/budget edits must not invalidate otherwise
  -- identical image results; these are model settings, not quota policy settings.
  -- Canonical jsonb key ordering avoids caller serialization/order differences.
  canonical:=md5(parameters::text);
  parameters:=parameters || jsonb_build_object('canonical_cache_key',canonical);
  if not regenerate then
    select a.* into artwork from artworks a where a.regeneration_index=0
      and a.pet_photo_id=photo_uuid and a.template_id=template.id
      and (a.generation_parameters-array['session_id','canonical_cache_key'])=
        (parameters-array['session_id','canonical_cache_key'])
      and (a.session_id=owner_id or exists(select 1 from guest_sessions source join guest_sessions current_owner
        on current_owner.customer_id=source.customer_id where source.id=a.session_id
        and current_owner.id=owner_id and current_owner.customer_id is not null))
      and a.generation_status in ('ready','queued','running')
      order by a.created_at,a.id limit 1;
    if found then
      if request_uuid is not null then
        insert into personalization_requests(session_id,request_key,photo_id,design_id,regenerate,artwork_id)
        values(owner_id,request_uuid,photo_uuid,design,false,artwork.id);
      end if;
      return artwork;
    end if;
  else
    if not exists(select 1 from artworks a where pet_photo_id=photo_uuid
      and design_id=design and generation_status='ready' and (a.session_id=owner_id or
        exists(select 1 from guest_sessions source join guest_sessions current_owner
          on current_owner.customer_id=source.customer_id where source.id=a.session_id
          and current_owner.id=owner_id and current_owner.customer_id is not null))) then raise exception 'regeneration_unavailable'; end if;
    select coalesce(max(regeneration_index),0)+1 into next_index from artworks
      where session_id=owner_id and pet_photo_id=photo_uuid and design_id=design;
  end if;
  perform personalization_check_limits(owner_id,template.estimated_cost,not regenerate,regenerate,photo_uuid,design);
  chosen_cache:=canonical;
  if regenerate then chosen_cache:=canonical || '/regeneration/' || next_index;
  elsif exists(select 1 from artworks where cache_key=chosen_cache) then
    chosen_cache:=canonical || '/replacement/' || gen_random_uuid();
  end if;
  insert into artworks(pet_id,pet_photo_id,session_id,design_id,prompt_version,generation_model,
    template_id,generation_parameters,cache_key,regeneration_index,request_key)
  values(photo.pet_id,photo.id,owner_id,design,template.prompt_version,template.model,
    template.id,parameters,chosen_cache,next_index,request_uuid) returning * into artwork;
  insert into cost_reservations(id,kind,reserved_cost) values(artwork.id,'generation',template.estimated_cost);
  if request_uuid is not null then
    insert into personalization_requests(session_id,request_key,photo_id,design_id,regenerate,artwork_id)
    values(owner_id,request_uuid,photo_uuid,design,regenerate,artwork.id);
  end if;
  return artwork;
end $$;

create or replace function public.claim_artwork() returns setof public.artworks
language plpgsql security definer set search_path=public as $$
declare job_uuid uuid; settings personalization_settings;
begin
  perform pg_advisory_xact_lock(610120);
  select * into strict settings from personalization_settings;
  if (select count(*) from artworks where generation_status='running')>=settings.concurrency then return; end if;
  select a.id into job_uuid from artworks a join pet_photos p on p.id=a.pet_photo_id
    where a.generation_status='queued' and p.validation_status='valid'
      and (a.template_id is null or a.attempts<settings.max_attempts)
    order by a.created_at,a.id for update of a skip locked limit 1;
  return query update artworks set generation_status='running',attempts=attempts+1,updated_at=now(),completed_at=null
    where id=job_uuid returning *;
end $$;

create function public.retry_personalized_artwork(owner_id uuid, artwork_uuid uuid) returns public.artworks
language plpgsql security definer set search_path=public as $$
declare artwork artworks; ledger cost_reservations; settings personalization_settings; estimate numeric;
begin
  perform pg_advisory_xact_lock(610120);
  select * into strict settings from personalization_settings;
  select * into artwork from artworks where id=artwork_uuid and session_id=owner_id for update;
  if not found or artwork.template_id is null or not exists(select 1 from guest_sessions where id=owner_id and expires_at>now())
    then raise exception 'retry_unavailable'; end if;
  -- A repeated retry invocation while pending is an idempotent read, not a new reservation.
  if artwork.generation_status in ('queued','running') then return artwork; end if;
  select * into ledger from cost_reservations where id=artwork_uuid for update;
  if artwork.generation_status<>'failed' or not artwork.retry_safe or artwork.attempts>=settings.max_attempts
    or artwork.error_code='provider_charge_unknown' or ledger.id is null or ledger.actual_cost is null
    then raise exception 'retry_unavailable'; end if;
  if not exists(select 1 from pet_photos where id=artwork.pet_photo_id and validation_status in ('valid','queued','validating'))
    then raise exception 'photo_unavailable'; end if;
  select estimated_cost into estimate from artwork_templates where id=artwork.template_id;
  perform personalization_check_limits(owner_id,estimate,artwork.regeneration_index=0,
    artwork.regeneration_index>0,artwork.pet_photo_id,artwork.design_id);
  -- Existing settled spend is NOT forgiven. A new reserve covers prior spend plus
  -- this attempt. Unknown charges cannot enter this path or be reset by recovery.
  update cost_reservations set reserved_cost=greatest(spent_cost,actual_cost)+estimate,
    actual_cost=null,created_at=now() where id=artwork_uuid;
  update artworks set generation_status='queued',error_message=null,error_code=null,provider_request_id=null,
    completed_at=null,processing_duration_ms=null,updated_at=now() where id=artwork_uuid returning * into artwork;
  return artwork;
end $$;
-- Replayed settlements for the current attempt must not double-count spend.
-- A retry opens a new attempt by clearing actual_cost under the same lock.
alter table public.cost_reservations add column last_settlement_cost numeric check(last_settlement_cost>=0);
create or replace function public.settle_gallery_cost(work_id uuid, billed_cost numeric, usage jsonb)
returns void language plpgsql security definer set search_path=public as $$
declare ledger cost_reservations;
begin
  perform pg_advisory_xact_lock(610120);
  if billed_cost is null or billed_cost<0 then raise exception 'invalid_cost'; end if;
  select * into ledger from cost_reservations where id=work_id for update;
  if not found then raise exception 'cost_reservation_unavailable'; end if;
  if ledger.actual_cost is not null then
    if ledger.last_settlement_cost=billed_cost and ledger.provider_usage is not distinct from usage then return; end if;
    raise exception 'cost_settlement_conflict';
  end if;
  update cost_reservations set spent_cost=spent_cost+billed_cost,
    actual_cost=spent_cost+billed_cost,provider_usage=usage,last_settlement_cost=billed_cost where id=work_id;
end $$;
create function public.recover_personalized_artwork(artwork_uuid uuid) returns public.artworks
language plpgsql security definer set search_path=public as $$
declare artwork artworks;
begin
  perform pg_advisory_xact_lock(610120);
  -- No lease-based automatic requeue: the provider may already have charged.
  -- Operator must investigate/settle through the existing trusted cost RPC.
  update artworks set generation_status='failed',retry_safe=false,error_code='provider_charge_unknown',
    error_message='Provider reconciliation required',updated_at=now()
    where id=artwork_uuid and template_id is not null and generation_status='running' returning * into artwork;
  if not found then raise exception 'recovery_unavailable'; end if;
  insert into analytics_events(session_id,event_name,artwork_id)
    values(artwork.session_id,'generation_reconciliation_required',artwork.id);
  return artwork;
end $$;

-- Preserve signatures of legacy RPCs, but prevent them bypassing personalized
-- retry protections or accidentally returning a personalized row as legacy cache.
create or replace function public.queue_artwork(owner_id uuid, photo_uuid uuid, design text, version text, model text,
  max_cost numeric, daily_budget numeric, daily_quota integer, lifetime_quota integer)
returns public.artworks language plpgsql security definer set search_path=public as $$
declare photo pet_photos; artwork artworks;
begin
  perform pg_advisory_xact_lock(610120);
  select * into photo from pet_photos where id=photo_uuid and session_id=owner_id;
  if not found or photo.validation_status in ('invalid','failed','processing') then raise exception 'photo_unavailable'; end if;
  select * into artwork from artworks where pet_photo_id=photo_uuid and design_id=design and prompt_version=version and template_id is null;
  if found then return artwork; end if;
  if max_cost<=0 or daily_budget<=0 then raise exception 'invalid_budget'; end if;
  if (select count(*) from artworks where session_id=owner_id)>=lifetime_quota or
    (select count(*) from artworks where session_id=owner_id and created_at>now()-interval '24 hours')>=daily_quota or
    coalesce((select sum(coalesce(actual_cost,reserved_cost)) from cost_reservations where actual_cost is null or created_at>now()-interval '24 hours'),0)+max_cost>daily_budget
    then raise exception 'generation_limit'; end if;
  perform personalization_check_limits(owner_id,max_cost,true,false,photo_uuid,design);
  insert into artworks(pet_id,pet_photo_id,session_id,design_id,prompt_version,generation_model)
    values(photo.pet_id,photo.id,owner_id,design,version,model) returning * into artwork;
  insert into cost_reservations(id,kind,reserved_cost) values(artwork.id,'generation',max_cost);
  return artwork;
end $$;
alter function public.retry_artwork(uuid,uuid,numeric,numeric) rename to personalization_legacy_retry_internal;
create function public.retry_artwork(owner_id uuid, artwork_uuid uuid, max_cost numeric, daily_budget numeric)
returns public.artworks language plpgsql security definer set search_path=public as $$
declare a artworks;
begin
  perform pg_advisory_xact_lock(610120);
  select * into a from artworks where id=artwork_uuid and session_id=owner_id;
  if a.template_id is not null then return retry_personalized_artwork(owner_id,artwork_uuid); end if;
  perform personalization_check_limits(owner_id,max_cost,true,false,a.pet_photo_id,a.design_id);
  return personalization_legacy_retry_internal(owner_id,artwork_uuid,max_cost,daily_budget);
end $$;
-- Validation reservations share server budget enforcement too, including legacy callers.
alter function public.reserve_photo(uuid,text,text,jsonb,numeric,numeric) rename to personalization_legacy_photo_internal;
create function public.reserve_photo(owner_id uuid, photo_hash text, pet_name text, info jsonb,
  validation_reserve numeric, daily_budget numeric) returns public.pet_photos
language plpgsql security definer set search_path=public as $$
declare photo pet_photos;
begin
  perform pg_advisory_xact_lock(610120);
  select * into photo from pet_photos where session_id=owner_id and content_hash=photo_hash;
  if found then return photo; end if;
  -- Budget-only validation: no artwork allowance/request is consumed.
  -- Use shared checker with a separate flag to skip request quotas below.
  perform personalization_check_limits(owner_id,validation_reserve,false,false,null,null);
  return personalization_legacy_photo_internal(owner_id,photo_hash,pet_name,info,validation_reserve,daily_budget);
end $$;

alter table public.favorites add column version_id uuid references public.artwork_versions(id);
create function public.personalization_favorite_guard() returns trigger
language plpgsql security definer set search_path=public as $$
declare a artworks; v artwork_versions;
begin
  select * into a from artworks where id=new.artwork_id and session_id=new.session_id and generation_status='ready';
  if not found then raise exception 'artwork_unavailable'; end if;
  if tg_op='UPDATE' and new is distinct from old then raise exception 'favorite_identity_immutable'; end if;
  if new.version_id is not null then
    select * into v from artwork_versions where id=new.version_id and artwork_id=a.id and session_id=new.session_id;
    if not found then raise exception 'favorite_version_mismatch'; end if;
  else
    insert into artwork_versions(artwork_id,session_id,pet_id,photo_id,product_id,master_storage_path,preview_storage_path,width_px,height_px,prompt_version)
      values(a.id,a.session_id,a.pet_id,a.pet_photo_id,a.design_id,a.master_storage_path,a.preview_storage_path,a.width_px,a.height_px,a.prompt_version)
      on conflict(artwork_id,master_storage_path,preview_storage_path) do nothing;
    select * into strict v from artwork_versions where artwork_id=a.id and master_storage_path=a.master_storage_path and preview_storage_path=a.preview_storage_path;
    new.version_id:=v.id;
    insert into artwork_version_availability(artwork_version_id) values(v.id) on conflict do nothing;
  end if;
  return new;
end $$;
-- Backfill existing ready favorites only; historical unready favorites stay
-- nullable for migration compatibility but new writes must reference ready art.
create trigger validate_personalized_favorite before insert or update on public.favorites
for each row execute function public.personalization_favorite_guard();
update public.favorites f set version_id=f.version_id where exists(select 1 from artworks a
  where a.id=f.artwork_id and a.session_id=f.session_id and a.generation_status='ready'
    and nullif(a.master_storage_path,'') is not null and nullif(a.preview_storage_path,'') is not null
    and public.foundation_storage_key(a.master_storage_path) and public.foundation_storage_key(a.preview_storage_path));

alter table public.analytics_events add column metadata jsonb not null default '{}';
create function public.personalization_safe_metadata(value jsonb) returns boolean language sql immutable as $$
  select jsonb_typeof(value)='object' and octet_length(value::text)<=2048
    and not exists(select 1 from jsonb_each(value) e where e.key not in
      ('design_id','template_id','version_id','regeneration_index','cache_hit','status','error_code','duration_ms','count','source')
      or jsonb_typeof(e.value) not in ('string','number','boolean','null')
      or (jsonb_typeof(e.value)='string' and (length(e.value#>>'{}')>120
        or (e.value#>>'{}') ~* '(@|://|base64|data:|[[:cntrl:]])')));
$$;
alter table public.analytics_events add constraint personalization_safe_metadata
check(public.personalization_safe_metadata(metadata));
-- Keep the existing view name, fields and native statuses; append new fields.
create or replace view public.generation_jobs with (security_invoker=true) as select * from public.artworks;
comment on view public.generation_jobs is 'Artwork projection, not another queue. Native generation_status: queued/running/ready/failed/canceled. claim_artwork remains the worker RPC.';
-- Existing storage retention guards remain installed. Add template reference
-- protection rather than replacing or weakening cart/print retention policies.
create function public.personalization_template_storage_guard() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  if old.bucket_id='artworks' and exists(select 1 from artwork_templates t
    where old.name=t.sample_path or old.name=any(t.reference_paths)) and
    (tg_op='DELETE' or (to_jsonb(new)-array['last_accessed_at','updated_at']) is distinct from
      (to_jsonb(old)-array['last_accessed_at','updated_at']))
    then raise exception 'template_asset_immutable'; end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
do $$ begin
  if to_regclass('storage.objects') is not null then
    execute 'create trigger immutable_template_storage before delete or update on storage.objects for each row execute function public.personalization_template_storage_guard()';
  end if;
end $$;
create view public.personalization_session_economics with (security_invoker=true) as
with costs as (
  select coalesce(a.session_id,p.session_id) session_id,
    sum(greatest(c.spent_cost,coalesce(c.actual_cost,c.reserved_cost))) accounted_cost,
    sum(c.spent_cost) spent_cost,
    count(*) filter(where c.actual_cost is null) unresolved_reservations,
    sum(coalesce(c.actual_cost_cents,c.reserved_cost_cents)) filter(where c.cost_currency='usd') explicit_usd_cost_cents
  from cost_reservations c left join artworks a on a.id=c.id left join pet_photos p on p.id=c.id
  group by coalesce(a.session_id,p.session_id)
), revenue as (
  select session_id,count(*) purchases,sum(coalesce(settled_amount_cents,amount_cents)) revenue_cents
  from gallery_orders where status='paid' group by session_id
), jobs as (
  select session_id,count(*) requests,count(*) filter(where generation_status='ready') successes,
    count(*) filter(where generation_status='failed') failures,
    count(*) filter(where regeneration_index>0) regenerations from artworks group by session_id
)
select s.id session_id,coalesce(r.purchases,0) purchases,coalesce(r.revenue_cents,0) revenue_cents,
  coalesce(j.requests,0) requests,coalesce(j.successes,0) successes,coalesce(j.failures,0) failures,
  coalesce(j.regenerations,0) regenerations,coalesce(c.accounted_cost,0) accounted_cost,
  coalesce(c.spent_cost,0) spent_cost,coalesce(c.unresolved_reservations,0) unresolved_reservations,
  c.explicit_usd_cost_cents
from guest_sessions s left join costs c on c.session_id=s.id left join revenue r on r.session_id=s.id left join jobs j on j.session_id=s.id;
comment on view public.personalization_session_economics is 'Service-only, includes nonpurchasers and validations. Legacy cost units and revenue cents deliberately separate; no invented currency conversion or profit claim. Explicit USD cents may be incomplete.';

create view public.personalization_metrics with (security_invoker=true) as
with sessions as (select * from personalization_session_economics),
events as (select
  count(*) filter(where event_name='generation_requested') generation_requests,
  count(*) filter(where event_name='generation_cache_hit') cache_hits,
  count(distinct session_id) filter(where event_name='photo_upload_completed') uploads,
  count(distinct session_id) filter(where event_name='gallery_viewed') galleries,
  count(distinct session_id) filter(where event_name='personalized_artwork_added_to_cart') carts
  from analytics_events),
jobs as (select avg(generation_cost) filter(where generation_status='ready') average_artwork_cost,
  avg(processing_duration_ms) filter(where generation_status='ready') average_duration_ms,
  count(*) filter(where generation_status='ready')::numeric /
    nullif(count(*) filter(where generation_status in ('ready','failed')),0) success_rate from artworks),
funnel as (select
  count(distinct uploaded.session_id) upload_sessions,
  count(distinct uploaded.session_id) filter(where exists(select 1 from analytics_events g where g.session_id=uploaded.session_id and g.event_name='gallery_viewed')) uploaded_gallery_sessions,
  count(distinct viewed.session_id) gallery_sessions,
  count(distinct viewed.session_id) filter(where exists(select 1 from analytics_events c where c.session_id=viewed.session_id and c.event_name='personalized_artwork_added_to_cart')) gallery_cart_sessions
  from (select distinct session_id from analytics_events where event_name='photo_upload_completed') uploaded
  full join (select distinct session_id from analytics_events where event_name='gallery_viewed') viewed on viewed.session_id=uploaded.session_id)
select jobs.*,events.generation_requests,events.cache_hits,
  events.cache_hits::numeric/nullif(events.generation_requests,0) cache_hit_rate,
  (select avg(accounted_cost) from sessions where requests>0) average_session_cost,
  (select sum(accounted_cost) from sessions)/nullif((select count(*) from sessions where purchases>0),0) cost_per_paying_customer,
  (select sum(revenue_cents) from sessions)/nullif(events.galleries,0) revenue_cents_per_gallery,
  funnel.uploaded_gallery_sessions::numeric/nullif(funnel.upload_sessions,0) upload_to_gallery_conversion,
  funnel.gallery_cart_sessions::numeric/nullif(funnel.gallery_sessions,0) gallery_to_cart_conversion,
  (select count(*) from sessions where purchases>0)::numeric/nullif(events.galleries,0) gallery_purchase_conversion,
  (select count(*) from cost_reservations where provider_usage->>'cost_basis'='token-rate-estimate') estimated_cost_records,
  (select count(*) from cost_reservations where provider_usage->>'cost_basis'='provider-reported') provider_reported_cost_records
from jobs cross join events cross join funnel;

create view public.personalization_style_economics with (security_invoker=true) as
with generated as (
  select d.style_id,count(*) artworks,count(distinct a.session_id) sessions,
    sum(a.generation_cost) generation_cost from artworks a join designs d on d.id=a.design_id
    group by d.style_id
), purchased as (
  select d.style_id,count(distinct o.id) orders,count(distinct o.session_id) customers
  from gallery_orders o cross join lateral jsonb_array_elements(o.items) item
    join artwork_versions v on v.id::text=item->>'artworkVersionId'
    join designs d on d.id=v.product_id where o.status='paid' group by d.style_id
)
select s.id style_id,s.name,coalesce(g.artworks,0) artworks,coalesce(g.sessions,0) gallery_sessions,
  coalesce(g.generation_cost,0) generation_cost,coalesce(p.orders,0) orders,coalesce(p.customers,0) customers,
  p.customers::numeric/nullif(g.sessions,0) purchase_conversion
from art_styles s left join generated g on g.style_id=s.id left join purchased p on p.style_id=s.id;

alter table public.artwork_templates enable row level security;
alter table public.personalization_settings enable row level security;
alter table public.personalization_requests enable row level security;
revoke all on public.artwork_templates,public.personalization_settings,public.personalization_requests,public.personalization_session_economics
  from public,anon,authenticated;
revoke all on public.personalization_metrics,public.personalization_style_economics from public,anon,authenticated;
grant all on public.artwork_templates,public.personalization_settings,public.personalization_requests to service_role;
grant select on public.personalization_session_economics to service_role;
grant select on public.personalization_metrics,public.personalization_style_economics to service_role;
grant all on public.favorites,public.analytics_events to service_role;
grant usage,select on sequence public.analytics_events_id_seq to service_role;
-- Table-wide SELECT privileges otherwise expose private prompt snapshots through
-- artworks even if the jobs view is protected. Preserve legacy column access on
-- the base table and existing owner RLS, but never grant new private fields.
revoke select on public.artworks from authenticated;
grant select(id,pet_id,pet_photo_id,session_id,design_id,prompt_version,generation_model,
  master_storage_path,preview_storage_path,width_px,height_px,aspect_ratio,generation_cost,
  generation_status,attempts,error_message,retry_safe,created_at,updated_at,print_source)
  on public.artworks to authenticated;
revoke all on public.generation_jobs from public,anon,authenticated;
-- A security_invoker SELECT-* view checks all underlying columns even when a
-- caller selects a subset. Keep this expanded internal projection service-only;
-- customer code can select legacy artwork columns under the original owner RLS.
-- Version snapshots also contain the same private prompt parameters. Keep every
-- pre-008 version column readable, not the newly added generation_parameters.
revoke select on public.artwork_versions from authenticated;
grant select(id,artwork_id,session_id,pet_id,photo_id,product_id,master_storage_path,
  preview_storage_path,width_px,height_px,prompt_version,created_at,original_generated_storage_path,
  thumbnail_storage_path,generation_model,mime_type,color_profile,asset_sizes,file_size_bytes,
  content_hash,crop_configuration,normalization_method,generation_cost,aspect_ratio,orientation)
  on public.artwork_versions to authenticated;
grant select on public.generation_jobs to service_role;
revoke execute on function public.personalization_template_guard,public.personalization_settings_guard,
  public.personalization_artwork_guard,public.personalization_insert_guard,public.personalization_check_limits,public.personalization_favorite_guard,
  public.personalization_template_storage_guard,
  public.personalization_safe_metadata,public.queue_personalized_artwork,public.retry_personalized_artwork,
  public.recover_personalized_artwork,public.claim_artwork,public.queue_artwork,public.retry_artwork,public.reserve_photo,
  public.cart_validate_version,public.personalization_legacy_retry_internal,public.personalization_legacy_photo_internal
  from public,anon,authenticated;
revoke execute on function public.personalization_legacy_retry_internal,public.personalization_legacy_photo_internal from service_role;
grant execute on function public.queue_personalized_artwork,public.retry_personalized_artwork,
  public.recover_personalized_artwork,public.claim_artwork,public.queue_artwork,public.retry_artwork,public.reserve_photo,
  public.personalization_safe_metadata to service_role;
commit;