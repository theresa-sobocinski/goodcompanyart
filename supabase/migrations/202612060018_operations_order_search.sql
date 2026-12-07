-- Read-only, service-only order search. UUID is the order identifier: the
-- current schema has no separate order number. Never expose storage paths,
-- address objects, provider payloads, or attempt to allocate visitor AI spend.
begin;
create index operations_order_search_page on public.payments(livemode,created_at desc,order_id desc);
create index operations_order_direct_cost on public.operations_cost_ledger(order_id,livemode);

create function public.operations_search_orders(live boolean, search_text text default '',
  payment_filter text default '', fulfillment_filter text default '', style_filter text default '',
  size_filter text default '', bundle_filter text default '', start_at timestamptz default null,
  end_at timestamptz default null, page_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare result jsonb; needle text:=lower(btrim(coalesce(search_text,'')));
begin
  if live is null or page_offset is null or page_offset not between 0 and 100000
    or length(coalesce(search_text,''))>200 or coalesce(search_text,'') ~ '[[:cntrl:]]'
    or length(coalesce(payment_filter,''))>80 or length(coalesce(fulfillment_filter,''))>80
    or length(coalesce(style_filter,''))>80 or length(coalesce(size_filter,''))>80
    or length(coalesce(bundle_filter,''))>80
    or (start_at is not null and not isfinite(start_at))
    or (end_at is not null and not isfinite(end_at))
    or (start_at is not null and end_at is not null and start_at>=end_at)
    then raise exception 'operations_search_invalid'; end if;

  with candidates as materialized (
    select f.*,o.items,p.payment_intent_id,e.recipient,
      case when jsonb_typeof(pf.shipping_address->'name')='string'
        and length(pf.shipping_address->>'name')<=300
        and (pf.shipping_address->>'name') !~ '[[:cntrl:]]'
        then pf.shipping_address->>'name' end customer_name,
      coalesce(cs.fulfillment_status,pf.status,'pending') fulfillment_status,
      pf.supplier_order_id
    from operations_order_finance f join gallery_orders o on o.id=f.order_id
      join payments p on p.order_id=f.order_id
      left join order_email_outbox e on e.order_id=f.order_id and e.kind='confirmation'
      left join print_fulfillments pf on pf.order_id=f.order_id and pf.livemode=live
      left join checkout_sessions cs on cs.order_id=f.order_id
    where f.livemode=live and (start_at is null or f.created_at>=start_at)
      and (end_at is null or f.created_at<end_at)
      and (coalesce(payment_filter,'')='' or f.status=payment_filter)
      and (coalesce(fulfillment_filter,'')='' or coalesce(cs.fulfillment_status,pf.status,'pending')=fulfillment_filter)
      and (needle='' or position(needle in lower(f.order_id::text))>0
        or position(needle in lower(e.recipient))>0
        or position(needle in lower(pf.shipping_address->>'name'))>0
        or position(needle in lower(p.payment_intent_id))>0
        or position(needle in lower(pf.supplier_order_id))>0
        or exists(select 1 from jsonb_array_elements(case when jsonb_typeof(o.items)='array' then o.items else '[]'::jsonb end) i
          where position(needle in lower(i->>'petName'))>0))
      -- All item filters must match the same purchased line. Design/template
      -- identities are joined without UUID casts of legacy/untrusted JSON.
      and exists(select 1 from jsonb_array_elements(case when jsonb_typeof(o.items)='array' then o.items else '[]'::jsonb end) i
        left join artwork_versions v on v.id::text=i->>'artworkVersionId'
        left join artwork_templates t on t.id=v.template_id
        left join designs d on d.id=coalesce(v.product_id,i->>'designId',i->>'productId')
        left join product_sizes sz on sz.legacy_size=i->>'size'
        where (coalesce(style_filter,'')='' or coalesce(t.style_id,d.style_id)=style_filter)
          and (coalesce(size_filter,'')='' or i->>'size'=size_filter or sz.id=size_filter)
          and (coalesce(bundle_filter,'')='' or i->>'bundle'=bundle_filter)
        union all select 1 where coalesce(style_filter,'')='' and coalesce(size_filter,'')='' and coalesce(bundle_filter,'')='')
    order by f.created_at desc,f.order_id desc limit 101 offset page_offset
  ), page as materialized (
    select * from candidates order by created_at desc,order_id desc limit 100
  ), rows as (
    select f.created_at,f.order_id,jsonb_build_object(
      'order_id',f.order_id,'created_at',f.created_at,'customerEmail',f.recipient,'name',f.customer_name,
      'currency',f.currency,'printCount',units.n,'totalCents',f.settled_cents,
      'payment',f.status,'fulfillment',f.fulfillment_status,
      'stripePaymentId',f.payment_intent_id,'supplierOrderId',f.supplier_order_id,
      'netRevenueCents',f.net_revenue_cents,'directCostCents',costs.variable,
      'contributionCents',f.net_revenue_cents-costs.variable,
      'profitCents',f.net_revenue_cents-costs.variable-costs.ads,
      'profitIsComplete',false,'profitBasis','provisional_order_direct_ledger_no_ai_allocation',
      'estimatedCostEntries',costs.estimates,'taxAllocationUncertain',f.tax_allocation_uncertain,
      'directGenerationCostCents',ai.amount,'missingAiCostItems',ai.missing,
      'aiAllocation','not_allocated_shared_generation_and_visitor_costs',
      'aiCostIsComplete',false) data
    from page f
    cross join lateral (select case when count(*)>0 and bool_and(coalesce(jsonb_typeof(i->'quantity')='number'
      and i->>'quantity' ~ '^[1-9][0-9]{0,5}$',false)) then sum(case when i->>'quantity' ~ '^[1-9][0-9]{0,5}$'
          then (i->>'quantity')::integer end) end n
      from jsonb_array_elements(case when jsonb_typeof(f.items)='array' then f.items else '[]'::jsonb end) i) units
    cross join lateral (select coalesce(sum(amount_cents) filter(where category<>'advertising'),0) variable,
      coalesce(sum(amount_cents) filter(where category='advertising'),0) ads,
      count(*) filter(where basis='estimate') estimates from operations_cost_ledger
      where order_id=f.order_id and livemode=live and currency=f.currency) costs
    cross join lateral (
      -- Distinct reservation identity prevents quantity/version/line duplication.
      -- Only owner-bound purchased artwork + explicit environment provenance.
      -- Costs are diagnostic, NOT allocated or subtracted again from profit.
      select sum(amount) amount,count(*) filter(where amount is null) missing from (
        select distinct coalesce(a.id::text,i->>'artworkId',i->>'artworkVersionId',i->>'id',i::text) identity,
          case when s.livemode=live and coalesce(r.cost_currency,'usd')='usd' then
            greatest(coalesce(r.actual_cost_cents,r.actual_cost*100,r.reserved_cost_cents,r.reserved_cost*100),r.spent_cost*100) end amount
        from jsonb_array_elements(case when jsonb_typeof(f.items)='array' then f.items else '[]'::jsonb end) i
          left join artwork_versions v on v.id::text=i->>'artworkVersionId' and v.session_id=f.session_id
          left join artworks a on a.id::text=coalesce(v.artwork_id::text,i->>'artworkId') and a.session_id=f.session_id
            and (i->>'artworkId' is null or i->>'artworkId'=a.id::text)
            and (i->>'artworkVersionId' is null or v.id is not null)
          left join cost_reservations r on r.id=a.id and r.kind='generation'
          left join operations_ai_scope s on s.reservation_id=r.id
      ) identities
    ) ai
  ) select jsonb_build_object('list',coalesce(jsonb_agg(data order by created_at desc,order_id desc),'[]'::jsonb),
    'count',count(*),'hasMore',(select count(*)>100 from candidates),'pageOffset',page_offset,'pageSize',100)
    into result from rows;
  return result;
end $$;
revoke execute on function public.operations_search_orders(boolean,text,text,text,text,text,text,timestamptz,timestamptz,integer) from public,anon,authenticated;
grant execute on function public.operations_search_orders(boolean,text,text,text,text,text,text,timestamptz,timestamptz,integer) to service_role;
-- No new tables/policies: underlying finance, PII and ledger tables retain their
-- existing RLS/grants (including owned customer fulfillment access). No mutation.
commit;