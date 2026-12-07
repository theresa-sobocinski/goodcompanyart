-- P0 metrics correction. Reuse payment/refund views and the existing cost ledger.
-- No settlement writes, duplicate cost sources, or historical scope backfill.
begin;

-- AI scope auto-tagging is NOT safe with the current schema: cost_reservations
-- has no environment/livemode column, and generation/validation INSERT RPCs
-- supply only id, kind, reserved_cost. provider_usage is populated at settlement
-- and contains usage/cost basis, not deployment provenance. Orders cannot prove
-- visitor environment. Therefore no INSERT trigger is installed: new and legacy
-- reservations remain unclassified until the existing audited ai-scope action
-- receives explicit evidence. A future producer change must persist verified
-- environment provenance at reservation INSERT before auto-tagging is enabled.

create or replace function public.operations_period(start_at timestamptz,end_at timestamptz,live boolean) returns jsonb
language sql stable security definer set search_path=public as $$
with revenue as (select count(*) orders,coalesce(sum(gross_merchandise_cents),0) gross,
  coalesce(sum(discount_cents),0) discounts,coalesce(sum(revenue_refund_cents),0) refunds,
  coalesce(sum(refunded_cents),0) total_refunds,coalesce(sum(revenue_refund_cents-shipping_refund_cents),0) merchandise_refunds,
  coalesce(sum(tax_cents-known_tax_refund_cents),0) tax,coalesce(sum(shipping_cents-shipping_refund_cents),0) shipping,
  coalesce(sum(net_revenue_cents),0) net,count(*) filter(where tax_allocation_uncertain) uncertain
  from operations_order_finance where livemode=live and created_at>=start_at and created_at<end_at),
-- Aggregate immutable order snapshots independently; never multiply revenue or
-- cost rows by line items. Units are purchased quantities, not refund-adjusted
-- units (refund records have no item-level quantities). Missing/invalid legacy
-- quantities are reported, not fabricated. Average is unavailable if incomplete.
order_units as (select o.id,
  case when jsonb_typeof(o.items)='array' then case when jsonb_array_length(o.items)>0
    and not exists(select 1 from jsonb_array_elements(o.items) i
      where jsonb_typeof(i->'quantity') is distinct from 'number'
        or coalesce(i->>'quantity','') !~ '^[1-9][0-9]?$')
    then (select sum((i->>'quantity')::integer) from jsonb_array_elements(o.items) i) end end units
  from payments p join gallery_orders o on o.id=p.order_id
  where p.livemode=live and p.created_at>=start_at and p.created_at<end_at),
units as (select coalesce(sum(units),0) amount,count(*) filter(where units is null) unknown from order_units),
costs as (select coalesce(sum(amount_cents) filter(where category<>'advertising'),0) variable,
  coalesce(sum(amount_cents) filter(where category='advertising'),0) ads,
  coalesce(sum(amount_cents) filter(where category='supplier_production'),0) production,
  coalesce(sum(amount_cents) filter(where category='supplier_shipping'),0) supplier_shipping,
  coalesce(sum(amount_cents) filter(where category='stripe_fee'),0) stripe,
  coalesce(sum(amount_cents) filter(where category='print_processing'),0) processing,
  coalesce(sum(amount_cents) filter(where category='storage'),0) storage,
  coalesce(sum(amount_cents) filter(where category='other'),0) other,
  count(*) filter(where basis='estimate') estimates
  from operations_cost_ledger where livemode=live and occurred_at>=start_at and occurred_at<end_at),
ai as (select coalesce(sum(amount_cents) filter(where livemode=live and currency='usd'),0) amount,
  coalesce(sum(amount_cents) filter(where livemode is null and currency='usd'),0) unknown_amount,
  count(*) filter(where livemode is null) unknown,
  count(*) filter(where livemode=live and basis='estimate') estimates
  from operations_ai_costs where created_at>=start_at and created_at<end_at)
select jsonb_build_object('orders',orders,'grossMerchandiseCents',gross,'discountCents',discounts,
  'revenueRefundCents',refunds,'taxLiabilityCents',tax,'netShippingRevenueCents',shipping,'netRevenueCents',net,
  'totalRefundCents',total_refunds,'merchandiseRefundCents',merchandise_refunds,
  'netMerchandiseCents',gross-discounts-merchandise_refunds,
  'variableCostCents',variable+ai.amount,'aiCostCents',ai.amount,'advertisingCents',ads,
  'supplierProductionCents',production,'supplierShippingCents',supplier_shipping,'stripeFeeCents',stripe,
  'printProcessingCents',processing,'storageCents',storage,'otherExpenseCents',other,
  'profitBeforeAdsCents',net-variable-ai.amount,'profitAfterAdsCents',net-variable-ai.amount-ads,
  'marginPercent',case when net>0 then (net-variable-ai.amount-ads)*100/net else null end,
  'aovCents',case when orders>0 then (gross-discounts-merchandise_refunds)::numeric/orders else null end,
  'units',units.amount,'averageUnitsPerOrder',case when orders>0 and units.unknown=0 then units.amount::numeric/orders else null end,
  'unclassifiedUnitOrders',units.unknown,'taxAllocationUncertainOrders',uncertain,
  'estimateCount',costs.estimates+ai.estimates,'unclassifiedAiReservations',ai.unknown,
  'unclassifiedAiCostCents',ai.unknown_amount,'profitIsComplete',false) from revenue,costs,ai,units;
$$;

-- CREATE OR REPLACE preserves existing grants; restate service-only execution.
revoke execute on function public.operations_period(timestamptz,timestamptz,boolean) from public,anon,authenticated;
grant execute on function public.operations_period(timestamptz,timestamptz,boolean) to service_role;
commit;