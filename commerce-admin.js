(() => {
  const root = document.getElementById('commerce-admin');
  if (!root || root.dataset.initialized) return;
  root.dataset.initialized = 'true';
  const find = id => document.getElementById('commerce-' + id);
  const status = find('status');
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const base = '/api/admin/orders';
  const storageKey = 'goodcompany-commerce-refund-requests-v1';
  let token;
  let identity = 0;
  let selectedOrder;
  let detailRevision = 0;
  let explicitToken = false;
  let connected = false, loading = false, orderRows = [];
  let sampleMode = false;
  const sampleId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  function sampleOrder() {
    const stage=find('sample-stage').value;
    const current={review:1,production:4,shipped:6,delivered:7}[stage] ?? 6;
    const supplierStatus={review:null,production:'InProduction',shipped:'Shipped',delivered:'Delivered'}[stage];
    const productionStatus=stage==='production'?'Printing':stage==='review'?null:'Production Complete';
    const shippingStatus=stage==='production'?'Shipping Pending':stage==='review'?null:stage==='delivered'?'Delivered':'In Transit';
    const lifecycle={status:supplierStatus || 'Awaiting artwork approval',productionStatus,shippingStatus,lastCheckedAt:stage==='review'?null:'2026-12-06T12:00:00Z',stale:false,
      steps:['Payment confirmed','Artwork approved','Sent to Artelo','Supplier accepted','In production','Shipped','Delivered'].map((label,index)=>({label,state:index<current?'complete':index===current?'current':'pending'})),
      warnings:stage==='review'?['Sample scenario: artwork requires visual approval before supplier submission.']:[],note:'Fictional sample stages and dates only. This is not evidence of a payment, manufacturing, or delivery.'};
    const row={id:sampleId,customerName:'Alex Sample · fictional customer',created_at:'2026-12-01T10:00:00Z',status:'paid',total_cents:12500,settled_amount_cents:12500,
      checkout:{payment_status:'paid',fulfillment_status:stage==='review'?'held':supplierStatus.toLowerCase(),shipping_review:false},payment:{status:'paid'},
      fulfillment:{status:stage==='review'?'held':'submitted',manual_hold:stage==='review',supplier_status:supplierStatus},lifecycle};
    const snapshot={status:supplierStatus,productionStatus,shippingStatus};
    return {row,detail:{order:{...row,items:[{petName:'Milo · sample artwork',size:'12 × 16',frame:'Walnut',quantity:1,linePayableCents:12500,previewUrl:null}],procurement_snapshot:{}},
      checkout:row.checkout,payment:{status:'paid',livemode:false,settled_cents:12500,refunded_cents:0},fulfillment:{...row.fulfillment,shipping_address:{name:'Alex Sample (fictional)',street1:'123 Example Lane',city:'Example City',state:'CA',zipcode:'00000',country:'US'}},
      lifecycle,shipments:['shipped','delivered'].includes(stage)?[{carrier:'Demo carrier',tracking_number:'DEMO-NOT-A-REAL-PACKAGE',tracking_url:null,status:stage}]:[],
      supplierHistory:stage==='review'?[]:[{observed_at:'2026-12-06T12:00:00Z',snapshot}],refunds:[],audit:[],reconciliation:'Illustrative amounts only. No order or financial record exists in the database.'}};
  }
  const auth = () => window.goodcompanyAuth?.auth || window.goodcompanyAuth?.client?.auth || window.goodcompanyAuth;
  const money = value => value == null ? 'Pending' : new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(Number(value)/100);
  const readable = value => String(value || 'Not started').replace(/[_-]/g,' ').replace(/\b\w/g,char => char.toUpperCase());
  const date = value => value ? new Date(value).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}) : 'Not recorded';
  const pending = new Map();
  // Only non-secret refund retry descriptors are persisted, never credentials.
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || '[]');
    if (Array.isArray(saved)) for (const entry of saved) {
      if (UUID.test(entry?.orderId || '') && UUID.test(entry?.requestId || '') &&
          Number.isSafeInteger(entry.amountCents) && entry.amountCents > 0 &&
          typeof entry.reason === 'string' && entry.reason.trim() && entry.reason.length <= 1000) pending.set(entry.orderId, entry);
    }
  } catch { /* Storage can be unavailable; retain retries in this page's memory. */ }

  function persist() {
    try { sessionStorage.setItem(storageKey, JSON.stringify([...pending.values()])); } catch {
      status.textContent = 'Browser retry storage unavailable. Keep this page open and retain the request ID before retrying.';
    }
  }
  function add(parent, tag, text) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = String(text);
    parent.append(node);
    return node;
  }
  function json(parent, heading, value) {
    const details = add(parent,'details'); add(details,'summary',heading);
    add(details, 'pre', JSON.stringify(value, null, 2));
  }
  function safeUrl(value) {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
    } catch { return null; }
  }
  function clearIdentity() {
    sampleMode=false;
    find('sample-banner').hidden=true;find('exit-sample').hidden=true;find('sample-stage-wrap').hidden=true;find('sample').hidden=false;find('advanced').hidden=false;
    find('list-heading').textContent='Recent orders';find('list-caption').textContent='Latest 100 orders in this project. Filters apply to this loaded list.';
    token = undefined; explicitToken = false; connected = false; orderRows = [];
    identity += 1;
    detailRevision += 1;
    selectedOrder = undefined;
    find('controls').hidden = true;
    for (const id of ['list', 'details', 'events','counts','supplier-setup']) find(id).replaceChildren();
    find('order').value = '';
    find('connect').hidden = true;
    status.textContent = 'Sign in above to view orders.';
  }
  window.addEventListener('goodcompany:admin-signed-out',clearIdentity);
  async function request(path, body) {
    // The demo is local-only. Never send its synthetic ID or any mutation to an API.
    if (sampleMode || path.includes(sampleId)) {
      if (body || !sampleMode || path !== '/'+sampleId) throw new Error('Sample preview is read-only. Exit it to use real order tools.');
      return sampleOrder().detail;
    }
    const generation = identity;
    if (!explicitToken) {
      const session = await auth()?.getSession?.();
      if (generation !== identity) throw new Error('Your session changed. Please sign in again.');
      if (!session?.data?.session?.access_token || session.error) {
        clearIdentity();
        throw new Error('Please sign in above to view your orders.');
      }
      token = session.data.session.access_token;
    }
    if (!token) throw new Error('Sign-in required.');
    const response = await fetch(base + path, { method: body ? 'POST' : 'GET', cache: 'no-store', credentials: 'same-origin',
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    if (generation !== identity) throw new Error('Your session changed. Please sign in again.');
    let data;
    try { data = await response.json(); } catch { throw new Error('Order service unavailable. Keep the original refund request for retry.'); }
    if (generation !== identity) throw new Error('Your session changed. Please sign in again.');
    if (!response.ok) {
      if ([401, 403].includes(response.status)) clearIdentity();
      throw new Error(typeof data.error === 'string' ? data.error : 'Administration request failed.');
    }
    return data;
  }
  async function run(button, operation) {
    if (button.disabled) return;
    button.disabled = true;
    try { await operation(); } catch (error) {
      status.textContent = error.message || 'We couldn’t load your orders. Please try again.';
      find('status-wrap').className = 'status-wrap is-error'; find('connect').hidden = connected || (!auth() && !explicitToken);
    }
    finally { button.disabled = false; }
  }
  async function loadOrders() {
    if(sampleMode) return showSample();
    if (loading) return;
    loading = true; const generation = identity; root.setAttribute('aria-busy','true');
    find('connect').hidden = true; find('status-wrap').className = 'status-wrap';
    status.textContent = 'Loading orders…';
    try {
    const { list,tracking } = await request('');
    if (generation !== identity) return;
    orderRows = list; connected = true;
    find('controls').hidden = false;
    find('supplier-setup').replaceChildren(); add(find('supplier-setup'),'strong',tracking?.configured ? 'Artelo connection' : 'Artelo setup required');
    add(find('supplier-setup'),'p',tracking?.message || 'Supplier tracking is not configured yet. No automatic manufacturing is enabled.');
    const guide=add(find('supplier-setup'),'details');add(guide,'summary','How the supplier connection will work');
    add(guide,'p','Payment → approved artwork → Artelo → production → shipping → delivery. Status tracking does not authorize manufacturing.');
    const setupLink=add(guide,'a','Artelo status and webhook documentation ↗');setupLink.href='https://www.artelo.com/artelo-api/documentation/webhooks';setupLink.target='_blank';setupLink.rel='noopener noreferrer';
    find('counts').replaceChildren();
    for (const [label,value] of [['Loaded orders',list.length],['Needs attention',list.filter(row => nextAction(row).attention).length],['Paid orders',list.filter(row => paymentStatus(row) === 'paid').length]]) {
      const card = add(find('counts'),'div'); card.className = 'count'; add(card,'span',label); add(card,'strong',value);
    }
    renderOrders();
    status.textContent = list.length ? 'Orders updated. Open an order to review its details or take action.' : 'No orders yet. Confirmed purchases will appear here; no test purchase is required to use this page.';
    } finally { loading = false; root.setAttribute('aria-busy','false'); if (generation !== identity) autoConnect(); }
  }
  const paymentStatus = row => row.payment?.status || row.checkout?.payment_status || row.status;
  function fulfillmentLabel(row) {
    const lifecycle=row.lifecycle;
    if (row.fulfillment?.manual_hold || row.fulfillment?.status==='held') return 'held';
    if (['Delivery Issue','Shipment Error'].includes(lifecycle?.shippingStatus)) return lifecycle.shippingStatus;
    if (['Shipped','Delivered'].includes(lifecycle?.status)) return lifecycle.shippingStatus || lifecycle.status;
    if (['Canceled','Ignored'].includes(lifecycle?.status)) return lifecycle.status;
    return lifecycle?.productionStatus || row.fulfillment?.supplier_status || row.fulfillment?.status || row.checkout?.fulfillment_status;
  }
  function nextAction(row) {
    const payment = paymentStatus(row), fulfillment = row.fulfillment?.status || row.checkout?.fulfillment_status;
    if (row.checkout?.shipping_review) return {text:'Review shipping address',attention:true};
    if (row.checkout?.risk_hold || payment === 'disputed') return {text:'Review payment issue',attention:true};
    if (row.fulfillment?.manual_hold || ['held','supplier_review','review','failed'].includes(fulfillment)) return {text:'Review held or failed order',attention:true};
    if (row.lifecycle?.warnings?.some(text => /Supplier issue|Shipping issue|Artelo needs|Unrecognized supplier|Artelo canceled|Artelo is ignoring/.test(text))) return {text:'Review supplier issue',attention:true};
    if (row.lifecycle?.stale) return {text:'Review overdue supplier update',attention:true};
    if (['refunded','partially_refunded'].includes(payment)) return {text:'Review refund details',attention:false};
    if (payment === 'paid' && !fulfillment) return {text:'Check fulfillment progress',attention:true};
    return {text:['shipped','delivered','Shipped','Delivered'].includes(row.lifecycle?.status || fulfillment) ? 'View shipment details' : payment === 'paid' ? 'View fulfillment progress' : 'View payment details',attention:false};
  }
  function renderOrders() {
    const query = find('search').value.trim().toLowerCase(), filter = find('filter').value;
    const rows = orderRows.filter(row => (!query || `${row.id} ${row.customerName || ''}`.toLowerCase().includes(query)) &&
      (filter === 'all' || filter === 'attention' && nextAction(row).attention || filter === 'paid' && paymentStatus(row) === 'paid' || filter === 'refunded' && ['refunded','partially_refunded'].includes(paymentStatus(row)) ||
        filter === 'production' && row.lifecycle?.status==='InProduction' || filter==='shipped' && ['Shipped','shipped'].includes(row.lifecycle?.status || row.checkout?.fulfillment_status) || filter==='delivered' && ['Delivered','delivered'].includes(row.lifecycle?.status || row.checkout?.fulfillment_status)));
    const parent = find('list'); parent.replaceChildren();
    if (!rows.length) { const empty = add(parent,'div'); empty.className = 'empty-state'; add(empty,'h3',orderRows.length ? 'No matching orders' : 'No orders yet'); add(empty,'p',orderRows.length ? 'Try another name, reference, or status filter.' : 'Orders will appear here when a customer checks out.'); return; }
    const table = add(parent,'table'), header = add(add(table,'thead'),'tr');
    const columns = ['Order','Customer','Placed (UTC)','Total','Payment','Fulfillment','Next action'];
    for (const title of columns) { const th = add(header,'th',title); th.scope = 'col'; }
    const body = add(table,'tbody');
    for (const row of rows) {
      const tr = add(body,'tr'); add(tr,'td',row.id.slice(0,8)+'…'); add(tr,'td',row.customerName || 'Name not recorded yet'); add(tr,'td',date(row.created_at)); add(tr,'td',money(row.total_cents));
      for (const value of [paymentStatus(row),fulfillmentLabel(row)]) { const badge = add(add(tr,'td'),'span',readable(value)); badge.className = 'badge' + (['held','failed','disputed','supplier_review','Delivery Issue','Shipment Error','QC Issue','Canceled','Ignored'].includes(value) ? ' warning' : ''); }
      const action = nextAction(row), button = add(add(tr,'td'),'button',action.text); button.className = 'secondary'; button.type = 'button'; button.setAttribute('aria-label',action.text+' for order '+row.id);
      button.onclick = () => run(button,() => showOrder(row.id));
      Array.from(tr.children).forEach((cell,index) => cell.setAttribute('data-label',columns[index]));
    }
  }
  async function showSample() {
    if(!sampleMode) return;
    detailRevision++;selectedOrder=undefined;find('details').replaceChildren();
    const sample=sampleOrder();orderRows=[sample.row];connected=true;
    find('controls').hidden=false;find('advanced').hidden=true;
    find('list-heading').textContent='Sample order';find('list-caption').textContent='One fictional order, displayed locally. It is not mixed with your real orders.';
    find('supplier-setup').replaceChildren();add(find('supplier-setup'),'strong','Sample supplier scenario · not connected');add(find('supplier-setup'),'p','Production and shipping updates below are examples, not live Artelo data.');
    find('counts').replaceChildren();for(const [label,value] of [['Sample orders',1],['Sample needs attention',nextAction(sample.row).attention?1:0],['Sample paid orders',1]]){const card=add(find('counts'),'div');card.className='count';add(card,'span',label);add(card,'strong',value);}
    find('search').value='';find('filter').value='all';renderOrders();
    await showOrder(sampleId);
  }
  async function showOrder(id) {
    if (!UUID.test(id)) throw new Error('Enter a valid order UUID.');
    selectedOrder = id;
    const revision = ++detailRevision;
    status.textContent = 'Loading order details…';
    const data = await request('/' + encodeURIComponent(id));
    if (revision !== detailRevision || selectedOrder !== id) return;
    const details = find('details');
    details.replaceChildren();
    find('order').value = id;
    const section = add(details, 'section');
    const heading = add(section,'div'); heading.className = 'heading-row'; add(heading, 'h2', (sampleMode?'Sample order · Milo':'Order ' + id.slice(0,8)+'…'));
    const close = add(heading,'button','Close details'); close.className = 'secondary'; close.type = 'button'; close.onclick = () => { detailRevision++; selectedOrder = undefined; details.replaceChildren(); };
    add(section,'p',`Full reference: ${id}`).className = 'note';
    if(data.lifecycle) {
      add(section,'h3','Order journey');
      const timeline=add(section,'ol');timeline.className='lifecycle';timeline.setAttribute('aria-label','Order journey');
      for(const [index,step] of data.lifecycle.steps.entries()){const li=add(timeline,'li');li.className=step.state;add(li,'span',step.state==='complete'?'✓':String(index+1));add(li,'strong',step.label);add(li,'span',step.state==='complete'?'Confirmed / inferred':step.state==='current'?'Next step':'Not reached');}
      for(const warning of data.lifecycle.warnings) add(section,'p',warning).className='lifecycle-warning';
      add(section,'p',`Production: ${data.lifecycle.productionStatus || 'No supplier update yet'} · Shipping: ${data.lifecycle.shippingStatus || 'No supplier update yet'}`).className='note';
      add(section,'p',data.lifecycle.lastCheckedAt ? `Last supplier check: ${new Date(data.lifecycle.lastCheckedAt).toLocaleString('en-US',{timeZone:'UTC'})} UTC${data.lifecycle.stale?' · Update is overdue':''}` : 'Supplier status has not been checked yet.').className='note';
      add(section,'p',data.lifecycle.note).className='note';
      add(section,'p','“Shipping purchased” means a label exists, not carrier pickup. “Shipped” is Artelo’s reported status; use carrier tracking for transit details. No delivery date is estimated here.').className='note';
      if(data.shipments?.length){add(section,'h3','Package tracking');const list=add(section,'ul');list.className='tracking-list';for(const shipment of data.shipments){const li=add(list,'li',`${shipment.carrier || 'Carrier'} · ${shipment.tracking_number} · ${readable(shipment.status)} `);const url=safeUrl(shipment.tracking_url);if(url && new URL(url).protocol==='https:'){const a=add(li,'a','Track package ↗');a.href=url;a.target='_blank';a.rel='noopener noreferrer';a.referrerPolicy='no-referrer';}}}
      if(data.supplierHistory?.length){const history=add(section,'details');add(history,'summary','Supplier update history (observed times)');for(const event of data.supplierHistory)add(history,'p',`${new Date(event.observed_at).toLocaleString('en-US',{timeZone:'UTC'})} UTC · ${event.snapshot.status}${event.snapshot.productionStatus ? ' · '+event.snapshot.productionStatus:''}${event.snapshot.shippingStatus ? ' · '+event.snapshot.shippingStatus:''}`);}
    }
    const { items, procurement_snapshot: procurement, ...summary } = data.order;
    const totals = add(section,'div'); totals.className = 'totals';
    for (const [label,value] of [['Order total',data.order.total_cents],['Payment received',data.payment?.settled_cents ?? data.order.settled_amount_cents],['Refunded',data.payment?.refunded_cents]]) { const cell = add(totals,'div'); add(cell,'span',label); add(cell,'strong',money(value)); }
    const grid = add(section,'div'); grid.className = 'detail-grid';
    const state = add(grid,'article'); add(state,'h3','Order progress'); add(state,'p','Payment: '+readable(data.payment?.status || data.checkout?.payment_status || data.order.status)); add(state,'p','Fulfillment: '+readable(data.lifecycle?.status || data.fulfillment?.supplier_status || data.fulfillment?.status || data.checkout?.fulfillment_status));
    if (typeof data.payment?.livemode === 'boolean') add(state,'p',data.payment.livemode ? 'Live payment' : 'Test payment · no real sale').className = 'note';
    if (data.checkout?.shipping_review) add(state,'p','Next step: review the shipping address.');
    if (data.fulfillment?.manual_hold) add(state,'p','This order is on hold. Review it before releasing.');
    const shipping = add(grid,'article'); add(shipping,'h3','Shipping address');
    const address = data.fulfillment?.shipping_address;
    if (address) for (const line of [address.name,address.street1,address.street2,[address.city,address.state,address.zipcode].filter(Boolean).join(', '),address.country].filter(Boolean)) add(shipping,'p',line);
    else add(shipping,'p','Shipping details have not been recorded yet.');
    add(section,'h3','Purchased artwork');
    for (const [index, item] of items.entries()) {
      const article = add(section, 'article');
      add(article, 'h3', item.petName || `Artwork ${index + 1}`);
      add(article,'p',[item.size,item.frame,item.quantity != null ? `Quantity: ${item.quantity}` : 'Quantity not recorded',item.linePayableCents != null ? money(item.linePayableCents) : null].filter(Boolean).join(' · '));
      const { previewUrl, ...snapshot } = item;
      const url = safeUrl(previewUrl);
      if (url) {
        const link = add(article, 'a', 'Open purchased-version preview (expires in five minutes)');
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.referrerPolicy = 'no-referrer';
        const image = add(article, 'img');
        image.src = url;
        image.alt = 'Purchased artwork version';
        image.referrerPolicy = 'no-referrer';
      } else if(sampleMode) {const art=add(article,'div','🐾');art.className='sample-artwork';art.setAttribute('aria-label','Decorative sample artwork placeholder');add(article,'p','Sample illustration placeholder — no customer photo or generated artwork.');}
      else add(article, 'p', 'Preview unavailable. Refresh to request a new signed link.');
      json(article,'Purchased configuration',snapshot);
    }
    const records = add(section,'details'); add(records,'summary','Financial records & activity history');
    add(records,'p',data.reconciliation).className = 'note';
    for (const [label,value] of [['Order totals',summary],['Checkout & cost estimates',data.checkout],['Payment references',data.payment],['Refund history',data.refunds],['Fulfillment records',data.fulfillment],['Purchase-time cost estimates',procurement],['Activity history (latest 100)',data.audit]]) json(records,label,value);
    if(sampleMode) {
      add(section,'p','Read-only sample: refunds, holds, shipping changes and supplier actions are unavailable. Demo tracking is not a real package.').className='lifecycle-warning';
      status.textContent='Sample preview loaded · fictional data only · no changes are saved.';
      return;
    }
    const actions = add(section, 'article');
    add(actions, 'h3', 'Manage fulfillment');
    add(actions,'p','A hold pauses fulfillment. Release only after reviewing payment, artwork, and shipping.').className = 'note';
    const reason = add(add(actions, 'label', 'Operational reason'), 'textarea');
    reason.maxLength = 1000;
    for (const action of ['hold', 'release']) {
      const button = add(actions, 'button', action === 'hold' ? 'Place on hold' : 'Release hold');
      button.type = 'button';
      button.onclick = () => run(button, async () => {
        if (!reason.value.trim()) { reason.focus(); throw new Error('Enter a reason first.'); }
        if (selectedOrder !== id) throw new Error('Reopen this order before taking action.');
        if (action === 'release' && !window.confirm('Release this order from hold? Confirm payment, artwork, and shipping have been reviewed.')) return;
        await request('/' + id, { action, reason: reason.value.trim() });
        if (selectedOrder === id) await showOrder(id);
        status.textContent = action === 'hold' ? 'Order placed on hold.' : 'Release action saved. Fulfillment will proceed only when all safety checks pass.';
      });
    }
    if (data.checkout?.shipping_review === true) shippingReview(section, id, data.fulfillment?.shipping_address);
    if (data.payment) refundForm(section, id, data.refunds);
    status.textContent = 'Order details loaded. Payment and refund status reflect verified provider updates.';
    section.scrollIntoView({block:'start',behavior:'smooth'});
  }
  function shippingReview(parent, id, address) {
    const article = add(parent, 'article');
    add(article, 'h3', 'Resolve shipping review — keep fulfillment held');
    add(article, 'p', 'Confirm the actual persisted address and reconcile the immutable shipping policy and charges. This cannot correct the address or release the hold. Ineligible or incomplete addresses require refund/recheckout.').className = 'note';
    json(article, 'Actual persisted shipping address (read-only)', address || null);
    const destination = address && { name: address.name, line1: address.street1, line2: address.street2 ?? null,
      city: address.city, state: address.state, postalCode: address.zipcode, country: address.country };
    const reason = add(add(article, 'label', 'Shipping reconciliation reason'), 'textarea');
    reason.maxLength = 1000;
    const button = add(article, 'button', 'Confirm actual address and resolve shipping review');
    button.type = 'button';
    button.disabled = !destination || ['name', 'line1', 'city', 'state', 'postalCode', 'country']
      .some(key => typeof destination[key] !== 'string' || !destination[key].trim());
    button.onclick = () => run(button, async () => {
      if (selectedOrder !== id) throw new Error('Reload this order before resolving shipping.');
      if (!reason.value.trim()) { reason.focus(); throw new Error('Enter a shipping reconciliation reason first.'); }
      if (!window.confirm('Confirm you reviewed this actual persisted address and reconciled shipping policy and charges. Resolve review without changing the address? Fulfillment stays held; release is a separate action.')) return;
      await request('/' + id, { action: 'resolve-shipping', reason: reason.value.trim(), destination });
      if (selectedOrder === id) await showOrder(id);
      status.textContent = 'Shipping review resolved and audited. Fulfillment remains held; release requires a separate operational action.';
    });
  }
  function refundForm(parent, id, refunds) {
    const retained = pending.get(id);
    const authoritative = retained && refunds.find(row => row.request_uuid === retained.requestId);
    if (authoritative?.external_id && authoritative.status !== 'requested') {
      // A verified webhook has settled this request. It is now visible in the
      // ledger; a later partial refund must use a genuinely new request ID.
      pending.delete(id);
      persist();
    }
    // Recover reservations even after a page was closed or local storage lost.
    const reserved = refunds.find(row => row.status === 'requested' && UUID.test(row.request_uuid || ''));
    if (!pending.has(id) && reserved) {
      pending.set(id, { orderId: id, requestId: reserved.request_uuid, amountCents: reserved.amount_cents, reason: reserved.reason });
      persist();
    }
    const form = add(parent, 'form');
    add(form, 'h3', 'Request a refund');
    form.className = 'action-form';
    add(form, 'p', 'Enter dollars, not cents. Requesting a refund places fulfillment on hold. The refund is final only after a verified payment-provider update.').className = 'note';
    const amount = add(add(form, 'label', 'Refund amount (USD)'), 'input');
    amount.type = 'text'; amount.inputMode = 'decimal'; amount.pattern = '[0-9]+(\\.[0-9]{1,2})?'; amount.placeholder = 'e.g. 25.00'; amount.required = true;
    const reason = add(add(form, 'label', 'Refund reason'), 'textarea');
    reason.maxLength = 1000; reason.required = true;
    const receipt = add(form, 'p');
    const button = add(form, 'button', 'Request refund');
    const restore = () => {
      const saved = pending.get(id);
      if (saved) {
        amount.value = (saved.amountCents/100).toFixed(2); reason.value = saved.reason;
        amount.readOnly = true; reason.readOnly = true;
        receipt.textContent = 'Retained request ID: ' + saved.requestId + '. Reuse these exact details when retrying.';
        button.textContent = 'Retry retained refund request';
      }
    };
    restore();
    form.onsubmit = event => {
      event.preventDefault();
      void run(button, async () => {
        if (selectedOrder !== id) throw new Error('Reopen this order before requesting a refund.');
        let saved = pending.get(id);
        if (!saved) {
          const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(amount.value.trim());
          const cents = match ? Number(match[1])*100+Number((match[2] || '').padEnd(2,'0')) : NaN;
          if (!Number.isSafeInteger(cents) || cents <= 0 || !reason.value.trim()) throw new Error('Enter a positive dollar amount with no more than two decimal places and a reason.');
          if (!window.confirm(`Request a refund of ${money(cents)}? This reserves funds and places fulfillment on hold.`)) return;
          saved = { orderId: id, requestId: crypto.randomUUID(), amountCents: cents, reason: reason.value.trim() };
          pending.set(id, saved); persist(); restore();
        }
        const result = await request('/' + id, { action: 'refund', requestId: saved.requestId, amountCents: saved.amountCents, reason: saved.reason });
        // Retain the retry descriptor even after success until an operator sees
        // the webhook state. Retries retrieve a bound refund or reuse Stripe's key.
        receipt.textContent = `Request ${saved.requestId} · Stripe refund ${result.refundId} · ${result.status}. ${result.message}`;
        status.textContent = 'Refund requested; verified webhook pending. Refresh the order to inspect authoritative state.';
      });
    };
  }
  async function loadWebhooks() {
    const { list } = await request('/webhooks');
    const events = find('events'); events.replaceChildren();
    const section = add(events, 'section');
    add(section, 'h2', 'Failed Stripe webhooks (latest 100, all orders)');
    if (!list.length) add(section, 'p', 'No failed webhooks.');
    for (const row of list) {
      const article = add(section, 'article');
      add(article, 'pre', JSON.stringify(row, null, 2));
      const button = add(article, 'button', 'Retry verified stored event'); button.type = 'button';
      button.onclick = () => run(button, async () => {
        await request('/webhooks/' + encodeURIComponent(row.id), { action: 'retry' });
        await loadWebhooks(); status.textContent = 'Stored webhook processed.';
      });
    }
    status.textContent = 'Failed webhook queue loaded.';
  }
  async function connect(value, explicit = false) {
    clearIdentity(); explicitToken = explicit;
    if (explicit && typeof value === 'string' && /^[A-Za-z0-9._-]+$/.test(value)) token = value;
    if (explicit && !token) return;
    await loadOrders();
  }
  // Explicit integration hook: token stays only in this closure, is never
  // rendered, logged, returned or persisted. No bearer input exists in the UI.
  window.goodcompanyCommerceAdmin = Object.freeze({
    setAccessToken: value => connect(value, true).catch(error => { status.textContent = error.message; }),
    disconnect: () => { explicitToken = false; clearIdentity(); },
  });
  find('connect').onclick = () => run(find('connect'), () => connect());
  find('sample').onclick = () => run(find('sample'),async()=>{
    clearIdentity();sampleMode=true;find('sample').hidden=true;find('sample-banner').hidden=false;find('exit-sample').hidden=false;find('sample-stage-wrap').hidden=false;
    find('status-wrap').className='status-wrap';await showSample();
  });
  find('sample-stage').addEventListener('change',()=>{if(sampleMode) void run(find('sample-stage'),showSample);});
  find('sample-stage').setAttribute('aria-label','Preview stage');
  find('exit-sample').onclick = () => {clearIdentity();autoConnect();};
  find('refresh').onclick = () => run(find('refresh'), loadOrders);
  find('webhooks').onclick = () => run(find('webhooks'), loadWebhooks);
  find('search').addEventListener('input',renderOrders);
  find('filter').addEventListener('change',renderOrders);
  find('lookup').onsubmit = event => {
    event.preventDefault();
    void run(find('lookup').querySelector('button'), () => showOrder(find('order').value.trim()));
  };
  window.addEventListener('goodcompany:signed-out', () => { explicitToken = false; clearIdentity(); });
  document.addEventListener('goodcompany:signed-out', () => { explicitToken = false; clearIdentity(); });
  function autoConnect() {
    // The shared sign-in component may initialize after this script. Never read
    // getSession synchronously while Supabase holds its auth callback lock.
    window.setTimeout(async () => {
      if (sampleMode || connected || loading || explicitToken) return;
      const session = await auth()?.getSession?.();
      if (!sampleMode && session?.data?.session && !session.error) void run(find('connect'),() => connect());
    },0);
  }
  window.addEventListener('goodcompany:admin-ready',autoConnect);
  autoConnect();
})();