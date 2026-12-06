(() => {
  const find = id => document.getElementById(id);
  const status = find('status');
  const details = find('details');
  const base = '/api/admin/print';
  let token;

  function add(parent, tag, text) {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    parent.append(element);
    return element;
  }

  async function request(path, body) {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    return data;
  }

  async function showOrder(id) {
    status.textContent = 'Loading order…';
    const { fulfillment, lines, audit } = await request('/' + encodeURIComponent(id));
    details.replaceChildren();
    find('order').value = id;
    add(details, 'h2', 'Order ' + id);
    add(details, 'p', [fulfillment.status, fulfillment.manual_hold && 'Manual hold', fulfillment.error_message,
      fulfillment.supplier_status, fulfillment.supplier_order_id].filter(Boolean).join(' · '));
    const reason = add(add(details, 'label', 'Reason for review action'), 'input');
    reason.maxLength = 1000;
    const act = (parent, label, action, jobId) => {
      add(parent, 'button', label).onclick = async () => {
        if (!reason.value.trim()) {
          reason.focus();
          status.textContent = 'Enter a reason first.';
          return;
        }
        try {
          await request('/' + id, { action, jobId, reason: reason.value });
          await showOrder(id);
        } catch (error) { status.textContent = error.message; }
      };
    };
    if (!fulfillment.supplier_order_id) {
      act(details, fulfillment.manual_hold ? 'Release hold' : 'Place on hold', fulfillment.manual_hold ? 'release' : 'hold');
      if (['held', 'submitting'].includes(fulfillment.status)) act(details, 'Retry supplier handoff', 'retry-supplier');
    }
    for (const line of lines) {
      const article = add(details, 'article');
      add(article, 'h3', `Line ${line.order_item_id}`);
      add(article, 'p', [line.status, line.error_message].filter(Boolean).join(' · '));
      const names = { original: 'Original photo', generated: 'AI output', master: 'Normalized master', preview: 'Approved storefront preview',
        pdf: 'Open print PDF', downloadPdf: 'Download print PDF' };
      const links = add(article, 'p');
      for (const [key, label] of Object.entries(names)) {
        const url = line.assets[key];
        if (!url) continue;
        const link = add(links, 'a', label);
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      const { geometry: g, visibleArea: visible } = line.validation_results;
      if (line.assets.preview && g) {
        const figure = add(article, 'figure');
        const preview = add(figure, 'img');
        preview.src = line.assets.preview;
        preview.alt = 'Approved artwork with print guides';
        for (const [width, height, css] of [
          [visible?.safeWidth ?? g.width - 2 * g.safeMargin, visible?.safeHeight ?? g.height - 2 * g.safeMargin, 'guide'],
          [visible?.width, visible?.height, 'guide visible'],
        ]) {
          if (!(width > 0 && height > 0)) continue;
          const boundary = add(figure, 'span');
          boundary.className = css;
          boundary.style.inset = `${50 * (1 - height / g.height)}% ${50 * (1 - width / g.width)}%`;
        }
        add(article, 'p', 'Preview edges show trim. Gold shows the safe area. Cyan shows the verified frame or mat opening. The PDF shows the added bleed.');
      }
      add(article, 'pre', JSON.stringify({ artwork: line.artwork, print: line.print,
        preparationCost: line.processing_cost, reusedFile: line.reused_print, validation: line.validation_results }, null, 2));
      if (line.status === 'review') act(article, 'Approve artwork for fulfillment', 'approve', line.id);
      if (['held', 'failed'].includes(line.status)) act(article, 'Retry preparation', 'retry', line.id);
    }
    add(details, 'h3', 'Audit trail');
    for (const row of audit) add(details, 'p', [row.created_at, row.actor, row.action, row.reason].filter(Boolean).join(' · '));
    status.textContent = 'Order loaded.';
  }

  find('signin').onsubmit = async event => {
    event.preventDefault();
    token = find('token').value;
    find('token').value = '';
    details.replaceChildren();
    find('list').replaceChildren();
    find('lookup').hidden = true;
    try {
      const { list } = await request('');
      find('lookup').hidden = false;
      for (const row of list) add(find('list'), 'button', `${row.order_id} · ${row.manual_hold ? 'held' : row.status}`)
        .onclick = () => showOrder(row.order_id).catch(error => { status.textContent = error.message; });
      status.textContent = list.length ? 'Choose a paid order to review.' : 'No paid orders to review.';
    } catch (error) { token = null; status.textContent = error.message; }
  };
  find('lookup').onsubmit = event => {
    event.preventDefault();
    showOrder(find('order').value.trim()).catch(error => { status.textContent = error.message; });
  };
})();
