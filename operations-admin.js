(() => {
  const root = document.getElementById('operations-admin');
  if (!root || root.dataset.initialized) return;
  root.dataset.initialized = 'true';
  const find = id => document.getElementById('operations-' + id);
  let generation = 0, connected = false, loading = false;
  let dailyData = [];
  let searchOffset = 0, searchHasMore = false;
  const retries = new Map(); // Nonsecret request descriptors only; credentials never stored.
  const auth = () => window.goodcompanyAuth?.auth || window.goodcompanyAuth?.client?.auth || window.goodcompanyAuth;
  function clear() {
    generation++; connected = false; retries.clear(); dailyData = []; find('content').hidden = true;
    for (const id of ['metrics','orders','costs','chart','alerts','blockers','detail','expense-breakdown','financial-details']) find(id).replaceChildren();
    find('status-wrap').hidden = false; find('status-wrap').classList.remove('is-error'); find('connect').hidden = true;
    find('status').textContent = 'Sign in above to see your business data.'; find('environment').textContent = 'Sign-in required';
  }
  function add(parent, tag, text) { const node = document.createElement(tag); if (text != null) node.textContent = String(text); parent.append(node); return node; }
  const money = cents => cents == null ? 'Not available' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(cents) / 100);
  const exactMoney = cents => cents == null ? 'Not available' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 }).format(Number(cents) / 100);
  const dateLabel = value => new Date(value.length === 10 ? value + 'T00:00:00Z' : value).toLocaleDateString('en-US',{ month:'short', day:'numeric', year:'numeric', timeZone:'UTC' });
  const humanize = text => String(text).replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_-]/g,' ').replace(/\b\w/g,char => char.toUpperCase());
  const alertLabels = { 'paid-not-fulfilling':'Paid order has not started fulfillment', 'print-held-or-review':'Print order needs review', 'print-job-review':'Artwork preparation needs review', 'supplier-submission-failed':'Order could not be sent to the print supplier', 'fulfillment-delayed':'Order fulfillment is taking longer than expected', 'shipment-delayed':'Shipment is delayed', 'refund-unresolved':'Refund needs attention', 'artwork-generation-failed':'Artwork could not be generated' };
  const fields = { grossMerchandiseCents:'Merchandise before discounts', discountCents:'Discounts', totalRefundCents:'Refunds, including tax',
    revenueRefundCents:'Refunds deducted from revenue', taxLiabilityCents:'Sales tax collected (refund allocation may be incomplete)', netShippingRevenueCents:'Shipping charged to customers',
    netRevenueCents:'Revenue', netMerchandiseCents:'Merchandise revenue after refunds', variableCostCents:'Recorded business costs, excluding ads', aiCostCents:'AI artwork generation', advertisingCents:'Advertising',
    supplierProductionCents:'Print production', supplierShippingCents:'Shipping paid to supplier', stripeFeeCents:'Payment processing', printProcessingCents:'Print preparation', storageCents:'Storage', otherExpenseCents:'Other recorded expenses',
    profitBeforeAdsCents:'Estimated profit before advertising', profitAfterAdsCents:'Estimated profit', aovCents:'Average order value', marginPercent:'Estimated margin', orders:'Paid orders', units:'Purchased print units', averageUnitsPerOrder:'Average units per paid order',
    unclassifiedUnitOrders:'Orders with unknown print quantities', unclassifiedAiReservations:'AI usage entries missing classification', unclassifiedAiCostCents:'AI costs excluded until classified' };
  const formatMetric = (key,value) => value == null ? 'Not available' : key.endsWith('Cents') ? money(value) : key === 'marginPercent' ? `${Number(value).toFixed(1)}%` : key === 'averageUnitsPerOrder' ? Number(value).toFixed(1) : String(value);
  function comparison(key,current,previous) {
    if (current == null || previous == null) return 'Comparison unavailable';
    const delta = Number(current)-Number(previous);
    const change = delta === 0 ? 'No change' : Number(previous) > 0 ? `${delta > 0 ? '↑' : '↓'} ${Math.abs(delta/Number(previous)*100).toFixed(1)}%` : `${delta > 0 ? '+' : '−'}${formatMetric(key,Math.abs(delta))}`;
    return `${change} · previous ${formatMetric(key,previous)}`;
  }
  async function api(path, body) {
    const revision = generation;
    const session = await auth()?.getSession?.();
    if (revision !== generation) throw new Error('Your session changed. Please sign in again.');
    const token = session?.data?.session?.access_token;
    if (!token || session.error) { clear(); throw new Error('Please sign in above to view your dashboard.'); }
    const response = await fetch('/api/admin/operations' + path, { method: body ? 'POST' : 'GET', cache: 'no-store', credentials: 'same-origin',
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (revision !== generation) throw new Error('Your session changed. Please sign in again.');
    const data = await response.json();
    if (revision !== generation) throw new Error('Your session changed. Please sign in again.');
    if (!response.ok) { if ([401,403].includes(response.status)) clear(); throw new Error(data.error || 'Operations request failed.'); }
    return data;
  }
  async function run(button, operation) {
    if (button.disabled) return;
    button.disabled = true;
    try { await operation(); } catch (error) {
      find('status-wrap').hidden = false; find('status-wrap').classList.add('is-error'); find('connect').hidden = !auth();
      find('status').textContent = error.message || 'We couldn’t load your dashboard. Please try again.';
    }
    finally { button.disabled = false; }
  }
  function table(parent, rows, fields, { labels = {}, empty = 'No records for this period.' } = {}) {
    parent.replaceChildren();
    if (!rows.length) { add(parent,'p',empty).className = 'empty-state'; return; }
    const t = add(parent,'table'); const tr = add(add(t,'thead'),'tr');
    for (const field of fields) { const th = add(tr,'th',labels[field] || humanize(field)); th.scope = 'col'; }
    const body = add(t,'tbody');
    for (const row of rows) { const line = add(body,'tr'); for (const field of fields) {
      const cell = add(line,'td');
      if (field === 'order_id' && row[field]) { const button = add(cell,'button',String(row[field]).slice(0,8) + '…'); button.type = 'button'; button.className = 'secondary'; button.setAttribute('aria-label','View finance for order ' + row[field]); button.addEventListener('click',() => { find('inspect-id').value = row[field]; find('inspect').click(); }); }
      else cell.textContent = row[field] == null ? 'Unknown' : typeof row[field] === 'object' ? JSON.stringify(row[field]) : String(row[field]);
    } }
  }
  function chart(daily) {
    const metric = find('chart-metric').value;
    const parent = find('chart'); parent.replaceChildren();
    if (!daily?.length || daily.every(d => Number(d.metrics[metric]) === 0)) {
      const empty = add(parent,'div'); empty.className = 'empty-state';
      add(empty,'h3',metric === 'orders' ? 'No paid orders in this period' : metric === 'netRevenueCents' ? 'No revenue in this period' : 'No recorded profit or loss in this period');
      add(empty,'p','Choose another date range to explore your recorded results.');
      if (!daily?.length) return;
    } else {
    const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns,'svg');
    const chartWidth = Math.max(280,Math.min(680,parent.clientWidth)), plotWidth = chartWidth-90;
    svg.setAttribute('viewBox',`0 0 ${chartWidth} 230`); svg.setAttribute('role','img'); svg.setAttribute('aria-label',`Daily ${fields[metric].toLowerCase()}; exact values in the table below`);
    const values = daily.map(d => Number(d.metrics[metric]));
    const max = Math.max(0,...values), min = Math.min(0,...values), span = max-min || 1;
    const y = value => 185-(value-min)/span*165;
    for (const value of new Set([max,0,...(min < 0 ? [min] : [])])) {
      const line = document.createElementNS(ns,'line');
      for (const [key,attribute] of Object.entries({x1:70,x2:chartWidth-15,y1:y(value),y2:y(value),stroke:'#dce3d9'})) line.setAttribute(key,attribute);
      svg.append(line);
      const label = document.createElementNS(ns,'text'); label.setAttribute('x','64'); label.setAttribute('y',String(y(value)+4)); label.setAttribute('text-anchor','end'); label.setAttribute('font-size','11'); label.setAttribute('fill','#68736b'); label.textContent = metric === 'orders' ? String(value) : money(value); svg.append(label);
    }
    daily.forEach((d,i) => { const value = values[i], bar = document.createElementNS(ns,'rect');
      for (const [key,attribute] of Object.entries({ x: i*plotWidth/daily.length+72, y: Math.min(y(value),y(0)), width: Math.max(1,plotWidth/daily.length-3), height: Math.abs(y(value)-y(0)), rx:2, fill: value >= 0 ? '#356048' : '#b75338' })) bar.setAttribute(key,attribute);
      const title = document.createElementNS(ns,'title'); title.textContent = `${d.date}: ${metric === 'orders' ? value : money(value)}`; bar.append(title); svg.append(bar);
    }); parent.append(svg);
    const caption = add(parent,'div'); caption.className = 'chart-caption'; add(caption,'span',dateLabel(daily[0].date)); add(caption,'span',dateLabel(daily.at(-1).date));
    }
    const details = add(parent,'details'); details.className = 'details-divider'; add(details,'summary','View daily numbers');
    const scroll = add(details,'div'); scroll.className = 'scroll';
    table(scroll,daily.map(d => ({ date:dateLabel(d.date), netRevenue:money(d.metrics.netRevenueCents), paidOrders:d.metrics.orders, profitAfterAds:money(d.metrics.profitAfterAdsCents) })),['date','netRevenue','paidOrders','profitAfterAds'],{labels:{date:'Date',netRevenue:'Revenue',paidOrders:'Paid orders',profitAfterAds:'Estimated profit'}});
  }
  // Count of orders waiting on you, shown next to Orders in the menu. Best effort only.
  async function ordersNeedingYou() {
    try {
      const session = await auth()?.getSession?.();
      const token = session?.data?.session?.access_token;
      if (!token) return;
      const response = await fetch('/api/admin/orders', { cache: 'no-store', headers: { authorization: `Bearer ${token}` } });
      if (!response.ok) return;
      const { list = [] } = await response.json();
      const count = list.filter(row => row.payment?.status !== 'refunded' && (row.fulfillment?.manual_hold || row.fulfillment?.status === 'held' ||
        row.printsAwaitingApproval || row.printProblems || row.checkout?.shipping_review || row.fulfillment?.supplier_status === 'PendingFulfillmentAction')).length;
      const badge = document.getElementById('operations-nav-count');
      const link = document.getElementById('operations-needs-link');
      if (badge) { badge.textContent = String(count); badge.hidden = !count; }
      if (link) link.textContent = count ? `${count} order${count === 1 ? '' : 's'} need${count === 1 ? 's' : ''} you →` : 'No orders need you right now →';
    } catch { /* The count is a convenience; the Orders page is the source of truth. */ }
  }
  async function load() {
    if (loading) return;
    loading = true;
    const revision = generation;
    find('status-wrap').hidden = false; find('status-wrap').classList.remove('is-error'); find('connect').hidden = true;
    find('status').textContent = 'Loading your business overview…';
    root.setAttribute('aria-busy','true');
    try {
    const query = new URLSearchParams({ start:find('start').value,end:find('end').value });
    const [data,costs] = await Promise.all([api('?' + query),api('/costs')]);
    if (revision !== generation) return;
    connected = true; find('content').hidden = false;
    void ordersNeedingYou();
    find('environment').textContent = data.livemode ? 'Live business data' : 'Test data · not real sales'; find('environment').classList.toggle('is-live',data.livemode);
    find('report-caption').textContent = `${dateLabel(find('start').value)} – ${dateLabel(find('end').value)} · Compared with the previous ${data.daily.length} days · USD · Dates use UTC`;
    find('freshness').textContent = data.sync?.last_success_at ? `Last complete provider update: ${dateLabel(data.sync.last_success_at)}. Your access: ${humanize(data.role)}.` : `Provider data has not had a complete update yet. Your access: ${humanize(data.role)}.`;
    find('blockers').replaceChildren(); add(find('blockers'),'h3','How reliable is the profit figure?');
    add(find('blockers'),'p','Estimated only. Some supplier costs, shared AI usage, or other expenses may be missing.').className = 'muted';
    const issues = [];
    if (Number(data.current.unclassifiedAiReservations) > 0) issues.push(`${data.current.unclassifiedAiReservations} AI usage entries (${exactMoney(data.current.unclassifiedAiCostCents)}) are not included in costs yet.`);
    if (Number(data.current.unclassifiedUnitOrders) > 0) issues.push(`${data.current.unclassifiedUnitOrders} orders have unknown print quantities.`);
    if (!data.sync?.last_success_at) issues.push('Supplier cost reconciliation has not completed yet.');
    for (const text of issues) add(find('blockers'),'p',text).className = 'muted';
    const notes = add(find('blockers'),'details'); notes.className = 'details-divider'; add(notes,'summary','Financial data limitations');
    for (const text of data.blockers || []) add(notes,'p',text).className = 'muted';
    find('metrics').replaceChildren();
    const primary = { netRevenueCents:'Sales after discounts & refunds, plus shipping. Excludes tax.', orders:'Orders with a confirmed payment.', aovCents:'Average merchandise revenue per paid order. Excludes shipping & tax.', profitAfterAdsCents:'After recorded costs & advertising. Not final accounting.' };
    for (const [key,description] of Object.entries(primary)) {
      const card = add(find('metrics'),'article'); card.className = 'metric-card' + (key === 'profitAfterAdsCents' ? ' is-profit' : '');
      add(card,'h3',fields[key]).className = 'metric-label'; add(card,'div',formatMetric(key,data.current[key])).className = 'number';
      add(card,'div',description).className = 'metric-description';
      if (key === 'profitAfterAdsCents') add(card,'div',`Estimated margin: ${formatMetric('marginPercent',data.current.marginPercent)}`).className = 'metric-secondary';
      add(card,'div',comparison(key,data.current[key],data.previous[key])).className = 'comparison';
    }
    dailyData = data.daily; chart(dailyData); find('alerts').replaceChildren();
    table(find('expense-breakdown'), [...['supplierProductionCents','supplierShippingCents','stripeFeeCents','aiCostCents','printProcessingCents','storageCents','otherExpenseCents','advertisingCents'].map(key => ({ category:fields[key], amount:money(data.current[key]) })),{category:'Total recorded costs, including ads',amount:money(Number(data.current.variableCostCents)+Number(data.current.advertisingCents))}], ['category','amount'],{labels:{category:'Cost category',amount:'Amount'}});
    table(find('financial-details'),Object.entries(fields).map(([key,label]) => ({metric:label,current:formatMetric(key,data.current[key]),previous:formatMetric(key,data.previous[key])})),['metric','current','previous'],{labels:{metric:'Metric',current:'Selected period',previous:'Previous period'}});
    if (!data.alerts.length) { const empty = add(find('alerts'),'li'); empty.className = 'empty-state'; add(empty,'h3','No open issues reported'); add(empty,'p','The alert feed has no unresolved issues. Financial data limitations still apply.'); }
    for (const alert of data.alerts) {
      const li = add(find('alerts'),'li'); li.className = 'attention-item'; add(li,'strong',alertLabels[alert.code] || humanize(alert.code));
      if (alert.order_id) { add(li,'p',`Order ${String(alert.order_id).slice(0,8)}…`); const a = add(li,'a','Review in order desk →'); a.href = '/admin/orders'; }
      else add(li,'p','Review business data and provider updates in Admin tools.');
    }
    searchOffset = 0; await searchOrders();
    if (revision !== generation) return;
    table(find('costs'),costs.list.map(row => ({...row,category:humanize(row.category),amount:exactMoney(row.amount_cents),basis:humanize(row.basis),occurred_at:dateLabel(row.occurred_at)})),['category','amount','basis','order_id','occurred_at','revision'],{labels:{category:'Category',amount:'Amount',basis:'Cost status',order_id:'Order',occurred_at:'Date (UTC)',revision:'Revision'}});
    find('ad-section').hidden = data.role !== 'finance'; find('ad-form').hidden = data.role !== 'finance'; find('resync').hidden = data.role === 'reader'; find('note-form').hidden = data.role === 'reader';
    find('status-wrap').hidden = true;
    } finally { loading = false; root.setAttribute('aria-busy','false'); if (revision !== generation) autoConnect(); }
  }
  async function searchOrders() {
    const query = new URLSearchParams(new FormData(find('search-form')));
    query.set('start',find('start').value); query.set('end',find('end').value); query.set('offset',String(searchOffset));
    const data = await api('/orders/search?' + query); searchHasMore = data.hasMore;
    table(find('orders'),data.list.map(row => ({...row,created_at:dateLabel(row.created_at),totalCents:money(row.totalCents),contributionCents:money(row.contributionCents),payment:humanize(row.payment || 'Unknown'),fulfillment:humanize(row.fulfillment || 'Not started')})),['order_id','created_at','customerEmail','name','printCount','totalCents','payment','fulfillment','contributionCents'],{labels:{order_id:'Order',created_at:'Placed',customerEmail:'Customer',name:'Pet',printCount:'Prints',totalCents:'Order total',payment:'Payment',fulfillment:'Fulfillment',contributionCents:'Direct contribution'},empty:'No orders match these dates and filters.'});
    find('search-page').textContent = data.list.length ? `Showing ${searchOffset+1}–${searchOffset+data.list.length} · Direct contribution excludes shared visitor AI and advertising.` : 'No matching orders.';
    find('search-previous').disabled = searchOffset === 0; find('search-next').disabled = !searchHasMore;
  }
  async function mutation(action, values) {
    const descriptor = JSON.stringify(values);
    let saved = retries.get(action);
    if (saved && saved.descriptor !== descriptor) throw new Error(`Prior ${action} result is uncertain. Retry the original values and request ID ${saved.requestId}.`);
    if (!saved) { saved = { descriptor,requestId:crypto.randomUUID() }; retries.set(action,saved); }
    find('status').textContent = `${action} request ID: ${saved.requestId}`;
    try { await api('/' + action,{ ...values,requestId:saved.requestId }); }
    catch (error) { throw new Error(`${error.message} · Retain request ID ${saved.requestId} and retry the same details.`); }
    retries.delete(action); await load();
    find('status-wrap').hidden = false; find('status-wrap').classList.remove('is-error');
    find('status').textContent = action === 'advertising' ? 'Advertising expense saved.' : action === 'note' ? 'Order note saved.' : 'Provider update requested. It will run when the background worker is available.';
  }
  const today = new Date(), end = today.toISOString().slice(0,10), start = new Date(Date.UTC(today.getUTCFullYear(),today.getUTCMonth(),today.getUTCDate())-29*86400000).toISOString().slice(0,10);
  find('start').value = start; find('end').value = end;
  find('start').max = end; find('end').max = end;
  function refresh() {
    if (!find('start').reportValidity() || !find('end').reportValidity()) return;
    if (connected) void run(find('refresh'),load);
  }
  find('period').addEventListener('change',event => {
    const choice = event.target.value; if (choice === 'custom') return;
    const now = new Date(), day = new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()));
    let first = new Date(day), last = new Date(day);
    if (choice === 'yesterday') { first = new Date(+day-86400000); last = first; }
    else if (choice === '7' || choice === '30') first = new Date(+day-(Number(choice)-1)*86400000);
    else if (choice === 'month') first = new Date(Date.UTC(day.getUTCFullYear(),day.getUTCMonth(),1));
    else if (choice === 'last-month') { first = new Date(Date.UTC(day.getUTCFullYear(),day.getUTCMonth()-1,1)); last = new Date(Date.UTC(day.getUTCFullYear(),day.getUTCMonth(),0)); }
    find('start').value = first.toISOString().slice(0,10); find('end').value = last.toISOString().slice(0,10);
    refresh();
  });
  for (const id of ['start','end']) find(id).addEventListener('change',() => { find('period').value = 'custom'; });
  find('chart-metric').addEventListener('change',() => chart(dailyData));
  let chartContainerWidth = 0;
  const chartObserver = new ResizeObserver(entries => {
    const width = entries[0].contentRect.width;
    if (width > 0 && width !== chartContainerWidth) { chartContainerWidth = width; if (dailyData.length) chart(dailyData); }
  });
  chartObserver.observe(find('chart'));
  find('search-form').addEventListener('submit',event => { event.preventDefault(); searchOffset = 0; void run(event.currentTarget.querySelector('button'),searchOrders); });
  find('search-previous').addEventListener('click',() => { searchOffset = Math.max(0,searchOffset-100); void run(find('search-previous'),searchOrders); });
  find('search-next').addEventListener('click',() => { if (searchHasMore) searchOffset += 100; void run(find('search-next'),searchOrders); });
  find('connect').addEventListener('click',() => run(find('connect'),load));
  find('refresh').addEventListener('click',refresh);
  window.addEventListener('goodcompany:admin-signed-out',clear);
  find('resync').addEventListener('click',() => run(find('resync'),() => mutation('resync',{})));
  find('inspect').addEventListener('click',() => run(find('inspect'),async () => {
    const id = find('inspect-id').value.trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new Error('Enter an order UUID.');
    const data = await api('/orders/' + id); find('detail').replaceChildren();
    const panel = add(find('detail'),'div'); panel.className = 'details-divider'; add(panel,'h3',`Order ${id.slice(0,8)}… · financial details`);
    add(panel,'p','Direct order costs only. Shared visitor AI and advertising are not allocated to this order.').className = 'muted';
    const order = data.order || {};
    const financeFields = Object.keys(order).filter(key => /cents|amount|profit|revenue|cost|margin|complete|basis/i.test(key));
    table(add(panel,'div'),financeFields.map(key => ({metric:humanize(key),value:/cents/i.test(key) ? money(order[key]) : order[key]})),['metric','value'],{labels:{metric:'Metric',value:'Value'}});
    const details = add(panel,'details'); details.className = 'details-divider'; add(details,'summary','All recorded finance, costs & notes'); add(details,'pre',JSON.stringify(data,null,2));
    panel.scrollIntoView({block:'start',behavior:'smooth'});
  }));
  for (const action of ['ad','note']) find(action + '-form').addEventListener('submit',event => {
    event.preventDefault(); const form = event.currentTarget, values = Object.fromEntries(new FormData(form));
    if (action === 'ad') {
      const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(values.amount.trim());
      const amountCents = match ? Number(match[1])*100+Number((match[2] || '').padEnd(2,'0')) : NaN;
      if (!Number.isSafeInteger(amountCents) || amountCents < 1 || amountCents > 100000000) {
        find('status-wrap').hidden = false; find('status').textContent = 'Enter an amount between $0.01 and $1,000,000.00 with no more than two decimal places.'; return;
      }
      delete values.amount; values.amountCents = amountCents; values.currency = 'usd';
    }
    run(form.querySelector('button'),async () => { await mutation(action === 'ad' ? 'advertising' : 'note',values); form.reset(); });
  });
  function autoConnect() {
    // Defer session reads out of Supabase's synchronous auth callback.
    window.setTimeout(async () => {
      if (connected || loading) return;
      const session = await auth()?.getSession?.();
      if (session?.data?.session && !session.error) void run(find('connect'),load);
    },0);
  }
  window.addEventListener('goodcompany:admin-ready',autoConnect);
  autoConnect();
  // Every API request still requires the server-verified session and stored role.
})();