begin;

alter table public.newsletter_subscribers drop constraint newsletter_subscribers_status_check;
alter table public.newsletter_subscribers add constraint newsletter_subscribers_status_check
  check(status in ('pending','confirmed','active','unsubscribed'));
alter table public.newsletter_subscribers alter column status set default 'active';
alter table public.newsletter_subscribers add column subscribed_at timestamptz;
update public.newsletter_subscribers set status='active', subscribed_at=coalesce(confirmed_at,consented_at)
  where status='confirmed';

create function public.newsletter_subscribe(subscriber_email text) returns void
language plpgsql security definer set search_path=public as $$
begin
  if subscriber_email is null or length(subscriber_email) not between 3 and 254
    or subscriber_email <> lower(btrim(subscriber_email)) or subscriber_email ~ '[[:cntrl:]]'
    or subscriber_email !~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[^[:space:]@<>]+$'
    then raise exception 'newsletter_email_invalid'; end if;
  insert into newsletter_subscribers(email,status,source,consented_at,subscribed_at)
    values(subscriber_email,'active','storefront-footer',now(),now())
    on conflict(email) do update set status='active',source='storefront-footer',
      consented_at=excluded.consented_at,subscribed_at=excluded.subscribed_at,
      unsubscribed_at=null,updated_at=now()
      where newsletter_subscribers.status <> 'active';
end $$;
revoke all on function public.newsletter_subscribe(text) from public,anon,authenticated;
grant execute on function public.newsletter_subscribe(text) to service_role;

commit;