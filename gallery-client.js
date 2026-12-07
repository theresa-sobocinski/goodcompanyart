(() => {
  const store = window.goodcompanyStore;
  if (!store) return;
  const originalRender = render;
  const originalStage = stage;
  const originalSample = sample;
  const originalCard = card;
  const originalShop = shop;
  const originalDetail = detail;
  const originalHome = home;

  // Explicitly curated compositions. A design may belong to no sets at all.
  const curatedFormats = [
    { id: 'oil-trio', category: 'Oil', designIds: ['oil-0','oil-1','oil-2'] },
    { id: 'character-duo', category: 'Character', designIds: ['character-1','character-0'] },
    { id: 'character-trio', category: 'Character', designIds: ['character-1','character-0','character-2'] },
    { id: 'sketchbook-trio', category: 'Sketchbook', designIds: ['sketchbook-0','sketchbook-1','sketchbook-2'] }
  ];
  function setExamples(category) {
    const definition = curatedFormats.find(set => set.category === category && set.designIds.length === 3);
    return (definition?.designIds || []).map(id => products.find(product => product.id === id)).filter(Boolean);
  }
  function formatsFor(product) {
    if (!product) return [];
    return curatedFormats.filter(set => set.designIds.includes(product.id) &&
      set.designIds.every(id => products.some(item => item.id === id)));
  }
  function sellableFormat(set) {
    return ready && generationAvailable() && set.designIds.every(approvedDesign) &&
      curatedVariants(set.designIds.length).length > 0;
  }
  // Local development and explicit Stripe sandbox can inspect catalog layouts
  // even before fulfillment/pricing approval. This never grants purchase rights.
  function formatPreviewMode() {
    const host = window.location.hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost') || sandboxMode();
  }
  function visibleFormat(set) {
    return formatPreviewMode() || sellableFormat(set);
  }
  function formatSelector(product, active = 'single') {
    const options = formatsFor(product).filter(visibleFormat);
    if (!options.length) return '';
    const choices = [{ id: 'single', designIds: [product.id] }, ...options];
    return `<section class="gc-format-selector" aria-label="Artwork set"><h2>Artwork set</h2><div class="gc-format-options" role="group" aria-label="Choose artwork set">${choices.map(set => {
      const count = set.designIds.length;
      const label = count === 1 ? 'Single' : count === 2 ? 'Duo' : 'Gallery';
      return `<button type="button" data-pdp-format="${esc(set.id)}" data-pdp-anchor="${esc(product.id)}" aria-pressed="${active === set.id}" ${curatedBusy || addBusy ? 'disabled' : ''}><span class="gc-format-icon" aria-hidden="true">${set.designIds.map(() => '<i></i>').join('')}</span><strong>${label}</strong><span>${count} framed ${count === 1 ? 'print' : 'prints'}</span></button>`;
    }).join('')}</div>${options.some(set => !sellableFormat(set)) ? '<p class="small gc-format-preview-note">Development preview · unapproved sets cannot be ordered.</p>' : ''}</section>`;
  }
  function galleryRoom(examples, frame = 'oak', pet = null) {
    return `<div class="gc-room" role="img" aria-label="Illustrative gallery arrangement of ${examples.length} separately framed artwork designs"><div class="gc-room-wall"></div><div class="gc-room-floor"></div><div class="gc-room-prints">${examples.map(product => stage(product, pet, frame)).join('')}</div></div>`;
  }
  function galleryMerchandising(category) {
    const single = Boolean(category && category !== 'All');
    const groups = single ? [category] : cats;
    const cards = groups.map(name => {
      const examples = setExamples(name);
      if (examples.length < 3) return '';
      const definition = curatedFormats.find(set => set.category === name && set.designIds.length === 3);
      if (state.page === 'home' && (!definition || !visibleFormat(definition))) return '';
      const bundle = approvedBundle(3);
      const price = bundle ? `<p class="gc-set-price">${cartMoney(bundle.priceCents)} <span>· 3 framed prints</span></p>` : '';
      return `<article class="gc-set-card ${single ? 'gc-set-feature' : ''}"><figure class="gc-set-visual">${galleryRoom(examples, state.frame)}<figcaption>Illustrative gallery arrangement</figcaption></figure><div class="gc-set-copy"><p class="gc-eyebrow">THE GALLERY COLLECTION</p><h${single ? '2' : '3'}>${esc(name)} Set</h${single ? '2' : '3'}><p>Three complementary artworks featuring your pet.</p>${price}<button class="primary" data-curated-set="${esc(name)}">Personalize the set <span aria-hidden="true">→</span></button><span class="small gc-set-reassurance">Upload once. Preview before you buy.</span></div></article>`;
    }).join('');
    if (!cards) return '';
    return single ? `<section class="gc-gallery-merch gc-collection-set" aria-label="Gallery set">${cards}</section>` : `<section class="gc-gallery-merch section" aria-label="Gallery sets"><div class="section-title"><h2>Better together.</h2></div><p>Three coordinating artworks, personalized with your pet and made to live together.</p><div class="gc-set-grid">${cards}</div></section>`;
  }
  function refineCollection(root, category) {
    const section = root.querySelector('section');
    const grid = section?.querySelector('.products');
    if (!section || !grid) return;
    section.classList.add('gc-collection-page');
    const crumb = section.querySelector('.crumb');
    if (crumb) crumb.innerHTML = `<button class="link" data-home>Home</button> / <button class="link" data-shop="All">Collections</button> / ${esc(category)}`;
    grid.classList.add('gc-collection-grid');
    const cards = [...grid.querySelectorAll(':scope > .product')];
    const feature = galleryMerchandising(category);
    if (!feature) return;
    const extra = cards.slice(3);
    // Keep the complete catalog available. The set is presented after the first
    // three designs, as in the editorial collection layout.
    if (extra.length) {
      const more = document.createElement('div');
      more.className = 'gc-more-designs';
      more.innerHTML = '<h2>More from this collection</h2><div class="products gc-collection-grid"></div>';
      const moreGrid = more.querySelector('.products');
      extra.forEach(card => moreGrid.append(card));
      grid.after(more);
    }
    grid.insertAdjacentHTML('afterend', feature);
    section.querySelector('.bundle-note')?.remove();
  }
  let homeStyleFilter = 'All';
  let homeShowAll = false;
  function homeStartingPrice() {
    const variants = catalog().variants || [];
    const approved = variants.filter(verifiedVariant).map(variant => variant.priceCents);
    const preview = !approved.length && formatPreviewMode() ? variants.filter(variant => centsValid(variant.priceCents)).map(variant => variant.priceCents) : [];
    const prices = approved.length ? approved : preview;
    return { text: prices.length ? 'From ' + cartMoney(Math.min(...prices)).replace(/\.00$/, '') : '', estimated: !approved.length && preview.length > 0 };
  }
  function homeArtworkOrder() {
    const ids = ['oil-0','character-1','sketchbook-0','character-0','oil-2','sketchbook-1'];
    const ranked = ids.map(id => products.find(product => product.id === id)).filter(Boolean);
    return [...ranked, ...products.filter(product => !ranked.includes(product))];
  }
  function homeArtworkSection() {
    const allStyles = [...new Set(products.map(product => product.cat))];
    const filter = allStyles.includes(homeStyleFilter) ? homeStyleFilter : 'All';
    const all = homeArtworkOrder().filter(product => filter === 'All' || product.cat === filter);
    const visible = homeShowAll ? all : all.slice(0, 6);
    const price = homeStartingPrice();
    return `<section id="home-artwork" class="section gc-home-artwork" aria-labelledby="home-artwork-title">
      <div class="gc-home-heading"><div><h2 id="home-artwork-title">Shop artwork.</h2><p>Choose a design you love and personalize it with a photo of your pet.</p></div><button type="button" class="link" data-shop="All">View full catalog <span aria-hidden="true">→</span></button></div>
      <div class="gc-home-filters" role="group" aria-label="Filter artwork by art style">${['All',...allStyles].map(style => `<button type="button" data-home-style="${esc(style)}" aria-pressed="${filter === style}">${esc(style === 'All' ? 'All artwork' : style)}</button>`).join('')}</div>
      <div class="gc-home-artwork-grid">${visible.map(product => {
        const personalized = Boolean(state.pet?.art?.[product.id]);
        const visual = stage(product, personalized ? state.pet : null, 'oak');
        return `<article class="gc-home-artwork-card"><button type="button" data-product="${esc(product.id)}" aria-label="${esc(product.name)}, ${esc(product.cat)}${price.text ? ', ' + esc(price.text) : ''}">${visual}<div class="gc-home-card-meta"><strong>${esc(product.name)}</strong>${price.text ? `<span class="gc-home-card-price">${esc(price.text)}</span>` : ''}</div><div class="gc-home-card-style">${esc(product.cat)}${personalized ? ' · Your artwork' : ''}</div></button></article>`;
      }).join('')}</div>
      ${price.estimated ? '<p class="gc-home-preview-price">Catalog preview pricing · purchasing opens after supplier verification.</p>' : ''}
      ${all.length > 6 ? `<div class="gc-home-more"><button type="button" class="outline" data-home-more aria-expanded="${homeShowAll}">${homeShowAll ? 'Show fewer designs' : 'View all ' + all.length + ' designs'} <span aria-hidden="true">${homeShowAll ? '↑' : '→'}</span></button></div>` : ''}
    </section>`;
  }
  function homeGallerySets() {
    const sets = curatedFormats.filter(visibleFormat);
    if (!sets.length) return "";
    return `<section class="section gc-gallery-merch gc-home-sets" id="home-sets" aria-labelledby="home-sets-title"><div class="gc-home-heading"><div><h2 id="home-sets-title">Better together.</h2><p>Two or three complementary artworks, all personalized with your pet.</p></div></div><div class="gc-set-grid">${sets.map(set => {
      const items = set.designIds.map(id => products.find(product => product.id === id)).filter(Boolean);
      if (items.length !== set.designIds.length) return "";
      const quantity = items.length;
      const label = quantity === 2 ? "Duo" : "Gallery";
      const available = sellableFormat(set);
      const prices = available ? curatedVariants(quantity).map(variant => {
        const bundle = catalog().settings.bundlePrices.find(item => item.quantity === quantity && item.size === sizeLabel(variant) && item.frameTier === (variant.frameTier || catalog().frameOptions?.[variant.frame]?.tier) && centsValid(item.priceCents));
        return { cents: bundle.priceCents, saving: Math.max(0, quantity * variant.priceCents - bundle.priceCents) };
      }).sort((a,b) => a.cents-b.cents) : [];
      const price = prices[0];
      return `<article class="gc-home-set-card"><button type="button" data-curated-set="${esc(set.category)}" data-set-count="${quantity}" aria-label="Explore ${esc(set.category)} ${label}"><div class="gc-home-set-visual" data-count="${quantity}">${galleryRoom(items,"oak")}</div><div class="gc-home-card-meta"><strong>${esc(set.category)} ${label}</strong>${price ? `<span class="gc-home-card-price">From ${cartMoney(price.cents).replace(/\.00$/, "")}</span>` : ""}</div><div class="gc-home-card-style">${quantity} framed prints${price?.saving ? ` · Save ${cartMoney(price.saving).replace(/\.00$/, "")} at starting price` : ""}${!available ? " · Example set" : ""}</div></button></article>`;
    }).join("")}</div></section>`;
  }
  home = function () {
    const root = document.createElement('template');
    root.innerHTML = originalHome();
    const hero = root.content.querySelector('.hero');
    const copy = hero?.querySelector('.hero-copy');
    if (copy) {
      copy.querySelector('h1').innerHTML = 'Your pet,<br>turned into art.';
      copy.querySelector('p').textContent = 'Personalized, framed artwork made from a photo of your pet.';
      const price = homeStartingPrice();
      const primary = copy.querySelector('.primary');
      primary.removeAttribute('data-upload');
      primary.removeAttribute('data-shop');
      primary.setAttribute('data-start-shopping', '');
      primary.textContent = 'Shop artwork →';
      if (price.text) primary.insertAdjacentHTML('beforebegin', '<div class="gc-hero-price">' + esc(price.text) + (price.estimated ? ' <span>· Catalog preview</span>' : '') + '</div>');
      copy.querySelector('.small').textContent = 'Free preview. No purchase necessary.';
      copy.insertAdjacentHTML('beforeend', '<div class="gc-hero-reassurance gc-reassurance" aria-label="Product benefits"><div><i data-lucide="image" aria-hidden="true"></i><strong>Made from your photo</strong></div><div><i data-lucide="eye" aria-hidden="true"></i><strong>Preview before you buy</strong></div><div><i data-lucide="frame" aria-hidden="true"></i><strong>Framed artwork</strong></div></div>');
      // The existing source photo and room imagery are illustrative; do not imply they are a verified before/after pair.
      hero.querySelector('.hero-transform-arrow')?.remove();
      hero.querySelector('.hero-source')?.remove();
      hero.querySelector('.hero-art-label')?.remove();
      hero.querySelector('.hero-transformation')?.setAttribute('aria-label','Example framed pet artwork displayed at home');
    }
    const collectionSection = root.content.querySelector('.collection-grid')?.closest('section');
    if (collectionSection) {
      collectionSection.insertAdjacentHTML('afterend', homeArtworkSection());
      collectionSection.remove();
    }
    const process = root.content.querySelector('.process');
    if (process) {
      process.classList.add('gc-home-process');
      process.querySelector('.process-copy p').textContent = 'From photo to framed art in three simple steps.';
      process.querySelector('.process-copy h2').textContent = 'How it works.';
      const action = process.querySelector('[data-upload]');
      if (action) { action.removeAttribute('data-upload'); action.setAttribute('data-start-shopping', ''); action.textContent = 'Shop artwork →'; }
      const steps = process.querySelectorAll('.process-step');
      if (steps.length === 3) {
        const first = steps[0], second = steps[1];
        first.parentElement.insertBefore(second, first);
        second.querySelector('h3').textContent = 'Choose a design';
        second.querySelector('p').textContent = 'Find an artwork you love.';
        first.querySelector('h3').textContent = 'Upload your pet';
        first.querySelector('p').textContent = 'Add a photo and preview your personalized artwork.';
        steps[2].querySelector('h3').textContent = 'Make it yours';
        steps[2].querySelector('p').textContent = 'Choose your size and frame, then place your order.';
        process.querySelectorAll('.process-number').forEach((number, index) => number.textContent = '0' + (index + 1));
      }
      process.querySelectorAll('.process-image').forEach(image => image.remove());
      process.querySelector('.process-copy').insertAdjacentHTML('afterend', '<div class="gc-process-examples" aria-label="Illustrative photo and artwork examples"><figure><img src="' + esc(assets.demo) + '" alt="Example pet photo" loading="lazy"><figcaption>Example pet photo</figcaption></figure><figure>' + stage(products.find(p => p.id === 'character-0'), null, 'oak') + '<figcaption>Example artwork</figcaption></figure><span class="gc-example-note">Illustrative examples</span></div>');
      const sets = homeGallerySets();
      if (sets) process.insertAdjacentHTML('afterend', sets);
    }
    const faq = [
      ['Do I pay before seeing my artwork?', 'No. Choose a design and request a preview of your pet before placing an order.'],
      ['Do I need to upload a photo for each design?', 'No. Your saved pet photo can be reused across designs and gallery sets.'],
      ['What comes with my order?', 'A personalized art print in the size and frame you select. Verified materials and dimensions are listed on the product page.'],
      ['What if I do not like the preview?', 'You can choose another design or request an available revision before buying. Preview limits apply.'],
      ['Can I use a photo of my cat?', 'Use a clear, well-lit photo of one pet. Available design templates and photo validation determine whether a preview can be created.'],
      ['When will my order arrive?', 'Available production and shipping information is shown with the product and in your bag.']
    ];
    const quality = '<section class="section gc-home-quality"><div class="gc-quality-image"><img loading="lazy" src="' + esc(assets.hero) + '" alt="Sample framed artwork displayed in a living room"></div><div><h2>Made for your home.</h2><p>Personalized artwork made to order in your choice of print size and frame.</p><div class="gc-quality-benefits"><span><i data-lucide="image" aria-hidden="true"></i>Personalized art print</span><span><i data-lucide="frame" aria-hidden="true"></i>Your choice of frame</span><span><i data-lucide="eye" aria-hidden="true"></i>Preview before ordering</span></div><button class="link" data-start-shopping>Shop artwork →</button></div></section>';
    const questions = '<section class="section gc-home-faq"><h2>Frequently asked questions.</h2>' + faq.map(([q, answer]) => '<details><summary>' + esc(q) + '</summary><p>' + esc(answer) + '</p></details>').join('') + '<div class="gc-home-faq-cta"><h3>Your favorite face, framed.</h3><button class="primary" data-start-shopping>Shop artwork →</button></div></section>';
    const extra = document.createElement('template');
    extra.innerHTML = quality + questions;
    root.content.append(extra.content);
    root.content.querySelectorAll('.gc-home-artwork img, .gc-home-sets img').forEach(img => img.loading = 'lazy');
    return root.innerHTML;
  };
  const legacyProducts = [...products];
  const configuredProducts = new Map();

  function hydrateProducts() {
    configuredProducts.clear();
    for (const template of snapshot.templates || []) {
      if (!template.designId || legacyProducts.some(product => product.id === template.designId) || configuredProducts.has(template.designId)) continue;
      configuredProducts.set(template.designId, { id: template.designId, name: template.name,
        cat: template.styleName, i: configuredProducts.size, template });
    }
    products = [...legacyProducts, ...configuredProducts.values()];
    if (configuredProducts.has(state.current?.id)) state.current = configuredProducts.get(state.current.id);
  }
  sample = function (product) {
    const configured = configuredProducts.get(product.id);
    return configured ? configured.template.sampleUrl || '' : originalSample(product);
  };
  stage = function (product, pet = state.pet, frame = 'oak', tag = '', sizeClass = '') {
      // Unknown supplier finishes are labels, not injectable CSS or fabricated frame samples.
      if (!['oak', 'black', 'white', 'dark', 'metal-white', 'metal-black', 'metal-silver', 'metal-gold'].includes(frame)) frame = 'commerce-neutral';
    if (state.page === 'detail' && product.id === state.current?.id && pet?.src &&
      !pet.art?.[product.id] && (!generationAvailable() || currentArtwork(product.id))) {
      // A saved source photo is a framing visualization, never generated artwork.
      return `<div class="stage photo-frame-preview ${esc(sizeClass)}"><span class="tag">Your photo · artwork not generated</span><div class="frame ${esc(frame)}"><div class="mat"><img src="${esc(pet.src)}" alt="Your original pet photo in a frame — not generated artwork"></div></div></div>`;
    }
    const configured = configuredProducts.get(product.id);
    if (!configured) return originalStage(product, pet, frame, tag, sizeClass);
    const src = pet?.art?.[product.id] || sample(configured);
    return `<div class="stage gallery-configured ${esc(sizeClass)}">${tag ? `<span class="tag">${esc(tag)}</span>` : ''}${src ? `<div class="frame ${esc(frame)}"><div class="mat"><img src="${esc(src)}" alt="${esc(configured.name)} framed artwork"></div></div>` : '<div class="gallery-preview-missing" role="img" aria-label="Design sample unavailable">Sample unavailable</div>'}</div>`;
  };
  card = function (product) {
    const preview = state.pet?.art?.[product.id];
    const action = preview ? 'View your artwork' : 'Personalize';
    const prices = (catalog().variants || []).filter(verifiedVariant).map(variant => variant.priceCents);
    const price = prices.length ? 'From ' + cartMoney(Math.min(...prices)) : 'Sample · purchasing pending';
    return `<article class="product gc-design-card"><button data-product="${esc(product.id)}">${stage(product)}<div class="captionline"><strong>${esc(product.name)}</strong><span class="gc-design-price">${esc(price)}</span></div><div class="gc-design-action">${action} <span aria-hidden="true">→</span></div></button></article>`;
  };
  shop = function () {
    const configured = [...configuredProducts.values()];
    const styles = [...new Set(configured.map(product => product.cat))];
    const all = state.cat === 'All';
    // Never pass a configured category through the legacy unescaped renderer.
    if (!all && !cats.includes(state.cat)) {
      const root = document.createElement('template');
      root.innerHTML = `<section class="section"><div class="crumb"><button class="link" data-home>Home</button> / ${esc(state.cat)}</div><h1 class="shop-title">${esc(state.cat)}</h1><div class="tabs"><button data-shop="All">Shop all</button></div>${petbar()}<div class="products">${configured.filter(product => product.cat === state.cat).map(card).join('')}</div></section>`;
      refineCollection(root.content, state.cat);
      return root.innerHTML;
    }
    const root = document.createElement('template');
    root.innerHTML = originalShop();
    const tabsElement = root.content.querySelector('.tabs');
    for (const style of styles.filter(style => !cats.includes(style))) {
      const button = document.createElement('button');
      button.dataset.shop = style; button.textContent = style; tabsElement?.append(button);
    }
    if (all) {
      const section = root.content.querySelector('section');
      for (const style of styles.filter(style => !cats.includes(style))) {
        section.insertAdjacentHTML('beforeend', `<div class="grouphead"><h2>${esc(style)}</h2><button class="link" data-shop="${esc(style)}">Shop collection →</button></div><div class="products">${configured.filter(product => product.cat === style).map(card).join('')}</div>`);
      }
    }
    if (all) {
      root.content.querySelector('.bundle-note')?.insertAdjacentHTML('beforebegin', galleryMerchandising());
    } else {
      refineCollection(root.content, state.cat);
    }
    return root.innerHTML;
  };
  detail = function () {
    const product = configuredProducts.get(state.current?.id);
    if (!product) return originalDetail();
    const root = document.createElement('template');
    const current = state.current;
    try {
      // Retain all legacy size/frame/purchase controls, but interpolate no metadata.
      state.current = { ...product, name: '', cat: 'Art' };
      root.innerHTML = originalDetail();
    } finally { state.current = current; }
    const crumb = root.content.querySelector('.crumb');
    const collection = crumb.querySelector('[data-shop]');
    collection.dataset.shop = product.cat; collection.textContent = product.cat;
    crumb.lastChild.textContent = ` / ${product.name}`;
    root.content.querySelector('.detail-info h1').textContent = product.name;
    root.content.querySelector('.detail-info > .small').textContent = `${product.cat} COLLECTION`;
    root.content.querySelector('.detail-info > p').textContent = product.template.description || '';
    root.content.querySelector('.section-title h2').textContent = `More from ${product.cat}`;
    const more = root.content.querySelector('.section-title [data-shop]');
    more.dataset.shop = product.cat; more.textContent = 'View collection →';
    root.content.querySelector('section > .products').innerHTML = products.filter(item => item.cat === product.cat && item.id !== product.id).slice(0, 3).map(card).join('');
    return root.innerHTML;
  };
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
  let styleFilter = '';
  let themeFilter = '';
  let selectedArtworkIds = {};
  let selectedPhotoIds = {};
  const setArtworkIds = new Set();
  const regenerationRequests = new Map();
  const imageRefreshes = new Map();
  let imageRefreshBusy = false;
  let canonicalCart;
  let cartWrites = Promise.resolve();
  const pendingOperations = [];
  let cartError;
  let cartLoading = true;
  let addBusy = false;
  let checkoutIdentity;
  let setQuantity = 2;
  let allSetPets = false;
  let builderOpen = false;
  let curatedCategory = '';
  let pdpAnchor = '';
  let pdpFormat = '';
  let pdpImageView = 'artwork';
  let pdpImageKey = '';
  let curatedIds = [];
  let curatedBusy = false;
  let curatedError = '';
  let curatedRun = 0;
  let orderView = null;
  const catalog = () => window.goodcompanyCatalog || {};
  const centsValid = value => Number.isSafeInteger(value) && value >= 0;
  const sizeLabel = variant => typeof variant.size === 'string' ? variant.size : Object.values(catalog().sizes || {}).find(size => size.key === variant.sizeKey)?.label;
  const variantFor = (size = state.size, frame = state.frame) => catalog().variants?.find(variant => sizeLabel(variant) === size && variant.frame === frame);
  const sandboxMode = () => snapshot.sandbox?.enabled === true;
  const verifiedVariant = variant => centsValid(variant?.priceCents) &&
    (sandboxMode() || (variant?.purchasingVerified === true && variant.available === true));
  const frameLabel = frame => catalog().frameLabels?.[frame] || frameLabels[frame] || frame;
  const configuredSizes = () => [...new Set((catalog().variants || []).map(sizeLabel).filter(size => typeof size === 'string'))];
  const configuredFrames = () => [...new Set((catalog().variants || []).map(variant => variant.frame).filter(frame => typeof frame === 'string'))];
  const frameTier = () => variantFor()?.frameTier || catalog().frameOptions?.[state.frame]?.tier;
  function approvedBundle(quantity = setQuantity) {
    if (sandboxMode()) return null;
    if (!verifiedVariant(variantFor()) || !frameTier()) return null;
    return catalog().settings?.bundlePrices?.find(bundle => bundle.quantity === quantity && bundle.size === state.size && bundle.frameTier === frameTier() && centsValid(bundle.priceCents)) || null;
  }
  const cartChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('goodcompany-cart') : null;
  let modalContext;
  let heicLibrary;
  let bootstrap;
  let lastRefreshed = 0;
  const viewKey = 'goodcompany-gallery-view';
  const cartKey = 'goodcompany-gallery-cart';
  const mutationKey = 'goodcompany-pending-mutation';
  const statuses = { processing: 'Processing photo', queued: 'Validating photo', validating: 'Validating photo',
    valid: 'Photo ready', invalid: 'Photo quality issue', failed: 'Upload failed', running: 'Creating artwork', ready: 'Artwork ready', canceled: 'Preview canceled' };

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
    const selected = snapshot.artworks.find(artwork => artwork.id === selectedArtworkIds[state.current?.id] && artwork.pet_id === petId);
    return snapshot.photos.find(photo => photo.id === selectedPhotoIds[petId] && photo.pet_id === petId) || snapshot.photos.find(photo => photo.id === selected?.pet_photo_id && photo.pet_id === petId) || snapshot.photos.findLast(photo => photo.pet_id === petId);
  }
  function currentArtwork(designId, photoId = currentPhoto()?.id) {
    const versions = snapshot.artworks.filter(artwork => artwork.pet_photo_id === photoId && artwork.design_id === designId);
    const selected = versions.find(artwork => artwork.id === selectedArtworkIds[designId]);
    if (selected) return selected;
    // A queued regeneration must never displace a purchasable original.
    const artwork = versions.filter(item => item.generation_status === 'ready').sort((a, b) => (a.regeneration_index || 0) - (b.regeneration_index || 0))[0] || versions[0];
    if (artwork?.generation_status === 'ready') selectedArtworkIds[designId] = artwork.id;
    return artwork;
  }
  function validateSelections() {
    for (const [designId, id] of Object.entries(selectedArtworkIds)) {
      if (!snapshot.artworks.some(artwork => artwork.id === id && artwork.design_id === designId && snapshot.photos.some(photo => photo.id === artwork.pet_photo_id && photo.pet_id === artwork.pet_id))) delete selectedArtworkIds[designId];
    }
    for (const [petId, id] of Object.entries(selectedPhotoIds)) {
      if (!snapshot.photos.some(photo => photo.id === id && photo.pet_id === petId)) delete selectedPhotoIds[petId];
    }
    for (const id of setArtworkIds) if (!snapshot.artworks.some(artwork => artwork.id === id && artwork.generation_status === 'ready' && products.some(product => product.id === artwork.design_id) && snapshot.photos.some(photo => photo.id === artwork.pet_photo_id && photo.pet_id === artwork.pet_id))) setArtworkIds.delete(id);
  }
  function selectArtwork(artwork) {
    if (!artwork || !snapshot.photos.some(photo => photo.id === artwork.pet_photo_id && photo.pet_id === artwork.pet_id)) return;
    selectedArtworkIds[artwork.design_id] = artwork.id;
    selectedPhotoIds[artwork.pet_id] = artwork.pet_photo_id;
    state.pet = petView(artwork.pet_id, artwork.pet_photo_id);
  }
  const templateFor = designId => snapshot.templates?.find(template => template.designId === designId);
  function styleFor(product) {
    const template = templateFor(product.id) || snapshot.templates?.find(item => products.some(candidate => candidate.id === item.designId && candidate.cat === product.cat));
    return { id: template?.styleId || product.cat, name: template?.styleName || product.cat };
  }
  const approvedDesign = designId => !Array.isArray(snapshot.templates) || Boolean(templateFor(designId));
  const generationAvailable = () => snapshot.personalization?.generationReady !== false &&
    (!Array.isArray(snapshot.templates) || snapshot.templates.length > 0);
  const photoStatus = photo => !generationAvailable() && photo.validation_status === 'queued'
    ? 'Photo saved · awaiting artwork setup' : statuses[photo.validation_status];
  const versionLabel = artwork => (artwork.regeneration_index || 0) === 0 ? 'Original' : `Version ${artwork.regeneration_index + 1}`;
  const versionStatus = artwork => artwork.error_message || (artwork.generation_status === 'queued' ? 'Creating artwork - queued' : statuses[artwork.generation_status] || artwork.generation_status);
  function artworkStage(product, artwork, frame = 'oak') {
    const src = artwork?.previewUrl || artwork?.thumbnailUrl;
    return src ? stage(product, { art: { [product.id]: src } }, frame) : '<div class="stage gallery-preview-missing">Preview unavailable</div>';
  }
  function petView(petId, photoId) {
    const pet = snapshot.pets.find(item => item.id === petId);
    const photo = photoId ? snapshot.photos.find(item => item.id === photoId) : currentPhoto(petId);
    if (!pet || !photo) return null;
    const artworks = products.map(product => currentArtwork(product.id, photo.id)).filter(item => item?.generation_status === 'ready');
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
    try { localStorage.setItem(viewKey, JSON.stringify({ page: state.page, cat: state.cat, designId: state.current?.id, size: state.size, frame: state.frame, selectedArtworkIds, selectedPhotoIds, styleFilter, themeFilter, curatedCategory: state.page === 'set' ? curatedCategory : '', curatedIds: state.page === 'set' ? curatedIds : [], curatedQuantity: state.page === 'set' ? setQuantity : 3, pdpAnchor: state.page === 'set' ? pdpAnchor : '', pdpFormat: state.page === 'set' ? pdpFormat : '' })); } catch {}
  }
  function track(event) {
    if (event === 'bundle_builder_opened') event = 'gallery_builder_opened';
    void window.goodcompanyAnalytics?.track(event, { design_id: state.current?.id, art_style: state.current?.cat,
      print_size: state.size, frame_finish: state.frame, product_variant_id: variantFor()?.id,
      quantity: canonicalCart?.items?.reduce((sum, item) => sum + item.quantity, 0) });
    return Promise.resolve();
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
      if (operation.type === 'add_bundle') {
        // Restored receipts have no previews, including while rebasing a conflict.
        if (!operation.uncertain && operation.previews) items.push(...operation.items.map((item, index) => ({ ...operation.previews[index], ...item })));
      } else if (operation.type === 'add') {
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
    if (canonicalCart.items.some(item => !verifiedVariant(variantFor(item.size, item.frame)))) throw new Error('Choose supplier-verified sizes and frames before checkout.');
    if (canonicalCart.shippingVerified !== true || !centsValid(canonicalCart.shippingCents)) throw new Error('Shipping is awaiting verification. Please check back before ordering.');
    checkoutIdentity ||= { mutationId: crypto.randomUUID(), revision: canonicalCart.revision };
    return { ...checkoutIdentity };
  }
  function mutationBody(operation) {
    if (operation.type === 'remove') return { type: 'remove', itemId: operation.itemId };
    if (operation.type === 'add') return { type: 'add', item: operation.item };
    if (operation.type === 'add_bundle') return { type: 'add_bundle', items: operation.items };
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
    orderView = null; allSetPets = false; builderOpen = false; curatedCategory = ''; curatedIds = []; curatedBusy = false; curatedError = ''; curatedRun++; pdpAnchor = ''; pdpFormat = ''; pdpImageView = 'artwork'; pdpImageKey = '';
    window.goodcompanyStripe?.cancelOrderView?.();
    selectedArtworkIds = {}; selectedPhotoIds = {}; setArtworkIds.clear(); regenerationRequests.clear(); imageRefreshes.clear();
    styleFilter = ''; themeFilter = '';
    pendingOperations.length = 0; cartError = null; cartLoading = true;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null; pendingFile = null; modalContext = null;
    close('upload'); close('cart');
    rememberMutation(null);
    try { localStorage.removeItem(viewKey); } catch {}
    render();
  }
  function changeOwner(accessToken, remote = false) {
    if (!accessToken || (ownerToken && ownerIdentity(ownerToken) !== ownerIdentity(accessToken))) window.goodcompanyAnalytics?.reset();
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
    if (photo.validation_status !== 'valid') return photo.error_message || photoStatus(photo);
    return artwork ? artwork.error_message || (artwork.generation_status === 'queued' ? 'Creating artwork - queued' : statuses[artwork.generation_status]) : 'Design example';
  }
  function generationButton(designId) {
    const photo = currentPhoto();
    const artwork = currentArtwork(designId);
    if (artwork?.generation_status === 'ready') return `<button class="outline" data-product="${esc(designId)}">Choose frame &amp; size</button>`;
    if (!approvedDesign(designId)) return '<span class="small">Personalization unavailable for this design</span>';
    if (!generationAvailable()) return '<span class="small">Artwork generation is not available yet</span>';
    if (!photo) return `<button class="outline" data-product="${esc(designId)}">Personalize this design</button>`;
    if (['invalid','failed'].includes(photo.validation_status)) return '<button class="link" data-upload>Try another photo</button>';
    if (artwork?.generation_status === 'failed') return artwork.retry_safe && artwork.attempts < (snapshot.personalization?.maxAttempts ?? 2)
      ? `<button class="outline" data-retry-art="${artwork.id}">Retry preview</button>` : '<span class="small">Preview needs review</span>';
    if (artwork && artwork.generation_status !== 'canceled') return '<button class="outline" disabled>Creating artwork</button>';
    return `<button class="outline" data-preview-design="${esc(designId)}" ${photo.validation_status !== 'valid' ? 'disabled' : ''}>Preview with your pet</button>`;
  }
  function favoriteButton(artwork) {
    return `<button class="gallery-favorite" data-favorite="${artwork.id}" aria-label="${artwork.favorite ? 'Remove favorite' : 'Save favorite'}" aria-pressed="${Boolean(artwork.favorite)}" title="${artwork.favorite ? 'Remove favorite' : 'Save favorite'}"><i data-lucide="heart" aria-hidden="true"></i></button>`;
  }
  function controls() {
    return `<div class="gallery-controls">${state.pet?.src ? `<img class="gallery-pet-photo" src="${esc(state.pet.src)}" alt="Selected pet photo">` : ''}<label for="galleryPet" class="small">Pet</label><select id="galleryPet">${snapshot.pets.map(pet => `<option value="${pet.id}" ${pet.id === state.pet?.id ? 'selected' : ''}>${esc(pet.name || 'Your pet')}</option>`).join('')}</select><button class="link" data-upload>Add pet</button><button class="link" data-gallery>My Gallery</button></div>`;
  }
  function photoNotice() {
    const photo = currentPhoto();
    return `${photo && !generationAvailable() ? '<p class="gallery-status" role="status">Your photo is saved privately. No AI artwork has been generated.</p>' : ''}${photo?.warnings?.length ? `<p class="upload-warning" role="status">${esc(photo.warnings.join(' '))}</p>` : ''}`;
  }
  function setBuilder() {
    const selected = [...setArtworkIds].map(id => snapshot.artworks.find(artwork => artwork.id === id)).filter(Boolean);
    const examples = curatedCategory ? setExamples(curatedCategory) : [];
    const companionDesigns = curatedCategory ? products.filter(product => product.cat === curatedCategory && approvedDesign(product.id)) : [];
    const companions = companionDesigns.length ? `<div class="gc-companion"><h3>Complete your ${esc(curatedCategory)} gallery</h3><p class="small">Choose companion designs. Preview only the pieces you want, then include the ready artwork in your set.</p><div class="gc-set-grid">${companionDesigns.map(product => {
      const artwork = currentArtwork(product.id);
      const isReady = artwork?.generation_status === 'ready' && Boolean(artwork.previewUrl);
      return `<article>${isReady ? artworkStage(product, artwork, state.frame) : stage(product, null, state.frame)}<div class="captionline"><strong>${esc(product.name)}</strong></div>${isReady ? `<label class="gallery-set-choice"><input type="checkbox" data-set-artwork="${esc(artwork.id)}" ${setArtworkIds.has(artwork.id) ? 'checked' : ''}> Include in set</label>` : !state.pet ? '<button class="outline" data-upload>Upload pet photo</button>' : generationButton(product.id)}</article>`;
    }).join('')}</div></div>` : curatedCategory ? '<p class="small" role="status">Personalization for this collection is not available yet.</p>' : '';
    const bundle = approvedBundle();
    const savings = bundle ? Math.max(0, setQuantity * variantFor().priceCents - bundle.priceCents) : 0;
    const blocked = !bundle || selected.length !== setQuantity || addBusy || !canonicalCart || ownershipPending || pendingOperations.some(operation => operation.uncertain);
    return `<section class="commerce-builder" aria-labelledby="setBuilderTitle"><h2 id="setBuilderTitle">${curatedCategory ? esc(curatedCategory) + " Gallery" : "Better together"}</h2><p class="small">Every piece uses the same size and frame. Choose two or three ready artworks; browsing never creates new previews.</p>${examples.length ? `<figure class="gc-builder-room">${galleryRoom(examples, state.frame)}<figcaption class="small">Example gallery · your personalized pieces appear below.</figcaption></figure>` : ""}<div class="gallery-set-bar"><label>Set<select id="setQuantity"><option value="2" ${setQuantity === 2 ? 'selected' : ''}>Duo · 2 pieces</option><option value="3" ${setQuantity === 3 ? 'selected' : ''}>Gallery · 3 pieces</option></select></label><label>Size<select id="setSize">${configuredSizes().map(size => `<option ${size === state.size ? 'selected' : ''}>${esc(size)}</option>`).join('')}</select></label><label>Frame<select id="setFrame">${configuredFrames().map(frame => `<option value="${esc(frame)}" ${frame === state.frame ? 'selected' : ''}>${esc(frameLabel(frame))}</option>`).join('')}</select></label><label class="gallery-set-choice"><input id="allSetPets" type="checkbox" ${allSetPets ? 'checked' : ''}> Show all my pets</label><span role="status">${selected.length} pieces selected · ${setQuantity} needed</span></div><div class="commerce-wall" data-set-wall>${selected.map(artwork => {
      const product = products.find(product => product.id === artwork.design_id);
      const pet = snapshot.pets.find(pet => pet.id === artwork.pet_id);
      return `<figure>${artworkStage(product, artwork, state.frame)}<figcaption>${esc(product.name)} · ${esc(pet?.name || 'Your pet')} · ${esc(versionLabel(artwork))}<button class="link" data-unset-artwork="${esc(artwork.id)}" aria-label="Remove ${esc(product.name)} from set">Remove</button></figcaption></figure>`;
    }).join('') || '<p class="small">Choose two or three ready pieces to preview your wall.</p>'}</div><p class="small">Layout and frame visualization only; see verified product specifications for physical dimensions and mat details.</p><p class="gallery-status" role="status">${bundle ? `${cartMoney(bundle.priceCents)} for ${setQuantity} pieces${savings ? ` · Save ${cartMoney(savings)}` : ''}` : 'This size/frame set is not approved for purchase yet. Try a verified configuration or choose a single print.'}</p><button class="primary" data-add-set ${blocked ? 'disabled' : ''}>Add set to bag</button>${companions}</section>`;
  }
  function curatedProducts() {
    return curatedIds.map(id => products.find(product => product.id === id)).filter(Boolean);
  }
  function curatedArtwork(product) {
    return currentArtwork(product.id, currentPhoto()?.id);
  }
  function curatedReady(artwork) {
    return artwork?.generation_status === 'ready' && Boolean(artwork.previewUrl);
  }
  function curatedVariants(quantity) {
    if (sandboxMode()) return [];
    return (catalog().variants || []).filter(variant => verifiedVariant(variant) &&
      (catalog().settings?.bundlePrices || []).some(bundle => bundle.quantity === quantity &&
        bundle.size === sizeLabel(variant) && bundle.frameTier === (variant.frameTier || catalog().frameOptions?.[variant.frame]?.tier) && centsValid(bundle.priceCents)));
  }
  function setOptionVariants(quantity) {
    const approved = curatedVariants(quantity);
    return approved.length ? approved : formatPreviewMode() ? (catalog().variants || []) : [];
  }
  function setOptionControls(variants) {
    const sizes = [...new Set(variants.map(sizeLabel).filter(size => typeof size === 'string'))];
    if (!sizes.length) return '';
    const groupsFor = size => {
      const availableFrames = new Set(variants.filter(variant => sizeLabel(variant) === size).map(variant => variant.frame));
      const groups = frameGroups.map(group => ({ ...group, items: group.items.filter(([frame]) => availableFrames.has(frame)) }));
      const grouped = new Set(groups.flatMap(group => group.items.map(([frame]) => frame)));
      const other = [...availableFrames].filter(frame => !grouped.has(frame)).map(frame => [frame, frameLabel(frame)]);
      if (other.length) groups.push({ name: 'Other finishes', items: other });
      return groups;
    };
    return `<label class="label">Size (inches)</label><div class="choices" role="group" aria-label="Print size">${sizes.map(size => `<button type="button" data-size="${esc(size)}" class="${size === state.size ? 'selected' : ''}" aria-pressed="${size === state.size}">${esc(size)}</button>`).join('')}</div><div class="frame-picker"><div class="frame-picker-title"><span class="label">Frame</span><span class="frame-selected">${esc(frameLabel(state.frame))}</span></div>${groupsFor(state.size).filter(group => group.items.length).map(group => `<div class="finish-group"><div class="finish-heading">${esc(group.name)}</div><div class="finish-grid">${group.items.map(([frame, name]) => `<button type="button" class="finish-option ${frame === state.frame ? 'selected' : ''}" data-frame="${esc(frame)}" aria-label="${esc(frameLabel(frame))}" aria-pressed="${frame === state.frame}"><span class="finish-photo">${frameImages[frame] ? `<img src="${esc(frameImages[frame])}" alt="">` : '<span class="finish-unavailable">Sample unavailable</span>'}${frame === state.frame ? '<span class="finish-check" aria-hidden="true">✓</span>' : ''}</span><span class="finish-name">${esc(name)}</span></button>`).join('')}</div></div>`).join('')}</div>`;
  }
  function setView() {
    const items = curatedProducts();
    const bundle = approvedBundle(setQuantity);
    const photo = currentPhoto();
    const artworks = items.map(curatedArtwork);
    const allReady = items.length === setQuantity && artworks.every(curatedReady);
    const pending = artworks.some(artwork => ['queued','running','processing'].includes(artwork?.generation_status));
    const count = artworks.filter(curatedReady).length;
    const allowed = ready && Boolean(bundle) && items.length === setQuantity && items.every(product => approvedDesign(product.id)) && generationAvailable();
    const variants = setOptionVariants(setQuantity);
    const savings = bundle ? Math.max(0, setQuantity * variantFor().priceCents - bundle.priceCents) : 0;
    const missing = artworks.some(artwork => !artwork || artwork.generation_status === 'canceled');
    const photoUsable = photo && ['valid','queued','validating'].includes(photo.validation_status);
    setArtworkIds.clear();
    artworks.filter(curatedReady).forEach(artwork => setArtworkIds.add(artwork.id));
    const label = setQuantity === 2 ? 'Duo' : 'Gallery';
    const retry = artworks.map((artwork, i) => allowed && artwork?.generation_status === 'failed' ?
      `<div class="gc-set-error"><p>${esc(items[i].name)}: ${esc(artwork.error_message || 'Preview could not be created.')}</p>${generationButton(items[i].id)}</div>` : '').join('');
    const controls = `<div class="gc-set-config"><label>Print size<select id="setSize">${[...new Set(variants.map(sizeLabel))].map(size => `<option ${size === state.size ? 'selected' : ''}>${esc(size)}</option>`).join('')}</select></label><label>Frame<select id="setFrame">${[...new Set(variants.filter(variant => sizeLabel(variant) === state.size).map(variant => variant.frame))].map(frame => `<option value="${esc(frame)}" ${frame === state.frame ? 'selected' : ''}>${esc(frameLabel(frame))}</option>`).join('')}</select></label></div>`;
    const markup = `<section class="section gc-set-pdp"><div class="crumb"><button class="link" data-home>Home</button> / <button class="link" data-gallery-sets>Gallery sets</button> / ${esc(curatedCategory)} ${label}</div><div class="gc-set-pdp-grid"><div><figure class="gc-set-visual">${galleryRoom(items, state.frame, allReady ? state.pet : null)}<figcaption>${allReady ? 'Your personalized gallery · room visualization' : 'Example gallery arrangement'}</figcaption></figure><h2>Included in your set</h2><div class="gc-set-art gc-included">${items.map((product,i) => `<figure>${curatedReady(artworks[i]) ? artworkStage(product, artworks[i], state.frame) : stage(product, null, state.frame)}<figcaption><strong>${esc(product.name)}</strong><span>${curatedReady(artworks[i]) ? 'Your artwork' : artworks[i] ? esc(artworkStatus(product.id)) : 'Design example'}</span></figcaption></figure>`).join('')}</div></div><div class="gc-set-purchase"><p class="gc-eyebrow">PERSONALIZED GALLERY COLLECTION</p><h1 id="setBuilderTitle">The ${esc(curatedCategory)} ${label}</h1><p>${setQuantity === 2 ? 'Two' : 'Three'} complementary artworks. One favorite face.</p><div class="gc-set-total">${bundle ? `<strong>${cartMoney(bundle.priceCents)}</strong>${savings ? `<del>${cartMoney(setQuantity * variantFor().priceCents)}</del><span>Save ${cartMoney(savings)}</span>` : ''}` : 'Set pricing not yet available'}</div><p class="small">${setQuantity} separately framed prints · ${esc(state.size)} inches each</p>${variants.length ? controls : ''}${!bundle ? '<p class="small" role="status">This set is not yet available for purchase.</p>' : ''}<hr><h2>${allReady ? 'Your gallery is ready' : 'Make it yours'}</h2>${photo ? `<div class="mini-pet"><img src="${esc(photo.thumbnailUrl || '')}" alt="Your saved pet photo"><div><strong>${esc(state.pet?.name || 'Your pet')}</strong><div class="small">One photo for the entire set</div></div><button class="link" data-upload>Change</button></div>` : '<p>Upload one photo of your pet. We’ll personalize the entire set.</p>'}${photoNotice()}${!allReady ? `<p class="gallery-status" role="status">${count} of ${setQuantity} previews ready${pending ? ' · Creating your artwork…' : ''}</p>` : ''}${curatedError ? `<p class="error" role="alert">${esc(curatedError)}</p>` : ''}${retry}${allReady ? `<button class="primary full" data-add-set ${!bundle || addBusy || !canonicalCart || ownershipPending || pendingOperations.some(operation => operation.uncertain) ? 'disabled' : ''}>Add set to bag${bundle ? ' — ' + cartMoney(bundle.priceCents) : ''}</button>` : !photo ? `<button class="primary full" data-upload ${!allowed || !variants.length ? 'disabled' : ''}>Upload photo &amp; preview set →</button>` : `<button class="primary full" data-preview-set ${!allowed || !variants.length || !photoUsable || !missing || curatedBusy ? 'disabled' : ''}>${curatedBusy || (pending && !missing) ? 'Creating your gallery…' : 'Preview my gallery set →'}</button>`}<p class="small">Free preview. No purchase necessary.</p>${!allowed ? '<p class="small">Personalization for this set is not available yet.</p>' : ''}<button class="link" data-shop="${esc(curatedCategory)}">Prefer one print? Shop individual designs →</button><div class="product-details">${productSpecifications(variantFor())}</div></div></div></section>`;
    return inlineSetView(markup, items, artworks, allReady, variants);
  }
  function inlineSetView(markup, items, artworks, allReady, variants) {
    const anchor = products.find(product => product.id === pdpAnchor) || items[0];
    if (!anchor) return markup;
    const isAnchoredProduct = Boolean(pdpAnchor);
    const label = items.length === 2 ? 'Duo' : 'Gallery';
    const matchingFormat = curatedFormats.find(set => set.category === curatedCategory &&
      set.designIds.length === items.length && set.designIds.every((id, index) => items[index]?.id === id));
    const root = document.createElement('template');
    root.innerHTML = markup;
    const section = root.content.querySelector('section');
    const grid = section.querySelector('.gc-set-pdp-grid');
    const info = section.querySelector('.gc-set-purchase');
    const imageColumn = grid.firstElementChild;
    grid.classList.add('gc-portrait-detail');
    info.classList.add('detail-info','gc-inline-set-info');
    section.querySelector('.crumb').innerHTML = `<button class="link" data-home>Home</button> / <button class="link" data-shop="${esc(anchor.cat)}">${esc(anchor.cat)}</button> / ${esc(isAnchoredProduct ? anchor.name : `${curatedCategory} ${label}`)}`;
    info.querySelector('h1').textContent = isAnchoredProduct ? anchor.name : `The ${curatedCategory} ${label}`;
    info.querySelector('.gc-eyebrow').textContent = 'THE ' + anchor.cat.toUpperCase() + ' COLLECTION';
    const description = info.querySelector('h1 + p');
    if (isAnchoredProduct) description.textContent = descriptions[anchor.cat] + ' Created from your pet’s photo.';
    const price = info.querySelector('.gc-set-total');
    info.querySelector('h1').after(price);
    price.classList.add('price');
    // Keep format choices and exact set composition visible on every set entry path.
    const activeFormat = pdpFormat || matchingFormat?.id || '';
    const formats = isAnchoredProduct || matchingFormat ? formatSelector(anchor, activeFormat) : '';
    description.insertAdjacentHTML('afterend', formats + `<p class="gc-format-includes">Includes ${items.map(product => esc(product.name)).join(' · ')}.</p>`);
    const visual = imageColumn.querySelector('.gc-set-visual');
    const frames = items.map((product,i) => curatedReady(artworks[i]) ? artworkStage(product, artworks[i], state.frame) : stage(product, null, state.frame)).join('');
    const gallery = document.createElement('div');
    gallery.className = 'gc-product-gallery';
    gallery.innerHTML = `<div class="gc-product-scene gc-multi-scene" data-product-scene="${esc(pdpImageView)}" style="--print-count:${items.length}"><div class="gc-product-wall"></div><div class="gc-product-console"><span></span><span></span></div><div class="gc-product-print gc-multi-print">${frames}</div><span class="gc-scene-note">${allReady ? 'Your personalized artwork' : 'Example artwork'}</span></div>${productViewButtons(frames, pdpImageView)}</div>`;
    visual.replaceWith(gallery);
    const title = info.querySelector('hr + h2');
    if (title) title.textContent = allReady ? 'Your personalized set' : 'Personalize your set';
    const uploadButton = info.querySelector('button.primary[data-upload]');
    if (uploadButton) {
      uploadButton.className = 'gc-product-upload';
      uploadButton.innerHTML = uploadTile('See your pet across all ' + items.length + ' designs');
    }
    const config = info.querySelector('.gc-set-config');
    if (config) {
      // Reuse the single-product size radio buttons and frame image swatches.
      const block = document.createElement('div');
      block.className = 'gc-product-config';
      block.innerHTML = setOptionControls(variants);
      const cta = info.querySelector('[data-add-set]');
      const details = info.querySelector('.product-details');
      details.before(block); config.remove();
      if (cta) block.append(cta);
    }
    info.querySelector('button[data-shop]')?.remove();
    return root.innerHTML;
  }
  async function requestCuratedPreviews(photoId) {
    if (curatedBusy || ownershipPending || !photoId || !generationAvailable() || !approvedBundle(setQuantity)) return;
    const items = curatedProducts();
    if (items.length !== setQuantity || items.some(product => !approvedDesign(product.id))) throw new Error('This set is not available for personalization yet.');
    const owner = ownershipGeneration, run = ++curatedRun;
    curatedBusy = true; curatedError = ''; render();
    try {
      for (const product of items) {
        if (owner !== ownershipGeneration || run !== curatedRun) break;
        const existing = currentArtwork(product.id, photoId);
        if (existing && existing.generation_status !== 'canceled') continue;
        await api('/generate', { photoId, designId: product.id });
        await refresh();
      }
    } catch (error) {
      if (owner === ownershipGeneration && run === curatedRun) curatedError = error.message || 'Could not create all previews. Try again.';
    } finally {
      if (owner === ownershipGeneration && run === curatedRun) {
        curatedBusy = false;
        await refresh();
        if (state.page === 'set' && !$('#upload').classList.contains('open')) render();
      }
    }
  }
  function productSpecifications(variant) {
    const specs = variant?.productSpecifications;
    if (sandboxMode()) return '<p class="gallery-status">Sandbox photo preview only. Supplier approvals and print fulfillment are not enabled.</p>';
    if (!verifiedVariant(variant) || !specs || typeof specs !== 'object') return '<p class="gallery-status" role="status">Product specifications are awaiting supplier verification. Please check back for materials, dimensions and delivery details.</p>';
    const fields = { paperType: 'Paper', printWidthInches: 'Print width (inches)', printHeightInches: 'Print height (inches)', frameMaterial: 'Frame material', frameFinish: 'Frame finish', physicalMatIncluded: 'Physical mat included', frameOuterWidthInches: 'Outer frame width (inches)', frameOuterHeightInches: 'Outer frame height (inches)', printingMethod: 'Printing method', glazingMaterial: 'Glazing', hangingHardware: 'Hanging hardware', productionEstimate: 'Production estimate', shippingInformation: 'Shipping', returnInformation: 'Returns' };
    return `<details open><summary>Product specifications</summary><dl class="spec-list">${Object.entries(fields).map(([key, label]) => {
      const value = specs[key];
      const text = typeof value === 'boolean' ? (value ? 'Yes' : 'No') : typeof value === 'string' && value.trim() ? value : typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 'Not yet provided';
      return `<div><dt>${esc(label)}</dt><dd>${esc(text)}</dd></div>`;
    }).join('')}</dl></details>`;
  }
  function enhanceDetail() {
    const info = $('.detail-info');
    if (!info) return;
    const variant = variantFor();
    const verified = verifiedVariant(variant);
    info.querySelector('.price').textContent = verified ? cartMoney(variant.priceCents) : '';
    info.querySelector('.choices').innerHTML = configuredSizes().map(size => `<button data-size="${esc(size)}" class="${size === state.size ? 'selected' : ''}" aria-pressed="${size === state.size}">${esc(size)}</button>`).join('');
    const availableFrames = new Set(configuredFrames());
    const groups = frameGroups.map(group => ({ ...group, items: group.items.filter(([frame]) => availableFrames.has(frame)) }));
    const grouped = new Set(groups.flatMap(group => group.items.map(([frame]) => frame)));
    const other = [...availableFrames].filter(frame => !grouped.has(frame)).map(frame => [frame, frameLabel(frame)]);
    if (other.length) groups.push({ name: 'Other finishes', items: other });
    info.querySelector('.frame-picker').innerHTML = `<div class="frame-picker-title"><span class="label">Frame</span><span class="frame-selected">${esc(frameLabel(state.frame))}</span></div>${groups.filter(group => group.items.length).map(group => `<div class="finish-group"><div class="finish-heading">${esc(group.name)}</div><div class="finish-grid">${group.items.map(([frame, name]) => `<button type="button" class="finish-option ${frame === state.frame ? 'selected' : ''}" data-frame="${esc(frame)}" aria-label="${esc(frameLabel(frame))}" aria-pressed="${frame === state.frame}"><span class="finish-photo">${grouped.has(frame) && frameImages[frame] ? `<img src="${esc(frameImages[frame])}" alt="">` : '<span class="finish-unavailable">Sample unavailable</span>'}${frame === state.frame ? '<span class="finish-check" aria-hidden="true">✓</span>' : ''}</span><span class="finish-name">${esc(name)}</span></button>`).join('')}</div></div>`).join('')}`;
    info.querySelectorAll('.quality-strip, .delivery-note, .product-spec-line').forEach(element => element.remove());
    info.querySelector('.size-note').textContent = 'The preview is a visualization, not a physical specification. Verified print and outer frame dimensions are listed below.';
    info.querySelector('.product-details').innerHTML = productSpecifications(variant);
    const specifications = info.querySelector('.product-details details');
    if (specifications) specifications.open = false;
    let addButton = info.querySelector('#add');
    if (!addButton) {
      addButton = document.createElement('button');
      addButton.id = 'add'; addButton.className = 'primary full';
      info.querySelector('.mini-pet, [data-upload]')?.insertAdjacentElement('afterend', addButton);
    }
    const artwork = currentArtwork(state.current.id);
    const artworkReady = sandboxMode() ? Boolean(currentPhoto()?.thumbnailUrl) : artwork?.generation_status === 'ready' && Boolean(artwork.previewUrl);
    if (addButton) {
      addButton.disabled = !artworkReady || !verified || addBusy || !canonicalCart || Boolean(ownershipPending) || pendingOperations.some(operation => operation.uncertain);
      addButton.textContent = verified ? `Add to bag${sandboxMode() ? ' (test)' : ''} — ${cartMoney(variant.priceCents)}` : 'Add to bag';
      addButton.setAttribute('aria-describedby', 'purchaseStatus');
      addButton.insertAdjacentHTML('afterend', `<p id="purchaseStatus" class="small" role="status">${sandboxMode() ? `${artworkReady ? '' : 'Upload and save a photo to enable this test button. '}Stripe sandbox test only. Simulated money; your photo will not be printed or shipped.` : !artworkReady ? (state.pet ? 'Your photo is saved. Add to bag becomes available when your artwork is ready.' : 'Upload your pet and preview your artwork before adding it to your bag.') : !verified ? 'This size and frame are awaiting supplier verification before purchasing.' : 'Your selected artwork is ready to order.'}</p>`);
    }
    // Keep the upload/preview action above product configuration. A customer can
    // still inspect size and frame options before uploading, without being forced
    // to configure anything first.
    const description = info.querySelector(':scope > p');
    const miniPet = info.querySelector('.mini-pet');
    const uploadButton = info.querySelector(':scope > [data-upload]');
    const previewButton = info.querySelector(':scope > [data-preview-design], :scope > [data-retry-art]');
    if (description) {
      const personalization = document.createElement('div');
      personalization.className = 'gc-personalize-panel';
      personalization.innerHTML = `<p class="gc-eyebrow">${artworkReady ? 'YOUR ARTWORK' : 'STEP 1 OF 2'}</p><h2>${artworkReady ? 'Your portrait is ready' : 'Make it yours'}</h2>`;
      description.after(personalization);
      if (miniPet) personalization.append(miniPet);
      if (uploadButton) personalization.append(uploadButton);
      if (previewButton) { previewButton.classList.remove('outline'); previewButton.classList.add('primary','full'); personalization.append(previewButton); }
      // Status and retry/version controls stay next to the preview action.
      [...info.querySelectorAll(':scope > .gallery-status, :scope > .upload-warning, :scope > .artwork-version-controls')].forEach(node => personalization.append(node));
      if (!artworkReady) {
        personalization.insertAdjacentHTML('beforeend', '<p class="small">Free preview. No purchase necessary.</p>');
        const prices = (catalog().variants || []).filter(verifiedVariant).map(variant => variant.priceCents);
        if (prices.length) info.querySelector('.price').textContent = 'From ' + cartMoney(Math.min(...prices));
      }
      const configuration = document.createElement('div');
      configuration.className = 'gc-product-config';
      configuration.innerHTML = `<p class="gc-eyebrow">${artworkReady ? 'STEP 2 OF 2' : 'PRINT & FRAME OPTIONS'}</p><h2>Choose your size and frame</h2>`;
      personalization.after(configuration);
      for (const node of [...info.querySelectorAll(':scope > .label, :scope > .choices, :scope > .size-note, :scope > .frame-picker')]) configuration.append(node);
      if (addButton) configuration.append(addButton);
      const purchaseStatus = info.querySelector('#purchaseStatus');
      if (purchaseStatus) configuration.append(purchaseStatus);
      if (!artworkReady && !sandboxMode()) configuration.classList.add('gc-config-secondary');
      const visual = $('.detail-grid > .stage');
      if (visual && !visual.querySelector('.tag')) visual.insertAdjacentHTML('beforeend', `<span class="tag">${artworkReady && !sandboxMode() ? 'Your personalized artwork' : 'Design example'}</span>`);
      info.querySelectorAll('p.small').forEach(node => { if (node.textContent === 'Preview your pet before purchasing.') node.remove(); });
    }
    const suggestions = products.filter(product => product.id !== state.current.id && approvedDesign(product.id)).slice(0, 2);
    if (artworkReady && suggestions.length) info.insertAdjacentHTML('beforeend', `<aside class="commerce-suggestions"><h3>Explore another design</h3><p class="small">Your pet photo is already saved.</p>${suggestions.map(product => `<button class="link" data-upsell-design="${esc(product.id)}">${esc(product.name)} →</button>`).join('')}</aside>`);
    refineProductDetail(info, artworkReady);
  }
  function uploadTile(message) {
    return '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M14 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-8M18 2v6m-3-3h6M3 17l5-5 4 4 3-3 5 5"/><circle cx="8" cy="8" r="1"/></svg><strong>Upload a photo</strong><span>' + esc(message) + '</span>';
  }
  function productViewButtons(frames, active) {
    return `<div class="gc-product-thumbnails" role="group" aria-label="Product images">${[['artwork','The artwork','View artwork close up'],['room','In your home','View artwork in a room'],['frame','Frame detail','View selected frame visualization']].map(([view,label,aria]) => `<button type="button" data-product-view="${view}" aria-label="${aria}" aria-pressed="${active===view}"><span class="gc-thumb-${view}">${frames}</span><span>${label}</span></button>`).join('')}</div>`;
  }
  function refineProductDetail(info, artworkReady) {
    const grid = info.closest('.detail-grid');
    if (!grid) return;
    grid.classList.add('gc-portrait-detail');
    const visual = grid.querySelector(':scope > .stage');
    if (visual) {
      const gallery = document.createElement('div');
      gallery.className = 'gc-product-gallery';
      if (pdpImageKey !== state.current.id) { pdpImageKey = state.current.id; pdpImageView = 'artwork'; }
      gallery.innerHTML = `<div class="gc-product-scene" data-product-scene="${esc(pdpImageView)}"><div class="gc-product-wall"></div><div class="gc-product-console"><span></span><span></span></div><div class="gc-product-print">${visual.outerHTML}</div><span class="gc-scene-note">${artworkReady && !sandboxMode() ? 'Your personalized artwork' : 'Example artwork'}</span></div>${productViewButtons(visual.outerHTML, pdpImageView)}`;
      visual.replaceWith(gallery);
    }
    const eyebrow = info.querySelector(':scope > .small');
    if (eyebrow) eyebrow.textContent = `THE ${state.current.cat.toUpperCase()} COLLECTION`;
    const panel = info.querySelector('.gc-personalize-panel');
    const config = info.querySelector('.gc-product-config');
    if (!panel || !config) return;
    panel.insertAdjacentHTML('beforebegin', formatSelector(state.current));
    panel.querySelector('.gc-eyebrow')?.remove();
    panel.querySelector('h2').textContent = artworkReady ? 'Your personalized artwork' : 'Personalize your artwork';
    const upload = panel.querySelector('[data-upload]');
    if (upload && !state.pet) {
      upload.className = 'gc-product-upload';
      upload.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M14 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-8M18 2v6m-3-3h6M3 17l5-5 4 4 3-3 5 5"/><circle cx="8" cy="8" r="1"/></svg><strong>Upload a photo</strong><span>See your pet in this artwork</span>';
    }
    const reassurance = panel.querySelector(':scope > .small');
    if (reassurance) reassurance.textContent = 'Free preview before you purchase.';
    config.querySelector('.gc-eyebrow')?.remove();
    config.querySelector('h2')?.remove();
    const sizeLabel = config.querySelector('.label');
    if (sizeLabel) sizeLabel.textContent = 'Size (inches)';
    const sizeNote = config.querySelector('.size-note');
    if (sizeNote) info.querySelector('.product-details')?.before(sizeNote);
    const preview = panel.querySelector('[data-preview-design], [data-retry-art]');
    if (preview) { preview.textContent = preview.hasAttribute('data-retry-art') ? 'Retry my preview →' : 'Create my preview →'; preview.classList.add('primary','full'); }
    // The upload tile itself opens the preview dialog; avoid a duplicate CTA.
    const add = config.querySelector('#add');
    if (add && !artworkReady) add.hidden = true;
  }
    function galleryView() {
    const matches = product => {
      const template = templateFor(product.id);
      return (!styleFilter || styleFor(product).id === styleFilter) && (!themeFilter || template?.themes?.some(theme => theme.id === themeFilter));
    };
    const list = products.filter(matches);
    const styles = new Map(products.map(product => { const style = styleFor(product); return [style.id, style.name]; }));
    const themes = new Map((snapshot.templates || []).flatMap(template => (template.themes || []).map(theme => [theme.id, theme.name])));
    const history = snapshot.artworks.filter(artwork => (allSetPets || !state.pet || artwork.pet_id === state.pet.id) && (!favoriteOnly || artwork.favorite) && list.some(product => product.id === artwork.design_id));
    return `<section class="section"><div class="crumb"><button class="link" data-home>Home</button> / My Gallery</div><h1 class="shop-title">${esc(state.pet?.name ? `${state.pet.name}'s gallery` : 'My Gallery')}</h1>${state.pet ? controls() : '<button class="primary" data-upload>Upload your pet</button>'}<div class="gallery-controls gallery-filters"><label for="galleryStyle">Style</label><select id="galleryStyle"><option value="">All styles</option>${[...styles].map(([id, name]) => `<option value="${esc(id)}" ${styleFilter === id ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select><label for="galleryTheme">Theme</label><select id="galleryTheme"><option value="">All themes</option>${[...themes].map(([id, name]) => `<option value="${esc(id)}" ${themeFilter === id ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></div><div class="tabs"><button data-gallery-filter="all" aria-pressed="${!favoriteOnly}">All designs</button><button data-gallery-filter="favorites" aria-pressed="${favoriteOnly}">Favorites</button></div><div class="gallery-set-bar"><span role="status">${setArtworkIds.size} pieces selected</span><button class="primary" data-add-set ${!setArtworkIds.size || addBusy ? 'disabled' : ''}>Add set to bag</button><span class="small">${esc(state.size)} · ${esc(frameLabels[state.frame])}</span></div><h2>Your artwork history</h2>${history.length ? `<div class="gallery-grid">${history.map(artwork => {
      const product = products.find(item => item.id === artwork.design_id);
      const photo = snapshot.photos.find(item => item.id === artwork.pet_photo_id);
      const selected = selectedArtworkIds[product.id] === artwork.id;
      const isReady = artwork.generation_status === 'ready';
      const canRetry = artwork.generation_status === 'failed' && artwork.retry_safe && artwork.attempts < (snapshot.personalization?.maxAttempts ?? 2) && approvedDesign(product.id);
      return `<article class="gallery-item gallery-version ${selected ? 'is-selected' : ''}" data-artwork-id="${esc(artwork.id)}">${artworkStage(product, artwork)}<div class="captionline">${esc(product.name)} · ${esc(versionLabel(artwork))}</div><div class="small">${esc(templateFor(product.id)?.styleName || product.cat)}${selected ? ' · Selected version' : ''}</div>${photo?.thumbnailUrl ? `<img class="gallery-pet-photo" src="${esc(photo.thumbnailUrl)}" alt="Source pet photo">` : ''}<p class="gallery-status" role="status">${esc(versionStatus(artwork))}</p><div class="gallery-actions">${isReady ? `<button class="outline" data-select-artwork="${esc(artwork.id)}">Choose this version</button>${favoriteButton(artwork)}<label class="gallery-set-choice"><input type="checkbox" data-set-artwork="${esc(artwork.id)}" ${setArtworkIds.has(artwork.id) ? 'checked' : ''}> Include in set</label>` : canRetry ? `<button class="outline" data-retry-art="${esc(artwork.id)}">Retry preview</button>` : ''}</div></article>`;
    }).join('')}</div>` : '<p class="small">No artwork here yet. Preview a design with your pet to get started.</p>'}${!favoriteOnly ? `<h2 class="gallery-catalog-title">Design examples</h2>${Array.isArray(snapshot.templates) && !snapshot.templates.length ? '<p class="small" role="status">Personalization is currently unavailable. Explore the design examples below.</p>' : ''}<div class="gallery-grid">${list.map(product => { const template = templateFor(product.id); return `<article class="gallery-item" data-sample-design="${esc(product.id)}"><button data-product="${esc(product.id)}">${stage(product, null)}<div class="captionline">${esc(product.name)}</div></button><div class="small">${esc(template?.styleName || product.cat)}</div>${configuredProducts.has(product.id) && template?.themes?.length ? `<div class="small">${esc(template.themes.map(theme => theme.name).join(' · '))}</div>` : ''}${template?.description ? `<p class="small">${esc(template.description)}</p>` : ''}<p class="gallery-status">Design example</p><div class="gallery-actions">${generationButton(product.id)}</div></article>`; }).join('')}</div>` : ''}</section>`;
  }
  function versionControls(designId) {
    const versions = snapshot.artworks.filter(artwork => artwork.pet_photo_id === currentPhoto()?.id && artwork.design_id === designId);
    const artwork = currentArtwork(designId);
    const readyVersions = versions.filter(item => item.generation_status === 'ready');
    const pending = versions.filter(item => ['queued','running','processing'].includes(item.generation_status));
    return `<div class="artwork-version-controls">${readyVersions.length ? `<label for="artworkVersion">Artwork version</label><select id="artworkVersion">${readyVersions.map(item => `<option value="${esc(item.id)}" ${item.id === artwork?.id ? 'selected' : ''}>${esc(versionLabel(item))}</option>`).join('')}</select>${artwork?.generation_status === 'ready' ? favoriteButton(artwork) : ''}` : ''}${artwork?.generation_status === 'ready' && approvedDesign(designId) ? `<button class="outline" data-regenerate="${esc(artwork.id)}" ${pending.length || regenerationRequests.get(artwork.id)?.busy ? 'disabled' : ''}>Regenerate artwork</button>` : ''}${pending.map(item => `<p class="gallery-status" role="status">${esc(versionLabel(item))}: ${esc(versionStatus(item))}</p>`).join('')}${versions.filter(item => item.generation_status === 'failed').map(item => `<p class="gallery-status" role="status">${esc(versionLabel(item))}: ${esc(versionStatus(item))}</p>`).join('')}</div>`;
  }
  render = function () {
    if (state.pet || ['gallery','set','order'].includes(state.page)) window.goodcompanyAnalytics?.sensitive();
    if (state.pet) state.pet = petView(state.pet.id);
    if (state.page === 'order' && orderView) { $('#app').innerHTML = orderView; renderCart(); }
    else if (state.page === 'set') { $('#app').innerHTML = setView(); renderCart(); }
    else if (state.page === 'gallery') {
      $('#app').innerHTML = galleryView();
      $('.gallery-set-bar')?.replaceWith(Object.assign(document.createElement('div'), { innerHTML: builderOpen
        ? `<button class="link" data-close-builder>← Back to my artwork</button>${setBuilder()}`
        : '<aside class="gallery-duo-intro"><div><h2>Make it a pair</h2><p class="small">Two favorite styles, two pets, or a matching pair for your wall. Build a Duo when you’re ready.</p></div><button class="outline" data-open-builder>Build a Duo</button></aside>' }));
      if (!builderOpen) document.querySelectorAll('.gallery-set-choice').forEach(element => element.remove());
      else if (curatedCategory) {
        // A ready piece appears in the set builder and in artwork history. Give
        // it a single selection control to avoid conflicting duplicate checkboxes.
        const companionIds = new Set([...document.querySelectorAll('.gc-companion [data-set-artwork]')].map(input => input.dataset.setArtwork));
        document.querySelectorAll('.gallery-version [data-set-artwork]').forEach(input => {
          if (companionIds.has(input.dataset.setArtwork)) input.closest('label')?.remove();
        });
      }
      $('.gallery-controls')?.insertAdjacentHTML('afterend', photoNotice()); renderCart();
    }
    else {
      // The legacy demo checkout contains raw card fields. Only hosted Checkout is supported.
      if (state.page === 'checkout') state.page = 'shop';
      originalRender();
      if (state.pet && state.page === 'shop') {
        $('.petbar')?.insertAdjacentHTML('afterend', controls());
        $('.petbar')?.insertAdjacentHTML('afterend', photoNotice());
        document.querySelectorAll('.product').forEach(element => {
          const designId = element.querySelector('[data-product]')?.dataset.product;
          if (designId) element.insertAdjacentHTML('beforeend', `<p class="gallery-status">${esc(artworkStatus(designId))}</p>${generationButton(designId)}`);
        });
      }
      if (state.page === 'detail' && !state.pet && !approvedDesign(state.current.id)) {
        const uploadButton = $('.detail-info [data-upload]');
        if (uploadButton) {
          uploadButton.textContent = 'Upload photo';
          uploadButton.insertAdjacentHTML('afterend', '<p class="gallery-status">Personalization unavailable for this design</p>');
        }
      }
      if (state.pet && state.page === 'detail') {
        const photoOnly = !state.pet.art?.[state.current.id];
        $('.mini-pet .small').textContent = photoOnly ? 'Original photo · not generated artwork' : 'Your generated artwork';
        $('.mini-pet')?.insertAdjacentHTML('afterend', photoNotice());
        $('.mini-pet')?.insertAdjacentHTML('afterend', versionControls(state.current.id));
        const artwork = currentArtwork(state.current.id);
        if (artwork?.generation_status !== 'ready') {
          $('.mini-pet')?.insertAdjacentHTML('afterend', `<p class="gallery-status" role="status">${esc(artworkStatus(state.current.id))}</p>${generationButton(state.current.id)}`);
        }
      }
      if (state.page === 'detail') {
        enhanceDetail();
        const uploadButton = $('.detail-info [data-upload]');
        if (uploadButton && !uploadButton.classList.contains('gc-product-upload') && !state.pet && approvedDesign(state.current.id)) uploadButton.textContent = generationAvailable() ? 'Upload photo & preview →' : 'Save pet photo';
      }
    }
    if (!generationAvailable()) {
      document.querySelectorAll('[data-upload]').forEach(button => { button.title = 'Upload and save a private photo without AI artwork'; });
    }
    if (state.page === 'shop') {
      const petbarElement = $('.petbar');
      if (petbarElement) {
        const subtitle = petbarElement.querySelector('.small');
        if (subtitle) subtitle.textContent = state.pet ? 'Choose a design to preview with your saved photo.' : 'Choose a design, then upload your pet to preview it.';
        if (!state.pet) petbarElement.remove();
      }
    }
    if (state.page === 'home' || state.page === 'shop') {
      const verifiedPrices = (catalog().variants || []).filter(verifiedVariant).map(variant => variant.priceCents);
      document.querySelectorAll('.product .captionline span:last-child, .collection-card .captionline span:last-child').forEach(element => {
        element.textContent = verifiedPrices.length ? `From ${cartMoney(Math.min(...verifiedPrices))}` : 'Sample · purchasing pending';
      });
      document.querySelectorAll('#app .bundle-note').forEach(element => {
        const bundle = approvedBundle(3);
        element.innerHTML = `<div><strong>Better together.</strong> ${bundle ? `Three ${esc(state.size)} pieces for ${cartMoney(bundle.priceCents)} with ${esc(frameLabel(state.frame))}.` : 'Mix designs and pets in a Duo or Gallery set. Approved pricing appears when available.'}</div><button class="link" data-open-builder>Build your set →</button>`;
      });
    }
    if (sandboxMode()) $('#app').insertAdjacentHTML('afterbegin', '<div class="sandbox-banner" role="status">Stripe sandbox mode · test payments only · no printing or shipping</div>');
    const setsNav = document.querySelector('header nav [data-gallery-sets]');
    if (setsNav) setsNav.hidden = !curatedFormats.some(visibleFormat);
    rememberView();
    window.lucide?.createIcons();
  };
  priceInfo = function () {
    return { subtotal: (canonicalCart?.subtotalCents || 0) / 100, discount: (canonicalCart?.discountCents || 0) / 100, total: (canonicalCart?.totalCents || 0) / 100 };
  };
  const cartMoney = cents => new Intl.NumberFormat('en-US', { style: 'currency', currency: canonicalCart?.currency || 'usd' }).format(cents / 100);
  cartRows = function (edit) {
    return state.cart.map((item, index) => {
      const preview = item.previewUrl ? stage(item.p, item.pet, item.frame) : '<div class="cart-preview-missing" role="img" aria-label="Saved artwork preview unavailable">Preview unavailable</div>';
      const pending = item.id.startsWith('pending-');
      const disabled = !item.available || !verifiedVariant(variantFor(item.size, item.frame)) || pending || ownershipPending || pendingOperations.some(operation => operation.uncertain);
      const sizes = [...new Set([item.size, ...configuredSizes()])];
      const frames = Object.fromEntries([...new Set([item.frame, ...configuredFrames()])].map(frame => [frame, frameLabel(frame)]));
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
    const count = state.cart.reduce((sum, item) => sum + item.qty, 0);
    $('#bag').textContent = `Bag (${count})`;
    $('#cartTitle').textContent = `Your bag (${count})`;
    $('#cartItems').innerHTML = count ? cartRows(true) : '<p>Your bag is empty.</p><button class="outline" data-close="cart">Continue shopping</button>';
    document.querySelectorAll('#cartItems [data-cart-item]').forEach(row => {
      const item = state.cart.find(candidate => candidate.id === row.dataset.cartItem);
      const blocked = item.id.startsWith('pending-') || ownershipPending || pendingOperations.some(operation => operation.uncertain);
      if (item.artworkAvailable && !blocked) row.querySelectorAll('[data-cart-field]').forEach(select => { select.disabled = false; });
      if (canonicalCart.digitalAddonPriceCents != null || item.digitalAddon) {
        row.querySelector('.cart-options')?.insertAdjacentHTML('afterend', `<label class="small"><input type="checkbox" data-cart-field="digitalAddon" data-item-id="${esc(item.id)}" ${item.digitalAddon ? 'checked' : ''} ${blocked ? 'disabled' : ''}> Digital artwork${canonicalCart.digitalAddonPriceCents != null ? ` (+${cartMoney(canonicalCart.digitalAddonPriceCents)})` : ' — unavailable'}</label>`);
      }
      if (!verifiedVariant(variantFor(item.size, item.frame)) && !item.id.startsWith('pending-')) row.insertAdjacentHTML('beforeend', '<p class="cart-unavailable" role="status">This configuration is awaiting supplier verification. Choose a verified size/frame or remove it before checkout.</p>');
      if (item.artworkAvailable && !verifiedVariant(variantFor(item.size, item.frame))) {
        const configurations = (catalog().variants || []).map((variant, index) => ({ variant, index })).filter(({ variant }) => verifiedVariant(variant));
        if (configurations.length) row.lastElementChild.insertAdjacentHTML('afterend', `<label class="commerce-recovery">Verified size &amp; frame<select data-cart-configuration data-item-id="${esc(item.id)}" ${blocked ? 'disabled' : ''}><option value="">Choose a verified configuration</option>${configurations.map(({ variant, index }) => `<option value="${index}">${esc(sizeLabel(variant))} · ${esc(frameLabel(variant.frame))}</option>`).join('')}</select></label>`);
      }
      if (!verifiedVariant(variantFor(item.size, item.frame))) row.querySelector('[data-cart-field="digitalAddon"]')?.setAttribute('disabled', '');
    });
    document.querySelectorAll('#cartItems [data-cart-field]').forEach(select => {
      const item = state.cart.find(item => item.id === select.dataset.itemId);
      if (select.tagName !== 'SELECT') return;
      for (const option of select.options) {
        option.disabled = !verifiedVariant(variantFor(select.dataset.cartField === 'size' ? option.value : item.size, select.dataset.cartField === 'frame' ? option.value : item.frame));
      }
    });
    const shippingVerified = canonicalCart.shippingVerified === true && centsValid(canonicalCart.shippingCents);
    const suggestions = (canonicalCart.bundleSuggestions || []).filter(suggestion => [2, 3].includes(suggestion.quantity) && [suggestion.priceCents, suggestion.savingsCents, suggestion.additionalCents].every(centsValid));
    $('#cartBottom').innerHTML = state.cart.length ? `<div class="commerce-totals"><div class="totalrow"><span>Subtotal</span><span>${cartMoney(canonicalCart.subtotalCents)}</span></div>${canonicalCart.discountCents ? `<div class="totalrow"><span>Set savings</span><span>−${cartMoney(canonicalCart.discountCents)}</span></div>` : ''}<div class="totalrow"><span>Shipping estimate</span><span>${shippingVerified ? canonicalCart.shippingCents === 0 ? 'Free' : cartMoney(canonicalCart.shippingCents) : 'Awaiting verification'}</span></div><div class="totalrow"><span>Tax</span><span>Calculated at Stripe Checkout</span></div><div class="totalrow"><strong>Estimated total before tax</strong><strong>${shippingVerified && centsValid(canonicalCart.estimatedTotalCents) ? cartMoney(canonicalCart.estimatedTotalCents) : 'Pending shipping'}</strong></div></div>${shippingVerified && centsValid(canonicalCart.freeShippingRemainingCents) ? `<p class="small" role="status">${canonicalCart.freeShippingRemainingCents > 0 ? `${cartMoney(canonicalCart.freeShippingRemainingCents)} more after discounts to qualify for free shipping.` : 'Your bag qualifies for verified free shipping.'}</p>` : ''}${suggestions.length ? `<aside class="commerce-suggestions"><h3>Better together</h3>${suggestions.map(suggestion => `<p>${suggestion.quantity} pieces · ${cartMoney(suggestion.priceCents)} · Save ${cartMoney(suggestion.savingsCents)} · ${cartMoney(suggestion.additionalCents)} additional · ${esc(suggestion.size)} · ${esc(suggestion.frameTier)}</p>`).join('')}<button class="link" data-open-builder data-cart-upsell>Explore a set — keep your existing bag</button></aside>` : ''}<button class="primary full" id="goCheckout">Continue to Stripe Checkout →</button><p class="small">Secure hosted checkout. Shipping details and applicable tax are handled at Stripe; no card details are entered here.</p>` : '';
    const notices = canonicalCart?.notices || [];
    if (notices.length) $('#cartBottom').insertAdjacentHTML('afterbegin', `<div class="cart-notices" role="status">${notices.map(notice => `<p>${esc(notice.message || (notice.code === 'price_changed' ? 'A price or discount has changed. Your bag shows the current price.' : notice.code === 'preview_unavailable' ? 'A saved preview is temporarily unavailable.' : 'Review your saved selections before checkout.'))}</p>`).join('')}</div>`);
    if (cartError) $('#cartBottom').insertAdjacentHTML('afterbegin', `<p class="cart-unavailable" role="alert">${esc(cartError.message)} <button class="link" data-cart-refresh>${pendingOperations.some(operation => operation.uncertain) ? 'Retry saving bag' : 'Retry loading bag'}</button></p>`);
    if (pendingOperations.length) $('#cartBottom').insertAdjacentHTML('afterbegin', '<p class="small" role="status">Saving your bag…</p>');
    const checkout = $('#goCheckout');
    if (sandboxMode()) {
      $('#cartBottom').insertAdjacentHTML('afterbegin', '<p class="sandbox-banner" role="status">TEST BAG — simulated payment only. No real order or fulfillment.</p>');
      if (checkout) checkout.textContent = snapshot.sandbox.webhookReady ? 'Test Stripe Checkout' : 'Webhook listener not ready';
    }
    if (checkout) checkout.disabled = Boolean((sandboxMode() && !snapshot.sandbox.webhookReady) || ownershipPending || pendingOperations.length || cartError || !shippingVerified || state.cart.some(item => !item.available || !verifiedVariant(variantFor(item.size, item.frame))));
  };
  add = async function () {
    if (addBusy) return;
    if (ownershipPending || pendingOperations.some(operation => operation.uncertain)) return toast('Retry saving your bag before making another change.');
    if (!verifiedVariant(variantFor())) return toast('This size and frame are awaiting supplier verification. Choose a verified configuration.');
    if (sandboxMode()) {
      const photo = currentPhoto();
      if (!photo?.thumbnailUrl) return toast('Save your photo before testing the bag.');
      addBusy = true;
      try {
        const task = enqueue({ type: 'add', item: { photoId: photo.id, productId: state.current.id,
          size: state.size, frame: state.frame, quantity: 1, digitalAddon: false },
          preview: { id: `pending-${crypto.randomUUID()}`, productId: state.current.id, petId: photo.pet_id,
            photoId: photo.id, petName: state.pet.name, previewUrl: photo.thumbnailUrl, available: true } });
        open('cart'); await task;
      } catch (error) { toast(error.message); }
      finally { addBusy = false; }
      return;
    }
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
      window.goodcompanyAnalytics?.identify(snapshot.analyticsIdentity?.customerId || undefined);
      if (snapshot.photos?.length) window.goodcompanyAnalytics?.sensitive();
      hydrateProducts();
      validateSelections();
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
          $('#uploadStatus').textContent = photoStatus(photo) || 'Processing photo';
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
      if (saved.cartId !== canonicalCart.id || !['add', 'add_bundle', 'update', 'remove'].includes(body?.type) ||
          !/^[0-9a-f-]{36}$/i.test(body.mutationId) || !Number.isSafeInteger(body.revision)) {
        rememberMutation(null); return;
      }
      if (body.type === 'add_bundle' && (!Array.isArray(body.items) || ![2, 3].includes(body.items.length) || body.items.some(item => !item || typeof item.artworkId !== 'string' || item.quantity !== 1 || item.digitalAddon !== false || item.bundle !== (body.items.length === 2 ? 'duo' : 'gallery3')))) {
        rememberMutation(null); return;
      }
      pendingOperations.push({ type: body.type, itemId: body.itemId, item: body.item, body,
        items: body.items,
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
    if (modalContext.page === 'set') {
      $('#uploadTitle').textContent = 'Personalize your gallery set';
      $('#uploadInner > p').textContent = 'Upload one photo to preview all ' + setQuantity + ' designs in your set.';
      $('#generate').textContent = 'Preview my gallery set';
    } else if (modalContext.page !== 'detail') {
      $('#uploadInner > p').textContent = 'Save your pet photo once, then choose which artwork to preview.';
      $('#generate').textContent = 'Save photo';
    } else {
      $('#uploadTitle').textContent = 'Make it yours';
      $('#generate').textContent = 'Preview my artwork';
    }
    if (!generationAvailable() || (modalContext.page === 'detail' && !approvedDesign(modalContext.current.id))) {
      $('#uploadInner > p').textContent = 'Upload and save your pet photo privately. Artwork generation is not available yet.';
      $('#generate').textContent = 'Save photo';
    }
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
    const maxBytes = snapshot.personalization?.maxPhotoBytes || 20 * 1024 * 1024;
    if (file.size > maxBytes) { $('#uploadError').textContent = `Choose a photo under ${Math.round(maxBytes / 1024 / 1024)} MB.`; return; }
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
        let photo;
        if (snapshot.personalization?.directUploads === true) {
          // Keep the receipt on this file: a completion retry must not PUT again.
          const mimeType = pendingFile.type || ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif' })[pendingFile.name.split('.').at(-1).toLowerCase()];
          pendingFile.uploadReceipt ||= await api('/uploads', { size: pendingFile.size, mimeType, petName: $('#petName').value.trim() });
          const receipt = pendingFile.uploadReceipt;
          if (!receipt.uploaded) {
            const response = await fetch(receipt.uploadUrl, { method: 'PUT', headers: { 'content-type': mimeType, 'x-upsert': 'false' }, body: pendingFile });
            if (!response.ok) throw new Error('Photo upload failed. Please try again.');
            receipt.uploaded = true;
          }
          $('#uploadStatus').textContent = 'Processing photo';
          photo = await api('/uploads/complete', { uploadId: receipt.uploadId });
        } else {
          photo = await api(`/photos?name=${encodeURIComponent($('#petName').value.trim())}`, pendingFile);
        }
        pendingFile.photoId = photo.photoId;
        $('#uploadStatus').textContent = 'Processing photo';
      }
      const createArtwork = generationAvailable() && modalContext.page === 'detail' && approvedDesign(modalContext.current.id);
      // Queue only the design the customer explicitly selected, never an initial batch.
      if (createArtwork) await api('/generate', { photoId: pendingFile.photoId, designId: modalContext.current.id });
      await refresh();
      const photo = snapshot.photos.find(item => item.id === pendingFile.photoId);
      if (photo) { selectedPhotoIds[photo.pet_id] = photo.id; state.pet = petView(photo.pet_id); }
      Object.assign(state, modalContext);
      if (!['detail','set','shop'].includes(modalContext.page)) state.page = 'gallery';
      close('upload'); render();
      if (state.page === 'set' && photo) await requestCuratedPreviews(photo.id);
      if (state.page === 'gallery') void track('gallery_viewed');
      if (state.page !== 'set') toast(createArtwork ? 'Your photo is saved. Artwork is queued.' : 'Your photo is saved. Choose a design to preview.');
    } catch (error) {
      $('#uploadError').textContent = error.message || "Your photo couldn't be uploaded. Please try again.";
      $('#uploadStatus').textContent = error.code === 'generation_limit_reached' ? 'Generation limit reached' : 'Upload failed';
    } finally {
      uploadBusy = false;
      if ($('#generate')) $('#generate').disabled = false;
      if ($('#replacePhoto')) $('#replacePhoto').disabled = false;
      if ($('#removePhoto')) $('#removePhoto').disabled = false;
    }
  };

  document.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-upload')) { window.goodcompanyAnalytics?.sensitive(); void track('homepage_cta_clicked'); }
    if (button.hasAttribute('data-shop')) { void track('collection_viewed'); void track('art_style_selected'); }
    if (button.dataset.product) void track('design_selected');
    try {
      if (button.hasAttribute('data-start-shopping')) {
        if (state.page !== 'home') { state.page = 'home'; render(); }
        document.getElementById('home-artwork')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
        void track('homepage_cta_clicked');
      }
      else if (button.hasAttribute('data-home-style') && state.page === 'home') {
        const value = button.dataset.homeStyle;
        if (value !== 'All' && !products.some(product => product.cat === value)) return;
        homeStyleFilter = value; homeShowAll = false;
        render();
        [...document.querySelectorAll('[data-home-style]')].find(item => item.dataset.homeStyle === value)?.focus({ preventScroll: true });
        void track('art_style_selected');
      }
      else if (button.hasAttribute('data-home-more') && state.page === 'home') {
        homeShowAll = !homeShowAll; render();
        if (!homeShowAll) document.getElementById('home-artwork')?.scrollIntoView({ block: 'start', behavior: 'auto' });
        document.querySelector('[data-home-more]')?.focus({ preventScroll: true });
      }
      else if (button.hasAttribute('data-gallery-sets')) {
        state.page = 'home'; close('cart'); render();
        const sets = document.getElementById('home-sets');
        if (sets) sets.scrollIntoView({ block: 'start', behavior: 'smooth' });
        else document.getElementById('home-artwork')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }
      else if (button.hasAttribute('data-gallery')) { builderOpen = false; curatedCategory = ''; state.page = 'gallery'; render(); void track('gallery_viewed'); }
      else if (button.dataset.galleryFilter) { favoriteOnly = button.dataset.galleryFilter === 'favorites'; render(); }
      else if (button.dataset.pdpFormat) {
        if (curatedBusy || addBusy || uploadBusy || ownershipPending) return;
        const anchor = products.find(product => product.id === button.dataset.pdpAnchor);
        if (!anchor) return;
        if (button.dataset.pdpFormat === 'single') {
          pdpAnchor = ''; pdpFormat = ''; curatedCategory = ''; curatedIds = []; setArtworkIds.clear();
          state.current = anchor; state.page = 'detail'; pdpImageKey = anchor.id;
          render(); document.querySelector('[data-pdp-format="single"]')?.focus({ preventScroll: true }); return;
        }
        const set = formatsFor(anchor).find(item => item.id === button.dataset.pdpFormat && visibleFormat(item));
        if (!set) return;
        pdpAnchor = anchor.id; pdpFormat = set.id; pdpImageKey = anchor.id;
        curatedCategory = set.category; curatedIds = [...set.designIds]; setQuantity = set.designIds.length;
        setArtworkIds.clear(); curatedError = ''; builderOpen = false;
        const variants = curatedVariants(setQuantity);
        if (!approvedBundle(setQuantity) && variants.length) {
          const preferred = variants.find(variant => sizeLabel(variant) === state.size && variant.frame === state.frame) || variants.find(variant => sizeLabel(variant) === state.size) || variants[0];
          state.size = sizeLabel(preferred); state.frame = preferred.frame;
        }
        state.current = anchor; state.page = 'set'; render();
        [...document.querySelectorAll('[data-pdp-format]')].find(item => item.dataset.pdpFormat === pdpFormat)?.focus({ preventScroll: true });
        void track('upsell_clicked'); void track('bundle_builder_opened');
      }
      else if (button.dataset.curatedSet) {
        const category = button.dataset.curatedSet;
        if (!products.some(product => product.cat === category) || addBusy || ownershipPending || curatedBusy) return;
        const quantity = Number(button.dataset.setCount) === 2 ? 2 : 3;
        const definition = curatedFormats.find(set => set.category === category && set.designIds.length === quantity);
        if (!definition) return;
        pdpAnchor = ''; pdpFormat = '';
        curatedIds = [...definition.designIds];
        curatedCategory = category; setQuantity = quantity; builderOpen = false; curatedError = '';
        const variants = curatedVariants(quantity);
        if (!approvedBundle(quantity) && variants.length) {
          const preferred = variants.find(variant => sizeLabel(variant) === state.size && variant.frame === state.frame) || variants.find(variant => sizeLabel(variant) === '12 × 16' && variant.frame === 'oak') || variants[0];
          state.size = sizeLabel(preferred); state.frame = preferred.frame;
        }
        state.page = 'set'; close('cart'); render(); window.scrollTo(0, 0);
        void track('upsell_clicked'); void track('bundle_builder_opened');
      }
      else if (button.hasAttribute('data-preview-set')) {
        if (curatedBusy) return;
        button.disabled = true;
        await requestCuratedPreviews(currentPhoto()?.id);
      }
      else if (button.hasAttribute('data-open-builder')) {
        if (button.hasAttribute('data-cart-upsell')) void track('upsell_clicked');
        curatedCategory = ''; builderOpen = true; favoriteOnly = false; styleFilter = ''; themeFilter = '';
        state.page = 'gallery'; allSetPets = true; close('cart'); render();
        void track('bundle_builder_opened'); $('#setBuilderTitle')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      } else if (button.hasAttribute('data-close-builder')) {
        builderOpen = false; curatedCategory = ''; render();
      } else if (button.dataset.unsetArtwork) {
        if (addBusy) return;
        setArtworkIds.delete(button.dataset.unsetArtwork); render();
      } else if (button.dataset.upsellDesign) {
        const product = products.find(product => product.id === button.dataset.upsellDesign);
        if (!product) return;
        state.current = product; state.page = 'detail'; render(); void track('upsell_clicked'); void track('product_viewed');
      }
      else if (button.dataset.selectArtwork) {
        const artwork = snapshot.artworks.find(item => item.id === button.dataset.selectArtwork && item.generation_status === 'ready');
        if (artwork) { selectArtwork(artwork); state.current = products.find(product => product.id === artwork.design_id); state.page = 'detail'; render(); void track('product_viewed'); }
      } else if (button.dataset.regenerate) {
        const artwork = snapshot.artworks.find(item => item.id === button.dataset.regenerate && item.generation_status === 'ready');
        if (!artwork || !approvedDesign(artwork.design_id)) return;
        const receipt = regenerationRequests.get(artwork.id) || { requestId: crypto.randomUUID() };
        if (receipt.busy) return;
        regenerationRequests.set(artwork.id, receipt); receipt.busy = true; button.disabled = true;
        try { await api('/regenerate', { artworkId: artwork.id, requestId: receipt.requestId }); regenerationRequests.delete(artwork.id); await refresh(); }
        finally { receipt.busy = false; }
      } else if (button.hasAttribute('data-add-set')) {
        if (addBusy) return;
        if (ownershipPending || pendingOperations.some(operation => operation.uncertain)) throw new Error('Retry saving your bag before adding a set.');
        if (!approvedBundle() || setArtworkIds.size !== setQuantity) throw new Error('Choose two or three ready pieces and an approved size/frame set.');
        if (state.page === 'set' && (curatedProducts().length !== setQuantity || !curatedProducts().every(product => curatedReady(curatedArtwork(product))))) throw new Error('Wait until all your personalized previews are ready.');
        const selected = [...setArtworkIds].map(id => snapshot.artworks.find(item => item.id === id && item.generation_status === 'ready' && snapshot.photos.some(photo => photo.id === item.pet_photo_id && photo.pet_id === item.pet_id)));
        if (selected.some(item => !item)) throw new Error('Review your ready artwork before adding this set.');
        addBusy = true; button.disabled = true;
        try {
          const items = selected.map(artwork => ({ artworkId: artwork.id, ...(artwork.artworkVersionId ? { artworkVersionId: artwork.artworkVersionId } : {}), size: state.size, frame: state.frame, quantity: 1, digitalAddon: false, bundle: setQuantity === 2 ? 'duo' : 'gallery3' }));
          const previews = selected.map(artwork => {
            const pet = snapshot.pets.find(item => item.id === artwork.pet_id);
            return { id: `pending-${crypto.randomUUID()}`, productId: artwork.design_id, petId: artwork.pet_id, photoId: artwork.pet_photo_id, petName: pet?.name || '', previewUrl: artwork.previewUrl, available: true };
          });
          const task = enqueue({ type: 'add_bundle', items, previews });
          open('cart'); await task;
          selected.forEach(artwork => setArtworkIds.delete(artwork.id));
        } finally { addBusy = false; render(); }
      }
      else if (button.dataset.previewDesign) {
        if (!approvedDesign(button.dataset.previewDesign)) return;
        button.disabled = true;
        await api('/generate', { photoId: currentPhoto()?.id, designId: button.dataset.previewDesign }); await refresh();
      } else if (button.dataset.retryArt) { if (state.page === 'set' && !approvedBundle(setQuantity)) return; button.disabled = true; await api('/retry', { artworkId: button.dataset.retryArt }); await refresh(); }
      else if (button.dataset.favorite) {
        const artwork = snapshot.artworks.find(item => item.id === button.dataset.favorite);
        await api('/favorite', { artworkId: artwork.id, favorite: !artwork.favorite }, 'PUT'); await refresh();
      }
      if (button.dataset.close === 'upload') previousFocus?.focus();
      if (button.dataset.product) void track('product_viewed');
    } catch (error) { button.disabled = false; toast(error.message); }
  });
  // Capture before the inline legacy listeners can splice or rewrite the cart.
  document.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.productView) {
      event.preventDefault(); event.stopImmediatePropagation();
      pdpImageView = button.dataset.productView;
      const gallery = button.closest('.gc-product-gallery');
      const scene = gallery.querySelector('[data-product-scene]');
      scene.dataset.productScene = button.dataset.productView;
      const note = scene.querySelector('.gc-scene-note');
      if (note) note.textContent = button.dataset.productView === 'room' ? 'Illustrative room visualization' : button.dataset.productView === 'frame' ? 'Illustrative frame detail' : (state.page === 'set' ? curatedProducts().every(product => curatedReady(curatedArtwork(product))) : curatedReady(currentArtwork(state.current?.id))) ? 'Your personalized artwork' : 'Example artwork';
      gallery.querySelectorAll('[data-product-view]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
      return;
    }
    if (button.dataset.size || button.dataset.frame) {
      event.preventDefault(); event.stopImmediatePropagation();
      const setVariants = state.page === 'set' ? setOptionVariants(setQuantity) : null;
      if (button.dataset.size && (setVariants ? setVariants.some(variant => sizeLabel(variant) === button.dataset.size) : configuredSizes().includes(button.dataset.size))) {
        state.size = button.dataset.size; void track('size_selected');
        if (setVariants) {
          const validFrames = setVariants.filter(variant => sizeLabel(variant) === state.size);
          if (!validFrames.some(variant => variant.frame === state.frame) && validFrames.length) state.frame = validFrames[0].frame;
        }
      }
      if (button.dataset.frame && (setVariants ? setVariants.some(variant => sizeLabel(variant) === state.size && variant.frame === button.dataset.frame) : configuredFrames().includes(button.dataset.frame))) {
        state.frame = button.dataset.frame; void track('frame_selected');
      }
      render();
      [...document.querySelectorAll(button.dataset.size ? '[data-size]' : '[data-frame]')].find(element => button.dataset.size ? element.dataset.size === state.size : element.dataset.frame === state.frame)?.focus({ preventScroll: true });
      return;
    }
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
    if (operation.type === 'update' && (!item.available || !verifiedVariant(variantFor(item.size, item.frame)) || item.qty + delta < 1 || item.qty + delta > 99)) return;
    void enqueue(operation).catch(error => toast(error.message));
  }, true);
  document.addEventListener('change', event => {
    const select = event.target.closest('[data-cart-field], [data-cart-configuration]');
    if (!select) return;
    event.preventDefault(); event.stopImmediatePropagation();
    const item = state.cart.find(candidate => candidate.id === select.dataset.itemId);
    if (!item || (!item.available && !item.artworkAvailable) || item.id.startsWith('pending-') || ownershipPending || pendingOperations.some(operation => operation.uncertain)) return;
    if (select.hasAttribute('data-cart-configuration')) {
      if (!/^\d+$/.test(select.value)) return;
      const variant = catalog().variants?.[Number(select.value)];
      if (!verifiedVariant(variant)) return;
      void enqueue({ type: 'update', itemId: item.id, item: { size: sizeLabel(variant), frame: variant.frame } }).catch(error => toast(error.message));
      return;
    }
    if (select.dataset.cartField === 'digitalAddon' && !verifiedVariant(variantFor(item.size, item.frame))) return;
    if (['size', 'frame'].includes(select.dataset.cartField) && !verifiedVariant(variantFor(select.dataset.cartField === 'size' ? select.value : item.size, select.dataset.cartField === 'frame' ? select.value : item.frame))) { renderCart(); return toast('Choose a supplier-verified configuration.'); }
    void enqueue({ type: 'update', itemId: item.id, item: { [select.dataset.cartField]: select.type === 'checkbox' ? select.checked : select.value } }).catch(error => toast(error.message));
  }, true);
  document.addEventListener('submit', event => {
    if (event.target.id === 'checkoutForm') { event.preventDefault(); event.stopImmediatePropagation(); void window.goodcompanyStripe?.startCheckout(store); }
  }, true);
  document.addEventListener('change', async event => {
    if (['setQuantity', 'setSize', 'setFrame', 'allSetPets'].includes(event.target.id)) {
      if (addBusy) return;
      if (event.target.id === 'setQuantity') setQuantity = Number(event.target.value) === 3 ? 3 : 2;
      if (event.target.id === 'setSize') {
        state.size = event.target.value;
        if (state.page === 'set') {
          const approved = curatedVariants(setQuantity);
          const variants = (approved.length ? approved : formatPreviewMode() ? (catalog().variants || []) : []).filter(variant => sizeLabel(variant) === state.size);
          if (!variants.some(variant => variant.frame === state.frame) && variants.length) state.frame = variants[0].frame;
        }
        void track('size_selected');
      }
      if (event.target.id === 'setFrame') { state.frame = event.target.value; void track('frame_selected'); }
      if (event.target.id === 'allSetPets') allSetPets = event.target.checked;
      render(); return;
    }
    if (event.target.id === 'galleryStyle' || event.target.id === 'galleryTheme') {
      if (event.target.id === 'galleryStyle') styleFilter = event.target.value;
      else themeFilter = event.target.value;
      render(); return;
    }
    if (event.target.dataset.setArtwork) {
      if (addBusy || ownershipPending) return;
      const id = event.target.dataset.setArtwork;
      if (snapshot.artworks.some(artwork => artwork.id === id && artwork.generation_status === 'ready')) {
        if (event.target.checked) {
          if (setArtworkIds.size >= 3) { event.target.checked = false; toast('A set includes up to three pieces. Remove one to choose another.'); return; }
          if (!setArtworkIds.size) void track('bundle_builder_opened');
          setArtworkIds.add(id);
        } else setArtworkIds.delete(id);
      }
      render(); return;
    }
    if (event.target.id === 'artworkVersion') {
      const artwork = snapshot.artworks.find(item => item.id === event.target.value && item.pet_photo_id === currentPhoto()?.id && item.design_id === state.current?.id && item.generation_status === 'ready');
      selectArtwork(artwork); render(); return;
    }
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
  const nav = document.querySelector('header nav');
  const shopButtons = nav?.querySelectorAll('[data-shop]');
  if (shopButtons?.length) { shopButtons[0].textContent = 'Shop artwork'; shopButtons[1]?.remove(); }
  nav?.insertAdjacentHTML('beforeend', '<button class="navhide" data-gallery-sets>Gallery sets</button>');
  document.querySelector('.right')?.insertAdjacentHTML('afterbegin', '<button data-gallery aria-label="My Gallery" title="My Gallery"><i data-lucide="images" aria-hidden="true"></i><span>My Gallery</span></button>');
  window.lucide?.createIcons();
  try {
    const saved = JSON.parse(localStorage.getItem(viewKey) || 'null');
    if (saved) {
      if (['home','shop','detail','gallery','set'].includes(saved.page)) state.page = saved.page;
      if (state.page === 'set') {
        curatedCategory = typeof saved.curatedCategory === 'string' ? saved.curatedCategory : '';
        const definition = curatedFormats.find(set => set.id === saved.pdpFormat && set.designIds.includes(saved.pdpAnchor));
        if (definition) { pdpAnchor = saved.pdpAnchor; pdpFormat = definition.id; pdpImageKey = pdpAnchor; }
        curatedIds = Array.isArray(saved.curatedIds) ? saved.curatedIds.filter(id => typeof id === 'string').slice(0,3) : [];
        setQuantity = saved.curatedQuantity === 2 ? 2 : 3;
        if (!curatedCategory || curatedIds.length !== setQuantity) state.page = 'home';
        if (definition && (definition.category !== curatedCategory || definition.designIds.length !== setQuantity || !definition.designIds.every((id,i) => id === curatedIds[i]))) { pdpAnchor = ''; pdpFormat = ''; state.page = 'home'; }
      }
      if (['All',...cats].includes(saved.cat)) state.cat = saved.cat;
      state.current = products.find(product => product.id === saved.designId) || null;
      if (state.page === 'detail' && !state.current) state.page = 'home';
      if (configuredSizes().includes(saved.size)) state.size = saved.size;
      if (configuredFrames().includes(saved.frame)) state.frame = saved.frame;
      if (saved.selectedArtworkIds && typeof saved.selectedArtworkIds === 'object' && !Array.isArray(saved.selectedArtworkIds)) selectedArtworkIds = { ...saved.selectedArtworkIds };
      if (saved.selectedPhotoIds && typeof saved.selectedPhotoIds === 'object' && !Array.isArray(saved.selectedPhotoIds)) selectedPhotoIds = { ...saved.selectedPhotoIds };
      if (typeof saved.styleFilter === 'string') styleFilter = saved.styleFilter;
      if (typeof saved.themeFilter === 'string') themeFilter = saved.themeFilter;
    }
  } catch {}
  store.render = render; store.renderCart = renderCart;
  window.goodcompanyGallery = { flushCart, refreshCart, refresh, checkoutBody, track, claim, logout,
    ownerGeneration: () => ownershipGeneration,
    showOrder: html => { orderView = html; state.page = 'order'; close('cart'); render(); },
    savingBlocked: () => Boolean(ownershipPending || pendingOperations.some(operation => operation.uncertain)) };
  // Never expose stale inline/cart-cache contents while requests are in flight.
  state.cart = [];
  renderCart();
  document.documentElement.dataset.cartInitialized = 'true';
  infoCopy.FAQ = ["What photo should I use? Use a clear, well-lit photo with one pet and a visible face. JPG, PNG, WebP, HEIC and HEIF are accepted up to 20 MB.",
    'Can I preview the artwork? Save your pet photo once. Each preview is created only when you choose a design and request it.',
    `What sizes are available? ${[...new Set([...Object.entries(sizePrices).map(([size]) => size), ...configuredSizes()])].filter(size => configuredSizes().includes(size)).join(', ')} inches. Purchasing opens only for supplier-verified sizes and frames; approved prices appear on the product and in your bag.`];
  infoCopy['Shipping & returns'] = ['Shipping estimates appear in your bag only after the shipping policy is verified. Tax and the full shipping address are handled at Stripe Checkout.', 'Production estimates, materials and return terms are shown in the selected product specifications when supplied. Missing information is not a promise; check back before ordering.'];
  infoCopy.Privacy = ['Your photos and artwork are stored in private storage. Temporary image links expire. Photos are sent securely to our image provider for validation and artwork creation; they are not included in analytics.',
    'A private browser cookie keeps your gallery available without an account. Clearing the cookie removes access to an unlinked guest gallery.'];
  infoCopy['How it works'] = ['Choose an art design, upload your pet once, preview your selected artwork, and choose your frame and print size. Your gallery keeps previous pets and artwork so you can return to them.'];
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
  // Signed image URLs expire. Each semantic image gets at most one recovery
  // per owner, even if the refreshed URL is also broken or changes every read.
  document.addEventListener('error', event => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !ready || imageRefreshBusy || !/^https?:/.test(image.src)) return;
    const key = image.closest('[data-artwork-id]')?.dataset.artworkId || image.closest('[data-cart-item]')?.dataset.cartItem || (image.closest('#app') ? image.alt : null);
    if (!key || imageRefreshes.has(key)) return;
    imageRefreshes.set(key, true); imageRefreshBusy = true;
    void (image.closest('[data-cart-item]') ? refreshCart() : refresh()).finally(() => { imageRefreshBusy = false; }).catch(() => {});
  }, true);
  setInterval(syncCart, 120_000);
  setInterval(() => {
    const pending = snapshot.photos.some(photo => ['validating','processing'].includes(photo.validation_status) || (generationAvailable() && photo.validation_status === 'queued')) || snapshot.artworks.some(artwork => ['queued','running'].includes(artwork.generation_status));
    if (ready && document.visibilityState === 'visible' && (pending || Date.now() - lastRefreshed > 120_000)) void refresh();
  }, 5000);
  document.addEventListener('visibilitychange', () => { if (ready && document.visibilityState === 'visible') { void refresh(); syncCart(); } });
})();