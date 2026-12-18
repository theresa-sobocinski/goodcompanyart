(() => {
  // Print orders: a simple approval queue. Uses the dashboard sign-in above (no pasted tokens).
  const find = id => document.getElementById(id);
  const status = find('status');
  const view = find('view');
  const base = '/api/admin/print';
  let generation = 0, connected = false;

  const auth = () => window.goodcompanyAuth?.auth || window.goodcompanyAuth?.client?.auth || window.goodcompanyAuth;
  const add = (parent, tag, text, className) => {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    if (className) element.className = className;
    parent.append(element);
    return element;
  };
  const orderNumber = id => '#' + String(id).replace(/-/g, '').slice(0, 6).toUpperCase();
  const when = value => value ? new Date(value).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  const frames = { oak: 'Natural oak', black: 'Black', white: 'White', dark: 'Dark oak',
    'metal-white': 'White metal', 'metal-black': 'Black metal', 'metal-silver': 'Silver metal', 'metal-gold': 'Gold metal' };
  const describe = item => item ? [item.size, frames[item.frame] || item.frame].filter(Boolean).join(' · ') : '';

  // Plain-English versions of the worker's hold codes.
  const problems = {
    print_upscale_required: 'The print file wasn’t made because the upscaler wasn’t available on the print computer.',
    print_upscale_failed: 'The upscaler failed on this artwork. Try again; if it keeps failing, check the print computer.',
    upscale_changed_artwork: 'The sharpened image didn’t match what the customer approved, so it was stopped. Look at it before trying again.',
    print_not_upscaled: 'This print file wasn’t sharpened, so it was stopped before reaching Artelo.',
    master_or_print_validation_failed: 'The print file couldn’t be made from this artwork.',
    artwork_asset_missing: 'The artwork file is missing from storage.',
    supplier_mapping_unverified: 'This size and frame isn’t verified with Artelo yet.',
    supplier_environment_disabled: 'Sending to Artelo is switched off.',
    verified_shipping_address_missing: 'The shipping address hasn’t been confirmed.',
  };
  const problemText = code => code ? problems[code] || `Stopped: ${code.replace(/_/g, ' ')}.` : '';

  const stages = {
    needs_approval: ['Needs your approval', 'Check each print, then approve it to send it to Artelo.'],
    problem: ['Needs attention', 'Something stopped these orders. Open one to see what and try again.'],
    on_hold: ['On hold', 'These won’t be sent until you take them off hold.'],
    preparing: ['Being prepared', 'Print files are being made. They’ll move to “Needs your approval” when ready.'],
    sent: ['With Artelo', 'Artelo has these and is printing or packing them.'],
    shipped: ['Shipped', 'On the way to the customer.'],
    delivered: ['Delivered', 'The carrier reports these as delivered.'],
  };
  // Artelo's status words, in plain English.
  const arteloStatus = {
    Received: 'Artelo received the order', ImagesProcessing: 'Artelo is checking the print file',
    PendingFulfillmentAction: 'Artelo needs something from you before printing', InProduction: 'Being printed and framed',
    Shipped: 'Shipped', Delivered: 'Delivered', Canceled: 'Canceled by Artelo', Ignored: 'Test order: Artelo won’t print it',
  };
  const plainStatus = value => arteloStatus[value] || value || '';

  // A made-up order so you can see how the page works before real orders arrive. Nothing here is saved or sent.
  let example = false;
  const exampleId = 'e8a3b1c4-0000-4000-8000-000000000000';
  const exampleImage = '/artwork/martini-dachshund-example-v2.png';
  const exampleList = () => {
    const ago = hours => new Date(Date.now() - hours * 3600e3).toISOString();
    return [
      { order_id: exampleId, created_at: ago(2), stage: 'needs_approval', customer: 'Example customer', items: [{ size: '18 × 24', frame: 'dark' }], thumbnail: exampleImage },
      { order_id: 'f2c7d0e9-0000-4000-8000-000000000002', created_at: ago(70), stage: 'shipped', customer: 'Example customer', items: [{ size: '12 × 16', frame: 'oak' }], supplier_status: 'Shipped', example: 'shipped' },
    ];
  };
  const exampleOrder = id => {
    const shipped = id !== exampleId;
    const steps = ['Payment confirmed','Artwork approved','Sent to Artelo','Supplier accepted','In production','Shipped','Delivered']
      .map((label, index) => ({ label, state: shipped ? (index < 6 ? 'complete' : 'current') : (index < 1 ? 'complete' : index === 1 ? 'current' : 'pending') }));
    return { fulfillment: { status: shipped ? 'submitted' : 'preparing', customer: 'Example customer', supplier_order_id: shipped ? 'example' : null,
        supplier_status: shipped ? 'Shipped' : null, created_at: new Date(Date.now() - (shipped ? 70 : 2) * 3600e3).toISOString() },
      lines: [{ id: 'example-line', status: shipped ? 'ready' : 'review', item: { size: shipped ? '12 × 16' : '18 × 24', frame: shipped ? 'oak' : 'dark' },
        assets: { preview: exampleImage, printImage: exampleImage },
        print: { upscale: { upscaledPpi: 241, fidelity: { meanDifference: 2.8, maxBlockColorShift: 7.2, limits: { maxMeanDifference: 10, maxBlockColorShift: 16 } } } } }],
      audit: [], progress: { steps, warnings: [], lastCheckedAt: new Date(Date.now() - 1800e3).toISOString(),
        shipments: shipped ? [{ carrier: 'USPS', tracking_number: '9400 1000 0000 0000 0000 00', tracking_url: null, status: 'shipped',
          shipped_at: new Date(Date.now() - 20 * 3600e3).toISOString() }] : [] } };
  };

  async function api(path, body) {
    const revision = generation;
    const session = await auth()?.getSession?.();
    const token = session?.data?.session?.access_token;
    if (!token) throw new Error('Sign in above to see your print orders.');
    const response = await fetch(base + path, { method: body ? 'POST' : 'GET', cache: 'no-store',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const data = await response.json();
    if (revision !== generation) throw new Error('Your session changed. Please sign in again.');
    if (!response.ok) throw new Error(data.error || 'Something went wrong. Try again.');
    return data;
  }

  async function showList() {
    status.textContent = 'Loading orders…';
    const list = example ? exampleList() : (await api('')).list;
    view.replaceChildren();
    add(view, 'h1', 'Print orders');
    if (example) exampleBanner();
    if (!list.length) {
      status.textContent = '';
      add(view, 'p', 'No paid orders yet.', 'muted');
      const show = add(view, 'button', 'Show an example order', 'secondary');
      show.onclick = () => { example = true; showList(); };
      return;
    }
    for (const [stage, [title, help]] of Object.entries(stages)) {
      const rows = list.filter(row => row.stage === stage);
      if (!rows.length) continue;
      const section = add(view, 'section', null, `stage stage-${stage}`);
      add(section, 'h2', `${title} (${rows.length})`);
      add(section, 'p', help, 'muted');
      for (const row of rows) {
        const card = add(section, 'button', null, 'order-card');
        card.type = 'button';
        if (row.thumbnail) { const img = add(card, 'img'); img.src = row.thumbnail; img.alt = ''; }
        const text = add(card, 'span', null, 'order-text');
        add(text, 'strong', `Order ${orderNumber(row.order_id)}${row.customer ? ' · ' + row.customer : ''}`);
        add(text, 'span', [when(row.created_at), row.items.map(describe).join(', ')].filter(Boolean).join(' · '), 'muted');
        if (['problem', 'on_hold'].includes(stage) && row.problem) add(text, 'span', problemText(row.problem), 'problem');
        if (['sent', 'shipped', 'delivered'].includes(stage) && row.supplier_status) add(text, 'span', plainStatus(row.supplier_status), 'muted');
        if (example) add(text, 'span', 'EXAMPLE', 'example-tag');
        add(card, 'span', stage === 'needs_approval' ? 'Review →' : 'Open →', 'go');
        card.onclick = () => showOrder(row.order_id).catch(error => { status.textContent = error.message; });
      }
    }
    status.textContent = '';
  }

  // Customer-approved preview next to the image inside the print file. Clicking zooms both to the same spot.
  function comparison(parent, line) {
    const fidelity = line.print?.upscale?.fidelity;
    if (fidelity) {
      const close = fidelity.meanDifference > 0.7 * fidelity.limits.maxMeanDifference ||
        fidelity.maxBlockColorShift > 0.7 * fidelity.limits.maxBlockColorShift;
      add(parent, 'p', close ? '⚠ The sharpened print is a little further from the preview than usual. Look closely.'
        : '✓ The sharpened print matches the customer’s preview.', close ? 'warn' : 'ok');
    } else if (line.print && !line.print.upscale) {
      add(parent, 'p', 'This print wasn’t sharpened.', 'warn');
    }
    const pair = add(parent, 'div', null, 'pair');
    const images = [];
    for (const [url, label] of [[line.assets.preview, 'What the customer approved'], [line.assets.printImage, 'What will be printed']]) {
      const figure = add(pair, 'figure', null, 'compare');
      const frame = add(figure, 'div');
      if (url) { const img = add(frame, 'img'); img.src = url; img.alt = label; images.push(img); }
      else add(frame, 'p', 'Not ready yet', 'muted');
      add(figure, 'figcaption', label);
      frame.onclick = event => {
        const rect = frame.getBoundingClientRect();
        const x = (event.clientX - rect.left) / rect.width * 100, y = (event.clientY - rect.top) / rect.height * 100;
        const zoom = !images[0]?.classList.contains('zoomed');
        for (const img of images) { img.style.transformOrigin = `${x}% ${y}%`; img.classList.toggle('zoomed', zoom); }
      };
    }
    add(parent, 'p', 'Click a picture to zoom in on both. Make sure it’s the same pet, the face looks right, and nothing important is cut off.', 'muted');
  }

  function exampleBanner() {
    const banner = add(view, 'div', null, 'example-banner');
    add(banner, 'strong', 'EXAMPLE');
    add(banner, 'span', ' This is a made-up order to show how the page works. Nothing here is real, saved or sent.');
    if (!view.querySelector('.leave-example')) {
      const leave = add(banner, 'button', 'Hide example', 'link leave-example');
      leave.onclick = () => { example = false; showList().catch(error => { status.textContent = error.message; }); };
    }
  }

  // Where the order is: our steps plus what Artelo and the carrier have reported.
  function timeline(progress) {
    const box = add(view, 'section', null, 'progress');
    add(box, 'h2', 'Where this order is');
    const list = add(box, 'ol', null, 'steps');
    for (const step of progress.steps || []) {
      const item = add(list, 'li', null, `step ${step.state}`);
      add(item, 'span', step.state === 'complete' ? '✓' : step.state === 'current' ? '→' : '○', 'dot');
      add(item, 'span', step.state === 'current' ? `${step.label} (next)` : step.label);
    }
    for (const shipment of progress.shipments || []) {
      const line = add(box, 'p');
      line.append(`${shipment.status === 'delivered' ? 'Delivered' : 'Shipped'}${shipment.carrier ? ' with ' + shipment.carrier : ''}${shipment.shipped_at ? ' on ' + when(shipment.shipped_at) : ''}. `);
      if (shipment.tracking_number) {
        if (shipment.tracking_url) { const link = add(line, 'a', 'Track ' + shipment.tracking_number); link.href = shipment.tracking_url; link.target = '_blank'; link.rel = 'noopener noreferrer'; }
        else line.append('Tracking: ' + shipment.tracking_number);
      }
      if (shipment.delivered_at) line.append(` Delivered ${when(shipment.delivered_at)}.`);
    }
    for (const warning of progress.warnings || []) add(box, 'p', warning, 'warn');
    if (progress.lastCheckedAt) add(box, 'p', `Last update from Artelo: ${when(progress.lastCheckedAt)}`, 'muted');
  }

  async function showOrder(id) {
    status.textContent = 'Loading order…';
    const { fulfillment, lines, audit, progress } = example ? exampleOrder(id) : await api('/' + encodeURIComponent(id));
    view.replaceChildren();
    const back = add(view, 'button', '← All orders', 'link');
    back.type = 'button';
    back.onclick = () => showList().catch(error => { status.textContent = error.message; });
    add(view, 'h1', `Order ${orderNumber(id)}${fulfillment.customer ? ' · ' + fulfillment.customer : ''}`);
    add(view, 'p', when(fulfillment.created_at), 'muted');
    if (example) exampleBanner();
    if (progress) timeline(progress);

    const run = async (button, body, done) => {
      if (example) { status.textContent = 'Example only: nothing was saved or sent.'; return; }
      button.disabled = true;
      status.textContent = 'Saving…';
      try { await api('/' + id, body); status.textContent = done; await showOrder(id); }
      catch (error) { status.textContent = error.message; button.disabled = false; }
    };

    if (fulfillment.manual_hold || fulfillment.status === 'held') {
      const box = add(view, 'section', null, 'notice');
      add(box, 'p', 'This order is on hold. ' + problemText(fulfillment.error_message));
      if (!fulfillment.supplier_order_id) {
        const release = add(box, 'button', 'Take off hold', 'primary');
        release.onclick = () => run(release, { action: 'release', reason: 'Taken off hold' }, 'Taken off hold.');
      }
    } else if (fulfillment.supplier_order_id) {
      add(view, 'p', `With Artelo${fulfillment.supplier_status ? ': ' + plainStatus(fulfillment.supplier_status) : ''}.`, 'ok');
    }

    lines.forEach((line, index) => {
      const card = add(view, 'section', null, 'print-card');
      add(card, 'h2', `Print ${index + 1} of ${lines.length}${line.item ? ' · ' + describe(line.item) : ''}`);
      if (['queued', 'running'].includes(line.status)) add(card, 'p', 'The print file is being made. Check back in a minute.', 'muted');
      if (['held', 'failed'].includes(line.status)) add(card, 'p', problemText(line.error_message) || 'This print was stopped.', 'problem');
      if (line.status === 'ready') add(card, 'p', '✓ Approved.', 'ok');
      if (line.status === 'ready' && fulfillment.supplier_order_id) { comparison(card, line); return; }
      comparison(card, line);
      const actions = add(card, 'div', null, 'actions');
      if (line.status === 'review') {
        const approve = add(actions, 'button', 'Approve and send to Artelo', 'primary');
        approve.onclick = () => run(approve, { action: 'approve', jobId: line.id, reason: 'Matches approved preview' }, 'Approved.');
      }
      if (['held', 'failed'].includes(line.status)) {
        const retry = add(actions, 'button', 'Try again', 'primary');
        retry.onclick = () => run(retry, { action: 'retry', jobId: line.id, reason: 'Retried from print review' }, 'Trying again.');
      }
      if (!fulfillment.supplier_order_id && !fulfillment.manual_hold && line.status === 'review') {
        const hold = add(actions, 'button', 'Hold this order', 'secondary');
        hold.onclick = () => {
          const reason = window.prompt('Why are you holding this order? (for your records)', 'Needs a closer look');
          if (reason?.trim()) run(hold, { action: 'hold', reason: reason.trim() }, 'Order put on hold.');
        };
      }
    });

    // Everything technical stays available, out of the way.
    const more = add(view, 'details', null, 'more');
    add(more, 'summary', 'Troubleshooting details');
    for (const line of lines) {
      const links = add(more, 'p');
      for (const [key, label] of Object.entries({ original: 'Customer’s photo', generated: 'Raw AI output', master: 'Artwork file',
        preview: 'Storefront preview', pdf: 'Print PDF', downloadPdf: 'Download print PDF' })) {
        const url = line.assets[key];
        if (!url) continue;
        const link = add(links, 'a', label);
        link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer';
      }
      add(more, 'pre', JSON.stringify({ artwork: line.artwork, print: line.print, validation: line.validation_results }, null, 2));
    }
    add(more, 'h3', 'History');
    for (const row of audit) add(more, 'p', [when(row.created_at), row.actor, row.action, row.reason].filter(Boolean).join(' · '), 'muted');
    status.textContent = '';
    window.scrollTo(0, 0);
  }

  function clear() {
    generation++; connected = false; view.replaceChildren();
    status.textContent = 'Sign in above to see your print orders.';
  }
  function autoConnect() {
    window.setTimeout(async () => {
      if (connected) return;
      const session = await auth()?.getSession?.();
      if (!session?.data?.session) { clear(); return; }
      connected = true;
      showList().catch(error => { connected = false; status.textContent = error.message; });
    }, 0);
  }
  window.addEventListener('goodcompany:admin-signed-out', clear);
  window.addEventListener('goodcompany:admin-ready', autoConnect);
  autoConnect();
})();
