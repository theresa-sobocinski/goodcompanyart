-- Collect the actual address once, in Stripe Checkout. Approved shipping cents
-- depend on merchandise/units, not a browser ZIP. Keep old preflight snapshots
-- immutable and continue validating the actual address against the pinned policy.
alter table public.checkout_sessions alter column expected_shipping_destination drop not null;

-- Surgical replacements preserve the existing cost/receipt/payment/refund/risk
-- guards. Abort if the reviewed definitions no longer contain these exact sites.
do $migration$
declare definition text; old_site text; new_site text;
begin
  definition:=pg_get_functiondef('public.snapshot_checkout(uuid,jsonb)'::regprocedure);
  old_site:=$site$commerce_destination(body->'shippingAddress')$site$;
  if (length(definition)-length(replace(definition,old_site,'')))/length(old_site)<>2
    then raise exception 'checkout_destination_migration_definition_changed'; end if;
  new_site:=$site$(case when body ? 'shippingAddress' then commerce_destination(body->'shippingAddress') else null end)$site$;
  definition:=replace(definition,old_site,new_site);
  old_site:=$site$quote:=commerce_shipping_quote(body->'shippingAddress',(rendered->>'totalCents')::integer,units);$site$;
  if strpos(definition,old_site)=0 then raise exception 'checkout_quote_migration_definition_changed'; end if;
  new_site:=$site$quote:=case when body ? 'shippingAddress'
    then commerce_shipping_quote(body->'shippingAddress',(rendered->>'totalCents')::integer,units)
    else commerce_shipping_policy_quote((rendered->>'totalCents')::integer,units) end;$site$;
  execute replace(definition,old_site,new_site);

  definition:=pg_get_functiondef('public.commerce_process_webhook(uuid)'::regprocedure);
  old_site:=$site$shipping_review_needed:=dest is distinct from cs.expected_shipping_destination$site$;
  if strpos(definition,old_site)=0 then raise exception 'checkout_webhook_migration_definition_changed'; end if;
  new_site:=$site$shipping_review_needed:=(cs.expected_shipping_destination is not null and dest is distinct from cs.expected_shipping_destination)$site$;
  execute replace(definition,old_site,new_site);
end $migration$;

comment on column public.checkout_sessions.expected_shipping_destination is
  'Optional legacy preflight, immutable when supplied. New checkouts collect their actual address in Stripe. Signed webhook validates the full address and pinned state/ZIP restrictions; invalid/ineligible addresses settle financially but hold fulfillment for shipping review.';