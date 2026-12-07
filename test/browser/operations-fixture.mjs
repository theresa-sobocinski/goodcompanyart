// UI-only fixtures: intercept every operations request; never use a real account/token.
export async function installOperationsFixture(page, { empty = false, role = 'finance', failFirst = false } = {}) {
  const requests = [];
  await page.addInitScript(() => {
    let session = { access_token:'ui-fixture-not-a-real-token', user:{id:'11111111-1111-4111-8111-111111111111'} };
    window.goodcompanyAuth = { auth: {
      getSession:async () => ({data:{session},error:null}),
      onAuthStateChange:() => ({data:{subscription:{unsubscribe(){}}}}),
      signOut:async () => { session = null; window.dispatchEvent(new Event('goodcompany:admin-signed-out')); return {error:null}; },
    } };
  });
  let failed = false;
  await page.route('**/api/admin/operations**',async route => {
    const request = route.request(), url = new URL(request.url());
    requests.push({path:url.pathname,query:url.search,body:request.postDataJSON()});
    let body;
    if (request.method() === 'POST') body = {saved:true};
    else if (url.pathname.endsWith('/costs')) body = {list:[]};
    else if (url.pathname.endsWith('/orders/search')) body = {list:[],hasMore:false};
    else {
      if (failFirst && !failed) { failed = true; await route.fulfill({status:503,json:{error:'Dashboard temporarily unavailable. Please try again.'}}); return; }
      const current = Object.fromEntries(['grossMerchandiseCents','discountCents','totalRefundCents','revenueRefundCents','taxLiabilityCents','netShippingRevenueCents','netRevenueCents','netMerchandiseCents','variableCostCents','aiCostCents','advertisingCents','supplierProductionCents','supplierShippingCents','stripeFeeCents','printProcessingCents','storageCents','otherExpenseCents','profitBeforeAdsCents','profitAfterAdsCents','aovCents','marginPercent','orders','units','averageUnitsPerOrder','unclassifiedUnitOrders','unclassifiedAiReservations','unclassifiedAiCostCents'].map(key => [key,0]));
      current.profitIsComplete = false;
      if (!empty) Object.assign(current,{netRevenueCents:125000,netMerchandiseCents:120000,grossMerchandiseCents:120000,netShippingRevenueCents:5000,orders:10,aovCents:12000,variableCostCents:40000,supplierProductionCents:30000,supplierShippingCents:5000,stripeFeeCents:3000,aiCostCents:2000,advertisingCents:10000,profitBeforeAdsCents:85000,profitAfterAdsCents:75000,marginPercent:60,units:12,averageUnitsPerOrder:1.2,unclassifiedAiReservations:2,unclassifiedAiCostCents:1234});
      const previous = {...current,netRevenueCents:empty ? 0 : 100000};
      const start = new Date(url.searchParams.get('start')+'T00:00:00Z'), end = new Date(url.searchParams.get('end')+'T00:00:00Z');
      const daily = [];
      for (let day = start; day <= end; day = new Date(+day+86400000)) daily.push({date:day.toISOString().slice(0,10),metrics:{netRevenueCents:empty ? 0 : 5000,orders:empty ? 0 : 1,profitAfterAdsCents:empty ? 0 : 3000}});
      body = {current,previous,daily,role,livemode:false,sync:{last_success_at:null},blockers:['Supplier actual costs and AI classification may be incomplete.'],alerts:empty ? [] : [{code:'print-held-or-review',order_id:'22222222-2222-4222-8222-222222222222'}]};
    }
    await route.fulfill({status:200,json:body});
  });
  return requests;
}