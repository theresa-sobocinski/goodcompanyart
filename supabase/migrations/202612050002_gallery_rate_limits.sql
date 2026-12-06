create table public.gallery_request_limits (
  key_hash text primary key,
  window_started timestamptz not null default now(),
  requests integer not null default 1
);
alter table public.gallery_request_limits enable row level security;
revoke all on public.gallery_request_limits from anon, authenticated;
create function public.gallery_rate_limit(key_hash text, max_requests integer, window_seconds integer)
returns boolean language plpgsql security definer set search_path = public as $$
declare request_count integer;
begin
  insert into gallery_request_limits as limits(key_hash) values(gallery_rate_limit.key_hash)
  on conflict on constraint gallery_request_limits_pkey do update set
    requests = case when limits.window_started < now() - make_interval(secs => window_seconds) then 1 else limits.requests + 1 end,
    window_started = case when limits.window_started < now() - make_interval(secs => window_seconds) then now() else limits.window_started end
  returning requests into request_count;
  return request_count <= max_requests;
end $$;
revoke execute on function public.gallery_rate_limit from public, anon, authenticated;
grant execute on function public.gallery_rate_limit to service_role;