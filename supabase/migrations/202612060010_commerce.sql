-- Phase 3. Only trusted server code may invoke commerce RPCs. Stripe ingress
-- MUST verify the raw signature, hash those bytes, retrieve authoritative Stripe
-- objects, and translate them to the documented sanitized envelope below.
begin;

-- Reuse the print audit ledger for the full commerce lifecycle, including
-- pending orders that do not yet have a paid print_fulfillment. Existing rows,
-- job FKs, append-only trigger and audit_logs projection remain unchanged.
alter table public.print_fulfillment_audit drop constraint print_fulfillment_audit_order_id_fkey;
alter table public.print_fulfillment_audit add constraint print_fulfillment_audit_order_id_fkey
  foreign key(order_id) references public.gallery_orders(id) on delete restrict;

create table public.commerce_settings (
  singleton boolean primary key default true check(singleton),
  production_approved_at timestamptz, production_approved_by text,
  shipping_approved_at timestamptz, shipping_approved_by text,
  allowed_states text[] not null default array['AL','AZ','AR','CA','CO','CT','DE','DC','FL','GA','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY'],
  excluded_zip_prefixes text[] not null default array['090','091','092','093','094','095','096','097','098','340'],
  -- Supplier ORDER expense, NOT a per-unit rate. Inclusive, nonoverlapping
  -- approved brackets: [{"minUnits":1,"maxUnits":1,"costCents":900},...].
  shipping_brackets jsonb not null default '[]' check(jsonb_typeof(shipping_brackets)='array'),
  minimum_margin_cents integer check(minimum_margin_cents>=0),
  minimum_margin_bps integer check(minimum_margin_bps between 0 and 10000),
  processor_fee_bps integer check(processor_fee_bps between 0 and 10000),
  processor_fee_fixed_cents integer check(processor_fee_fixed_cents>=0),
  fraud_reserve_cents integer check(fraud_reserve_cents>=0),
  generation_cost_per_version_cents integer check(generation_cost_per_version_cents>=0),
  print_preparation_per_unit_cents integer check(print_preparation_per_unit_cents>=0),
  refund_reserve_cents integer check(refund_reserve_cents>=0),
  auto_preparation_enabled boolean not null default false
);
insert into public.commerce_settings default values;
alter table public.cost_reservations drop constraint cost_reservations_reserved_cost_check;
alter table public.cost_reservations add constraint cost_reservations_reserved_cost_check
  check(reserved_cost>0 or (kind='commerce' and reserved_cost=0 and reserved_cost_cents is not null and cost_currency='usd'));

create table public.commerce_bundle_prices (
  size text not null references public.product_sizes(legacy_size),
  frame_tier text not null check(frame_tier in ('wood','metal','standard','premium')),
  quantity integer not null check(quantity in (2,3)),
  price_cents integer not null check(price_cents>0),
  currency text not null default 'usd' check(currency='usd'),
  enabled boolean not null default false,
  approved_at timestamptz, approved_by text,
  margin_override_reason text, margin_override_approved_by uuid, margin_override_approved_at timestamptz,
  source text not null,
  primary key(size,frame_tier,quantity),
  check(not enabled or (approved_at is not null and nullif(btrim(approved_by),'') is not null))
);
insert into public.commerce_bundle_prices(size,frame_tier,quantity,price_cents,source)
select s.legacy_size,f.frame_tier,q.quantity,
  case when s.id='12x16' and q.quantity=3 then c.gallery_three_price_cents
    when s.id='12x16' and q.quantity=2 then coalesce(c.duo_two_price_cents,15900)
    when s.id='9x12' then case q.quantity when 2 then 12500 else 16900 end
    else case q.quantity when 2 then 26900 else 37900 end end,
  case when s.id='12x16' and q.quantity=3 then 'cart_settings.gallery_three_price_cents'
    when s.id='12x16' and q.quantity=2 and c.duo_two_price_cents is not null then 'cart_settings.duo_two_price_cents'
    else 'proposal_unapproved' end
from product_sizes s cross join (select distinct frame_tier from product_variants) f
cross join (values(2),(3)) q(quantity) cross join cart_settings c;
-- Preserve the compatibility columns, append approval and grouping identity.
create or replace view public.bundle_rules with(security_invoker=true) as
select case b.quantity when 3 then 'gallery3' else 'duo' end::text id,
  b.quantity,s.id product_size_id,b.price_cents,b.currency,null::integer discount_cents,
  b.size,b.frame_tier,b.enabled,b.approved_at,b.approved_by,b.source
from commerce_bundle_prices b join product_sizes s on s.legacy_size=b.size;

create table public.checkout_sessions (
  id uuid primary key, -- original mutationId is the durable attempt ID
  order_id uuid not null unique references public.gallery_orders(id),
  stripe_session_id text unique check(stripe_session_id is null or stripe_session_id like 'cs_%'),
  request_params jsonb check(request_params is null or jsonb_typeof(request_params)='object'),
  expected_shipping_destination jsonb not null,
  shipping_policy_snapshot jsonb not null,
  commerce_cost_snapshot jsonb not null,
  product_snapshot jsonb not null check(jsonb_typeof(product_snapshot)='array'),
  tax_status text not null default 'pending' check(tax_status in ('pending','verified')),
  payment_status text not null default 'pending' check(payment_status in ('pending','failed','canceled','paid','partially_refunded','refunded','disputed')),
  fulfillment_status text not null default 'pending' check(fulfillment_status in
    ('pending','held','preparing','ready','submitting','submitted','supplier_review','in_production','shipped','delivered','canceled','failed')),
  risk_hold boolean not null default false,
  shipping_review boolean not null default false,
  shipping_review_receipt jsonb check(shipping_review_receipt is null or jsonb_typeof(shipping_review_receipt)='object'),
  created_at timestamptz not null default now()
);
create table public.payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.gallery_orders(id),
  payment_intent_id text not null unique check(payment_intent_id like 'pi_%'),
  integration_key text not null, livemode boolean not null,
  currency text not null check(currency='usd'),
  settled_cents integer not null check(settled_cents>=0),
  merchandise_cents integer not null check(merchandise_cents>=0),
  shipping_cents integer not null check(shipping_cents>=0),
  tax_cents integer not null check(tax_cents>=0),
  refunded_cents integer not null default 0 check(refunded_cents between 0 and settled_cents),
  status text not null default 'paid' check(status in ('paid','partially_refunded','refunded','disputed')),
  -- Disputes are dynamic authoritative Stripe state, not a duplicate event inbox.
  disputes jsonb not null default '{}',
  created_at timestamptz not null default now(),
  check(settled_cents=merchandise_cents+shipping_cents+tax_cents)
);
create table public.refunds (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.payments(order_id),
  external_id text unique,
  request_uuid uuid unique,
  actor text, reason text,
  amount_cents integer not null check(amount_cents>0),
  currency text not null default 'usd' check(currency='usd'),
  status text not null default 'requested' check(status in ('requested','pending','requires_action','succeeded','failed','canceled')),
  stripe_created_at timestamptz,
  created_at timestamptz not null default now(),
  check(external_id is not null or request_uuid is not null)
);
create table public.order_email_outbox (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.gallery_orders(id),
  kind text not null check(kind='confirmation'),
  recipient text not null check(length(recipient) between 3 and 254),
  status text not null default 'queued' check(status='queued'),
  created_at timestamptz not null default now(),
  unique(order_id,kind)
);

create function public.commerce_snapshot_guard() returns trigger language plpgsql set search_path=public as $$
begin
  if tg_op='DELETE' then raise exception 'commerce_snapshot_immutable'; end if;
  if tg_table_name='checkout_sessions' then
    if (to_jsonb(new)-array['stripe_session_id','request_params','tax_status','payment_status','fulfillment_status','risk_hold','shipping_review','shipping_review_receipt'])
      is distinct from (to_jsonb(old)-array['stripe_session_id','request_params','tax_status','payment_status','fulfillment_status','risk_hold','shipping_review','shipping_review_receipt'])
      or (old.stripe_session_id is not null and new.stripe_session_id is distinct from old.stripe_session_id)
      or (old.request_params is not null and new.request_params is distinct from old.request_params)
      or (old.tax_status='verified' and new.tax_status<>'verified')
    then raise exception 'commerce_snapshot_immutable'; end if;
  elsif tg_table_name='payments' then
    if (to_jsonb(new)-array['refunded_cents','status','disputes']) is distinct from
      (to_jsonb(old)-array['refunded_cents','status','disputes'])
      or new.refunded_cents<old.refunded_cents then raise exception 'payment_immutable'; end if;
  elsif tg_table_name='refunds' then
    if (to_jsonb(new)-array['external_id','status','stripe_created_at']) is distinct from
      (to_jsonb(old)-array['external_id','status','stripe_created_at'])
      or (old.external_id is not null and new.external_id is distinct from old.external_id)
      or (old.status='succeeded' and new.status<>'succeeded') then raise exception 'refund_immutable'; end if;
  end if;
  return new;
end $$;
create trigger immutable_checkout_session before update or delete on checkout_sessions for each row execute function commerce_snapshot_guard();
create trigger immutable_commerce_payment before update or delete on payments for each row execute function commerce_snapshot_guard();
create trigger immutable_commerce_refund before update or delete on refunds for each row execute function commerce_snapshot_guard();
create trigger immutable_email_outbox before update or delete on order_email_outbox for each row execute function cart_immutable_version();

create function public.commerce_destination(destination jsonb) returns jsonb
language plpgsql immutable set search_path=public as $$
declare st text:=upper(btrim(destination->>'state')); zip text:=btrim(destination->>'postalCode');
begin
  if jsonb_typeof(destination) is distinct from 'object' or upper(destination->>'country') is distinct from 'US'
    or st is null or st not in ('AL','AZ','AR','CA','CO','CT','DE','DC','FL','GA','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY')
    or zip is null or zip !~ '^[0-9]{5}(-[0-9]{4})?$' or left(zip,3) in ('000','090','091','092','093','094','095','096','097','098','340','967','968','969','995','996','997','998','999')
  then raise exception 'shipping_destination_ineligible'; end if;
  return jsonb_build_object('country','US','state',st,'postalCode',zip);
end $$;
-- Normalize only the ingress allowlist. Invalid strings remain a faithful,
-- bounded receipt of what Stripe supplied; validation must not undo payment.
create function public.commerce_shipping_address(destination jsonb) returns jsonb
language sql immutable set search_path=public as $$
  select jsonb_build_object('country',upper(btrim(destination->>'country')),
    'state',upper(btrim(destination->>'state')),'zipcode',btrim(destination->>'postalCode'),
    'street1',btrim(destination->>'line1'),'street2',nullif(btrim(destination->>'line2'),''),
    'city',btrim(destination->>'city'),'name',btrim(destination->>'name'))
$$;
create function public.commerce_validated_shipping_address(destination jsonb) returns jsonb
language plpgsql immutable set search_path=public as $$
declare address jsonb;
begin
  perform commerce_destination(destination);
  address:=commerce_shipping_address(destination);
  if exists(select 1 from jsonb_each(address) e where
    (e.key in ('street1','city','name') and nullif(e.value #>> '{}','') is null)
    or length(e.value #>> '{}')>300 or (e.value #>> '{}') ~ '[[:cntrl:]]')
    then raise exception 'shipping_address_invalid'; end if;
  return address;
end $$;
create function public.commerce_shipping_policy_quote(merchandise integer, units integer) returns jsonb
language plpgsql security definer set search_path=public as $$
declare cfg commerce_settings; rates cart_settings; expense integer; hits integer;
begin
  if merchandise is null or merchandise<0 or units is null or units<1 then raise exception 'invalid_shipping_quote'; end if;
  select * into strict cfg from commerce_settings for share;
  select * into strict rates from cart_settings for share;
  if cfg.shipping_approved_at is null or cfg.shipping_approved_at>now() or nullif(btrim(cfg.shipping_approved_by),'') is null
    then raise exception 'shipping_policy_unapproved'; end if;
  -- Validate ALL brackets, not merely the bracket selected by the caller.
  if exists(select 1 from jsonb_array_elements(cfg.shipping_brackets) b where jsonb_typeof(b)<>'object'
    or (b->>'minUnits') is null or (b->>'maxUnits') is null or (b->>'costCents') is null
    or (b->>'minUnits') !~ '^[0-9]+$' or (b->>'maxUnits') !~ '^[0-9]+$' or (b->>'costCents') !~ '^[0-9]+$'
    or (b->>'minUnits')::integer<1 or (b->>'maxUnits')::integer<(b->>'minUnits')::integer)
    or exists(select 1 from jsonb_array_elements(cfg.shipping_brackets) with ordinality a(b,n)
      join jsonb_array_elements(cfg.shipping_brackets) with ordinality z(b,n) on a.n<z.n
      where (a.b->>'minUnits')::integer<=(z.b->>'maxUnits')::integer and (z.b->>'minUnits')::integer<=(a.b->>'maxUnits')::integer)
    then raise exception 'shipping_cost_unknown'; end if;
  select count(*)::integer,min((b->>'costCents')::integer) into hits,expense
    from jsonb_array_elements(cfg.shipping_brackets) b where units between (b->>'minUnits')::integer and (b->>'maxUnits')::integer;
  if hits<>1 or expense is null then raise exception 'shipping_cost_unknown'; end if;
  return jsonb_build_object('shippingVerified',true,'shippingCents',
    case when merchandise>=rates.free_shipping_threshold_cents then 0 else rates.standard_shipping_cents end,
    'supplierShippingCostCents',expense,'freeShippingRemainingCents',greatest(0,rates.free_shipping_threshold_cents-merchandise),
    'policy',jsonb_build_object('approvedAt',cfg.shipping_approved_at,'approvedBy',cfg.shipping_approved_by,
      'allowedStates',cfg.allowed_states,'excludedZipPrefixes',cfg.excluded_zip_prefixes,'brackets',cfg.shipping_brackets,
      'standardShippingCents',rates.standard_shipping_cents,'freeShippingThresholdCents',rates.free_shipping_threshold_cents));
end $$;

create function public.commerce_shipping_quote(destination jsonb, merchandise integer, units integer) returns jsonb
language plpgsql security definer set search_path=public as $$
declare dest jsonb; quote jsonb;
begin
  dest:=commerce_destination(destination);
  quote:=commerce_shipping_policy_quote(merchandise,units);
  if not (dest->>'state' in (select jsonb_array_elements_text(quote->'policy'->'allowedStates')))
    or exists(select 1 from jsonb_array_elements_text(quote->'policy'->'excludedZipPrefixes') p
      where left(dest->>'postalCode',length(p))=p) then raise exception 'shipping_destination_ineligible'; end if;
  return quote || jsonb_build_object('destination',dest);
end $$;

-- Only customer-facing prices leave this helper. Verification means the unit
-- bracket is approved, NOT that a destination has passed checkout preflight.
create function public.commerce_cart_shipping(merchandise integer, units integer) returns jsonb
language plpgsql security definer set search_path=public as $$
declare quote jsonb;
begin
  quote:=commerce_shipping_policy_quote(merchandise,units);
  return jsonb_build_object('shippingVerified',true,'shippingCents',quote->'shippingCents',
    'estimatedTotalCents',merchandise+(quote->>'shippingCents')::integer,
    'freeShippingRemainingCents',quote->'freeShippingRemainingCents');
exception when others then
  return jsonb_build_object('shippingVerified',false,'shippingCents',null,'estimatedTotalCents',merchandise,
    'freeShippingRemainingCents',(select greatest(0,free_shipping_threshold_cents-merchandise) from cart_settings));
end $$;

-- Enabling a proposal is a separate financial approval gate. Evaluate the most
-- expensive eligible finish and largest approved order-shipping bracket; do not
-- assume a favorable mix, future reuse, or a per-unit supplier shipping rate.
create function public.commerce_bundle_margin_guard() returns trigger
language plpgsql security definer set search_path=public as $$
declare cfg commerce_settings; rates cart_settings; expense integer; production integer;
  revenue bigint; costs bigint; profit bigint; unknown boolean;
begin
  if not new.enabled then return new; end if;
  if new.margin_override_reason is not null or new.margin_override_approved_by is not null or new.margin_override_approved_at is not null then
    if nullif(btrim(new.margin_override_reason),'') is null or length(new.margin_override_reason)>1000
      or new.margin_override_approved_by is null or new.margin_override_approved_at is null
      or new.margin_override_approved_at>now() then raise exception 'bundle_margin_override_invalid'; end if;
    -- Service-only configuration writes are the authorization boundary. The
    -- override is explicit/auditable, and NEVER overrides checkout's margin gate.
    return new;
  end if;
  select * into strict cfg from commerce_settings for share;
  select * into strict rates from cart_settings for share;
  if cfg.production_approved_at is null or cfg.production_approved_at>now() or nullif(btrim(cfg.production_approved_by),'') is null
    or cfg.minimum_margin_cents is null or cfg.minimum_margin_bps is null or cfg.processor_fee_bps is null
    or cfg.processor_fee_fixed_cents is null or cfg.fraud_reserve_cents is null or cfg.refund_reserve_cents is null
    or cfg.generation_cost_per_version_cents is null or cfg.print_preparation_per_unit_cents is null
    then raise exception 'bundle_cost_unapproved'; end if;
  -- This validates the entire shipping policy, including overlaps and coverage.
  perform commerce_shipping_policy_quote(new.price_cents,new.quantity);
  select max((b->>'costCents')::integer) into expense from jsonb_array_elements(cfg.shipping_brackets) b;
  select max(m.production_cost_cents),coalesce(bool_or(m.product_variant_id is null
    or m.verification_status<>'verified' or m.verified_at>now() or m.last_verified_at>now()
    or m.verified_until<=now() or m.production_cost_cents is null or m.production_cost_currency is distinct from 'usd'),true)
    into production,unknown
    from product_variants p left join artelo_variant_mappings m on m.product_variant_id=p.id and m.supplier_product_id=p.supplier_product_id
    where p.size=new.size and p.frame_tier=new.frame_tier and p.available;
  if unknown or production is null or expense is null then raise exception 'bundle_cost_unknown'; end if;
  revenue:=new.price_cents+case when new.price_cents>=rates.free_shipping_threshold_cents then 0 else rates.standard_shipping_cents end;
  costs:=new.quantity::bigint*(production::bigint+cfg.generation_cost_per_version_cents+cfg.print_preparation_per_unit_cents)
    +expense+ceil(revenue::numeric*cfg.processor_fee_bps/10000)::bigint+cfg.processor_fee_fixed_cents
    +cfg.fraud_reserve_cents+cfg.refund_reserve_cents;
  profit:=revenue-costs;
  if profit<cfg.minimum_margin_cents or profit*10000<revenue*cfg.minimum_margin_bps then raise exception 'bundle_margin_insufficient'; end if;
  return new;
end $$;
create trigger approved_bundle_margin before insert or update on commerce_bundle_prices
for each row execute function commerce_bundle_margin_guard();

alter function public.cart_render(uuid) rename to commerce_legacy_cart_render_internal;
create function public.commerce_cart_render(cart_uuid uuid) returns jsonb
language sql security definer set search_path=public as $$
with base as (select commerce_legacy_cart_render_internal(cart_uuid) data),
-- One eligible unit per DISTINCT version within a grouping. Extra copies are
-- retail, even across different frames/names/lines. Pets/styles never partition.
candidate as (
  select i.*,p.size,p.frame_tier tier,p.price_cents,
    row_number() over(partition by p.size,p.frame_tier,i.digital_addon,i.bundle,i.bundle_id,i.artwork_version_id order by i.id) duplicate
  from cart_items i join product_variants p on p.id=i.variant_id where i.cart_id=cart_uuid
), ranked as (
  select c.*,row_number() over(partition by size,tier,digital_addon,bundle,bundle_id order by artwork_version_id,id) rn,
    count(*) over(partition by size,tier,digital_addon,bundle,bundle_id) cnt,
    min(price_cents) over(partition by size,tier,digital_addon,bundle,bundle_id) min_price
  from candidate c where duplicate=1 and (bundle='auto' or (bundle in ('duo','gallery3') and bundle_id is not null))
), rules as (
  select r.*,b3.price_cents three,b2.price_cents two,
    case when (bundle='auto' or (bundle='gallery3' and cnt=3)) and b3.price_cents<min_price*3 then (cnt/3)*3 else 0 end n3
  from ranked r left join commerce_bundle_prices b3 on b3.size=r.size and b3.frame_tier=r.tier and b3.quantity=3
    and b3.enabled and b3.approved_at<=now()
  left join commerce_bundle_prices b2 on b2.size=r.size and b2.frame_tier=r.tier and b2.quantity=2
    and b2.enabled and b2.approved_at<=now()
), discounts as (
  select id,case when rn<=n3 then price_cents-(three/3+case when (rn-1)%3<three%3 then 1 else 0 end)
    when (bundle='auto' or (bundle='duo' and cnt=2)) and two<min_price*2 and rn>n3 and rn<=n3+((cnt-n3)/2)*2
      then price_cents-(two/2+case when (rn-n3-1)%2<two%2 then 1 else 0 end) else 0 end::integer discount
  from rules
), items as (
  select j.item || jsonb_build_object('discountCents',coalesce(d.discount,0),'linePayableCents',
    (j.item->>'lineSubtotalCents')::integer-coalesce(d.discount,0)) item
  from base cross join lateral jsonb_array_elements(data->'items') j(item)
  left join discounts d on d.id::text=j.item->>'id'
), totals as (
  select coalesce(jsonb_agg(item order by item->>'id'),'[]') items,
    coalesce(sum((item->>'discountCents')::integer),0)::integer discount,
    coalesce(sum((item->>'linePayableCents')::integer),0)::integer merchandise,
    coalesce(sum((item->>'quantity')::integer),0)::integer units from items
), suggestion_groups as (
  -- Suggestions extend compatible automatic groups only, never an explicit
  -- bundle, an opted-out line, or an incompatible digital-addon group.
  select size,tier,digital_addon,count(*)::integer cnt,
    min(price_cents) retail,sum(price_cents-coalesce(d.discount,0))::integer payable
  from rules r left join discounts d using(id)
  where bundle='auto' and bundle_id is null and rn>n3
  group by size,tier,digital_addon
)
select data || jsonb_build_object('items',t.items,'discountCents',t.discount,'totalCents',t.merchandise,
  'freeShippingEligible',t.merchandise>=s.free_shipping_threshold_cents,
  'taxCents',null,
  'bundleSuggestions',coalesce((select jsonb_agg(jsonb_build_object('size',b.size,'frameTier',b.frame_tier,'quantity',b.quantity,
    'priceCents',b.price_cents,'savingsCents',g.retail*b.quantity-b.price_cents,
    'additionalCents',greatest(0,b.price_cents-g.payable),'digitalAddon',g.digital_addon,
    'bundle',case b.quantity when 3 then 'gallery3' else 'duo' end) order by b.size,b.frame_tier,b.quantity)
    from suggestion_groups g join commerce_bundle_prices b on b.size=g.size and b.frame_tier=g.tier
    where b.enabled and b.approved_at<=now() and g.cnt<b.quantity and b.price_cents<g.retail*b.quantity
      and not g.digital_addon),'[]'::jsonb)) || commerce_cart_shipping(t.merchandise,t.units)
from base cross join totals t cross join cart_settings s;
$$;
create function public.cart_render(cart_uuid uuid) returns jsonb language sql security definer set search_path=public as $$
  select commerce_cart_render(cart_uuid);
$$;
alter function public.cart_reprice(uuid) rename to commerce_legacy_cart_reprice_internal;
create function public.cart_reprice(cart_uuid uuid) returns jsonb language plpgsql security definer set search_path=public as $$
declare previous jsonb; signature jsonb; notices jsonb; legacy jsonb;
begin
  select pricing_signature into previous from carts where id=cart_uuid for update;
  legacy:=to_jsonb(s) from cart_settings s;
  -- Let the original repricer keep its price-delta notices without interpreting
  -- the expanded signature as a change on EVERY call.
  update carts set pricing_signature=case when previous is null then null else legacy end where id=cart_uuid;
  notices:=commerce_legacy_cart_reprice_internal(cart_uuid);
  signature:=jsonb_build_object('cart',legacy,'shipping',(select to_jsonb(s) from commerce_settings s),'bundles',(select coalesce(jsonb_agg(to_jsonb(b) order by size,frame_tier,quantity),'[]') from commerce_bundle_prices b));
  if previous is not null and previous is distinct from signature and notices='[]'::jsonb
    and exists(select 1 from cart_items where cart_id=cart_uuid) then
    notices:='[{"code":"price_changed"}]';
    update carts set revision=revision+1,updated_at=now() where id=cart_uuid;
  end if;
  update carts set pricing_signature=signature where id=cart_uuid;
  return notices;
end $$;

alter function public.mutate_cart(uuid,jsonb) rename to commerce_legacy_mutate_cart_internal;
create function public.mutate_cart(owner_id uuid, body jsonb) returns jsonb
language plpgsql security definer set search_path=public as $$
declare c carts; receipt cart_mutations; mid uuid; entry jsonb; result jsonb; n integer; chosen_size text; tier text; b text;
  prior_ids uuid[]; added_ids uuid[]; bundle_uuid uuid:=gen_random_uuid();
begin
  if body->>'type' is distinct from 'add_bundle' then return commerce_legacy_mutate_cart_internal(owner_id,body); end if;
  c:=cart_resolve(owner_id); mid:=(body->>'mutationId')::uuid;
  if mid is null then raise exception 'invalid_mutation'; end if;
  select * into receipt from cart_mutations where session_id=owner_id and mutation_id=mid;
  if found then
    if receipt.kind<>'mutation' or receipt.request<>body then raise exception 'idempotency_conflict'; end if;
    return receipt.response;
  end if;
  if (body->>'revision') !~ '^[0-9]+$' or (body->>'revision')::integer is distinct from c.revision then raise exception 'revision_conflict'; end if;
  if cart_reprice(c.id)<>'[]'::jsonb then raise exception 'revision_conflict'; end if;
  if jsonb_typeof(body->'items') is distinct from 'array' then raise exception 'invalid_bundle'; end if;
  n:=jsonb_array_length(body->'items');
  if n not in (2,3) then raise exception 'invalid_bundle'; end if;
  b:=case n when 3 then 'gallery3' else 'duo' end;
  select coalesce(array_agg(id),'{}'::uuid[]) into prior_ids from cart_items where cart_id=c.id;
  -- cart_put_item does all ownership, variant and exact-version validation.
  for entry in select value from jsonb_array_elements(body->'items') loop
    if entry->>'quantity' is distinct from '1' or not entry ?| array['artworkVersionId','artworkId']
      or (entry ? 'bundle' and entry->>'bundle'<>b) then raise exception 'invalid_bundle'; end if;
    -- Stage retail lines through the existing resolver; a merge is rejected
    -- below and rolled back, rather than quietly taking units from another wall.
    perform cart_put_item(c.id,owner_id,entry || jsonb_build_object('bundle','none'));
  end loop;
  select coalesce(array_agg(id),'{}'::uuid[]) into added_ids from cart_items where cart_id=c.id and not(id=any(prior_ids));
  if cardinality(added_ids)<>n or (select count(distinct artwork_version_id) from cart_items where id=any(added_ids))<>n
    or (select count(distinct p.size || '/' || p.frame_tier || '/' || i.digital_addon::text)
      from cart_items i join product_variants p on p.id=i.variant_id where i.id=any(added_ids))<>1
    or exists(select 1 from cart_items i join artworks a on a.id=i.artwork_id where i.id=any(added_ids)
      and (i.quantity<>1 or a.generation_status<>'ready' or not cart_version_available(i.artwork_version_id)))
    then raise exception 'invalid_bundle'; end if;
  select p.size,p.frame_tier into chosen_size,tier from product_variants p where p.size=body->'items'->0->>'size' and p.frame=body->'items'->0->>'frame';
  if not exists(select 1 from commerce_bundle_prices where size=chosen_size and frame_tier=tier and quantity=n and enabled and approved_at<=now())
    then raise exception 'bundle_unapproved'; end if;
  if exists(select 1 from cart_items i join cart_items added on added.id=any(added_ids)
    where i.id=any(prior_ids) and i.artwork_version_id=added.artwork_version_id and i.variant_id=added.variant_id
      and i.digital_addon=added.digital_addon and i.bundle=b and i.pet_name=added.pet_name)
    then raise exception 'bundle_artwork_already_selected'; end if;
  update cart_items set bundle=b,bundle_id=bundle_uuid where id=any(added_ids);
  update carts set revision=revision+1,updated_at=now() where id=c.id;
  result:=cart_render(c.id);
  if jsonb_array_length(result->'notices')>0 then raise exception 'cart_unavailable'; end if;
  insert into cart_mutations(session_id,mutation_id,kind,request,response) values(owner_id,mid,'mutation',body,result);
  insert into analytics_events(session_id,event_name) values(owner_id,'add_to_cart'),(owner_id,'bundle_discount_applied');
  return result;
end $$;

alter function public.snapshot_checkout(uuid,jsonb) rename to commerce_foundation_snapshot_internal;
create function public.snapshot_checkout(owner_id uuid, body jsonb) returns jsonb
language plpgsql security definer set search_path=public as $$
declare c carts; cfg commerce_settings; rendered jsonb; quote jsonb; o jsonb; cs checkout_sessions;
  units integer; versions integer; production integer; preparation integer; generation integer; fees integer; costs integer; profit integer; revenue integer; cost_snapshot jsonb;
begin
  c:=cart_resolve(owner_id);
  -- Always check the original body before live configuration. Receipts must not
  -- permit a different destination to reuse a session/order at this revision.
  if exists(select 1 from cart_mutations where session_id=owner_id and mutation_id=(body->>'mutationId')::uuid and request<>body)
    then raise exception 'idempotency_conflict'; end if;
  select x.* into cs from checkout_sessions x join cart_mutations r on x.order_id=(r.response->>'id')::uuid
    where r.session_id=owner_id and r.mutation_id=(body->>'mutationId')::uuid and r.kind='checkout';
  if found then
    if cs.expected_shipping_destination is distinct from commerce_destination(body->'shippingAddress') then raise exception 'idempotency_conflict'; end if;
    o:=commerce_foundation_snapshot_internal(owner_id,body);
    return o || jsonb_build_object('checkoutAttemptId',cs.id);
  end if;
  select x.* into cs from checkout_sessions x join gallery_orders g on g.id=x.order_id
    where g.cart_id=c.id and g.cart_revision=c.revision and not g.checkout_expired;
  if found and cs.expected_shipping_destination is distinct from commerce_destination(body->'shippingAddress') then raise exception 'idempotency_conflict'; end if;
  if found then
    o:=commerce_foundation_snapshot_internal(owner_id,body);
    return o || jsonb_build_object('checkoutAttemptId',cs.id);
  end if;
  select * into strict cfg from commerce_settings for share;
  if cfg.production_approved_at is null or cfg.production_approved_at>now() or nullif(btrim(cfg.production_approved_by),'') is null
    or cfg.minimum_margin_cents is null or cfg.minimum_margin_bps is null or cfg.processor_fee_bps is null
    or cfg.processor_fee_fixed_cents is null or cfg.fraud_reserve_cents is null or cfg.generation_cost_per_version_cents is null
    or cfg.print_preparation_per_unit_cents is null or cfg.refund_reserve_cents is null then raise exception 'commerce_cost_unapproved'; end if;
  rendered:=cart_render(c.id);
  select coalesce(sum((i->>'quantity')::integer),0)::integer,count(distinct i->>'artworkVersionId')::integer into units,versions from jsonb_array_elements(rendered->'items') i;
  quote:=commerce_shipping_quote(body->'shippingAddress',(rendered->>'totalCents')::integer,units);
  o:=commerce_foundation_snapshot_internal(owner_id,body);
  if (o->>'shipping_cents')::integer is distinct from (quote->>'shippingCents')::integer then raise exception 'shipping_snapshot_mismatch'; end if;
  select sum((m->>'productionCostCents')::integer*(i->>'quantity')::integer)::integer into production
    from jsonb_array_elements(o->'procurement_snapshot') with ordinality p(m,n)
    join jsonb_array_elements(o->'items') with ordinality l(i,n) using(n);
  if production is null then raise exception 'commerce_cost_unknown'; end if;
  preparation:=units*cfg.print_preparation_per_unit_cents; generation:=versions*cfg.generation_cost_per_version_cents;
  revenue:=(o->>'amount_cents')::integer;
  fees:=ceil(revenue::numeric*cfg.processor_fee_bps/10000)::integer+cfg.processor_fee_fixed_cents;
  costs:=production+(quote->>'supplierShippingCostCents')::integer+preparation+generation+fees+cfg.fraud_reserve_cents+cfg.refund_reserve_cents;
  profit:=revenue-costs;
  if profit<cfg.minimum_margin_cents or profit::bigint*10000<revenue::bigint*cfg.minimum_margin_bps then raise exception 'commerce_margin_insufficient'; end if;
  cost_snapshot:=jsonb_build_object('currency','usd','productionCostCents',production,'supplierShippingCostCents',quote->'supplierShippingCostCents',
    'printPreparationCostCents',preparation,'generationCostCents',generation,'processorFeeCents',fees,
    'fraudReserveCents',cfg.fraud_reserve_cents,'refundReserveCents',cfg.refund_reserve_cents,
    'totalCostCents',costs,'marginCents',profit,'revenueCents',revenue,'settings',to_jsonb(cfg)-array['allowed_states','excluded_zip_prefixes','shipping_brackets']);
  insert into checkout_sessions(id,order_id,expected_shipping_destination,shipping_policy_snapshot,commerce_cost_snapshot,product_snapshot)
    values((body->>'mutationId')::uuid,(o->>'id')::uuid,quote->'destination',quote->'policy',cost_snapshot,
      (select jsonb_agg(jsonb_build_object('lineNumber',i.n,'orderItemId',i.item->>'id',
        'mapping',to_jsonb(m),'variant',to_jsonb(p)) order by i.n)
       from jsonb_array_elements(o->'items') with ordinality i(item,n)
       join product_variants p on p.id::text=i.item->>'variantId'
       join artelo_variant_mappings m on m.product_variant_id=p.id and m.supplier_product_id=i.item->>'supplierProductId')) returning * into cs;
  -- Reuse the reservation ledger and its existing cost_events projection. Legacy
  -- numeric fields are deliberately zero; only explicit USD cents are meaningful.
  insert into cost_reservations(id,kind,reserved_cost,reserved_cost_cents,cost_currency,provider_usage)
    values(cs.id,'commerce',0,costs,'usd',jsonb_build_object('order_id',o->>'id','cost_basis','approved-commerce-snapshot'));
  insert into print_fulfillment_audit(order_id,actor,action) values(cs.order_id,'commerce','checkout_snapshotted');
  return o || jsonb_build_object('checkoutAttemptId',cs.id);
end $$;

create function public.commerce_store_checkout_params(order_uuid uuid, params jsonb) returns jsonb
language plpgsql security definer set search_path=public as $$
declare cs checkout_sessions; o gallery_orders; subtotal bigint; shipping integer;
begin
  perform pg_advisory_xact_lock(610125);
  select * into strict cs from checkout_sessions where order_id=order_uuid for update;
  select * into strict o from gallery_orders where id=order_uuid for update;
  if cs.request_params is not null then
    if cs.request_params<>params then raise exception 'checkout_params_immutable'; end if;
    return jsonb_build_object('checkoutAttemptId',cs.id,'requestParams',cs.request_params);
  end if;
  if o.status<>'pending' or o.checkout_expired or jsonb_typeof(params) is distinct from 'object'
    or params->>'mode' is distinct from 'payment' or params->'metadata'->>'orderId' is distinct from order_uuid::text
    or params ? 'discounts' or coalesce((params->>'allow_promotion_codes')::boolean,false)
    or jsonb_typeof(params->'line_items') is distinct from 'array' or jsonb_array_length(params->'line_items')=0
    then raise exception 'checkout_params_invalid'; end if;
  if exists(select 1 from jsonb_array_elements(params->'line_items') i where i->'price_data'->>'currency' is distinct from 'usd'
    or (i->>'quantity') is null or (i->>'quantity') !~ '^[1-9][0-9]*$'
    or (i->'price_data'->>'unit_amount') is null or (i->'price_data'->>'unit_amount') !~ '^[0-9]+$')
    then raise exception 'checkout_params_invalid'; end if;
  select sum((i->>'quantity')::bigint*(i->'price_data'->>'unit_amount')::bigint) into subtotal from jsonb_array_elements(params->'line_items') i;
  shipping:=(params->'shipping_options'->0->'shipping_rate_data'->'fixed_amount'->>'amount')::integer;
  if subtotal is distinct from o.total_cents::bigint or shipping is distinct from o.shipping_cents
    or jsonb_array_length(params->'shipping_options')<>1
    or params->'shipping_options'->0->'shipping_rate_data'->'fixed_amount'->>'currency' is distinct from 'usd'
    then raise exception 'checkout_params_invalid'; end if;
  update checkout_sessions set request_params=params where order_id=order_uuid;
  insert into print_fulfillment_audit(order_id,actor,action) values(order_uuid,'commerce','checkout_params_stored');
  return jsonb_build_object('checkoutAttemptId',cs.id,'requestParams',params);
end $$;
create function public.commerce_bind_checkout(order_uuid uuid, stripe_id text, params jsonb) returns jsonb
language plpgsql security definer set search_path=public as $$
declare cs checkout_sessions; o gallery_orders;
begin
  perform pg_advisory_xact_lock(610125);
  if stripe_id is null or stripe_id not like 'cs_%' then raise exception 'checkout_binding_invalid'; end if;
  perform commerce_store_checkout_params(order_uuid,params);
  select * into strict cs from checkout_sessions where order_id=order_uuid for update;
  select * into strict o from gallery_orders where id=order_uuid for update;
  if cs.stripe_session_id is not null then
    if cs.stripe_session_id<>stripe_id then raise exception 'checkout_binding_immutable'; end if;
    return jsonb_build_object('checkoutAttemptId',cs.id,'orderId',order_uuid,'stripeSessionId',stripe_id);
  end if;
  if o.status<>'pending' or o.checkout_expired then raise exception 'checkout_binding_invalid'; end if;
  update checkout_sessions set stripe_session_id=stripe_id where order_id=order_uuid;
  update gallery_orders set stripe_session_id=stripe_id where id=order_uuid;
  insert into print_fulfillment_audit(order_id,actor,action) values(order_uuid,'commerce','checkout_bound');
  return jsonb_build_object('checkoutAttemptId',cs.id,'orderId',order_uuid,'stripeSessionId',stripe_id);
end $$;

create function public.commerce_receive_webhook(external_id text,event_kind text,live boolean,hash text,envelope jsonb,integration text default 'goodcompany') returns uuid
language plpgsql security definer set search_path=public as $$
declare event webhook_events; sanitized jsonb;
begin
  if nullif(btrim(external_id),'') is null or nullif(btrim(event_kind),'') is null or live is null or hash is null
    or hash !~ '^[a-f0-9]{64}$' or jsonb_typeof(envelope) is distinct from 'object' or nullif(btrim(integration),'') is null
    then raise exception 'invalid_webhook_envelope'; end if;
  -- Deliberately do not persist raw Stripe objects or arbitrary metadata/PII.
  select coalesce(jsonb_object_agg(key,value),'{}') into sanitized from jsonb_each(envelope)
    where key in ('orderId','sessionId','paymentStatus','totalCents','merchandiseCents','shippingCents','taxCents','discountCents',
      'currency','paymentIntentId','shippingAddress','email','riskHold','refundId','amountCents','status','createdAt','requestId','disputeId');
  if exists(select 1 from jsonb_each(sanitized) e where e.key<>'shippingAddress' and jsonb_typeof(e.value) not in ('string','number','boolean','null'))
    then raise exception 'invalid_webhook_envelope'; end if;
  if sanitized ? 'shippingAddress' then
    if jsonb_typeof(sanitized->'shippingAddress') is distinct from 'object' then raise exception 'invalid_webhook_envelope'; end if;
    sanitized:=jsonb_set(sanitized,'{shippingAddress}',(select coalesce(jsonb_object_agg(key,value),'{}') from jsonb_each(sanitized->'shippingAddress')
      where key in ('country','state','postalCode','line1','line2','city','name')));
    if exists(select 1 from jsonb_each(sanitized->'shippingAddress') e where jsonb_typeof(e.value) not in ('string','null'))
      then raise exception 'invalid_webhook_envelope'; end if;
    if exists(select 1 from jsonb_each_text(sanitized->'shippingAddress') e where length(e.value)>1000)
      then raise exception 'invalid_webhook_envelope'; end if;
  end if;
  insert into webhook_events(provider,integration_key,external_event_id,event_type,livemode,payload,payload_sha256,signature_verified_at,signature_verifier,order_id)
    values('stripe',integration,external_id,event_kind,live,sanitized,hash,now(),'server-verified-stripe',
      (select id from gallery_orders where id=(sanitized->>'orderId')::uuid))
    on conflict(provider,integration_key,livemode,external_event_id) do nothing returning * into event;
  if not found then
    select * into strict event from webhook_events where provider='stripe' and integration_key=integration and livemode=live and external_event_id=external_id;
    -- A repeated signed event can retrieve a newer Stripe object. Keep the first
    -- immutable normalized envelope; deduplicate on exact original byte hash.
    if event.payload_sha256<>hash or event.event_type<>event_kind then raise exception 'webhook_hash_conflict'; end if;
  end if;
  return event.id;
end $$;

create function public.commerce_hold(order_uuid uuid, why text) returns void language plpgsql security definer set search_path=public as $$
declare changed boolean;
begin
  update print_fulfillments set manual_hold=true,status=case when supplier_order_id is null then 'held' else status end
    where order_id=order_uuid and (not manual_hold or (supplier_order_id is null and status<>'held'));
  changed:=found;
  update checkout_sessions set fulfillment_status='held' where order_id=order_uuid;
  if changed then insert into print_fulfillment_audit(order_id,actor,action,reason) values(order_uuid,'stripe','commerce_hold',why); end if;
end $$;
create function public.commerce_refresh_payment(order_uuid uuid) returns void language plpgsql security definer set search_path=public as $$
declare p payments; refunded integer; next_status text;
begin
  select * into strict p from payments where order_id=order_uuid for update;
  select coalesce(sum(amount_cents) filter(where status='succeeded'),0)::integer into refunded from refunds where order_id=order_uuid;
  if refunded>p.settled_cents then raise exception 'refund_exceeds_payment'; end if;
  next_status:=case when exists(select 1 from jsonb_each(p.disputes) d where d.value->>'status' not in ('won','warning_closed')) then 'disputed'
    when refunded=p.settled_cents then 'refunded' when refunded>0 then 'partially_refunded' else 'paid' end;
  update payments set refunded_cents=refunded,status=next_status where order_id=order_uuid;
  update checkout_sessions set payment_status=next_status where order_id=order_uuid;
  if p.status<>next_status then insert into print_fulfillment_audit(order_id,actor,action,reason) values(order_uuid,'stripe','payment_status',next_status); end if;
end $$;

create function public.commerce_process_webhook(event_uuid uuid) returns jsonb
language plpgsql security definer set search_path=public as $$
declare e webhook_events; v jsonb; cs checkout_sessions; o gallery_orders; p payments; r refunds;
  dest jsonb; address jsonb; shipping_review_needed boolean; margin_review_needed boolean; email_review_needed boolean;
  tax integer; total integer; shipping integer; merch integer; fee integer; cfg jsonb; next_refund text; stamp timestamptz; dispute jsonb; held boolean;
begin
  -- Same lock order as cart settlement and admin RPCs avoids cross-path deadlocks.
  perform pg_advisory_xact_lock(610125);
  select * into strict e from webhook_events where id=event_uuid for update;
  if e.status='processed' then return jsonb_build_object('ok',true,'duplicate',true); end if;
  update webhook_events set attempts=attempts+1,status='processing',last_error=null where id=e.id;
  begin
    if e.provider<>'stripe' then raise exception 'webhook_provider_invalid'; end if;
    v:=e.payload;
    if e.event_type in ('checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.async_payment_failed','checkout.session.expired') then
      select * into cs from checkout_sessions where order_id=(v->>'orderId')::uuid for update;
      if not found or cs.stripe_session_id is null or cs.stripe_session_id is distinct from v->>'sessionId' then raise exception 'payment_binding_mismatch'; end if;
      select * into strict o from gallery_orders where id=cs.order_id for update;
      if o.stripe_session_id is distinct from cs.stripe_session_id then raise exception 'payment_binding_mismatch'; end if;
      if e.event_type in ('checkout.session.expired','checkout.session.async_payment_failed') then
        if o.status<>'paid' then
          update checkout_sessions set payment_status=case when e.event_type='checkout.session.expired' then 'canceled' else 'failed' end where order_id=o.id;
          if e.event_type='checkout.session.expired' then update gallery_orders set checkout_expired=true where id=o.id; end if;
          if cs.payment_status is distinct from (case when e.event_type='checkout.session.expired' then 'canceled' else 'failed' end) then
            insert into print_fulfillment_audit(order_id,actor,action,reason) values(o.id,'stripe','payment_status',
              case when e.event_type='checkout.session.expired' then 'canceled' else 'failed' end);
          end if;
        end if;
      elsif v->>'paymentStatus'='paid' then
        if v->>'currency' is distinct from 'usd' or v->>'paymentIntentId' is null or v->>'paymentIntentId' not like 'pi_%'
          or exists(select 1 from unnest(array['totalCents','merchandiseCents','shippingCents','taxCents','discountCents']) k
            where v->>k is null or v->>k !~ '^[0-9]+$') then raise exception 'payment_mismatch'; end if;
        total:=(v->>'totalCents')::integer; merch:=(v->>'merchandiseCents')::integer; shipping:=(v->>'shippingCents')::integer; tax:=(v->>'taxCents')::integer;
        if merch is distinct from o.total_cents or shipping is distinct from o.shipping_cents
          or total::bigint<>merch::bigint+shipping+tax or (v->>'discountCents')::integer<>0 then raise exception 'payment_mismatch'; end if;
        address:=commerce_shipping_address(v->'shippingAddress');
        shipping_review_needed:=false;
        begin
          perform commerce_validated_shipping_address(v->'shippingAddress');
          dest:=commerce_destination(v->'shippingAddress');
          shipping_review_needed:=dest is distinct from cs.expected_shipping_destination
            or not (dest->>'state' in (select jsonb_array_elements_text(cs.shipping_policy_snapshot->'allowedStates')))
            or exists(select 1 from jsonb_array_elements_text(cs.shipping_policy_snapshot->'excludedZipPrefixes') z where left(dest->>'postalCode',length(z))=z);
        exception when others then
          shipping_review_needed:=true;
        end;
        -- Fee reserve must cover processor fees on Stripe's actual tax-inclusive
        -- amount too. Excess fees consume margin, never supplier/tax revenue.
        -- Settled money must be recorded; insufficient margin holds for review.
        cfg:=cs.commerce_cost_snapshot->'settings';
        fee:=ceil(total::numeric*(cfg->>'processor_fee_bps')::integer/10000)::integer+(cfg->>'processor_fee_fixed_cents')::integer;
        margin_review_needed:=(cs.commerce_cost_snapshot->>'marginCents')::integer-fee+(cs.commerce_cost_snapshot->>'processorFeeCents')::integer<(cfg->>'minimum_margin_cents')::integer
          or ((cs.commerce_cost_snapshot->>'marginCents')::bigint-fee+(cs.commerce_cost_snapshot->>'processorFeeCents')::integer)*10000
            <(cs.commerce_cost_snapshot->>'revenueCents')::bigint*(cfg->>'minimum_margin_bps')::integer;
        select * into p from payments where order_id=o.id for update;
        if found then
          if p.payment_intent_id<>v->>'paymentIntentId' or p.settled_cents<>total or p.tax_cents<>tax
            or p.integration_key<>e.integration_key or p.livemode<>e.livemode then raise exception 'payment_mismatch'; end if;
        else
          perform record_print_payment(o.id,cs.stripe_session_id,total,merch,'usd',
            address,e.livemode);
          insert into payments(order_id,payment_intent_id,integration_key,livemode,currency,settled_cents,merchandise_cents,shipping_cents,tax_cents)
            values(o.id,v->>'paymentIntentId',e.integration_key,e.livemode,'usd',total,merch,shipping,tax);
          update checkout_sessions set payment_status='paid',tax_status='verified',fulfillment_status='preparing' where order_id=o.id;
          insert into print_fulfillment_audit(order_id,actor,action) values(o.id,'stripe','commerce_payment_paid');
          insert into analytics_events(session_id,event_name,amount_cents) values(o.session_id,'checkout_completed',total);
          -- Unavailable/invalid contact data must not undo financial settlement.
          -- Never fabricate a recipient or include contact data in review logs.
          email_review_needed:=jsonb_typeof(v->'email') is distinct from 'string'
            or nullif(v->>'email','') is null or length(v->>'email') not between 3 and 254
            or v->>'email' !~ '^[^[:space:]@]+@[^[:space:]@]+$' or v->>'email' ~ '[[:cntrl:]]';
          if not email_review_needed then
            insert into order_email_outbox(order_id,kind,recipient) values(o.id,'confirmation',v->>'email') on conflict(order_id,kind) do nothing;
          else
            insert into print_fulfillment_audit(order_id,actor,action) values(o.id,'stripe','confirmation_email_missing');
          end if;
          if margin_review_needed then
            insert into print_fulfillment_audit(order_id,actor,action) values(o.id,'stripe','margin_review');
          end if;
          -- Settlement events are not new Radar observations. Never replay the
          -- default hold or an already reviewed risk after operator release.
          held:=coalesce((v->>'riskHold')::boolean,false) or shipping_review_needed or margin_review_needed or email_review_needed;
          update checkout_sessions set risk_hold=held,shipping_review=shipping_review_needed where order_id=o.id;
          if held or not coalesce((cfg->>'auto_preparation_enabled')::boolean,false) then
            perform commerce_hold(o.id,case when shipping_review_needed then 'shipping_review'
              when margin_review_needed then 'margin_review' when email_review_needed then 'confirmation_email_missing'
              when held then 'risk_review' else 'automatic_preparation_disabled' end);
          end if;
        end if;
      end if;
    elsif e.event_type in ('refund.created','refund.updated','refund.failed','charge.refund.updated','charge.refunded') then
      select * into p from payments where payment_intent_id=v->>'paymentIntentId' for update;
      if not found then raise exception 'refund_payment_not_found'; end if;
      if p.integration_key<>e.integration_key or p.livemode<>e.livemode or v->>'currency' is distinct from p.currency
        or nullif(v->>'refundId','') is null or v->>'amountCents' is null or v->>'amountCents' !~ '^[1-9][0-9]*$'
        or v->>'status' is null or v->>'status' not in ('pending','requires_action','succeeded','failed','canceled') or v->>'createdAt' is null
        then raise exception 'refund_mismatch'; end if;
      next_refund:=v->>'status'; stamp:=(v->>'createdAt')::timestamptz;
      select * into r from refunds where external_id=v->>'refundId' or (v ? 'requestId' and request_uuid=(v->>'requestId')::uuid) for update;
      if found then
        if r.order_id<>p.order_id or r.amount_cents<>(v->>'amountCents')::integer or (r.external_id is not null and r.external_id<>v->>'refundId') then raise exception 'refund_mismatch'; end if;
        -- Terminal succeeded cannot be undone by an older pending/failed event.
        if r.status='succeeded' or (r.stripe_created_at>stamp) or (r.status in ('failed','canceled') and next_refund in ('pending','requires_action')) then next_refund:=r.status; end if;
        update refunds set external_id=v->>'refundId',status=next_refund,stripe_created_at=greatest(stamp,stripe_created_at) where id=r.id;
      else
        insert into refunds(order_id,external_id,amount_cents,status,stripe_created_at) values(p.order_id,v->>'refundId',(v->>'amountCents')::integer,next_refund,stamp);
      end if;
      if (select coalesce(sum(amount_cents),0) from refunds where order_id=p.order_id and status in ('requested','pending','requires_action','succeeded'))>p.settled_cents then raise exception 'refund_exceeds_payment'; end if;
      if next_refund='succeeded' and r.status is distinct from 'succeeded' then
        insert into analytics_events(session_id,event_name,amount_cents) select session_id,'refund',(v->>'amountCents')::integer from gallery_orders where id=p.order_id;
      end if;
      if r.status is distinct from next_refund then insert into print_fulfillment_audit(order_id,actor,action,reason) values(p.order_id,'stripe','refund_status',next_refund); end if;
      perform commerce_refresh_payment(p.order_id); perform commerce_hold(p.order_id,'refund_review');
    elsif e.event_type in ('charge.dispute.created','charge.dispute.updated','charge.dispute.closed') then
      select * into p from payments where payment_intent_id=v->>'paymentIntentId' for update;
      if not found then raise exception 'dispute_payment_not_found'; end if;
      if p.integration_key<>e.integration_key or p.livemode<>e.livemode or v->>'currency' is distinct from p.currency
        or nullif(v->>'disputeId','') is null or v->>'status' is null
        or v->>'status' not in ('warning_needs_response','warning_under_review','warning_closed','needs_response','under_review','won','lost')
        or v->>'amountCents' is null or v->>'amountCents' !~ '^[1-9][0-9]*$' or (v->>'amountCents')::integer>p.settled_cents then raise exception 'dispute_mismatch'; end if;
      dispute:=p.disputes->(v->>'disputeId');
      if dispute is null or dispute->>'status' not in ('won','lost','warning_closed') then
        update payments set disputes=jsonb_set(disputes,array[v->>'disputeId'],jsonb_build_object('status',v->>'status','amountCents',(v->>'amountCents')::integer)) where order_id=p.order_id;
        insert into print_fulfillment_audit(order_id,actor,action,reason) values(p.order_id,'stripe','dispute_status',v->>'status');
      end if;
      perform commerce_refresh_payment(p.order_id); perform commerce_hold(p.order_id,'dispute_review');
    end if;
    update webhook_events set status='processed',processed_at=now(),lease_token=null,lease_until=null where id=e.id;
    return jsonb_build_object('ok',true,'ignored',e.event_type not in ('checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.async_payment_failed','checkout.session.expired','refund.created','refund.updated','refund.failed','charge.refund.updated','charge.refunded','charge.dispute.created','charge.dispute.updated','charge.dispute.closed'));
  exception when others then
    -- Do not leak SQLERRM: casts/constraints can contain addresses or email.
    update webhook_events set status='failed',last_error='commerce_processing_failed:' || sqlstate,next_attempt_at=now()+interval '1 minute',lease_token=null,lease_until=null where id=e.id;
    return jsonb_build_object('ok',false,'error','commerce_processing_failed','eventId',e.id);
  end;
end $$;

create function public.commerce_admin_action(order_uuid uuid,actor text,action text,reason text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare f print_fulfillments; p payments; cs checkout_sessions;
begin
  perform pg_advisory_xact_lock(610125);
  if actor is null or actor !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or nullif(btrim(reason),'') is null or length(reason)>1000 then raise exception 'admin_justification_required'; end if;
  -- Actor is an externally authorized administrator UUID, never client input.
  select * into strict p from payments where order_id=order_uuid for update;
  select * into strict cs from checkout_sessions where order_id=order_uuid for update;
  select * into strict f from print_fulfillments where order_id=order_uuid for update;
  if action='release' then
    if cs.shipping_review then raise exception 'shipping_review_unresolved'; end if;
    if f.supplier_order_id is not null or f.submission_started or f.status in ('submitting','submitted','supplier_review') or f.lease_until>now()
      or exists(select 1 from print_preparation_jobs where order_id=order_uuid and lease_until>now()) then raise exception 'fulfillment_already_claimed'; end if;
    if p.status<>'paid' or exists(select 1 from refunds where order_id=order_uuid and status in ('requested','pending','requires_action'))
      then raise exception 'payment_unresolved'; end if;
    update checkout_sessions set risk_hold=false,fulfillment_status='preparing' where order_id=order_uuid;
    update print_fulfillments set manual_hold=false,status='preparing',error_message=null where order_id=order_uuid;
  elsif action='hold' then
    -- Holding never restarts or obscures an already submitted supplier order.
    perform commerce_hold(order_uuid,reason);
  else raise exception 'invalid_admin_action'; end if;
  insert into print_fulfillment_audit(order_id,actor,action,reason) values(order_uuid,actor,'commerce_' || action,reason);
  return jsonb_build_object('orderId',order_uuid,'fulfillmentStatus',case action when 'hold' then 'held' else 'preparing' end);
end $$;
-- Manual reconciliation only: attest the FULL actual Stripe address, not a
-- replacement destination. Ineligible/incomplete actual addresses stay held
-- for refund/recheckout; correcting a paid destination is intentionally absent.
create function public.commerce_resolve_shipping(order_uuid uuid,actor text,reason text,destination jsonb) returns jsonb
language plpgsql security definer set search_path=public as $$
declare cs checkout_sessions; p payments; f print_fulfillments; o gallery_orders;
  dest jsonb; address jsonb; units integer; hits integer; expense integer; charged integer; receipt jsonb;
begin
  perform pg_advisory_xact_lock(610125);
  if actor is null or actor !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or nullif(btrim(reason),'') is null or length(reason)>1000 then raise exception 'admin_justification_required'; end if;
  select * into strict p from payments where order_id=order_uuid for update;
  select * into strict cs from checkout_sessions where order_id=order_uuid for update;
  select * into strict f from print_fulfillments where order_id=order_uuid for update;
  select * into strict o from gallery_orders where id=order_uuid for update;
  if p.status<>'paid' or exists(select 1 from refunds where order_id=order_uuid and status in ('requested','pending','requires_action'))
    then raise exception 'payment_unresolved'; end if;
  if f.supplier_order_id is not null or f.submission_started or f.status in ('submitting','submitted','supplier_review') or f.lease_until>now()
    or exists(select 1 from print_preparation_jobs where order_id=order_uuid and lease_until>now())
    then raise exception 'fulfillment_already_claimed'; end if;
  address:=commerce_validated_shipping_address(destination);
  dest:=commerce_destination(destination);
  if address is distinct from f.shipping_address then raise exception 'shipping_address_mismatch'; end if;
  if not (dest->>'state' in (select jsonb_array_elements_text(cs.shipping_policy_snapshot->'allowedStates')))
    or exists(select 1 from jsonb_array_elements_text(cs.shipping_policy_snapshot->'excludedZipPrefixes') z
      where left(dest->>'postalCode',length(z))=z) then raise exception 'shipping_destination_ineligible'; end if;
  select sum((i->>'quantity')::integer)::integer into units from jsonb_array_elements(o.items) i;
  select count(*)::integer,min((b->>'costCents')::integer) into hits,expense
    from jsonb_array_elements(cs.shipping_policy_snapshot->'brackets') b
    where units between (b->>'minUnits')::integer and (b->>'maxUnits')::integer;
  charged:=case when p.merchandise_cents>=(cs.shipping_policy_snapshot->>'freeShippingThresholdCents')::integer then 0
    else (cs.shipping_policy_snapshot->>'standardShippingCents')::integer end;
  if hits<>1 or expense is distinct from (cs.commerce_cost_snapshot->>'supplierShippingCostCents')::integer
    or charged is distinct from p.shipping_cents or charged is distinct from o.shipping_cents
    then raise exception 'shipping_snapshot_mismatch'; end if;
  if not cs.shipping_review then
    if cs.shipping_review_receipt->'destination' is distinct from dest then raise exception 'shipping_review_not_pending'; end if;
    return jsonb_build_object('orderId',order_uuid,'shippingReview',false,'fulfillmentStatus',cs.fulfillment_status);
  end if;
  receipt:=jsonb_build_object('destination',dest,'units',units,'shippingCents',charged,
    'supplierShippingCostCents',expense,'actor',actor,'reason',reason,'reviewedAt',now());
  update checkout_sessions set shipping_review=false,shipping_review_receipt=receipt where order_id=order_uuid;
  perform commerce_hold(order_uuid,'shipping_review_approved_requires_release');
  insert into print_fulfillment_audit(order_id,actor,action,reason) values(order_uuid,actor,'commerce_shipping_resolved',reason);
  return jsonb_build_object('orderId',order_uuid,'shippingReview',false,'fulfillmentStatus','held');
end $$;
create function public.commerce_prepare_refund(order_uuid uuid,actor text,request_uuid uuid,amount_cents integer,reason text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare p payments; r refunds;
begin
  perform pg_advisory_xact_lock(610125);
  if actor is null or actor !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or request_uuid is null or amount_cents is null or amount_cents<=0 or nullif(btrim(reason),'') is null or length(reason)>1000 then raise exception 'invalid_refund_request'; end if;
  select * into strict p from payments where order_id=order_uuid for update;
  select * into r from refunds where refunds.request_uuid=commerce_prepare_refund.request_uuid for update;
  if found then
    if r.order_id<>order_uuid or r.actor<>actor or r.amount_cents<>amount_cents or r.reason<>reason then raise exception 'idempotency_conflict'; end if;
  else
    if p.status='disputed' then raise exception 'payment_unresolved'; end if;
    if amount_cents+(select coalesce(sum(rf.amount_cents),0) from refunds rf where rf.order_id=order_uuid and rf.status in ('requested','pending','requires_action','succeeded'))>p.settled_cents then raise exception 'refund_exceeds_payment'; end if;
    insert into refunds(order_id,request_uuid,actor,reason,amount_cents) values(order_uuid,request_uuid,actor,reason,amount_cents) returning * into r;
    insert into print_fulfillment_audit(order_id,actor,action,reason) values(order_uuid,actor,'commerce_refund_requested',reason);
    perform commerce_hold(order_uuid,'refund_requested');
  end if;
  return jsonb_build_object('requestId',r.request_uuid,'paymentIntentId',p.payment_intent_id,'amountCents',r.amount_cents,'currency',p.currency,
    'status',r.status,'refundId',r.external_id,'idempotencyKey','commerce-refund-' || r.request_uuid::text);
end $$;

-- Nonfinancial provider-response binding. Ingress MUST validate Stripe's
-- returned ID, amount, currency and intent against the reservation first.
create function public.commerce_bind_refund(order_uuid uuid,request_uuid uuid,external_id text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare r refunds;
begin
  perform pg_advisory_xact_lock(610125);
  if request_uuid is null or external_id is null or external_id !~ '^re_[A-Za-z0-9_]+$' or length(external_id)>255
    then raise exception 'refund_binding_invalid'; end if;
  select * into r from refunds where refunds.request_uuid=commerce_bind_refund.request_uuid for update;
  if not found or r.order_id is distinct from order_uuid then raise exception 'refund_reservation_mismatch'; end if;
  if r.external_id is not null and r.external_id<>external_id then raise exception 'refund_binding_immutable'; end if;
  if exists(select 1 from refunds rf where rf.external_id=commerce_bind_refund.external_id and rf.id<>r.id)
    then raise exception 'refund_binding_conflict'; end if;
  if r.external_id is null then
    update refunds set external_id=commerce_bind_refund.external_id where id=r.id;
    insert into print_fulfillment_audit(order_id,actor,action) values(order_uuid,r.actor,'commerce_refund_bound');
  end if;
  return jsonb_build_object('requestId',r.request_uuid,'refundId',external_id,'status',r.status);
end $$;

-- Preserve the Phase 2 admin RPC signature, but remove its payment bypass.
alter function public.print_admin_action(uuid,uuid,text,text,text) rename to commerce_legacy_print_admin_internal;
create function public.print_admin_action(order_uuid uuid, job_uuid uuid, admin_actor text, action text, justification text)
returns void language plpgsql security definer set search_path=public as $$
declare cs checkout_sessions; p payments;
begin
  perform pg_advisory_xact_lock(610125);
  if admin_actor is null or admin_actor !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or nullif(btrim(justification),'') is null or length(justification)>1000 then raise exception 'admin_justification_required'; end if;
  select * into cs from checkout_sessions where order_id=order_uuid for update;
  if action='hold' then
    if found then perform commerce_admin_action(order_uuid,admin_actor,action,justification);
    else
      perform commerce_hold(order_uuid,justification);
      insert into print_fulfillment_audit(order_id,job_id,actor,action,reason)
        values(order_uuid,job_uuid,admin_actor,'hold',justification);
    end if;
    return;
  end if;
  if action not in ('approve','retry','release','retry-supplier') then raise exception 'invalid_review_action'; end if;
  select * into p from payments where order_id=order_uuid for update;
  if not found or p.status<>'paid' or exists(select 1 from refunds where order_id=order_uuid and status in ('requested','pending','requires_action'))
    or (action<>'release' and (cs.risk_hold or cs.shipping_review)) then raise exception 'payment_unresolved'; end if;
  if action='release' then perform commerce_admin_action(order_uuid,admin_actor,action,justification);
  else perform commerce_legacy_print_admin_internal(order_uuid,job_uuid,admin_actor,action,justification); end if;
end $$;

-- Workers still update the Phase 2 table. Project their actual state into the
-- commerce record rather than leaving customer-visible fulfillment frozen.
create function public.commerce_sync_fulfillment() returns trigger language plpgsql security definer set search_path=public as $$
begin
  update checkout_sessions set fulfillment_status=case
    when new.supplier_status='Delivered' then 'delivered'
    when new.supplier_status in ('Canceled','Ignored') then 'canceled'
    when new.manual_hold then 'held'
    when new.supplier_status in ('Shipped','InTransit') then 'shipped'
    when new.supplier_status in ('Printing','InProduction','Processing') then 'in_production'
    else new.status end where order_id=new.order_id;
  return new;
end $$;
create trigger commerce_fulfillment_projection after insert or update on print_fulfillments
for each row execute function commerce_sync_fulfillment();

-- Prevent customer SELECT-* from exposing the existing 007 procurement costs.
-- orders retains its existing service projection shape; HTTP must curate orders.
revoke select on public.gallery_orders,public.orders,public.order_items from authenticated;
revoke select(generation_cost) on public.artworks,public.artwork_versions from authenticated;
revoke select on public.shipments from authenticated;
do $$ declare cols text; begin
  select string_agg(quote_ident(attname),',' order by attnum) into cols from pg_attribute
    where attrelid='public.gallery_orders'::regclass and attnum>0 and not attisdropped and attname not in ('procurement_snapshot','items');
  execute 'grant select(' || cols || ') on public.gallery_orders to authenticated';
  select string_agg(quote_ident(attname),',' order by attnum) into cols from pg_attribute
    where attrelid='public.shipments'::regclass and attnum>0 and not attisdropped
      and attname not in ('shipping_cost_cents','shipping_cost_currency');
  execute 'grant select(' || cols || ') on public.shipments to authenticated';
end $$;

do $$ declare tbl text; f record; begin
  foreach tbl in array array['commerce_settings','commerce_bundle_prices','checkout_sessions','payments','refunds','order_email_outbox'] loop
    execute format('alter table public.%I enable row level security',tbl);
    execute format('revoke all on public.%I from public,anon,authenticated',tbl);
    execute format('grant all on public.%I to service_role',tbl);
  end loop;
  -- Only the supported public entry points get service EXECUTE. Renamed legacy
  -- functions and helper trigger/render functions cannot bypass the gates.
  for f in select oid::regprocedure signature,proname from pg_proc where pronamespace='public'::regnamespace
    and (proname like 'commerce_%' or proname in ('cart_render','cart_reprice','mutate_cart','snapshot_checkout','print_admin_action')) loop
    execute format('revoke all on function %s from public,anon,authenticated,service_role',f.signature);
    if f.proname in ('commerce_cart_render','commerce_shipping_quote','mutate_cart','snapshot_checkout',
      'commerce_store_checkout_params','commerce_bind_checkout','commerce_receive_webhook','commerce_process_webhook','commerce_admin_action','commerce_resolve_shipping','commerce_prepare_refund','commerce_bind_refund','print_admin_action') then
      execute format('grant execute on function %s to service_role',f.signature);
    end if;
  end loop;
end $$;
-- Legacy settlement/admin RPCs would otherwise bypass commerce validation.
revoke execute on function public.record_gallery_payment,public.record_print_payment,
  public.foundation_snapshot_checkout_internal from service_role;
-- The legacy expiry RPC checks ownership and exact binding, and cannot settle a
-- payment or modify a paid order. Server-verified expiry retries need this seam.
grant execute on function public.expire_cart_checkout to service_role;
revoke all on public.bundle_rules from public,anon,authenticated;
grant select on public.bundle_rules to service_role;
comment on table public.checkout_sessions is 'Immutable preflight destination/policy/costs and Stripe creation params; dynamic payment/fulfillment state is separate from immutable paid gallery_orders. Tax pending until authoritative paid Session. Store params BEFORE Stripe create; use attempt ID for create idempotency.';
comment on function public.commerce_receive_webhook is 'Signature trust seam: service ingress verifies raw Stripe signature and hashes exact bytes BEFORE RPC; envelope must be derived from retrieved authoritative Stripe objects, never metadata totals/browser JSON. Only sanitized allowlisted fields persist. Integration and livemode scope replay.';
comment on table public.order_email_outbox is 'Queued confirmation intents only; no delivery worker or sent state implemented in Phase 3 SQL.';
comment on column public.checkout_sessions.product_snapshot is 'Immutable per-line full verified supplier mapping (product_info, exact frame/mat/canvas geometry and evidence) plus product variant. Internal only; fulfillment must retain its existing mapping verification gate.';
comment on column public.checkout_sessions.expected_shipping_destination is 'Immutable preflight. Actual destination mismatch (including ZIP+4), invalidity or ineligibility never reverses valid financial settlement: paid order retains actual address, cart removal and confirmation intent, but shipping_review and risk_hold block manufacture.';
comment on function public.commerce_resolve_shipping is 'Service-only manual reconciliation; externally authorized actor UUID and reason plus FULL actual address (country,state,postalCode,line1,line2,city,name). Must normalize identically to print_fulfillments shipping_address and pass immutable policy/bracket/charged-shipping checks. No address correction, fees or paid snapshot mutation. Clears shipping_review only; separate manual release required. Protected order administration implements reconciliation and separate release; see docs/phase-3-report.md and README.md.';
comment on function public.commerce_bind_refund is 'Service-only nonfinancial binding of validated authoritative Stripe refund response to reserved request. Caller validates ID/amount/currency/intent first; only webhook settles financial state. For ambiguous retries beyond Stripe idempotency retention, caller must reconcile by reservation created_at and Stripe metadata lookup before creating another refund.';
comment on table public.commerce_bundle_prices is 'Proposals require approved all-variant costs and conservative shipping/fee margin checks before enabling. Optional explicit trusted-admin override never bypasses checkout margin validation. Authorized external promotions are not implemented; Checkout discounts/promotion codes remain forbidden.';
commit;