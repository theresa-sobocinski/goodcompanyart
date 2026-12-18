(() => {
  // Orders: one table of every order, and one view per order with everything needed to act on it.
  const root = document.getElementById('commerce-admin');
  if (!root || root.dataset.initialized) return;
  root.dataset.initialized = 'true';
  const find = id => document.getElementById('commerce-' + id);
  const status = find('status');
  const view = find('view');
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const base = '/api/admin/orders';
  const storageKey = 'goodcompany-commerce-refund-requests-v1';
  let token, identity = 0, selectedOrder, explicitToken = false, connected = false, loading = false;
  let rows = [], filter = 'needs', query = '', example = false;

  const auth = () => window.goodcompanyAuth?.auth || window.goodcompanyAuth?.client?.auth || window.goodcompanyAuth;
  const money = value => value == null ? '–' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(value) / 100);
  const day = value => value ? new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
  const when = value => value ? new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  const orderNumber = id => '#' + String(id).replace(/-/g, '').slice(0, 6).toUpperCase();
  const frames = { oak: 'Natural oak', black: 'Black', white: 'White', dark: 'Dark oak', 'metal-white': 'White metal',
    'metal-black': 'Black metal', 'metal-silver': 'Silver metal', 'metal-gold': 'Gold metal' };
  const describe = item => [item.size, frames[item.frame] || item.frame].filter(Boolean).join(' · ');
  function add(parent, tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = String(text);
    if (className) node.className = className;
    parent.append(node);
    return node;
  }
  function json(parent, heading, value) {
    const details = add(parent, 'details'); add(details, 'summary', heading);
    add(details, 'pre', JSON.stringify(value, null, 2));
  }
  const safeUrl = value => { try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username ? url.href : null; } catch { return null; } };

  // One plain status per order, and whether it is waiting on you.
  function stateOf(row) {
    const supplier = row.fulfillment?.supplier_status;
    const payment = row.payment?.status || row.checkout?.payment_status;
    if (payment === 'refunded') return ['Refunded', 'quiet', false];
    if (row.fulfillment?.manual_hold || row.fulfillment?.status === 'held') return ['On hold', 'you', true];
    if (row.printsAwaitingApproval) return ['Approve print', 'you', true];
    if (row.printProblems) return ['Print problem', 'you', true];
    if (row.checkout?.shipping_review) return ['Check address', 'you', true];
    if (supplier === 'PendingFulfillmentAction') return ['Artelo needs you', 'you', true];
    if (supplier === 'Delivered') return ['Delivered', 'done', false];
    if (supplier === 'Shipped') return ['Shipped', 'done', false];
    if (supplier === 'InProduction') return ['Being printed', 'going', false];
    if (['Canceled', 'Ignored'].includes(supplier)) return [supplier === 'Ignored' ? 'Test order' : 'Canceled', 'quiet', false];
    if (supplier || row.fulfillment?.status === 'submitted') return ['With Artelo', 'going', false];
    if (payment && payment !== 'paid' && payment !== 'partially_refunded') return ['Awaiting payment', 'quiet', false];
    if (!(row.summary || []).some(item => item.size)) return ['Digital only', 'done', false];
    return ['Preparing print', 'going', false];
  }

  async function request(path, body, api = base) {
    if (example) throw new Error('This is an example order. Nothing is saved or sent.');
    const generation = identity;
    if (!explicitToken) {
      const session = await auth()?.getSession?.();
      if (generation !== identity) throw new Error('Your session changed. Please sign in again.');
      if (!session?.data?.session?.access_token || session.error) { clearIdentity(); throw new Error('Sign in above to see your orders.'); }
      token = session.data.session.access_token;
    }
    if (!token) throw new Error('Sign-in required.');
    const response = await fetch(api + path, { method: body ? 'POST' : 'GET', cache: 'no-store', credentials: 'same-origin',
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    if (generation !== identity) throw new Error('Your session changed. Please sign in again.');
    let data;
    try { data = await response.json(); } catch { throw new Error('The order service is unavailable. Try again.'); }
    if (!response.ok) {
      if ([401, 403].includes(response.status) && api === base) clearIdentity();
      const error = new Error(typeof data.error === 'string' ? data.error : 'Something went wrong. Try again.');
      error.status = response.status;
      throw error;
    }
    return data;
  }
  async function run(button, operation) {
    if (button?.disabled) return;
    if (button) button.disabled = true;
    try { await operation(); } catch (error) { status.textContent = error.message || 'Something went wrong. Try again.'; }
    finally { if (button) button.disabled = false; }
  }
  function clearIdentity() {
    token = undefined; explicitToken = false; connected = false; rows = []; identity += 1; selectedOrder = undefined;
    view.replaceChildren(); find('nav-count').hidden = true;
    status.textContent = 'Sign in above to see your orders.';
  }
  window.addEventListener('goodcompany:admin-signed-out', clearIdentity);

  const pending = new Map();
  function persist() {
    try { sessionStorage.setItem(storageKey, JSON.stringify([...pending.values()])); } catch {
      status.textContent = 'Browser retry storage unavailable. Keep this page open and retain the request ID before retrying.';
    }
  }
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || '[]');
    if (Array.isArray(saved)) for (const entry of saved) {
      if (UUID.test(entry?.orderId || '') && UUID.test(entry?.requestId || '') && Number.isSafeInteger(entry.amountCents) &&
          entry.amountCents > 0 && typeof entry.reason === 'string' && entry.reason.trim() && entry.reason.length <= 1000) pending.set(entry.orderId, entry);
    }
  } catch { /* Storage can be unavailable; retain retries in this page's memory. */ }


  // ---------- Example data (shown only when you ask; nothing is real or saved) ----------
  const exampleImage = '/artwork/martini-dachshund-example-v2.png';
  const ago = hours => new Date(Date.now() - hours * 3600e3).toISOString();
  const steps = current => ['Payment confirmed', 'Artwork approved', 'Sent to Artelo', 'Supplier accepted', 'In production', 'Shipped', 'Delivered']
    .map((label, index) => ({ label, state: index < current ? 'complete' : index === current ? 'current' : 'pending' }));
  const exampleRows = () => [
    { id: 'aaaaaaaa-0000-4000-8000-000000000001', created_at: ago(2), customerName: 'Jamie Rivera', total_cents: 10400, payment: { status: 'paid' },
      fulfillment: { status: 'preparing' }, printsAwaitingApproval: 1, summary: [{ size: '18 × 24', frame: 'dark', quantity: 1, digital: true }], shipments: [], thumbnailUrl: exampleImage, lifecycle: { steps: steps(1) } },
    { id: 'bbbbbbbb-0000-4000-8000-000000000002', created_at: ago(30), customerName: 'Priya Shah', total_cents: 8900, payment: { status: 'paid' },
      fulfillment: { status: 'submitted', supplier_status: 'InProduction' }, summary: [{ size: '12 × 16', frame: 'oak', quantity: 1 }], shipments: [], thumbnailUrl: exampleImage, lifecycle: { steps: steps(4) } },
    { id: 'cccccccc-0000-4000-8000-000000000003', created_at: ago(120), customerName: 'Alex Kim', total_cents: 8400, payment: { status: 'paid' },
      fulfillment: { status: 'submitted', supplier_status: 'Shipped' }, summary: [{ size: '9 × 12', frame: 'black', quantity: 1, digital: true }],
      shipments: [{ carrier: 'USPS', tracking_number: '9400111899223344556677', tracking_url: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223344556677', status: 'shipped', shipped_at: ago(40) }],
      thumbnailUrl: exampleImage, lifecycle: { steps: steps(6) } },
  ];
  function exampleDetail(id) {
    const row = exampleRows().find(item => item.id === id);
    const review = row.printsAwaitingApproval > 0;
    const detail = { order: { ...row, items: row.summary.map((item, index) => ({ id: 'item-' + index, ...item, digitalAddon: item.digital,
        linePayableCents: row.total_cents, previewUrl: exampleImage, digitalDownloadUrl: item.digital ? exampleImage : null })) },
      payment: { status: 'paid', settled_cents: row.total_cents, refunded_cents: 0 }, checkout: {}, refunds: [], audit: [], shipments: row.shipments,
      fulfillment: { ...row.fulfillment, shipping_address: { name: row.customerName, street1: '12 Elm St', city: 'Portland', state: 'OR', zipcode: '97201', country: 'US' } },
      lifecycle: { ...row.lifecycle, warnings: [] }, customerEmail: 'customer@example.com',
      emails: row.summary.some(item => item.digital) ? [{ kind: 'digital', status: 'delivered', created_at: row.created_at }] : [] };
    const print = { lines: [{ id: 'example-line', order_item_id: 'item-0', status: review ? 'review' : 'ready',
      assets: { preview: exampleImage, printImage: exampleImage },
      print: { upscale: { upscaledPpi: 241, fidelity: { meanDifference: 2.8, maxBlockColorShift: 7.2, limits: { maxMeanDifference: 10, maxBlockColorShift: 16 } } } } }] };
    return { detail, print };
  }

  // ---------- Order list ----------
  async function loadOrders() {
    loading = true;
    status.textContent = 'Loading orders…';
    try {
      rows = example ? exampleRows() : (await request('')).list || [];
      connected = !example;
      renderList();
    } finally { loading = false; }
  }
  function renderList() {
    selectedOrder = undefined;
    view.replaceChildren();
    const needs = rows.filter(row => stateOf(row)[2]);
    const count = find('nav-count');
    count.textContent = String(needs.length); count.hidden = example || !needs.length;
    add(view, 'h1', 'Orders');
    if (example) exampleBanner();
    if (!rows.length) {
      status.textContent = '';
      const empty = add(view, 'div', null, 'empty');
      add(empty, 'p', 'No orders yet. When customers buy, they’ll show up here.');
      const show = add(empty, 'button', 'Show an example', 'secondary');
      show.onclick = () => { example = true; void run(show, loadOrders); };
      return;
    }
    if (filter === 'needs' && !needs.length) filter = 'all';
    const bar = add(view, 'div', null, 'toolbar');
    for (const [key, label, list] of [['needs', 'Needs you', needs], ['all', 'All orders', rows]]) {
      const chip = add(bar, 'button', `${label} (${list.length})`, 'chip');
      chip.type = 'button'; chip.setAttribute('aria-pressed', String(filter === key));
      chip.onclick = () => { filter = key; renderList(); };
    }
    const search = add(bar, 'input', null, 'search');
    search.type = 'search'; search.placeholder = 'Search name or order #'; search.value = query;
    search.setAttribute('aria-label', 'Search orders');
    search.oninput = () => { query = search.value; renderRows(tbody); };
    const table = add(view, 'table', null, 'orders');
    const head = add(add(table, 'thead'), 'tr');
    for (const label of ['Order', 'Item', 'Status', 'Tracking', 'Total']) add(head, 'th', label);
    const tbody = add(table, 'tbody');
    renderRows(tbody);
    status.textContent = '';
  }
  function renderRows(tbody) {
    tbody.replaceChildren();
    const term = query.trim().toLowerCase().replace(/^#/, '');
    const visible = rows.filter(row => (filter === 'all' || stateOf(row)[2]) && (!term ||
      (row.customerName || '').toLowerCase().includes(term) || row.id.replace(/-/g, '').toLowerCase().startsWith(term)));
    if (!visible.length) { add(add(tbody, 'tr'), 'td', 'No matching orders.').colSpan = 5; return; }
    for (const row of visible) {
      const tr = add(tbody, 'tr');
      const who = add(add(tr, 'td'), 'div', null, 'who');
      if (row.thumbnailUrl) { const img = add(who, 'img'); img.src = row.thumbnailUrl; img.alt = ''; } else add(who, 'span', null, 'thumb-empty');
      const name = add(who, 'div');
      add(name, 'strong', row.customerName || 'Customer');
      add(name, 'small', `${orderNumber(row.id)} · ${day(row.created_at)}`);
      const items = add(tr, 'td', null, 'cell');
      for (const item of row.summary || []) {
        add(items, 'span', (item.size ? describe(item) : 'Digital copy') + (item.quantity > 1 ? ` × ${item.quantity}` : ''));
        if (item.digital && item.size) add(items, 'small', '+ digital copy');
      }
      const [label, tone] = stateOf(row);
      add(add(tr, 'td'), 'span', label, 'pill ' + tone);
      const track = add(tr, 'td', null, 'cell');
      const shipment = (row.shipments || [])[0];
      if (shipment?.tracking_number) {
        const url = safeUrl(shipment.tracking_url);
        const text = `${shipment.carrier || 'Track'} ${shipment.tracking_number.slice(-6)}`;
        if (url) { const link = add(track, 'a', text + ' ↗'); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.onclick = event => event.stopPropagation(); }
        else add(track, 'span', text);
        if (shipment.delivered_at || shipment.shipped_at) add(track, 'small', shipment.delivered_at ? 'Delivered ' + day(shipment.delivered_at) : 'Shipped ' + day(shipment.shipped_at));
      } else add(track, 'span', '–', 'muted');
      add(tr, 'td', money(row.total_cents));
      tr.tabIndex = 0;
      tr.onclick = () => void run(null, () => showOrder(row.id));
      tr.onkeydown = event => { if (event.key === 'Enter') tr.onclick(); };
    }
  }
  function exampleBanner() {
    const banner = add(view, 'div', null, 'example-banner');
    add(banner, 'strong', 'Example orders. ');
    add(banner, 'span', 'Made up to show how this page works. Nothing here is real, saved or sent. ');
    const leave = add(banner, 'button', 'Hide examples', 'link');
    leave.onclick = () => { example = false; rows = []; void run(null, loadOrders); };
  }

  // ---------- One order ----------
  async function showOrder(id) {
    if (!example && !UUID.test(id)) throw new Error('Enter a full order reference.');
    selectedOrder = id;
    status.textContent = 'Loading order…';
    let detail, print = null;
    if (example) ({ detail, print } = exampleDetail(id));
    else {
      [detail, print] = await Promise.all([request('/' + id),
        request('/' + id, undefined, '/api/admin/print').catch(error => { if (error.status === 404) return null; throw error; })]);
    }
    if (selectedOrder !== id) return;
    view.replaceChildren();
    const back = add(view, 'button', '← All orders', 'link');
    back.onclick = () => renderList();
    if (example) exampleBanner();
    const { order, payment, fulfillment, lifecycle, shipments = [], refunds = [], audit = [], checkout = {} } = detail;
    const row = rows.find(item => item.id === id) || order;
    const head = add(view, 'div', null, 'detail-head');
    add(head, 'h1', `${fulfillment?.shipping_address?.name || row.customerName || 'Customer'} · ${orderNumber(id)}`);
    add(head, 'span', `${when(order.created_at)} · ${money(payment?.settled_cents ?? order.total_cents)}${detail.customerEmail ? ' · ' + detail.customerEmail : ''}`, 'muted');

    const act = (button, body, done, api = base) => run(button, async () => {
      await request('/' + id, body, api);
      status.textContent = done;
      await showOrder(id);
    });

    // What needs you, at the top.
    if (fulfillment?.manual_hold || fulfillment?.status === 'held') {
      const box = add(view, 'div', null, 'card alert');
      add(box, 'h3', 'This order is on hold');
      add(box, 'p', fulfillment.error_message ? 'Reason: ' + fulfillment.error_message.replace(/_/g, ' ') : 'It won’t be sent to Artelo until you release it.');
      const release = add(box, 'button', 'Release hold', 'primary');
      release.onclick = () => act(release, { action: 'release', reason: 'Released from Orders' }, 'Hold released.');
    }

    // Where the order is.
    const progress = add(view, 'div', null, 'card');
    add(progress, 'h3', 'Where it is');
    const list = add(progress, 'ol', null, 'steps');
    for (const step of lifecycle?.steps || []) add(list, 'li', (step.state === 'complete' ? '✓ ' : step.state === 'current' ? '→ ' : '○ ') + step.label + (step.state === 'current' ? ' (next)' : ''), step.state);
    for (const shipment of shipments) {
      const line = add(progress, 'p');
      line.append(`${shipment.delivered_at ? 'Delivered ' + when(shipment.delivered_at) : 'Shipped' + (shipment.shipped_at ? ' ' + when(shipment.shipped_at) : '')}${shipment.carrier ? ' · ' + shipment.carrier : ''} · `);
      const url = safeUrl(shipment.tracking_url);
      if (url) { const link = add(line, 'a', 'Track ' + (shipment.tracking_number || 'package') + ' ↗'); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; }
      else if (shipment.tracking_number) line.append('Tracking ' + shipment.tracking_number);
    }
    for (const warning of lifecycle?.warnings || []) add(progress, 'p', warning, 'warn');

    // Each item: the print check and the digital copy.
    const printLines = print?.lines || [];
    (order.items || []).forEach((item, index) => {
      const card = add(view, 'div', null, 'card');
      add(card, 'h3', `${item.size ? describe(item) : 'Digital copy'}${item.quantity > 1 ? ' × ' + item.quantity : ''} · ${money(item.linePayableCents)}`);
      const grid = add(card, 'div', null, 'item');
      const left = add(grid, 'div');
      const line = printLines.find(entry => entry.order_item_id === item.id) || (printLines.length === (order.items || []).length ? printLines[index] : null);
      if (item.size) printCheck(left, line, act);
      else if (item.previewUrl) { const img = add(left, 'img'); img.src = item.previewUrl; img.alt = ''; img.style.maxWidth = '220px'; }
      const right = add(grid, 'div');
      if (item.digitalAddon) digitalCopy(right, item, detail);
      else if (item.size) add(right, 'p', 'No digital copy on this item.', 'muted');
    });

    // Shipping address.
    const address = fulfillment?.shipping_address;
    if (address) {
      const card = add(view, 'div', null, 'card');
      add(card, 'h3', 'Ships to');
      add(card, 'p', [address.name, address.street1, address.street2, `${address.city || ''}, ${address.state || ''} ${address.zipcode || ''}`, address.country].filter(Boolean).join('\n')).style.whiteSpace = 'pre-line';
    }

    // Everything else, folded away.
    const more = add(view, 'details', null, 'more');
    add(more, 'summary', 'Refund, hold and history');
    if (!example) {
      if (!fulfillment?.manual_hold && !fulfillment?.supplier_order_id && fulfillment) {
        const hold = add(more, 'button', 'Put order on hold', 'secondary');
        hold.onclick = () => {
          const reason = window.prompt('Why are you holding this order? (for your records)', 'Needs a closer look');
          if (reason?.trim()) void act(hold, { action: 'hold', reason: reason.trim() }, 'Order put on hold.');
        };
      }
      if (checkout?.shipping_review) shippingReview(more, id, fulfillment?.shipping_address);
      refundForm(more, id, refunds);
    }
    if (refunds.length) { add(more, 'h3', 'Refunds'); for (const refund of refunds) add(more, 'p', `${money(refund.amount_cents)} · ${refund.status} · ${when(refund.created_at)} · ${refund.reason || ''}`); }
    add(more, 'h3', 'History');
    if (!audit.length) add(more, 'p', 'Nothing recorded yet.', 'muted');
    for (const entry of audit) add(more, 'p', [when(entry.created_at), entry.actor, entry.action, entry.reason].filter(Boolean).join(' · '), 'muted');
    json(more, 'Technical details', { payment, checkout, fulfillment: { ...fulfillment, shipping_address: undefined }, lifecycle, emails: detail.emails });
    status.textContent = '';
    window.scrollTo(0, 0);
  }

  // Customer-approved preview next to the image in the print file; click zooms both to the same spot.
  function printCheck(parent, line, act) {
    if (!line) { add(parent, 'p', 'The print file is being prepared.', 'muted'); return; }
    if (['queued', 'running'].includes(line.status)) add(parent, 'p', 'The print file is being made. Check back in a minute.', 'muted');
    if (['held', 'failed'].includes(line.status)) add(parent, 'p', 'This print was stopped: ' + String(line.error_message || 'unknown reason').replace(/_/g, ' ') + '.', 'bad');
    const fidelity = line.print?.upscale?.fidelity;
    if (fidelity) {
      const close = fidelity.meanDifference > 0.7 * fidelity.limits.maxMeanDifference || fidelity.maxBlockColorShift > 0.7 * fidelity.limits.maxBlockColorShift;
      add(parent, 'p', close ? '⚠ The sharpened print is a little further from the preview than usual. Look closely.' : '✓ The sharpened print matches what the customer approved.', close ? 'warn' : 'ok');
    }
    const pair = add(parent, 'div', null, 'pair');
    const images = [];
    for (const [url, label] of [[line.assets?.preview, 'Customer approved'], [line.assets?.printImage, 'Will be printed']]) {
      const figure = add(pair, 'figure', null, 'compare');
      const frame = add(figure, 'div');
      if (url) { const img = add(frame, 'img'); img.src = url; img.alt = label; images.push(img); } else add(frame, 'p', 'Not ready yet', 'muted');
      add(figure, 'figcaption', label);
      frame.onclick = event => {
        const rect = frame.getBoundingClientRect();
        const x = (event.clientX - rect.left) / rect.width * 100, y = (event.clientY - rect.top) / rect.height * 100;
        const zoom = !images[0]?.classList.contains('zoomed');
        for (const img of images) { img.style.transformOrigin = `${x}% ${y}%`; img.classList.toggle('zoomed', zoom); }
      };
    }
    const actions = add(parent, 'div', null, 'actions');
    if (line.status === 'review') {
      const approve = add(actions, 'button', 'Approve print', 'primary');
      approve.onclick = () => act(approve, { action: 'approve', jobId: line.id, reason: 'Matches approved preview' }, 'Print approved.', '/api/admin/print');
    } else if (line.status === 'ready') add(actions, 'span', '✓ Approved', 'ok');
    if (['held', 'failed'].includes(line.status)) {
      const retry = add(actions, 'button', 'Try again', 'primary');
      retry.onclick = () => act(retry, { action: 'retry', jobId: line.id, reason: 'Retried from Orders' }, 'Trying again.', '/api/admin/print');
    }
  }

  // The digital copy: download it yourself, and see whether the customer's email arrived.
  function digitalCopy(parent, item, detail) {
    add(parent, 'h3', 'Digital copy');
    const mail = (detail.emails || []).find(entry => entry.kind === 'digital') || (detail.emails || []).find(entry => entry.kind === 'confirmation');
    const words = { queued: 'is waiting to send', running: 'is sending', retry: 'is retrying', accepted: 'was sent', delivered: 'was delivered',
      bounced: 'bounced and didn’t reach them', failed: 'failed to send', complained: 'was marked as spam', suppressed: 'was blocked by their inbox', review: 'wasn’t sent (no email on file)' };
    if (mail) {
      const bad = ['bounced', 'failed', 'complained', 'suppressed', 'review'].includes(mail.status);
      add(parent, 'p', `Download email ${words[mail.status] || mail.status}${detail.customerEmail ? ' to ' + detail.customerEmail : ''} · ${day(mail.created_at)}`, bad ? 'bad' : 'muted');
    } else add(parent, 'p', 'The download email hasn’t gone out yet.', 'muted');
    const url = safeUrl(item.digitalDownloadUrl) || (item.digitalDownloadUrl?.startsWith('/') ? item.digitalDownloadUrl : null);
    if (url) {
      const link = add(parent, 'a', 'Download file', 'button');
      link.href = url; link.rel = 'noopener noreferrer';
      if (example) link.download = 'example.png';
      add(parent, 'p', 'This is the full-resolution file they bought. You can email it to them yourself.', 'muted');
    } else add(parent, 'p', 'Download is available once payment is confirmed.', 'muted');
  }

  // ---------- Kept tools: refunds and shipping review (unchanged behavior) ----------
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

  // ---------- Rarely needed tools ----------
  async function loadWebhooks(parent) {
    const { list } = await request('/webhooks');
    parent.replaceChildren();
    if (!list.length) { add(parent, 'p', 'No failed payment updates.', 'muted'); return; }
    for (const row of list) {
      add(parent, 'pre', JSON.stringify(row, null, 2));
      const button = add(parent, 'button', 'Retry this update', 'secondary'); button.type = 'button';
      button.onclick = () => run(button, async () => { await request('/webhooks/' + encodeURIComponent(row.id), { action: 'retry' }); await loadWebhooks(parent); status.textContent = 'Payment update processed.'; });
    }
  }
  function tools() {
    if (document.getElementById('commerce-tools')) return;
    const more = document.createElement('details');
    more.className = 'more'; more.id = 'commerce-tools';
    root.append(more);
    add(more, 'summary', 'More tools');
    const form = add(more, 'form');
    const input = add(add(form, 'label', 'Open an order by its full reference'), 'input');
    input.maxLength = 36; input.autocomplete = 'off';
    add(form, 'button', 'Open order', 'secondary');
    form.onsubmit = event => { event.preventDefault(); void run(form.querySelector('button'), () => showOrder(input.value.trim())); };
    const hooks = add(more, 'button', 'Check failed payment updates', 'secondary');
    const out = add(more, 'div');
    hooks.onclick = () => run(hooks, () => loadWebhooks(out));
  }

  async function connect(value, explicit = false) {
    clearIdentity(); explicitToken = explicit;
    if (explicit && typeof value === 'string' && /^[A-Za-z0-9._-]+$/.test(value)) token = value;
    if (explicit && !token) return;
    await loadOrders();
    tools();
  }
  // Integration hook for tests: the token stays in this closure and is never rendered or stored.
  window.goodcompanyCommerceAdmin = Object.freeze({
    setAccessToken: value => connect(value, true).catch(error => { status.textContent = error.message; }),
    disconnect: () => { explicitToken = false; clearIdentity(); },
  });
  window.addEventListener('goodcompany:signed-out', () => { explicitToken = false; clearIdentity(); });
  function autoConnect() {
    // The shared sign-in may initialize after this script; never read the session inside its callback.
    window.setTimeout(async () => {
      if (example || connected || loading || explicitToken) return;
      const session = await auth()?.getSession?.();
      if (session?.data?.session && !session.error) void run(null, () => connect());
    }, 0);
  }
  window.addEventListener('goodcompany:admin-ready', autoConnect);
  autoConnect();
})();
