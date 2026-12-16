-- Additive generation configuration. Existing to_jsonb(template) snapshots,
-- canonical hashes, template guards and cost ledger stay authoritative.
begin;

create function public.sketchbook_reference_hashes_valid(hashes text[]) returns boolean
language sql immutable parallel safe set search_path=public as $$
  select hashes is not null and not exists (
    select 1 from unnest(hashes) hash where hash is null or hash !~ '^[a-f0-9]{64}$'
  );
$$;

alter table public.artwork_templates
  add column generation_prompt text,
  add column input_order text not null default 'customer-first'
    check(input_order in ('customer-first','style-first')),
  add column reference_version text not null default 'legacy'
    check(reference_version ~ '[^[:space:]]'),
  add column reference_hashes text[] not null default '{}'
    check(public.sketchbook_reference_hashes_valid(reference_hashes)),
  add column output_format text not null default 'png' check(output_format='png'),
  add column normalization_background text
    check(normalization_background ~ '^#[A-Fa-f0-9]{6}$'),
  add constraint artwork_templates_style_first_configuration check (
    input_order<>'style-first' or (
      generation_prompt is not null and generation_prompt ~ '[^[:space:]]'
      and cardinality(reference_paths)=1 and cardinality(reference_hashes)=1
      and cardinality(reference_hashes)=cardinality(reference_paths)
      and quality='high' and size='1024x1536' and output_format='png'
      and normalization_background is not null and normalization_background='#FAF9F5'
    )
  );
comment on column public.artwork_templates.generation_prompt is 'Optional legacy override; required complete prompt for style-first generation. Private immutable template configuration.';
comment on column public.artwork_templates.reference_hashes is 'Ordered lowercase SHA-256 hashes of approved reference bytes; style-first requires exactly one path and one hash.';
comment on column public.artwork_templates.normalization_background is 'Optional #RRGGBB normalization color. Style-first uses #FAF9F5, high quality and the provider portrait size 1024x1536.';

-- Reference releases are independent from prompt releases. Never rewrite an
-- approved template just to replace its reference under the same prompt version.
alter table public.artwork_templates drop constraint artwork_templates_design_id_prompt_version_key;
alter table public.artwork_templates add constraint artwork_templates_design_prompt_reference_key
  unique(design_id,prompt_version,reference_version);

-- Compatibility for cache reads only: never rewrite historical snapshots or
-- canonical hashes. Missing keys already match after equivalent defaults are
-- removed; explicit NULL for a non-null default remains a distinct setting.
create function public.personalization_generation_identity(parameters jsonb) returns jsonb
language sql immutable parallel safe set search_path=public as $$
  select parameters-array['session_id','canonical_cache_key']-array(
    select key from (values
      ('generation_prompt','null'::jsonb),
      ('input_order','"customer-first"'::jsonb),
      ('reference_version','"legacy"'::jsonb),
      ('reference_hashes','[]'::jsonb),
      ('output_format','"png"'::jsonb),
      ('normalization_background','null'::jsonb)
    ) defaults(key,value) where parameters->key=value
  );
$$;
revoke execute on function public.personalization_generation_identity(jsonb) from public,anon,authenticated;
grant execute on function public.personalization_generation_identity(jsonb) to service_role;

-- The authoritative 008 queue is unchanged except for the cache-read comparison.
-- SECURITY DEFINER invokes the private identity helper as the function owner.
create or replace function public.queue_personalized_artwork(owner_id uuid, photo_uuid uuid, design text,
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
      and public.personalization_generation_identity(a.generation_parameters)=
        public.personalization_generation_identity(parameters)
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

create table public.artwork_generation_attempts (
  id uuid primary key default gen_random_uuid(),
  art_id uuid not null references public.artworks(id) on delete restrict,
  attempt integer not null check(attempt>0),
  template_id uuid not null references public.artwork_templates(id) on delete restrict,
  prompt_version text not null check(prompt_version ~ '[^[:space:]]'),
  reference_version text not null check(reference_version ~ '[^[:space:]]'),
  model text not null check(model ~ '[^[:space:]]'),
  status text not null default 'running' check(status in ('running','succeeded','failed')),
  provider_request_id text,
  error_code text,
  provider_usage jsonb,
  estimated_cost numeric check(estimated_cost>=0),
  accounted_cost numeric check(accounted_cost>=0),
  charge_status text not null default 'unknown' check(charge_status in ('unknown','settled')),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  unique(art_id,attempt),
  check((status='running')=(completed_at is null)),
  check((charge_status='settled')=(accounted_cost is not null)),
  check(charge_status='settled' or provider_usage is null),
  check(completed_at is null or completed_at>=started_at)
);
create unique index artwork_generation_attempts_one_running
  on public.artwork_generation_attempts(art_id) where status='running';
comment on table public.artwork_generation_attempts is 'Private durable per-attempt generation audit, not a queue or another cost ledger. provider_usage is the API usage snapshot; accounted_cost is the current attempt last_settlement_cost, never cumulative spend. Unknown charges remain NULL. No historical attempt backfill is invented.';

create function public.sketchbook_attempt_guard() returns trigger
language plpgsql set search_path=public as $$
begin
  if tg_op='DELETE' then raise exception 'generation_attempt_immutable'; end if;
  if old.status<>'running' or new.status not in ('succeeded','failed')
    or (to_jsonb(new)-array['status','provider_request_id','error_code','provider_usage',
      'accounted_cost','charge_status','completed_at']) is distinct from
       (to_jsonb(old)-array['status','provider_request_id','error_code','provider_usage',
      'accounted_cost','charge_status','completed_at'])
  then raise exception 'generation_attempt_immutable'; end if;
  return new;
end $$;
create trigger immutable_generation_attempt before update or delete
  on public.artwork_generation_attempts for each row execute function public.sketchbook_attempt_guard();

create function public.sketchbook_capture_generation_attempt() returns trigger
language plpgsql security definer set search_path=public as $$
declare estimate numeric; ledger public.cost_reservations;
begin
  -- Legacy artwork has no approved template or snapshot to audit.
  if new.template_id is null then return new; end if;
  if new.generation_status='running' and old.generation_status is distinct from 'running' then
    select estimated_cost into strict estimate from public.artwork_templates where id=new.template_id;
    insert into public.artwork_generation_attempts
      (art_id,attempt,template_id,prompt_version,reference_version,model,estimated_cost)
    values (new.id,new.attempts,new.template_id,new.prompt_version,
      coalesce(new.generation_parameters->>'reference_version','legacy'),new.generation_model,estimate);
  elsif old.generation_status='running' and new.generation_status in ('failed','ready','canceled') then
    -- Retry resets actual_cost but intentionally retains previous usage/spend.
    -- Only a settled CURRENT attempt can claim that usage or settlement amount.
    select * into ledger from public.cost_reservations where id=new.id;
    update public.artwork_generation_attempts set
      status=case when new.generation_status='ready' then 'succeeded' else 'failed' end,
      provider_request_id=new.provider_request_id,error_code=new.error_code,
      provider_usage=case when ledger.actual_cost is not null and ledger.last_settlement_cost is not null
        then ledger.provider_usage else null end,
      accounted_cost=case when ledger.actual_cost is not null then ledger.last_settlement_cost else null end,
      charge_status=case when ledger.actual_cost is not null and ledger.last_settlement_cost is not null
        then 'settled' else 'unknown' end,
      completed_at=coalesce(new.completed_at,now())
    where art_id=new.id and attempt=new.attempts and status='running';
  end if;
  return new;
end $$;
create trigger capture_generation_attempt after update on public.artworks
  for each row execute function public.sketchbook_capture_generation_attempt();

alter table public.artwork_generation_attempts enable row level security;
revoke all on public.artwork_generation_attempts from public,anon,authenticated,service_role;
grant select on public.artwork_generation_attempts to service_role;
revoke execute on function public.sketchbook_capture_generation_attempt(),public.sketchbook_attempt_guard(),
  public.sketchbook_reference_hashes_valid(text[]) from public,anon,authenticated,service_role;
-- Required to evaluate the template CHECK on trusted service inserts only.
grant execute on function public.sketchbook_reference_hashes_valid(text[]) to service_role;
commit;