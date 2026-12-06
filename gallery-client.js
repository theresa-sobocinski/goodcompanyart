(() => {
  const store = window.goodcompanyStore;
  if (!store) return;
  const originalRender = render;
  const originalRenderCart = renderCart;
  const originalStage = stage;
  let snapshot = { pets: [], photos: [], artworks: [], cart: [] };
  let ready = false;
  let galleryRead;
  let ownershipGeneration = 0;
  let ownershipPending = 0;
  let ownerToken;
  const ownerIdentity = token => {
    // This is only a rotation hint. The server must still verify every bearer token.
    try {
      const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const subject = JSON.parse(atob(payload)).sub;
      if (typeof subject === 'string' && subject) return subject;
    } catch {}
    return token;
  };
  let pendingFile = null;
  let objectUrl = null;
  let uploadBusy = false;
  let previousFocus;
  let favoriteOnly = false;
  let canonicalCart;
  let cartWrites = Promise.resolve();
  const pendingOperations = [];
  let cartError;
  let cartLoading = true;
  let addBusy = false;
  let checkoutIdentity;
  const cartChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('goodcompany-cart') : null;
  let modalContext;
  let heicLibrary;
  let bootstrap;
  let lastRefreshed = 0;
  const viewKey = 'goodcompany-gallery-view';
  const cartKey = 'goodcompany-gallery-cart';
  const mutationKey = 'goodcompany-pending-mutation';
  const statuses = { processing: 'Processing photo', queued: 'Validating photo', validating: 'Validating photo',
    valid: 'Photo ready', invalid: 'Photo quality issue', failed: 'Upload failed', running: 'Creating artwork', ready: 'Artwork ready' };

  async function api(path, body, method = 'POST', accessToken) {
    const response = await fetch(`/api/gallery${path}`, { method, credentials: 'same-origin',
      headers: { 'content-type': body instanceof File ? 'application/octet-stream' : 'application/json',
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
      body: body === undefined ? undefined : body instanceof File ? body : JSON.stringify(body) });
    let result;
    try { result = await response.json(); }
    catch {
      const error = new Error('The server could not load your selection. Please try again.');
      error.status = response.status;
      error.unconfirmed = true;
      throw error;
    }
    if (!response.ok) { const error = new Error(result.error || 'Please try again.'); error.code = result.code; error.status = response.status; error.cart = result.cart || result.persistentCart; throw error; }
    return result;
  }

  function currentPhoto(petId = state.pet?.id) {
    return snapshot.photos.findLast(photo => photo.pet_id === petId);
  }
  function currentArtwork(designId, photoId = currentPhoto()?.id) {
    return snapshot.artworks.findLast(artwork => artwork.pet_photo_id === photoId && artwork.design_id === designId);
  }
  function petView(petId, photoId) {
    const pet = snapshot.pets.find(item => item.id === petId);
    const photo = photoId ? snapshot.photos.find(item => item.id === photoId) : currentPhoto(petId);
    if (!pet || !photo) return null;
    const artworks = snapshot.artworks.filter(item => item.pet_photo_id === photo.id && item.generation_status === 'ready');
    return { ...pet, photoId: photo.id, src: photo.thumbnailUrl || '',
      art: Object.fromEntries(artworks.map(item => [item.design_id, item.previewUrl])),
      artworkIds: Object.fromEntries(artworks.map(item => [item.design_id, item.id])) };
  }
  function hydrateCart(items) {
    return items.map(item => {
      const product = products.find(candidate => candidate.id === item.productId) || { id: item.productId, name: 'Saved artwork', cat: 'Art' };
      // This map belongs to the retained cart version, not the pet's latest photo/artwork.
      const pet = { id: item.petId, name: item.petName, photoId: item.photoId,
        art: { [item.productId]: item.previewUrl }, artworkIds: { [item.productId]: item.artworkId } };
      return { ...item, key: item.id, p: product, pet, qty: item.quantity };
    });
  }
  function rememberView() {
    try { localStorage.setItem(viewKey, JSON.stringify({ page: state.page, cat: state.cat, designId: state.current?.id, size: state.size, frame: state.frame })); } catch {}
  }
  function track(event) {
    if (!['cart_viewed', 'cart_restored', 'begin_checkout', 'checkout_abandoned'].includes(event)) return Promise.resolve();
    return api('/events', { event }).catch(() => {});
  }
  function applyCart(cart) {
    if (!cart || !Array.isArray(cart.items) || !Number.isSafeInteger(cart.revision)) throw new Error('Unable to load your bag. Please try again.');
    if (canonicalCart?.id === cart.id && canonicalCart.revision > cart.revision) return;
    if (canonicalCart?.id !== cart.id || canonicalCart?.revision !== cart.revision) checkoutIdentity = null;
    canonicalCart = cart;
    cartLoading = false;
    try { localStorage.removeItem(cartKey); sessionStorage.removeItem(cartKey); localStorage.removeItem('goodcompany-stripe-cart'); sessionStorage.removeItem('goodcompany-stripe-cart'); } catch {}
    projectCart();
  }
  function projectCart() {
    let items = (canonicalCart?.items || []).map(item => ({ ...item }));
    for (const operation of pendingOperations) {
      if (operation.type === 'add') {
        if (operation.uncertain) continue;
        // Only the server knows whether the current artwork is the same retained
        // version. Never merge a new upload into a prior cart image optimistically.
        items.push({ ...operation.preview, ...operation.item, id: operation.preview.id });
      } else {
        const item = items.find(item => item.id === operation.itemId);
        if (!item) continue;
        if (operation.type === 'remove') items = items.filter(candidate => candidate !== item);
        else {
          Object.assign(item, operation.uncertain ? operation.body.item : operation.item);
          if (operation.delta && !operation.uncertain) item.quantity = Math.max(1, Math.min(99, item.quantity + operation.delta));
        }
      }
    }
    state.cart = hydrateCart(items);
    renderCart();
  }
  function serializeCart(work) {
    const task = cartWrites.then(work);
    cartWrites = task.catch(() => {});
    return task;
  }
  async function fetchCart(generation = ownershipGeneration) {
    return serializeCart(async () => {
      if (generation !== ownershipGeneration) return canonicalCart;
      const cart = await api('/cart', undefined, 'GET');
      if (generation === ownershipGeneration) applyCart(cart);
      return canonicalCart;
    });
  }
  async function flushCart() {
    if (!canonicalCart) await bootstrap;
    // Include operations appended while an earlier operation was being awaited.
    let tail;
    do { tail = cartWrites; await tail; } while (tail !== cartWrites);
    if (pendingOperations.some(operation => operation.uncertain)) {
      await serializeCart(async () => {
        for (const operation of [...pendingOperations]) await runOperation(operation);
      });
    }
    if (cartError) throw cartError;
    if (!canonicalCart) throw new Error('Your bag is still loading. Please try again.');
    return canonicalCart;
  }
  async function refreshCart() {
    if (pendingOperations.some(operation => operation.uncertain)) await flushCart();
    const cart = await fetchCart();
    cartError = null;
    renderCart();
    return cart;
  }
  function checkoutBody() {
    if (!canonicalCart || cartLoading || ownershipPending || pendingOperations.length || cartError) throw new Error('Wait for your bag to finish saving.');
    if (!canonicalCart.items.length || canonicalCart.items.some(item => !item.available)) throw new Error('Review unavailable items before checkout.');
    checkoutIdentity ||= { mutationId: crypto.randomUUID(), revision: canonicalCart.revision };
    return { ...checkoutIdentity };
  }
  function mutationBody(operation) {
    if (operation.type === 'remove') return { type: 'remove', itemId: operation.itemId };
    if (operation.type === 'add') return { type: 'add', item: operation.item };
    const current = canonicalCart.items.find(item => item.id === operation.itemId);
    if (!current) throw new Error('This item is no longer in your bag.');
    const item = { ...operation.item };
    if (operation.delta) item.quantity = Math.max(1, Math.min(99, current.quantity + operation.delta));
    return { type: 'update', itemId: operation.itemId, item };
  }
  async function sendMutation(body) {
    try { return await api('/cart', body, 'PUT'); }
    catch (error) {
      // A lost response may already have committed: replay the identical receipt UUID/body.
      if (error.status && !error.unconfirmed) throw error;
      return api('/cart', body, 'PUT');
    }
  }
  function rememberMutation(operation) {
    try {
      if (operation) sessionStorage.setItem(mutationKey, JSON.stringify({ cartId: operation.cartId, body: operation.body }));
      else sessionStorage.removeItem(mutationKey);
    } catch {}
  }
  async function runOperation(operation) {
    if (!pendingOperations.includes(operation)) return canonicalCart;
    if (!operation.uncertain && pendingOperations.some(item => item.uncertain)) throw cartError;
    try {
      operation.cartId ||= canonicalCart.id;
      operation.body ||= { ...mutationBody(operation), mutationId: crypto.randomUUID(), revision: canonicalCart.revision };
      let cart;
      try { cart = await sendMutation(operation.body); }
      catch (error) {
        if (error.status !== 409 || error.code !== 'revision_conflict') throw error;
        if (error.cart) applyCart(error.cart);
        else applyCart(await api('/cart', undefined, 'GET'));
        operation.uncertain = false;
        operation.body = { ...mutationBody(operation), mutationId: crypto.randomUUID(), revision: canonicalCart.revision };
        cart = await sendMutation(operation.body);
      }
      if (!pendingOperations.includes(operation)) return canonicalCart;
      pendingOperations.splice(pendingOperations.indexOf(operation), 1);
      operation.uncertain = false;
      rememberMutation(null);
      cartError = null;
      applyCart(cart.cart || cart);
      cartChannel?.postMessage({ id: canonicalCart.id, revision: canonicalCart.revision });
      return canonicalCart;
    } catch (error) {
      if (!pendingOperations.includes(operation)) return canonicalCart;
      if (!error.status || error.unconfirmed) {
        operation.uncertain = true;
        rememberMutation(operation);
        error.message = 'Your bag may have saved. Retry saving before making another change.';
      } else {
        pendingOperations.splice(pendingOperations.indexOf(operation), 1);
        rememberMutation(null);
      }
      cartError = error;
      projectCart();
      throw error;
    }
  }
  function enqueue(operation) {
    if (!canonicalCart || ownershipPending) return Promise.reject(new Error('Your bag is still loading.'));
    if (pendingOperations.some(item => item.uncertain)) return Promise.reject(cartError);
    cartError = null;
    pendingOperations.push(operation);
    projectCart();
    return serializeCart(() => runOperation(operation));
  }
  function discardOwner() {
    snapshot = { pets: [], photos: [], artworks: [], cart: [] };
    state.pet = null; state.cart = []; state.page = 'home'; state.current = null;
    favoriteOnly = false; checkoutIdentity = null; canonicalCart = undefined;
    pendingOperations.length = 0; cartError = null; cartLoading = true;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null; pendingFile = null; modalContext = null;
    close('upload'); close('cart');
    rememberMutation(null);
    try { localStorage.removeItem(viewKey); } catch {}
    render();
  }
  function changeOwner(accessToken, remote = false) {
    const generation = ++ownershipGeneration;
    ownershipPending++;
    if (!accessToken || (ownerToken && ownerIdentity(ownerToken) !== ownerIdentity(accessToken))) discardOwner();
    // Invalidate in-flight reads immediately; cookie changes themselves share the write queue.
    return serializeCart(async () => {
      try {
        if (!accessToken || (ownerToken && ownerIdentity(ownerToken) !== ownerIdentity(accessToken))) {
          discardOwner();
          if (!remote) {
            const result = await api('/logout', {});
            if (generation === ownershipGeneration) applyCart(result.cart);
          }
          ownerToken = undefined;
        }
        if (accessToken) {
          for (const operation of [...pendingOperations]) await runOperation(operation);
          if (cartError) throw cartError;
          const result = await api('/claim', {}, 'POST', accessToken);
          ownerToken = accessToken;
          if (generation === ownershipGeneration) {
            discardOwner();
            applyCart(result.cart);
          }
        }
        if (generation === ownershipGeneration) await loadGallery(false, generation);
        if (!remote) cartChannel?.postMessage({ ownership: true });
        return { cart: canonicalCart };
      } finally { ownershipPending--; renderCart(); }
    });
  }
  const claim = accessToken => changeOwner(accessToken);
  const logout = () => changeOwner();

  function artworkStatus(designId) {
    const photo = currentPhoto();
    const artwork = currentArtwork(designId);
    if (!photo) return 'Design example';
    if (photo.validation_status !== 'valid') return photo.error_message || statuses[photo.validation_status];
    return artwork ? artwork.error_message || (artwork.generation_status === 'queued' ? 'Creating artwork - queued' : statuses[artwork.generation_status]) : 'Design example';
  }
  function generationButton(designId) {
    const photo = currentPhoto();
    const artwork = currentArtwork(designId);
    if (!photo || ['invalid','failed'].includes(photo.validation_status)) return '<button class="link" data-upload>Try another photo</button>';
    if (artwork?.generation_status === 'ready') return `<button class="outline" data-product="${designId}">Choose frame &amp; size</button>`;
    if (artwork?.generation_status === 'failed') return artwork.retry_safe && artwork.attempts < 2
      ? `<button class="outline" data-retry-art="${artwork.id}">Retry preview</button>` : '<span class="small">Preview needs review</span>';
    if (artwork) return '<button class="outline" disabled>Creating artwork</button>';
    return `<button class="outline" data-preview-design="${designId}">Preview artwork</button>`;
  }
  function favoriteButton(artwork) {
    return `<button class="gallery-favorite" data-favorite="${artwork.id}" aria-label="${artwork.favorite ? 'Remove favorite' : 'Save favorite'}" aria-pressed="${Boolean(artwork.favorite)}" title="${artwork.favorite ? 'Remove favorite' : 'Save favorite'}"><i data-lucide="heart" aria-hidden="true"></i></button>`;
  }
  function controls() {
    return `<div class="gallery-controls"><label for="galleryPet" class="small">Pet</label><select id="galleryPet">${snapshot.pets.map(pet => `<option value="${pet.id}" ${pet.id === state.pet?.id ? 'selected' : ''}>${esc(pet.name || 'Your pet')}</option>`).join('')}</select><button class="link" data-upload>Add pet</button><button class="link" data-gallery>My Gallery</button></div>`;
  }
  function photoNotice() {
    const photo = currentPhoto();
    return photo?.warnings?.length ? `<p class="upload-warning" role="status">${esc(photo.warnings.join(' '))}</p>` : '';
  }
  function galleryView() {
    const list = products.filter(product => !favoriteOnly || currentArtwork(product.id)?.favorite);
    return `<section class="section"><div class="crumb"><button class="link" data-home>Home</button> / My Gallery</div><h1 class="shop-title">${esc(state.pet?.name ? `${state.pet.name}'s gallery` : 'My Gallery')}</h1>${state.pet ? controls() : '<button class="primary" data-upload>Upload your pet</button>'}${state.pet ? `<div class="tabs"><button data-gallery-filter="all" aria-pressed="${!favoriteOnly}">All designs</button><button data-gallery-filter="favorites" aria-pressed="${favoriteOnly}">Favorites</button></div><div class="gallery-grid">${list.map(product => { const artwork = currentArtwork(product.id); return `<article class="gallery-item">${artwork?.thumbnailUrl ? originalStage(product, { ...state.pet, art: { [product.id]: artwork.thumbnailUrl } }) : originalStage(product)}<div class="captionline">${esc(product.name)}</div><div class="small">${esc(product.cat)}</div><p class="gallery-status" role="status">${esc(artworkStatus(product.id))}</p><div class="gallery-actions">${generationButton(product.id)}${artwork?.generation_status === 'ready' ? favoriteButton(artwork) : ''}</div></article>`; }).join('')}</div>` : ''}</section>`;
  }
  render = function () {
    if (state.page === 'gallery') { $('#app').innerHTML = galleryView(); $('.gallery-controls')?.insertAdjacentHTML('afterend', photoNotice()); renderCart(); }
    else {
      originalRender();
      if (state.pet && state.page === 'shop') {
        $('.petbar')?.insertAdjacentHTML('afterend', controls());
        $('.petbar')?.insertAdjacentHTML('afterend', photoNotice());
        document.querySelectorAll('.product').forEach(element => {
          const designId = element.querySelector('[data-product]')?.dataset.product;
          if (designId) element.insertAdjacentHTML('beforeend', `<p class="gallery-status">${esc(artworkStatus(designId))}</p>${generationButton(designId)}`);
        });
      }
      if (state.pet && state.page === 'detail') {
        $('.mini-pet')?.insertAdjacentHTML('afterend', photoNotice());
        const button = $('#add');
        const artwork = currentArtwork(state.current.id);
        if (button && artwork?.generation_status !== 'ready') {
          button.outerHTML = `<p class="gallery-status" role="status">${esc(artworkStatus(state.current.id))}</p>${generationButton(state.current.id)}`;
        }
      }
    }
    rememberView();
    window.lucide?.createIcons();
  };
  priceInfo = function () {
    return { subtotal: (canonicalCart?.subtotalCents || 0) / 100, discount: (canonicalCart?.discountCents || 0) / 100, total: (canonicalCart?.totalCents || 0) / 100 };
  };
  const cartMoney = cents => new Intl.NumberFormat('en-US', { style: 'currency', currency: canonicalCart?.currency || 'usd' }).format(cents / 100);
  cartRows = function (edit) {
    return state.cart.map((item, index) => {
      const preview = item.previewUrl ? originalStage(item.p, item.pet, item.frame) : '<div class="cart-preview-missing" role="img" aria-label="Saved artwork preview unavailable">Preview unavailable</div>';
      const pending = item.id.startsWith('pending-');
      const disabled = !item.available || pending || ownershipPending || pendingOperations.some(operation => operation.uncertain);
      const sizes = [...new Set([item.size, ...Object.keys(sizePrices)])];
      const frames = { [item.frame]: item.frame, ...frameLabels };
      return `<div class="cartitem" data-cart-item="${esc(item.id)}">${preview}<div><div class="row"><span>${esc(item.p.name)}</span><span>${pending ? 'Saving selection…' : cartMoney(item.unitPriceCents * item.qty)}</span></div><div class="small">${esc(item.pet.name || 'Your pet')} · ${esc(item.p.cat)}</div>${!item.available ? '<p class="cart-unavailable" role="status">This saved artwork is unavailable. Remove it before checkout.</p>' : ''}${item.digitalAddon ? '<div class="small">Digital artwork included</div>' : ''}${edit ? `<div class="cart-options"><label>Size<select data-cart-field="size" data-item-id="${esc(item.id)}" ${disabled ? 'disabled' : ''}>${sizes.map(size => `<option ${size === item.size ? 'selected' : ''}>${esc(size)}</option>`).join('')}</select></label><label>Frame<select data-cart-field="frame" data-item-id="${esc(item.id)}" ${disabled ? 'disabled' : ''}>${Object.entries(frames).map(([value, label]) => `<option value="${esc(value)}" ${value === item.frame ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label></div><div class="qty"><button data-qty="${index},-1" aria-label="Decrease quantity" ${item.qty <= 1 || disabled ? 'disabled' : ''}>−</button><span aria-live="polite">${item.qty}</span><button data-qty="${index},1" aria-label="Increase quantity" ${item.qty >= 99 || disabled ? 'disabled' : ''}>+</button><button data-remove="${index}" class="link" ${pending ? 'disabled' : ''}>Remove</button></div>` : `<div class="small">${esc(item.size)} · ${esc(frameLabels[item.frame] || item.frame)} · Qty ${item.qty}</div>`}</div></div>`;
    }).join('');
  };
  renderCart = function () {
    if (cartLoading) {
      $('#bag').textContent = 'Bag (loading…)';
      $('#cartTitle').textContent = 'Your bag';
      $('#cartItems').innerHTML = '<p class="cart-loading" role="status">Loading your bag…</p>';
      $('#cartBottom').innerHTML = '';
      return;
    }
    originalRenderCart();
    document.querySelectorAll('#cartItems [data-cart-item]').forEach(row => {
      const item = state.cart.find(candidate => candidate.id === row.dataset.cartItem);
      const blocked = item.id.startsWith('pending-') || ownershipPending || pendingOperations.some(operation => operation.uncertain);
      if (item.artworkAvailable && !blocked) row.querySelectorAll('[data-cart-field]').forEach(select => { select.disabled = false; });
      if (canonicalCart.digitalAddonPriceCents != null || item.digitalAddon) {
        row.querySelector('.cart-options')?.insertAdjacentHTML('afterend', `<label class="small"><input type="checkbox" data-cart-field="digitalAddon" data-item-id="${esc(item.id)}" ${item.digitalAddon ? 'checked' : ''} ${blocked ? 'disabled' : ''}> Digital artwork${canonicalCart.digitalAddonPriceCents != null ? ` (+${cartMoney(canonicalCart.digitalAddonPriceCents)})` : ' — unavailable'}</label>`);
      }
    });
    const totalRows = [...$('#cartBottom').querySelectorAll('.totalrow')];
    const totals = canonicalCart.discountCents ? [canonicalCart.subtotalCents, -canonicalCart.discountCents, canonicalCart.totalCents] : [canonicalCart.subtotalCents, canonicalCart.totalCents];
    totalRows.forEach((row, index) => { row.lastElementChild.textContent = cartMoney(totals[index]); });
    const notices = canonicalCart?.notices || [];
    if (notices.length) $('#cartBottom').insertAdjacentHTML('afterbegin', `<div class="cart-notices" role="status">${notices.map(notice => `<p>${esc(notice.message || (notice.code === 'price_changed' ? 'A price or discount has changed. Your bag shows the current price.' : notice.code === 'preview_unavailable' ? 'A saved preview is temporarily unavailable.' : 'Review your saved selections before checkout.'))}</p>`).join('')}</div>`);
    if (cartError) $('#cartBottom').insertAdjacentHTML('afterbegin', `<p class="cart-unavailable" role="alert">${esc(cartError.message)} <button class="link" data-cart-refresh>${pendingOperations.some(operation => operation.uncertain) ? 'Retry saving bag' : 'Retry loading bag'}</button></p>`);
    if (pendingOperations.length) $('#cartBottom').insertAdjacentHTML('afterbegin', '<p class="small" role="status">Saving your bag…</p>');
    const checkout = $('#goCheckout');
    if (checkout) checkout.disabled = Boolean(ownershipPending || pendingOperations.length || cartError || state.cart.some(item => !item.available));
  };
  add = async function () {
    if (addBusy) return;
    if (ownershipPending || pendingOperations.some(operation => operation.uncertain)) return toast('Retry saving your bag before making another change.');
    const artwork = currentArtwork(state.current?.id);
    if (!artwork || artwork.generation_status !== 'ready') return toast('Preview your artwork before adding it to your bag.');
    const existing = state.cart.find(item => item.artworkId === artwork.id && item.size === state.size && item.frame === state.frame);
    if (existing && existing.qty >= 99) return toast('You can add up to 99 of each print.');
    addBusy = true;
    try {
      const task = enqueue({ type: 'add', item: { artworkId: artwork.id, ...(artwork.artworkVersionId ? { artworkVersionId: artwork.artworkVersionId } : {}), size: state.size, frame: state.frame, quantity: 1, digitalAddon: false },
        preview: { id: `pending-${crypto.randomUUID()}`, productId: state.current.id, petId: state.pet.id, photoId: artwork.pet_photo_id,
          petName: state.pet.name, previewUrl: artwork.previewUrl, available: true } });
      open('cart');
      await task;
    } catch (error) { toast(error.message); }
    finally { addBusy = false; }
  };

  function refresh(initial = false) {
    const generation = ownershipGeneration;
    if (galleryRead?.generation === generation) return galleryRead.task;
    const task = serializeCart(() => loadGallery(initial, generation));
    galleryRead = { generation, task };
    void task.finally(() => { if (galleryRead?.task === task) galleryRead = null; });
    return task;
  }
  async function loadGallery(initial, generation) {
    if (generation !== ownershipGeneration) return;
    try {
      const result = await api('', undefined, 'GET');
      if (generation !== ownershipGeneration) return;
      snapshot = result;
      lastRefreshed = Date.now();
      if (snapshot.persistentCart) applyCart(snapshot.persistentCart);
      else if (!canonicalCart) {
        const cart = await api('/cart', undefined, 'GET');
        if (generation !== ownershipGeneration) return;
        applyCart(cart);
      }
      if (initial) {
        restoreMutation();
        state.pet = petView(snapshot.activePetId) || petView(snapshot.pets[0]?.id);
        ready = true;
        if (canonicalCart.items.length) void track('cart_restored');
      } else {
        state.pet = petView(state.pet?.id) || petView(snapshot.activePetId);
      }
      ready = true;
      const focus = document.activeElement;
      if (!$('#upload').classList.contains('open') && !['INPUT','SELECT','TEXTAREA'].includes(focus?.tagName)) {
        const scroll = window.scrollY;
        render(); window.scrollTo(0, scroll);
      }
      if (pendingFile?.photoId && $('#upload').classList.contains('open')) {
        const photo = snapshot.photos.find(item => item.id === pendingFile.photoId);
        if (photo) {
          $('#uploadStatus').textContent = statuses[photo.validation_status] || 'Processing photo';
          $('#uploadError').textContent = photo.error_message || '';
          $('#uploadWarning').textContent = photo.warnings?.join(' ') || '';
          if (photo.thumbnailUrl && !objectUrl) $('#drop').innerHTML = `<img src="${esc(photo.thumbnailUrl)}" alt="Selected pet">`;
          $('#generate').disabled = ['invalid','failed','processing'].includes(photo.validation_status);
        }
      }
    } catch (error) {
      if (initial) {
        toast(error.message);
        $('#cartItems').innerHTML = '<p role="alert">Your bag could not be loaded.</p><button class="outline" data-cart-refresh>Retry loading bag</button>';
      }
    }
  }
  function restoreMutation() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(mutationKey) || 'null');
      if (!saved) return;
      const body = saved.body;
      if (saved.cartId !== canonicalCart.id || !['add', 'update', 'remove'].includes(body?.type) ||
          !/^[0-9a-f-]{36}$/i.test(body.mutationId) || !Number.isSafeInteger(body.revision)) {
        rememberMutation(null); return;
      }
      pendingOperations.push({ type: body.type, itemId: body.itemId, item: body.item, body,
        cartId: saved.cartId, uncertain: true,
        preview: { id: `pending-${body.mutationId}`, productId: '', available: true } });
      cartError = new Error('Your bag may have saved. Retry saving before making another change.');
      projectCart();
    } catch { rememberMutation(null); }
  }

  function resetFile() {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null; pendingFile = null;
    $('#drop').innerHTML = '<div><div class="plus">+</div><strong>Drag and drop or browse files</strong><div class="small">JPG, PNG, WebP, HEIC, HEIF - up to 20 MB</div></div>';
    $('#generate').disabled = true;
    $('#uploadStatus').textContent = '';
    $('#uploadError').textContent = '';
    $('#uploadWarning').textContent = '';
    $('#file').value = '';
  }
  upload = function () {
    if (uploadBusy) return;
    previousFocus = document.activeElement;
    modalContext = { page: state.page, current: state.current, size: state.size, frame: state.frame, cat: state.cat };
    pendingFile = null;
    $('#uploadInner').classList.add('upload-modal');
    $('#uploadInner').setAttribute('role', 'dialog');
    $('#uploadInner').setAttribute('aria-modal', 'true');
    $('#uploadInner').setAttribute('aria-labelledby', 'uploadTitle');
    $('#uploadInner').innerHTML = `<button class="close" data-close="upload" aria-label="Close upload">&#215;</button><h2 id="uploadTitle">Meet your new muse.</h2><p>Upload a photo of your pet and see them transformed into personalized fine art.</p><div class="upload-grid"><div><label class="drop" id="drop" for="file"></label><input type="file" id="file" accept=".jpg,.jpeg,.png,.webp,.heic,.heif,image/jpeg,image/png,image/webp,image/heic,image/heif" hidden><div class="upload-photo-actions"><button class="link" id="replacePhoto">Replace photo</button><button class="link" id="removePhoto">Remove photo</button><button class="upload-camera" id="takePhoto" title="Take a photo" aria-label="Take a photo"><i data-lucide="camera" aria-hidden="true"></i><span>Camera</span></button><input type="file" id="camera" accept="image/*" capture="environment" hidden></div><ul class="upload-guidance"><li>Use a clear, well-lit photo.</li><li>Make sure your pet's face is visible.</li><li>Avoid blurry photos and heavy filters.</li><li>Include one pet per photo.</li></ul></div><div><label class="label" for="petName">Pet name (optional)</label><input class="field" id="petName" maxlength="80" placeholder="e.g. Miso"><button class="primary full" id="generate" disabled>Preview artwork</button><div class="upload-status" id="uploadStatus" role="status" aria-live="polite"></div><div class="upload-warning" id="uploadWarning"></div><div class="error" id="uploadError" role="alert"></div><p class="small">No purchase necessary. Your photo is kept private.</p></div></div>`;
    resetFile(); open('upload'); $('#replacePhoto').focus();
    const drop = $('#drop');
    drop.ondragover = event => { event.preventDefault(); drop.classList.add('drag'); };
    drop.ondragleave = () => drop.classList.remove('drag');
    drop.ondrop = event => { event.preventDefault(); drop.classList.remove('drag'); void chooseFile(event.dataTransfer.files[0]); };
    $('#file').onchange = event => void chooseFile(event.target.files[0]);
    $('#camera').onchange = event => void chooseFile(event.target.files[0]);
    $('#replacePhoto').onclick = () => { if (!uploadBusy) $('#file').click(); };
    $('#removePhoto').onclick = () => { if (!uploadBusy) resetFile(); };
    $('#takePhoto').onclick = () => { if (!uploadBusy) $('#camera').click(); };
    window.lucide?.createIcons();
  };
  async function chooseFile(file) {
    if (!file || uploadBusy) return;
    resetFile();
    if (file.size > 20 * 1024 * 1024) { $('#uploadError').textContent = 'Choose a photo under 20 MB.'; return; }
    if (!/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name) && !['image/jpeg','image/png','image/webp','image/heic','image/heif'].includes(file.type)) {
      $('#uploadError').textContent = 'Unsupported format. Choose a JPG, PNG, WebP, HEIC or HEIF photo.'; return;
    }
    pendingFile = file;
    objectUrl = URL.createObjectURL(file);
    $('#drop').innerHTML = `<img src="${objectUrl}" alt="Selected pet">`;
    $('#drop img').onerror = () => { $('#drop').innerHTML = `<strong>${esc(file.name)}</strong><div class="small">Photo selected</div>`; };
    $('#generate').disabled = false;
    $('#uploadStatus').textContent = 'Photo selected';
    if (/\.(heic|heif)$/i.test(file.name) || ['image/heic','image/heif'].includes(file.type)) {
      $('#uploadStatus').textContent = 'Processing photo preview';
      try {
        heicLibrary ||= new Promise((resolve, reject) => {
          const script = document.createElement('script'); script.src = '/heic2any.js';
          script.onload = resolve; script.onerror = reject; document.head.append(script);
        });
        await heicLibrary;
        const preview = await window.heic2any({ blob: file, toType: 'image/jpeg', quality: 0.85 });
        if (pendingFile !== file) return;
        URL.revokeObjectURL(objectUrl);
        objectUrl = URL.createObjectURL(Array.isArray(preview) ? preview[0] : preview);
        $('#drop').innerHTML = `<img src="${objectUrl}" alt="Selected pet">`;
      } catch { if (pendingFile === file) $('#uploadWarning').textContent = 'The photo will be converted securely during upload.'; }
      if (pendingFile === file) $('#uploadStatus').textContent = 'Photo selected';
    }
  }
  generate = async function () {
    if (!pendingFile || uploadBusy) return;
    uploadBusy = true;
    $('#generate').disabled = true;
    $('#replacePhoto').disabled = true; $('#removePhoto').disabled = true;
    try {
      if (!ready) await bootstrap;
      if (!ready) await refresh(true);
      if (!ready) throw new Error('Private photo storage is not configured yet.');
      if (!pendingFile.photoId) {
        $('#uploadStatus').textContent = 'Uploading photo';
        const photo = await api(`/photos?name=${encodeURIComponent($('#petName').value.trim())}`, pendingFile);
        pendingFile.photoId = photo.photoId;
        $('#uploadStatus').textContent = 'Processing photo';
      }
      await api('/generate', { photoId: pendingFile.photoId, initial: true, designId: modalContext.page === 'detail' ? modalContext.current.id : undefined });
      await refresh();
      const photo = snapshot.photos.find(item => item.id === pendingFile.photoId);
      if (photo) state.pet = petView(photo.pet_id);
      Object.assign(state, modalContext);
      if (modalContext.page !== 'detail') state.page = 'gallery';
      close('upload'); render();
      if (state.page === 'gallery') void api('/events', { event: 'gallery_viewed' }).catch(() => {});
      toast('Your photo is saved. Artwork is queued.');
    } catch (error) {
      $('#uploadError').textContent = error.message || "Your photo couldn't be uploaded. Please try again.";
      $('#uploadStatus').textContent = error.code === 'generation_limit_reached' ? 'Generation limit reached' : 'Upload failed';
    } finally {
      uploadBusy = false;
      $('#generate').disabled = false;
      $('#replacePhoto').disabled = false; $('#removePhoto').disabled = false;
    }
  };

  document.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button) return;
    try {
      if (button.hasAttribute('data-gallery')) { state.page = 'gallery'; render(); await api('/events', { event: 'gallery_viewed' }); }
      else if (button.dataset.galleryFilter) { favoriteOnly = button.dataset.galleryFilter === 'favorites'; render(); }
      else if (button.dataset.previewDesign) {
        button.disabled = true;
        await api('/generate', { photoId: currentPhoto()?.id, designId: button.dataset.previewDesign }); await refresh();
      } else if (button.dataset.retryArt) { button.disabled = true; await api('/retry', { artworkId: button.dataset.retryArt }); await refresh(); }
      else if (button.dataset.favorite) {
        const artwork = snapshot.artworks.find(item => item.id === button.dataset.favorite);
        await api('/favorite', { artworkId: artwork.id, favorite: !artwork.favorite }, 'PUT'); await refresh();
      }
      if (button.dataset.close === 'upload') previousFocus?.focus();
    } catch (error) { button.disabled = false; toast(error.message); }
  });
  // Capture before the inline legacy listeners can splice or rewrite the cart.
  document.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.id === 'bag' || button.id === 'backBag') void track('cart_viewed');
    if (button.hasAttribute('data-cart-refresh')) {
      event.preventDefault(); event.stopImmediatePropagation();
      void (ready ? (pendingOperations.some(operation => operation.uncertain) ? flushCart() : refreshCart()) : refresh(true)).catch(error => toast(error.message));
      return;
    }
    if (!button.hasAttribute('data-qty') && !button.hasAttribute('data-remove')) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const [index, delta] = (button.dataset.qty || button.dataset.remove).split(',').map(Number);
    const item = state.cart[index];
    if (!item || item.id.startsWith('pending-') || ownershipPending || pendingOperations.some(operation => operation.uncertain)) return;
    const operation = button.hasAttribute('data-remove') ? { type: 'remove', itemId: item.id } : { type: 'update', itemId: item.id, item: {}, delta };
    if (operation.type === 'update' && (!item.available || item.qty + delta < 1 || item.qty + delta > 99)) return;
    void enqueue(operation).catch(error => toast(error.message));
  }, true);
  document.addEventListener('change', event => {
    const select = event.target.closest('[data-cart-field]');
    if (!select) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const item = state.cart.find(candidate => candidate.id === select.dataset.itemId);
    if (!item || (!item.available && !item.artworkAvailable) || item.id.startsWith('pending-') || ownershipPending || pendingOperations.some(operation => operation.uncertain)) return;
    void enqueue({ type: 'update', itemId: item.id, item: { [select.dataset.cartField]: select.type === 'checkbox' ? select.checked : select.value } }).catch(error => toast(error.message));
  }, true);
  document.addEventListener('submit', event => {
    if (event.target.id === 'checkoutForm') { event.preventDefault(); event.stopImmediatePropagation(); void window.goodcompanyStripe?.startCheckout(store); }
  }, true);
  document.addEventListener('change', async event => {
    if (event.target.id !== 'galleryPet') return;
    try { await api('/active-pet', { petId: event.target.value }, 'PUT'); state.pet = petView(event.target.value); render(); }
    catch (error) { toast(error.message); }
  });
  document.addEventListener('keydown', event => {
    if (!$('#upload').classList.contains('open')) return;
    if (event.key === 'Tab') {
      const focusable = [...$('#uploadInner').querySelectorAll('button:not(:disabled),input:not([hidden])')];
      const first = focusable[0], last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    if (event.key === 'Escape') previousFocus?.focus();
  });
  document.querySelector('.right')?.insertAdjacentHTML('afterbegin', '<button data-gallery aria-label="My Gallery" title="My Gallery"><i data-lucide="images" aria-hidden="true"></i><span>My Gallery</span></button>');
  window.lucide?.createIcons();
  try {
    const saved = JSON.parse(localStorage.getItem(viewKey) || 'null');
    if (saved) {
      if (['home','shop','detail','gallery'].includes(saved.page)) state.page = saved.page;
      if (['All',...cats].includes(saved.cat)) state.cat = saved.cat;
      state.current = products.find(product => product.id === saved.designId) || null;
      if (state.page === 'detail' && !state.current) state.page = 'home';
      if (Object.hasOwn(sizePrices, saved.size)) state.size = saved.size;
      if (Object.hasOwn(frameLabels, saved.frame)) state.frame = saved.frame;
    }
  } catch {}
  store.render = render; store.renderCart = renderCart;
  window.goodcompanyGallery = { flushCart, refreshCart, refresh, checkoutBody, track, claim, logout,
    savingBlocked: () => Boolean(ownershipPending || pendingOperations.some(operation => operation.uncertain)) };
  // Never expose stale inline/cart-cache contents while requests are in flight.
  state.cart = [];
  renderCart();
  document.documentElement.dataset.cartInitialized = 'true';
  infoCopy.FAQ = ["What photo should I use? Use a clear, well-lit photo with one pet and a visible face. JPG, PNG, WebP, HEIC and HEIF are accepted up to 20 MB.",
    'Can I preview the artwork? Your first upload can create up to three previews. Additional designs are generated when you request them.',
    'What sizes are available? 9 × 12 in. for $69, 12 × 16 in. for $89, and 18 × 24 in. for $149.'];
  infoCopy.Privacy = ['Your photos and artwork are stored in private storage. Temporary image links expire. Photos are sent securely to our image provider for validation and artwork creation; they are not included in analytics.',
    'A private browser cookie keeps your gallery available without an account. Clearing the cookie removes access to an unlinked guest gallery.'];
  infoCopy['How it works'] = ['Upload your pet once, preview art styles, and choose your frame and print size. Your gallery keeps previous pets and artwork so you can return to them.'];
  bootstrap = refresh(true);
  window.goodcompanyGallery.ready = bootstrap;
  void bootstrap.then(() => { if (ready) return window.goodcompanyStripe?.handleCheckoutReturn(store); });
  const auth = window.goodcompanyAuth?.auth || window.goodcompanyAuth?.client?.auth || window.goodcompanyAuth;
  auth?.onAuthStateChange?.((event, session) => {
    if (event === 'SIGNED_OUT') void logout().catch(error => toast(error.message));
    if (session?.access_token && ['SIGNED_IN', 'INITIAL_SESSION'].includes(event)) {
      // Run outside Supabase's auth callback lock.
      void bootstrap.then(() => claim(session.access_token)).catch(error => toast(error.message));
    }
  });
  const authenticationEvents = new WeakSet();
  const onAuthenticated = event => {
    if (authenticationEvents.has(event)) return;
    authenticationEvents.add(event);
    if (event.detail?.accessToken) void bootstrap.then(() => claim(event.detail.accessToken)).catch(error => toast(error.message));
  };
  document.addEventListener('goodcompany:authenticated', onAuthenticated);
  window.addEventListener('goodcompany:authenticated', onAuthenticated);
  const onSignedOut = event => {
    if (authenticationEvents.has(event)) return;
    authenticationEvents.add(event);
    void logout().catch(error => toast(error.message));
  };
  document.addEventListener('goodcompany:signed-out', onSignedOut);
  window.addEventListener('goodcompany:signed-out', onSignedOut);
  const syncCart = () => { if (ready && document.visibilityState === 'visible') void refreshCart().catch(error => toast(error.message)); };
  cartChannel?.addEventListener('message', event => {
    if (event.data?.ownership) {
      void changeOwner(undefined, true).catch(error => toast(error.message));
    } else syncCart();
  });
  window.addEventListener('focus', syncCart);
  window.addEventListener('pageshow', syncCart);
  setInterval(syncCart, 120_000);
  setInterval(() => {
    const pending = snapshot.photos.some(photo => ['queued','validating','processing'].includes(photo.validation_status)) || snapshot.artworks.some(artwork => ['queued','running'].includes(artwork.generation_status));
    if (ready && document.visibilityState === 'visible' && (pending || Date.now() - lastRefreshed > 120_000)) void refresh();
  }, 5000);
  document.addEventListener('visibilitychange', () => { if (ready && document.visibilityState === 'visible') { void refresh(); syncCart(); } });
})();