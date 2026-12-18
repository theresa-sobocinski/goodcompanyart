(() => {
  // Hash credentials never reach the server. Suppress indexing locally too,
  // including private SPA views that keep the public homepage URL unchanged.
  function protectPrivateIndexing() {
    const publicKeys = new Set(['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'utm_id', 'fbclid', 'gclid', 'msclkid']);
    const privateUrl = location.hash || [...new URLSearchParams(location.search).keys()].some(key => !publicKeys.has(key));
    if (!privateUrl && (typeof state === 'undefined' || (state.page === 'home' && !state.pet))) return;
    if ([...document.querySelectorAll('meta[name="robots"]')].some(meta => /\bnoindex\b/.test(meta.content))) return;
    // Do not mutate React-owned head nodes: hydration can recreate them.
    let robots = document.querySelector('meta[data-private-indexing]');
    if (!robots) {
      robots = document.createElement('meta'); robots.setAttribute('name', 'robots');
      robots.setAttribute('data-private-indexing', 'true'); document.head.appendChild(robots);
    }
    robots.setAttribute('content', 'noindex, nofollow, noarchive, nosnippet, noimageindex');
  }
  protectPrivateIndexing();
  window.addEventListener('hashchange', protectPrivateIndexing);
  window.addEventListener('popstate', protectPrivateIndexing);
  const store = window.goodcompanyStore;
  if (!store) return;
  const originalRender = render;
  const originalStage = stage;
  const originalSample = sample;
  const originalCard = card;
  const originalShop = shop;
  const originalDetail = detail;
  const originalHome = home;

  // Public display derivatives only: never resize private photos, signed URLs,
  // generation references, or print masters through the storefront pipeline.
  const responsiveSamples = new Set(['desktop-dog-no-mat-v1.webp',
    'ink-example-portrait-v3.png', 'study-pug-example-v2.png', 'rouge-example-v1.png',
    'boop-example-v1.png', 'belly-example-v1.png', 'character-portrait-example-v1.png',
    'martini-example-v1.png', 'bath-example-v1.png', 'martini-dachshund-example-v2.png',
    'dashschund-portrait.png', 'dachschund-after.png', 'belly-up-black-and-tan-dachshund.png',
    'dashschund-after-charc.png', 'dachshund-bubble-bath-portrait-v1.png']);
  function optimizeDisplayImages(root) {
    root.querySelectorAll('img').forEach(image => {
      const src = image.getAttribute('src');
      if (!src?.startsWith('/artwork/') || !responsiveSamples.has(src.slice(9))) return;
      const name = src.slice(9).replace(/\.(png|webp)$/, '');
      const hero = image.classList.contains('hero-room');
      const widths = hero ? [480, 960, 1600, 2400] : [480, 960];
      image.srcset = widths.map(width => `/artwork/display/${name}-${width}-v1.webp ${width}w`).join(', ');
      // The 3:1 cover is heavily cropped with object-fit: cover. Its source
      // needs more pixels than the narrow visible opening to remain sharp.
      image.sizes = hero ? '(max-width: 850px) 1600px, 2400px' : image.closest('.gc-product-gallery')
        ? '(max-width: 850px) 90vw, 600px' : '(max-width: 600px) 45vw, 320px';
      image.decoding = 'async';
      if (hero) image.fetchPriority = 'high';
    });
  }

  // MVP launch gate. Flip the first value to true to re-enable curated sets.
  // Browser tests can also opt in before loading via the global override.
  const ARTWORK_SETS_ENABLED = false || window.__GOODCOMPANY_ARTWORK_SETS_ENABLED === true;
  // Keep the launch purchase flow focused. Existing artwork remains saved.
  const ARTWORK_MANAGEMENT_ENABLED = false || window.__GOODCOMPANY_ARTWORK_MANAGEMENT_ENABLED === true;

  // Explicitly curated compositions. A design may belong to no sets at all.
  const curatedFormats = [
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
    return ARTWORK_SETS_ENABLED && (formatPreviewMode() || sellableFormat(set));
  }
  function formatSelector(product, active = 'single') {
    if (!ARTWORK_SETS_ENABLED) return '';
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
    if (!ARTWORK_SETS_ENABLED) return '';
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
    // Collection browsing stays focused on designs, not gallery management.
    root.querySelectorAll('.petbar').forEach(element => element.remove());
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
    const ids = ['oil-0','character-1','sketchbook-0','lifestyle-0','oil-2','sketchbook-1'];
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
      <div class="gc-home-heading"><div><h2 id="home-artwork-title">Choose your design.</h2><p>Find a design you love and personalize it with a photo of your pet.</p></div><button type="button" class="link" data-shop="All">View full catalog <span aria-hidden="true">→</span></button></div>
      <div class="gc-home-filters" role="group" aria-label="Filter artwork by art style">${['All',...allStyles].map(style => `<button type="button" data-home-style="${esc(style)}" aria-pressed="${filter === style}">${esc(style === 'All' ? 'All artwork' : style)}</button>`).join('')}</div>
      <div class="gc-home-artwork-grid">${visible.map(product => {
        const visual = stage(product, null, 'oak');
        return `<article class="gc-home-artwork-card"><button type="button" class="gc-home-artwork-link" data-product="${esc(product.id)}" aria-label="${esc(product.name)}, ${esc(product.cat)}${price.text ? ', ' + esc(price.text) : ''}">${visual}<div class="gc-home-card-meta"><strong>${esc(product.name)}</strong>${price.text ? `<span class="gc-home-card-price">${esc(price.text)}</span>` : ''}</div><div class="gc-home-card-style">${esc(product.cat)}</div></button><button type="button" class="outline gc-home-personalize" data-product="${esc(product.id)}" data-personalize>Personalize</button></article>`;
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
  function shippingPolicyCopy() {
    const settings = catalog().settings || {};
    const rate = settings.standardShippingCents;
    const threshold = settings.freeShippingThresholdCents;
    if (!centsValid(rate) || !centsValid(threshold)) return 'Shipping costs are shown in your bag when available.';
    return `Standard shipping is ${cartMoney(rate)}. Orders of ${cartMoney(threshold).replace(/\.00$/, '')} or more ship free.`;
  }
  // Product-page shipping line: what this print costs to ship and how close it is to free shipping.
  function purchaseShippingCopy() {
    const settings = catalog().settings || {};
    const rate = settings.standardShippingCents, threshold = settings.freeShippingThresholdCents;
    const price = state.page === 'detail' ? variantFor()?.priceCents : null;
    if (!centsValid(rate) || !centsValid(threshold) || !centsValid(price) || canonicalCart?.shippingVerified === false) return freeShippingCopy();
    const bag = Math.max(0, (canonicalCart?.subtotalCents || 0) - (canonicalCart?.discountCents || 0));
    const total = bag + price + digitalAddonCents(state.current.id), short = threshold - total;
    const money = cents => cartMoney(cents).replace(/\.00$/, '');
    if (short <= 0) return 'Free shipping included';
    return `${money(rate)} shipping`;
  }
  function freeShippingCopy() {
    if (canonicalCart?.items?.length && canonicalCart.shippingVerified === true && canonicalCart.shippingCents === 0) return 'Your bag qualifies for free shipping';
    const threshold = catalog().settings?.freeShippingThresholdCents;
    return centsValid(threshold) ? `Free shipping on orders of ${cartMoney(threshold).replace(/\.00$/, '')} or more` : 'Shipping calculated in your bag';
  }
  const shippingDeliveryCopy = 'Each piece is made especially for you. Most orders are expected to arrive within 5–8 business days, including printing, framing, and shipping.';
  const shippingReturnsCopy = "Because every piece is made especially for you, we're unable to accept returns or exchanges for a change of mind, except where required by law. However, if your artwork arrives damaged or incorrect, please get in touch and we'll make it right.";
  function storefrontFaq() { return [
    ['Can I see my artwork before purchasing?', 'Absolutely! Simply upload a photo of your pet and explore our artwork. Previews are completely free, so you can find your favorite before placing an order.'],
    ['What kind of photo should I upload?', "A clear, well-lit photo that shows your pet's face works best. No professional photography needed. Your favorite photo from your camera roll will do."],
    ['Does my artwork come framed and ready to hang?', 'Yes! Every piece is professionally printed, framed in your chosen finish, and delivered ready to hang.'],
    ['When will my order arrive?', "Each piece is made especially for you. Most orders are expected to arrive within 5–8 business days, including printing, framing, and shipping. We'll send you tracking information as soon as your order is on its way."],
    ['How much does shipping cost?', shippingPolicyCopy()],
    ['Do you ship internationally?', 'We currently only ship within the contiguous United States.'],
    ['What is your return policy?', shippingReturnsCopy]
  ]; }
  home = function () {
    const root = document.createElement('template');
    root.innerHTML = originalHome();
    const hero = root.content.querySelector('.hero');
    const copy = hero?.querySelector('.hero-copy');
    if (copy) {
      copy.querySelector('h1').innerHTML = 'Your pet,<br>turned into art.';
      copy.querySelector('p').textContent = 'Personalized artwork from your favorite pet photo. Framed and ready to hang.';
      const price = homeStartingPrice();
      const primary = copy.querySelector('.primary');
      primary.removeAttribute('data-upload');
      primary.removeAttribute('data-shop');
      primary.setAttribute('data-start-shopping', '');
      primary.textContent = 'Upload your pet →';
      if (price.text) primary.insertAdjacentHTML('beforebegin', '<div class="gc-hero-price">' + esc(price.text) + (price.estimated ? ' <span>· Catalog preview</span>' : '') + '</div>');
      copy.querySelector('.small').textContent = 'Free preview. No purchase necessary.';
      copy.insertAdjacentHTML('beforeend', '<div class="gc-hero-reassurance gc-reassurance" aria-label="Product benefits"><div><i data-lucide="image" aria-hidden="true"></i><strong>Made from your photo</strong></div><div><i data-lucide="eye" aria-hidden="true"></i><strong>Preview before you buy</strong></div><div><i data-lucide="frame" aria-hidden="true"></i><strong>Ready to hang</strong></div></div>');
      hero.querySelector('.hero-transform-arrow')?.remove();
      hero.querySelector('.hero-source')?.remove();
      hero.querySelector('.hero-art-label')?.remove();
      hero.querySelector('.hero-transformation')?.setAttribute('aria-label','Example framed pet artwork displayed at home');
      // Preserve the original cover photograph; only the two artwork openings
      // are retouched in this display-only derivative (no scene replacement).
      const cover = hero.querySelector('.hero-room');
      if (cover) {
        cover.src = '/artwork/desktop-dog-no-mat-v1.webp';
        cover.alt = 'Two no-mat framed dachshund artworks above a cobalt blue sofa';
      }
    }
    const collectionSection = root.content.querySelector('.collection-grid')?.closest('section');
    if (collectionSection) {
      collectionSection.insertAdjacentHTML('afterend', homeArtworkSection());
      collectionSection.remove();
    }
    const process = root.content.querySelector('.process');
    if (process) {
      process.querySelector('.process-copy p').textContent = 'Upload your pet, choose your artwork and frame, then see your personalized preview before you buy.';
      const action = process.querySelector('[data-upload]');
      if (action) { action.removeAttribute('data-upload'); action.setAttribute('data-start-shopping', ''); action.textContent = 'Create your pet portrait →'; }
      const steps = process.querySelectorAll('.process-step');
      if (steps.length === 3) {
        const first = steps[0], second = steps[1];
        second.querySelector('h3').textContent = 'Choose your artwork & frame';
        second.querySelector('p').textContent = 'Pick a design you love, then select your size and frame.';
        first.querySelector('h3').textContent = 'Upload your pet';
        first.querySelector('p').textContent = 'Start with a clear photo of your pet. You only need to upload once.';
        steps[2].querySelector('h3').textContent = 'See your framed preview';
        steps[2].querySelector('p').textContent = 'Create your preview and watch your pet become art. Order only when you love it.';
        const artworkImage = second.querySelector('.process-image img');
        artworkImage.src = '/artwork/how-choose-artwork-v1.webp';
        artworkImage.alt = 'An unframed painted portrait of a black and tan dachshund';
        first.querySelector('.process-image img').alt = 'The original photo of a black and tan dachshund';
        const framedImage = steps[2].querySelector('.process-image img');
        framedImage.src = '/artwork/how-framed-artwork-v1.webp';
        framedImage.alt = 'The same dachshund portrait in a natural oak frame';
        process.querySelectorAll('.process-number').forEach((number, index) => number.textContent = '0' + (index + 1));
      }
    }
    const faq = storefrontFaq();
    const quality = '<section class="section gc-home-quality"><div class="gc-quality-image"><img loading="lazy" src="/artwork/desktop-dog-no-mat-v1.webp" alt="Two no-mat framed dachshund artworks above a cobalt blue sofa"></div><div><h2>Made for your home.</h2><p>Personalized artwork made to order in your choice of print size and frame.</p><div class="gc-quality-benefits"><span><i data-lucide="image" aria-hidden="true"></i>Personalized art print</span><span><i data-lucide="frame" aria-hidden="true"></i>Your choice of frame</span><span><i data-lucide="eye" aria-hidden="true"></i>Preview before ordering</span></div><button class="link" data-start-shopping>Shop artwork →</button></div></section>';
    const questions = '<section class="section gc-home-faq"><h2>Frequently asked questions.</h2>' + faq.map(([q, answer]) => '<details><summary>' + esc(q) + '</summary><p>' + esc(answer) + '</p></details>').join('') + '<div class="gc-home-faq-cta"><h3>Your favorite face, framed.</h3><button class="primary" data-start-shopping>Shop artwork →</button></div></section>';
    const extra = document.createElement('template');
    extra.innerHTML = quality + questions;
    root.content.append(extra.content);
    root.content.querySelectorAll('.gc-home-artwork img, .gc-home-sets img').forEach(img => img.loading = 'lazy');
    optimizeDisplayImages(root.content);
    return root.innerHTML;
  };
  const sketchbookStyles = {
    'sketchbook-0': { name: 'The Ink', description: 'Expressive ink wash' },
    'sketchbook-1': { name: 'The Study', description: 'Loose charcoal strokes with a clear, recognizable face.' },
    'sketchbook-2': { name: 'The Rouge', description: 'Playful colorful pencil' },
  };
  descriptions.Sketchbook = 'Three distinct drawing techniques, each shaped around your pet.';
  const oilCategoryIndex = cats.indexOf('Oil');
  if (oilCategoryIndex !== -1) cats.splice(oilCategoryIndex, 1);
  cats.push('Lifestyle');
  descriptions.Lifestyle = 'Painterly pet portraits in sophisticated, quietly humorous scenes.';
  const hiddenStorefrontDesignIds = new Set(['oil-1', 'oil-3', 'oil-4', 'oil-5', 'character-2', 'character-3', 'character-4', 'character-5']);
  const storefrontProduct = product => !hiddenStorefrontDesignIds.has(product.id) &&
    (product.cat !== 'Sketchbook' || Object.hasOwn(sketchbookStyles, product.id));
  const legacyProducts = products.filter(storefrontProduct).map(product => product.id === 'character-0'
    ? { ...product, name: 'The Belly', cat: 'Character' } : product.id === 'character-1'
    ? { ...product, name: 'The Boop', cat: 'Character' } : product.id === 'oil-2'
    ? { ...product, name: 'The Portrait', cat: 'Character' } : product.id === 'oil-0'
    ? { ...product, name: 'The Martini', cat: 'Lifestyle' } : sketchbookStyles[product.id]
    ? { ...product, ...sketchbookStyles[product.id] } : product).concat([
      { id: 'lifestyle-0', name: 'The Bath', cat: 'Lifestyle', i: 1 },
    ]);
  // Make fixed local designs available to direct links before async hydration.
  products = [...legacyProducts];
  const configuredProducts = new Map();
  // A true 3:4 paper sample with the supplied strokes preserved, not AI artwork.
  const studySample = '/artwork/study-pug-example-v2.png';
  const studyExampleArtworkId = '615e52b7-d529-47b1-af05-8b83cb83d4fb';

  function hydrateProducts() {
    configuredProducts.clear();
    for (const template of snapshot.templates || []) {
      if (!template.designId || hiddenStorefrontDesignIds.has(template.designId) || (template.styleName === 'Sketchbook' && !Object.hasOwn(sketchbookStyles, template.designId)) || legacyProducts.some(product => product.id === template.designId) || configuredProducts.has(template.designId)) continue;
      configuredProducts.set(template.designId, { id: template.designId, name: template.name,
        cat: template.styleName, i: configuredProducts.size, template });
    }
    products = [...legacyProducts, ...configuredProducts.values()];
    if (state.current) state.current = products.find(product => product.id === state.current.id) || state.current;
  }
  sample = function (product) {
    const configured = configuredProducts.get(product.id);
    if (configured) return configured.template.sampleUrl || '';
    if (product.id === 'sketchbook-0') {
      const url = templateFor(product.id)?.sampleUrl;
      // The private generation reference is square; its padded sample had
      // visible horizontal bands. Use the reviewed 3:4 display-only crop.
      return !url || url.includes('/ink-wash-reference-v1/') ? '/artwork/ink-example-portrait-v3.png' : url;
    }
    if (product.id === 'sketchbook-1') return studySample;
    if (product.id === 'sketchbook-2') return '/artwork/rouge-example-v1.png';
    if (product.id === 'character-1') return '/artwork/boop-example-v1.png';
    if (product.id === 'character-0') return '/artwork/belly-example-v1.png';
    if (product.id === 'oil-2') return '/artwork/character-portrait-example-v1.png';
    if (product.id === 'oil-0') return '/artwork/martini-example-v1.png';
    if (product.id === 'lifestyle-0') return '/artwork/bath-example-v1.png';
    return originalSample(product);
  };
  function storefrontStage(product, pet = state.pet, frame = 'oak', tag = '', sizeClass = '') {
    // Catalog and related designs are examples, never simulations of the saved photo.
    if (['home', 'shop', 'create'].includes(state.page) ||
      (state.page === 'detail' && product.id !== state.current?.id)) pet = null;
      // Unknown supplier finishes are labels, not injectable CSS or fabricated frame samples.
      if (!['oak', 'black', 'white', 'dark', 'metal-white', 'metal-black', 'metal-silver', 'metal-gold'].includes(frame)) frame = 'commerce-neutral';
    if (state.page === 'detail' && product.id === state.current?.id && creationProgress?.designId === product.id) {
      return `<div class="stage artwork-frame-pending ${esc(sizeClass)}"><div class="frame ${esc(frame)}"><div class="mat"><div class="artwork-frame-placeholder" role="status"><div class="artwork-loading-copy"><span>${esc(creationProgress.error ? 'Let’s try that again' : creationProgress.message)}</span>${!creationProgress.error ? '<span class="artwork-loading-bar" aria-hidden="true"></span>' : ''}<span class="artwork-loading-note">Choose your size and frame while we prepare your preview.</span></div></div></div></div></div>`;
    }
    if (!ready && state.page === 'detail' && product.id === state.current?.id && designPhotoIds[product.id]) {
      // The shopper's saved artwork is still loading: hold its place instead of flashing the sample design.
      return `<div class="stage artwork-frame-pending ${esc(sizeClass)}"><div class="frame ${esc(frame)}"><div class="mat"><div class="artwork-frame-placeholder" role="status"><div class="artwork-loading-copy"><span>Loading your artwork…</span><span class="artwork-loading-bar" aria-hidden="true"></span></div></div></div></div></div>`;
    }
    if (state.page === 'detail' && product.id === state.current?.id && pet?.src &&
      !pet.art?.[product.id]) {
      // Source photos belong only in the upload tile, never in the artwork frame.
      const artwork = currentArtwork(product.id);
      const pending = artwork && ['queued', 'running', 'processing'].includes(artwork.generation_status);
      const since = pending ? pendingSince(artwork.id) : 0;
      const message = pending ? waitingMessage(Date.now() - since) : !previewFrameSelected(product.id)
        ? 'Your artwork will appear here' : artwork?.generation_status === 'failed'
        ? 'Artwork could not be created' : 'Your artwork will appear here';
      return `<div class="stage artwork-frame-pending ${esc(sizeClass)}"><div class="frame ${esc(frame)}"><div class="mat"><div class="artwork-frame-placeholder" role="status"><div class="artwork-loading-copy"${pending ? ` data-pending-since="${since}"` : ''}><span>${esc(message)}</span>${pending ? '<span class="artwork-loading-bar" aria-hidden="true"></span><span class="artwork-loading-note">This usually takes about a minute. Choose your size and frame while you wait.</span>' : ''}</div></div></div></div></div>`;
    }
    if (pet?.art?.[product.id]) {
      // Render saved artwork directly: no sample renderer or style simulation.
      const previewKey = `${product.id}:${pet.artworkIds?.[product.id] || pet.art[product.id]}`;
      return `<div class="stage gallery-generated ${esc(sizeClass)}">${tag ? `<span class="tag">${esc(tag)}</span>` : ''}<div class="frame ${esc(frame)}"><div class="mat"><div class="generated-artwork-image" data-preview-key="${esc(previewKey)}"><img data-generated-preview src="${esc(pet.art[product.id])}" alt="${esc(product.name)} personalized artwork" loading="eager" decoding="async"><span class="generated-image-status" role="status"><span class="artwork-loading-copy"><span>Loading your sketch…</span><span class="artwork-loading-bar" aria-hidden="true"></span></span></span></div></div></div></div>`;
    }
    const configured = configuredProducts.get(product.id);
    if (!configured) {
      const markup = originalStage(product, pet, frame, tag, sizeClass);
      const style = sketchbookStyles[product.id];
      if (!style || pet?.art?.[product.id]) return markup;
      const technique = { 'sketchbook-0': 'ink', 'sketchbook-1': 'study', 'sketchbook-2': 'rouge' }[product.id];
      return markup.replace('class="stage sketchbook', `class="stage gc-sketchbook-${technique} sketchbook`);
    }
    const src = pet?.art?.[product.id] || sample(configured);
    return `<div class="stage gallery-configured ${esc(sizeClass)}">${tag ? `<span class="tag">${esc(tag)}</span>` : ''}${src ? `<div class="frame ${esc(frame)}"><div class="mat"><img src="${esc(src)}" alt="${esc(configured.name)} framed artwork"></div></div>` : '<div class="gallery-preview-missing" role="img" aria-label="Design sample unavailable">Sample unavailable</div>'}</div>`;
  }
  stage = function (...args) {
    const root = document.createElement('template');
    root.innerHTML = storefrontStage(...args);
    // Set srcset while inert, before the browser can request the original.
    optimizeDisplayImages(root.content);
    return root.innerHTML;
  };
  card = function (product) {
    const prices = (catalog().variants || []).filter(verifiedVariant).map(variant => variant.priceCents);
    const price = prices.length ? 'From ' + cartMoney(Math.min(...prices)) : 'Sample · purchasing pending';
    const description = sketchbookStyles[product.id]?.description;
    return `<article class="product gc-design-card"><button data-product="${esc(product.id)}">${stage(product)}<div class="captionline"><strong>${esc(product.name)}</strong><span class="gc-design-price">${esc(price)}</span></div>${description ? `<p class="gc-design-description">${esc(description)}</p>` : ''}</button><button type="button" class="outline" data-product="${esc(product.id)}" data-personalize>Personalize</button></article>`;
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
      root.content.querySelector('.bundle-note')?.remove();
    } else {
      refineCollection(root.content, state.cat);
    }
    return root.innerHTML;
  };
  detail = function () {
    const product = configuredProducts.get(state.current?.id);
    if (['oil-0', 'lifestyle-0'].includes(state.current?.id)) {
      const root = document.createElement('template');
      root.innerHTML = originalDetail();
      const related = products.filter(item => item.cat === 'Lifestyle' && item.id !== state.current.id);
      const more = root.content.querySelector('.section-title [data-shop]');
      more.textContent = 'View collection →';
      root.content.querySelector('section > .products').innerHTML = related.map(card).join('');
      return root.innerHTML;
    }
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
  let designPhotoIds = {};
  let photoSelectionCleared = false;
  const setArtworkIds = new Set();
  const regenerationRequests = new Map();
  const imageRefreshes = new Map();
  const coverImageRetries = new Map();
  let imageRefreshBusy = false;
  let canonicalCart;
  let cartWrites = Promise.resolve();
  const pendingOperations = [];
  let cartError;
  let cartLoading = true;
  // Background bag recovery: no user action needed after a failed or stuck load.
  let cartRetryTimer;
  let cartRetryDelay = 1000;
  let cartRetrying = false;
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
  const cartMoney = cents => new Intl.NumberFormat('en-US', { style: 'currency', currency: canonicalCart?.currency || 'usd' }).format(cents / 100);
  const sizeLabel = variant => typeof variant.size === 'string' ? variant.size : Object.values(catalog().sizes || {}).find(size => size.key === variant.sizeKey)?.label;
  const variantFor = (size = state.size, frame = state.frame) => catalog().variants?.find(variant => sizeLabel(variant) === size && variant.frame === frame);
  const sandboxMode = () => snapshot.sandbox?.enabled === true;
  const digitalSelections = new Map();
  // Extra cents added to the product price when the digital copy box is ticked for this design.
  const digitalAddonCents = designId => {
    const price = digitalPrice();
    return digitalSelections.get(designId) === true && Number.isSafeInteger(price) && price > 0 ? price : 0;
  };
  const digitalPrice = () => canonicalCart?.digitalAddonPriceCents ?? catalog().settings?.digitalAddonPriceCents ?? (sandboxMode() ? 1500 : null);
  const verifiedVariant = variant => centsValid(variant?.priceCents) &&
    (sandboxMode() || (variant?.purchasingVerified === true && variant.available === true));
  const frameLabel = frame => catalog().frameLabels?.[frame] || frameLabels[frame] || frame;
  const sizeOrder = ['9 × 12', '12 × 16', '18 × 24'];
  const sortSizes = sizes => [...new Set(sizes)].sort((a, b) => {
    const ai = sizeOrder.indexOf(a), bi = sizeOrder.indexOf(b);
    if (ai === -1 && bi === -1) return String(a).localeCompare(String(b));
    if (ai === -1) return 1;
    if (bi === -1) return -1;
    return ai - bi;
  });
  const configuredSizes = () => sortSizes((catalog().variants || []).map(sizeLabel).filter(size => typeof size === 'string'));
  const configuredFrames = () => [...new Set((catalog().variants || []).map(variant => variant.frame).filter(frame => typeof frame === 'string'))];
  const frameTier = () => variantFor()?.frameTier || catalog().frameOptions?.[state.frame]?.tier;
  function approvedBundle(quantity = setQuantity) {
    if (sandboxMode()) return null;
    if (!verifiedVariant(variantFor()) || !frameTier()) return null;
    return catalog().settings?.bundlePrices?.find(bundle => bundle.quantity === quantity && bundle.size === state.size && bundle.frameTier === frameTier() && centsValid(bundle.priceCents)) || null;
  }
  const cartChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('goodcompany-cart') : null;
  let modalContext;
  let creationProgress = null;
  const previewRequests = new Set();
  const previewFrames = new Map();
  // First time this browser saw an artwork waiting, for friendly progress copy.
  const pendingSeen = new Map();
  const pendingSince = id => { if (!pendingSeen.has(id)) pendingSeen.set(id, Date.now()); return pendingSeen.get(id); };
  const waitingMessage = elapsed => elapsed < 12000 ? 'Creating your artwork…'
    : elapsed < 30000 ? 'Studying your pet’s features…'
    : elapsed < 55000 ? 'Painting the details…'
    : elapsed < 90000 ? 'Adding the finishing touches…'
    : 'Still working on it. Thanks for waiting.';
  const previewFrameKey = designId => `${currentPhoto()?.id || ''}:${designId}`;
  const previewFrameSelected = designId => previewFrames.has(previewFrameKey(designId));
  async function requestSelectedPreview(designId) {
    const photo = currentPhoto();
    const artwork = currentArtwork(designId, photo?.id);
    // The shopper already chose this design and photo: start with the current frame
    // instead of making them pick one first. They can switch frames afterwards.
    if (photo && state.page === 'detail' && state.current?.id === designId && !previewFrameSelected(designId)) {
      previewFrames.set(previewFrameKey(designId), state.frame);
    }
    if (!ready || ownershipPending || !photo || !generationAvailable() || !approvedDesign(designId) ||
      !['valid', 'queued', 'validating', 'processing'].includes(photo.validation_status) ||
      (artwork && artwork.generation_status !== 'canceled')) return;
    const key = `${photo.id}:${designId}`;
    if (previewRequests.has(key)) return;
    previewRequests.add(key);
    const progress = { designId, message: 'Creating your artwork…' };
    creationProgress = progress;
    render();
    try {
      await api('/generate', { photoId: photo.id, designId });
      await refresh();
    } finally {
      previewRequests.delete(key);
      if (creationProgress === progress) creationProgress = null;
      render();
    }
  }
  let creationFilter = 'All';
  function creationView() {
    const styles = [...new Set(products.map(product => product.cat))];
    const list = homeArtworkOrder().filter(product => creationFilter === 'All' || product.cat === creationFilter);
    const price = homeStartingPrice();
    return `<section class="section gc-create-page" aria-labelledby="create-title"><div class="crumb"><button class="link" data-home>Home</button> / Choose artwork</div><p class="gc-eyebrow">1. UPLOAD YOUR PET &nbsp; / &nbsp; 2. CHOOSE ARTWORK &amp; FRAME &nbsp; / &nbsp; 3. SEE YOUR PREVIEW</p><h1 id="create-title" tabindex="-1">Choose your artwork.</h1><p class="gc-create-intro">${state.pet ? 'Your photo is saved. Choose a design, then select your frame to create your preview.' : 'Upload your pet first, then choose a design and frame.'}</p><button type="button" class="link" data-upload>${state.pet ? 'Change pet photo' : 'Upload your pet'}</button><div class="gc-home-filters" role="group" aria-label="Filter artwork by collection">${['All', ...styles].map(style => `<button type="button" data-create-filter="${esc(style)}" aria-pressed="${creationFilter === style}">${esc(style === 'All' ? 'All artwork' : style)}</button>`).join('')}</div><div class="gc-home-artwork-grid">${list.map(product => `<article class="gc-home-artwork-card"><button type="button" class="gc-home-artwork-link" data-create-preview="${esc(product.id)}" aria-label="Choose ${esc(product.name)}">${stage(product, null, 'oak')}<div class="gc-home-card-meta"><strong>${esc(product.name)}</strong>${price.text ? `<span class="gc-home-card-price">${esc(price.text)}</span>` : ''}</div><div class="gc-home-card-style">${esc(product.cat)}</div></button><button type="button" class="outline gc-home-personalize" data-create-preview="${esc(product.id)}">Choose artwork &amp; frame →</button></article>`).join('')}</div><p class="small gc-create-reassurance">Free preview. No purchase necessary. Your photo stays private.</p></section>`;
  }
  function navigateCreation(page, product = null) {
    const url = new URL(location.href);
    url.searchParams.delete('collection');
    url.searchParams.delete('product');
    url.searchParams.delete('create');
    if (page === 'create') url.searchParams.set('create', 'artwork');
    if (product) url.searchParams.set('product', product.id);
    if (url.href !== location.href) history.pushState(null, '', url);
    state.page = page;
    if (product) { state.current = product; state.cat = product.cat; }
    render(); window.scrollTo(0, 0);
    document.querySelector(page === 'create' ? '#create-title' : '.detail-info h1')?.focus({ preventScroll: true });
  }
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
      // Reads must not hang forever and block the serialized bag queue.
      ...(method === 'GET' && typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(15000) } : {}),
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
  const matchesCurrentDesign = artwork => artwork.design_id === 'oil-0'
    ? ['lifestyle-martini-v1', 'lifestyle-martini-v1-final'].includes(artwork.prompt_version)
    : artwork.design_id === 'lifestyle-0'
    ? ['lifestyle-bath-v1', 'lifestyle-bath-v1-final'].includes(artwork.prompt_version)
    : artwork.design_id === 'character-0'
    ? ['character-belly-v1', 'character-belly-v1-final'].includes(artwork.prompt_version)
    : artwork.design_id === 'oil-2'
    ? ['character-portrait-v1', 'character-portrait-v1-final'].includes(artwork.prompt_version)
    : artwork.design_id === 'character-1'
    ? ['character-boop-v1', 'character-boop-v1-final'].includes(artwork.prompt_version)
    : artwork.design_id === 'sketchbook-0'
    ? ['ink-wash-v1', 'ink-wash-v1-final'].includes(artwork.prompt_version)
    : artwork.design_id !== 'sketchbook-2' || ['rouge-three-studies-v1', 'rouge-three-studies-v1-final'].includes(artwork.prompt_version);
  function currentArtwork(designId, photoId = currentPhoto()?.id) {
    const versions = snapshot.artworks.filter(artwork => artwork.pet_photo_id === photoId && artwork.design_id === designId && matchesCurrentDesign(artwork));
    const selected = versions.find(artwork => artwork.id === selectedArtworkIds[designId]);
    if (selected) return selected;
    // A queued regeneration must never displace a purchasable original.
    const artwork = versions.filter(item => item.generation_status === 'ready').sort((a, b) => (a.regeneration_index || 0) - (b.regeneration_index || 0))[0] || versions[0];
    if (artwork?.generation_status === 'ready') selectedArtworkIds[designId] = artwork.id;
    return artwork;
  }
  // The photo this exact design was personalized with earlier (explicit upload/choice or
  // existing artwork). A saved photo alone never counts: other designs start fresh.
  function designPhoto(designId) {
    const mappedId = designPhotoIds[designId];
    const mapped = mappedId && snapshot.photos.find(photo => photo.id === mappedId);
    if (mapped) return mapped;
    if (Object.hasOwn(designPhotoIds, designId) || designId === 'sketchbook-1') return null;
    const artwork = snapshot.artworks.find(item => item.design_id === designId && item.id !== studyExampleArtworkId && matchesCurrentDesign(item));
    return (artwork && snapshot.photos.find(photo => photo.id === artwork.pet_photo_id)) || null;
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
    designPhotoIds[artwork.design_id] = artwork.pet_photo_id;
    photoSelectionCleared = false;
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
    try { localStorage.setItem('goodcompany-design-photos', JSON.stringify(designPhotoIds)); } catch {}
    try { localStorage.setItem('goodcompany-photo-selection-cleared', String(photoSelectionCleared)); } catch {}
    // Cached previews may complete before a delegated load handler observes them.
    document.querySelectorAll('img[data-generated-preview]').forEach(image => {
      if (image.complete && image.naturalWidth > 0) image.closest('.generated-artwork-image')?.classList.add('is-loaded');
      else image.decode().then(() => image.closest('.generated-artwork-image')?.classList.add('is-loaded')).catch(() => {});
    });
    try { localStorage.setItem(viewKey, JSON.stringify({ page: state.page, cat: state.cat, designId: state.current?.id, size: state.size, frame: state.frame, selectedArtworkIds, selectedPhotoIds, styleFilter, themeFilter, curatedCategory: state.page === 'set' ? curatedCategory : '', curatedIds: state.page === 'set' ? curatedIds : [], curatedQuantity: state.page === 'set' ? setQuantity : 3, pdpAnchor: state.page === 'set' ? pdpAnchor : '', pdpFormat: state.page === 'set' ? pdpFormat : '' })); } catch {}
    try {
      const url = new URL(window.location.href);
      if (state.page === 'create') url.searchParams.set('create', 'artwork');
      else url.searchParams.delete('create');
      if (state.page === 'detail' && state.current) {
        url.searchParams.set('product', state.current.id);
        url.searchParams.delete('collection');
      } else {
        url.searchParams.delete('product');
        if (state.page === 'shop' && cats.includes(state.cat)) url.searchParams.set('collection', state.cat);
        else url.searchParams.delete('collection');
      }
      if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
    } catch {}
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
    cartRetrying = false;
    cartRetryDelay = 1000;
    clearTimeout(cartRetryTimer); cartRetryTimer = undefined;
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
  function scheduleCartRecovery(immediate = false) {
    if (!cartLoading) return;
    cartRetrying = true;
    if (cartRetryTimer && !immediate) return;
    clearTimeout(cartRetryTimer);
    const delay = immediate ? 0 : cartRetryDelay;
    cartRetryDelay = Math.min(cartRetryDelay * 2, 30000);
    cartRetryTimer = setTimeout(() => {
      cartRetryTimer = undefined;
      if (!cartLoading) return;
      void refresh(!ready).finally(() => { if (cartLoading) scheduleCartRecovery(); });
    }, delay);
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
    creationProgress = null;
    previewFrames.clear();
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
      } finally {
        ownershipPending--;
        // A failed sign-in/out discards the old bag; reload the current owner's bag on our own.
        if (cartLoading && generation === ownershipGeneration) scheduleCartRecovery();
        renderCart();
      }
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
    if (!photo) return `<button class="outline" data-create-preview="${esc(designId)}">Preview with your pet</button>`;
    if (['invalid','failed'].includes(photo.validation_status)) return '<button class="link" data-upload>Try another photo</button>';
    if (artwork?.generation_status === 'failed') return artwork.retry_safe && artwork.attempts < (snapshot.personalization?.maxAttempts ?? 2)
      ? `<button class="outline" data-retry-art="${artwork.id}">Retry preview</button>` : '<span class="small">Preview needs review</span>';
    if (artwork && artwork.generation_status !== 'canceled') return '<button class="outline" disabled>Creating artwork</button>';
    return `<button class="outline" data-preview-design="${esc(designId)}" ${photo.validation_status !== 'valid' ? 'disabled' : ''}>Preview with your pet</button>`;
  }
  function favoriteButton(artwork) {
    if (!ARTWORK_MANAGEMENT_ENABLED) return '';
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
    return `<section class="commerce-builder" aria-labelledby="setBuilderTitle"><h2 id="setBuilderTitle">${curatedCategory ? esc(curatedCategory) + " Gallery" : "Better together"}</h2><p class="small">Every piece uses the same size and frame. Choose two or three ready artworks; browsing never creates new previews.</p>${examples.length ? `<figure class="gc-builder-room">${galleryRoom(examples, state.frame)}<figcaption class="small">Example gallery · your personalized pieces appear below.</figcaption></figure>` : ""}<div class="gallery-set-bar"><label>Set<select id="setQuantity"><option value="2" ${setQuantity === 2 ? 'selected' : ''}>Duo · 2 pieces</option><option value="3" ${setQuantity === 3 ? 'selected' : ''}>Gallery · 3 pieces</option></select></label><label>Size<select id="setSize">${sortSizes(variants.map(sizeLabel).filter(size => typeof size === 'string')).map(size => `<option ${size === state.size ? 'selected' : ''}>${esc(size)}</option>`).join('')}</select></label><label>Frame<select id="setFrame">${configuredFrames().map(frame => `<option value="${esc(frame)}" ${frame === state.frame ? 'selected' : ''}>${esc(frameLabel(frame))}</option>`).join('')}</select></label><label class="gallery-set-choice"><input id="allSetPets" type="checkbox" ${allSetPets ? 'checked' : ''}> Show all my pets</label><span role="status">${selected.length} pieces selected · ${setQuantity} needed</span></div><div class="commerce-wall" data-set-wall>${selected.map(artwork => {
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
    const sizes = sortSizes(variants.map(sizeLabel).filter(size => typeof size === 'string'));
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
      `<div class="gc-set-error"><p>${esc(items[i].name)}: ${esc(artwork.error_message || 'Preview could not be created.')}</p>${generationButton(items[i].id)}` : '').join('');
    const controls = setOptionControls(variants);
    const markup = `<section class="section gc-set-pdp"><div class="crumb"><button class="link" data-home>Home</button> / <button class="link" data-gallery-sets>Gallery sets</button> / ${esc(curatedCategory)} ${label}</div><div class="gc-set-pdp-grid"><div><figure class="gc-set-visual">${galleryRoom(items, state.frame, allReady ? state.pet : null)}<figcaption>${allReady ? 'Your personalized gallery · room visualization' : 'Example gallery arrangement'}</figcaption></figure><h2>Included in your set</h2><div class="gc-set-art gc-included">${items.map((product,i) => `<figure>${curatedReady(artworks[i]) ? artworkStage(product, artworks[i], state.frame) : stage(product, null, state.frame)}<figcaption><strong>${esc(product.name)}</strong><span>${curatedReady(artworks[i]) ? 'Your artwork' : artworks[i] ? esc(artworkStatus(product.id)) : 'Design example'}</span></figcaption></figure>`).join('')}</div></div><div class="gc-set-purchase"><p class="gc-eyebrow">PERSONALIZED GALLERY COLLECTION</p><h1 id="setBuilderTitle">The ${esc(curatedCategory)} ${label}</h1><p>${setQuantity === 2 ? 'Two' : 'Three'} complementary artworks. One favorite face.</p><div class="gc-set-total">${bundle ? `<strong>${cartMoney(bundle.priceCents)}</strong>${savings ? `<del>${cartMoney(setQuantity * variantFor().priceCents)}</del><span>Save ${cartMoney(savings)}</span>` : ''}` : 'Set pricing not yet available'}</div><p class="small>${setQuantity} separately framed prints · ${esc(state.size)} inches each</p>${variants.length ? controls : ''}${!bundle ? '<p class="small" role="status">This set is not yet available for purchase.</p>' : ''}<hr><h2>${allReady ? 'Your gallery is ready' : 'Make it yours'}</h2>${photo ? `<div class="mini-pet"><img src="${esc(photo.thumbnailUrl || '')}" alt="Your saved pet photo"><div><strong>${esc(state.pet?.name || 'Your pet')}</strong><div class="small">One photo for the entire set</div></div><button class="link" data-upload>Change</button></div>` : '<p>Upload one photo of your pet. We’ll personalize the entire set.</p>'}${photoNotice()}${!allReady ? `<p class="gallery-status" role="status">${count} of ${setQuantity} previews ready${pending ? ' · Creating your artwork…' : ''}</p>` : ''}${curatedError ? `<p class="error" role="alert">${esc(curatedError)}</p>` : ''}${retry}${allReady ? `<button class="primary full" data-add-set ${!bundle || addBusy || !canonicalCart || ownershipPending || pendingOperations.some(operation => operation.uncertain) ? 'disabled' : ''}>Add set to bag${bundle ? ' — ' + cartMoney(bundle.priceCents) : ''}</button>` : !photo ? `<button class="primary full" data-upload ${!allowed || !variants.length ? 'disabled' : ''}>Upload photo &amp; preview set →</button>` : `<button class="primary full" data-preview-set ${!allowed || !variants.length || !photoUsable || !missing || curatedBusy ? 'disabled' : ''}>${curatedBusy || (pending && !missing) ? 'Creating your gallery…' : 'Preview my gallery set →'}</button>`}<p class="small">Free preview. No purchase necessary.</p>${!allowed ? '<p class="small">Personalization for this set is not available yet.</p>' : ''}<button class="link" data-shop="${esc(curatedCategory)}">Prefer one print? Shop individual designs →</button><div class="product-details">${productSpecifications(variantFor())}</div></div></div></section>`;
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
    info.querySelector('.gc-eyebrow').textContent = 'THE ' + anchor.cat.toUpperCase();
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
    const specs = variant?.supplierMappingVerified === true && variant.productSpecifications && typeof variant.productSpecifications === 'object' ? variant.productSpecifications : {};
    const text = value => typeof value === 'string' && value.trim() ? value.trim() : '';
    const dimension = value => typeof value === 'number' && Number.isFinite(value) && value > 0 ? `${value} inches` : '';
    const row = (label, value) => `<div><dt>${esc(label)}</dt><dd>${esc(value || 'Awaiting supplier verification')}</dd></div>`;
    const frame = [text(specs.frameMaterial), text(specs.frameFinish)].filter(Boolean).join(' · ');
    const outer = dimension(specs.frameOuterWidthInches) && dimension(specs.frameOuterHeightInches)
      ? `${specs.frameOuterWidthInches} × ${specs.frameOuterHeightInches} inches` : '';
    const mat = specs.physicalMatIncluded === true ? row('Mat', text(specs.matSpecifications) || 'Included; details awaiting supplier verification') : '';
    const readyToHang = specs.framedReadyToHang === true && text(specs.hangingHardware);
    const hanging = readyToHang
      ? `Your artwork arrives fully framed and ready to hang, with ${esc(text(specs.hangingHardware))}.${specs.wallFixingsIncluded === false ? ' Wall fixings are not included.' : ''}`
      : 'Hanging hardware details are awaiting supplier verification.';
    return `<details data-product-section="materials"><summary>Materials &amp; quality</summary><dl class="spec-list">${row('Paper', text(specs.paperType))}${row('Printing', text(specs.printingMethod))}${row('Frame', frame)}${row('Protection', text(specs.glazingMaterial))}${mat}</dl></details>
      <details data-product-section="dimensions"><summary>Dimensions</summary><dl class="spec-list">${row('Print size', state.size ? `${state.size} inches` : '')}${outer ? row('Framed size', outer) : ''}${row('Frame width', dimension(specs.frameWidthInches))}${row('Frame depth', dimension(specs.frameDepthInches))}</dl><p>Listed print sizes exclude the frame. Overall framed dimensions are slightly larger.</p></details>
      <details data-product-section="care"><summary>Hanging &amp; care</summary><p>${hanging}</p><p>To keep your artwork looking its best, avoid direct sunlight and clean gently with a soft microfiber cloth.</p></details>
      <details data-product-section="shipping"><summary>Shipping &amp; returns</summary><p>${esc(shippingDeliveryCopy)}</p><p>${esc(shippingPolicyCopy())} We currently only ship within the contiguous United States.</p><p>${esc(shippingReturnsCopy)}</p></details>`;
  }
  function enhanceDetail() {
    const info = $('.detail-info');
    if (!info) return;
    info.querySelector('h1')?.setAttribute('tabindex', '-1');
    const variant = variantFor();
    const verified = verifiedVariant(variant);
    // Display catalog pricing independently of the checks that enable purchasing.
    const hasPrice = centsValid(variant?.priceCents);
    const prices = (catalog().variants || []).filter(item => centsValid(item.priceCents)).map(item => item.priceCents);
    info.querySelector('.price').textContent = hasPrice ? cartMoney(variant.priceCents) : prices.length ? 'From ' + cartMoney(Math.min(...prices)) : '';
    info.querySelector('.choices').innerHTML = configuredSizes().map(size => {
      const sizeVariant = variantFor(size, state.frame);
      const sizePrice = centsValid(sizeVariant?.priceCents) ? `<span class="gc-size-price">${esc(cartMoney(sizeVariant.priceCents).replace(/\.00$/, ''))}</span>` : '';
      return `<button data-size="${esc(size)}" class="${size === state.size ? 'selected' : ''}" aria-pressed="${size === state.size}"><span class="gc-size-label">${esc(size)}</span>${sizePrice}</button>`;
    }).join('');
    const availableFrames = new Set(configuredFrames());
    const groups = frameGroups.map(group => ({ ...group, items: group.items.filter(([frame]) => availableFrames.has(frame)) }));
    const grouped = new Set(groups.flatMap(group => group.items.map(([frame]) => frame)));
    const other = [...availableFrames].filter(frame => !grouped.has(frame)).map(frame => [frame, frameLabel(frame)]);
    if (other.length) groups.push({ name: 'Other finishes', items: other });
    info.querySelector('.frame-picker').innerHTML = `<div class="frame-picker-title"><span class="label">Frame</span><span class="frame-selected">${esc(frameLabel(state.frame))}</span></div>${groups.filter(group => group.items.length).map(group => `<div class="finish-group"><div class="finish-heading">${esc(group.name)}</div><div class="finish-grid">${group.items.map(([frame, name]) => `<button type="button" class="finish-option ${frame === state.frame ? 'selected' : ''}" data-frame="${esc(frame)}" aria-label="${esc(frameLabel(frame))}" aria-pressed="${frame === state.frame}"><span class="finish-photo">${grouped.has(frame) && frameImages[frame] ? `<img src="${esc(frameImages[frame])}" alt="">` : '<span class="finish-unavailable">Sample unavailable</span>'}${frame === state.frame ? '<span class="finish-check" aria-hidden="true">✓</span>' : ''}</span><span class="finish-name">${esc(name)}</span></button>`).join('')}</div></div>`).join('')}`;
    info.querySelectorAll('.quality-strip, .delivery-note, .product-spec-line').forEach(element => element.remove());
    info.querySelector('.size-note')?.remove();
    const uploadButton = info.querySelector('[data-upload]');
    if (uploadButton) {
      uploadButton.className = 'gc-product-upload';
      uploadButton.innerHTML = uploadTile('See your pet across all ' + setQuantity + ' designs');
    }
    const details = info.querySelector('.product-details');
    if (details) { details.innerHTML = productSpecifications(variant); details.dataset.product = state.current.id; }
    let addButton = info.querySelector('#add');
    if (!addButton) {
      addButton = document.createElement('button');
      addButton.id = 'add'; addButton.className = 'primary full';
      info.querySelector('.mini-pet, [data-upload]')?.insertAdjacentElement('afterend', addButton);
    }
    const artwork = currentArtwork(state.current.id);
    const artworkReady = sandboxMode() && !snapshot.sandbox?.arteloTestOrders ? Boolean(currentPhoto()?.thumbnailUrl) : artwork?.generation_status === 'ready' && Boolean(artwork.previewUrl);
    if (addButton) {
      addButton.disabled = creationProgress?.designId === state.current.id || !artworkReady || !verified || addBusy || !canonicalCart || Boolean(ownershipPending) || pendingOperations.some(operation => operation.uncertain);
      addButton.textContent = hasPrice ? `Add to bag — ${cartMoney(variant.priceCents + digitalAddonCents(state.current.id))}` : 'Add to bag';
      addButton.removeAttribute('aria-describedby');
    }
    // Keep the upload/preview action above product configuration. A customer can
    // still inspect size and frame options before uploading, without being forced
    // to configure anything first.
    const description = info.querySelector(':scope > p');
    const miniPet = info.querySelector('.mini-pet');
    const uploadButton2 = info.querySelector(':scope > [data-upload]');
    const previewButton = info.querySelector(':scope > [data-preview-design], :scope > [data-retry-art]');
    if (description) {
      const personalization = document.createElement('div');
      personalization.className = 'gc-personalize-panel';
      // A saved photo exists but the gallery is still loading: don't flash the upload prompt.
      const restoring = !ready && Boolean(designPhotoIds[state.current.id]);
      personalization.innerHTML = restoring
        ? '<h2>Loading your artwork…</h2>'
        : `<p class="gc-eyebrow">${artworkReady ? 'YOUR ARTWORK' : 'STEP 1 OF 2'}</p><h2>${artworkReady ? 'Your portrait is ready' : 'Make it yours'}</h2>`;
      description.after(personalization);
      if (restoring) { miniPet?.remove(); uploadButton2?.remove(); }
      if (miniPet && !restoring) personalization.append(miniPet);
      if (uploadButton2 && !restoring) personalization.append(uploadButton2);
      if (previewButton && restoring) previewButton.remove();
      else if (previewButton) { previewButton.classList.remove('outline'); previewButton.classList.add('primary','full'); personalization.append(previewButton); }
      // Status and retry/version controls stay next to the preview action.
      [...info.querySelectorAll(':scope > .gallery-status, :scope > .upload-warning, :scope > .artwork-version-controls')].forEach(node => personalization.append(node));
      if (!artworkReady && !restoring) {
        personalization.insertAdjacentHTML('beforeend', '<p class="small">Free preview. No purchase necessary.</p>');
      }
      const configuration = document.createElement('div');
      configuration.className = 'gc-product-config';
      configuration.innerHTML = `<p class="gc-eyebrow">${artworkReady ? 'STEP 2 OF 2' : 'PRINT & FRAME OPTIONS'}</p><h2>Choose your size and frame</h2>`;
      personalization.after(configuration);
      for (const node of [...info.querySelectorAll(':scope > .label, :scope > .choices, :scope > .size-note, :scope > .frame-picker')]) configuration.append(node);
      const addonPrice = digitalPrice();
      if (centsValid(addonPrice) && addonPrice > 0) {
        const selected = digitalSelections.get(state.current.id) === true;
        const threshold = catalog().settings?.freeShippingThresholdCents;
        const base = (canonicalCart?.totalCents || 0) + (variant?.priceCents || 0);
        const unlocks = centsValid(threshold) && base < threshold && base + addonPrice >= threshold;
        configuration.insertAdjacentHTML('beforeend', `<label class="gc-digital-upsell"><input type="checkbox" data-product-digital ${selected ? 'checked' : ''}><span><strong>Add a digital copy</strong><span class="gc-digital-description">High-resolution artwork to save, share or print.</span>${unlocks ? '<span class="gc-digital-shipping">Unlock free shipping with this add-on.</span>' : ''}</span><strong>+${cartMoney(addonPrice).replace(/\.00$/, '')}</strong></label>`);
      }
      if (addButton) {
        configuration.append(addButton);
        const readyToHang = variant?.supplierMappingVerified === true && variant.productSpecifications?.framedReadyToHang === true && variant.productSpecifications?.hangingHardware;
        configuration.insertAdjacentHTML('beforeend', `<div class="gc-purchase-reassurance" aria-label="Purchase information"><div><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="1"/><rect x="6" y="6" width="12" height="12"/></svg><span>${readyToHang ? 'Professionally framed &amp; ready to hang' : 'Professionally framed to order'}</span></div><div><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg><span>Estimated delivery in 5–8 business days</span></div><div><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h11v12H3zM14 9h4l3 4v4h-7"/><circle cx="7" cy="18" r="2"/><circle cx="18" cy="18" r="2"/></svg><span data-purchase-shipping>${esc(purchaseShippingCopy())}</span></div></div>`);
      }
      if (!artworkReady && !sandboxMode()) configuration.classList.add('gc-config-secondary');
      const visual = $('.detail-grid > .stage');
      if (visual && !visual.querySelector('.tag')) visual.insertAdjacentHTML('beforeend', `<span class="tag">${restoring ? 'Loading your artwork' : visual.classList.contains('artwork-frame-pending') ? 'Awaiting your artwork' : artworkReady && !sandboxMode() ? 'Your personalized artwork' : 'Design example'}</span>`);
      info.querySelectorAll('p.small').forEach(node => { if (node.textContent === 'Preview your pet before purchasing.') node.remove(); });
    }
    const suggestions = products.filter(product => product.id !== state.current.id && approvedDesign(product.id)).slice(0, 2);
    if (artworkReady && suggestions.length) info.insertAdjacentHTML('beforeend', `<aside class="commerce-suggestions"><h3>Explore another design</h3>${suggestions.map(product => `<button class="link" data-upsell-design="${esc(product.id)}">${esc(product.name)} →</button>`).join('')}</aside>`);
    refineProductDetail(info, artworkReady);
  }
    function uploadTile(message) {
    return '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M14 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-8M18 2v6m-3-3h6M3 17l5-5 4 4 3-3 5 5"/><circle cx="8" cy="8" r="1"/></svg><strong>Upload a photo</strong><span>' + esc(message) + '</span>';
  }
  function productUploadTile() {
    const legacyUploadDesigns = ['sketchbook-0', 'sketchbook-1', 'sketchbook-2', 'character-0'];
    const uploadSample = state.current.id === 'oil-0'
      ? '/artwork/martini-dachshund-example-v2.png'
      : state.current.id === 'oil-2'
        ? '/artwork/dashschund-portrait.png'
        : state.current.id === 'sketchbook-0'
          ? '/artwork/dachschund-after.png'
          : state.current.id === 'character-0'
            ? '/artwork/belly-up-black-and-tan-dachshund.png'
            : state.current.id === 'sketchbook-1'
              ? '/artwork/dashschund-after-charc.png'
              : state.current.id === 'lifestyle-0'
                ? '/artwork/dachshund-bubble-bath-portrait-v1.png'
                : legacyUploadDesigns.includes(state.current.id)
                ? originalSample({ ...state.current, cat: state.current.cat === 'Lifestyle' ? 'Oil' : state.current.cat })
                : sample(state.current);
    return `<span class="gc-upload-examples" aria-hidden="true"><img class="gc-upload-source" src="${esc(assets.demo)}" alt=""><svg class="gc-upload-arrow" viewBox="0 0 24 24" fill="none"><path d="M4 12h15m-6-6 6 6-6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg><img class="gc-upload-art" src="${esc(uploadSample)}" alt=""></span><span class="gc-upload-copy"><span class="gc-upload-prompt">See your pet in this design before you buy.</span><span class="gc-upload-action"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M14 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13v-8M18 2v6m-3-3h6M3 17l5-5 4 4 3-3 5 5"/><circle cx="8" cy="8" r="1"/></svg>Upload a photo</span><span class="gc-upload-reassurance">Free preview. No purchase necessary.</span></span>`;
  }
  function productRoomScale() {
    const [width] = String(state.size).split(/[×x]/).map(Number);
    const specs = variantFor()?.supplierMappingVerified === true ? variantFor()?.productSpecifications : null;
    const frameWidth = Number.isFinite(specs?.frameWidthInches) && specs.frameWidthInches > 0 ? specs.frameWidthInches : 0.75;
    const printWidth = Number.isFinite(width) && width > 0 ? width : 12;
    const outerWidth = printWidth + 2 * frameWidth;
    // The room is 80 inches wide; the console is 60 inches wide (75% of the scene). Keep
    // furniture fixed while scaling the selected print and its frame together.
    return `--room-print-width:${outerWidth / 80 * 100}%;--room-frame-padding:${frameWidth / outerWidth * 100}%;`;
  }
  function productRoomFurniture() {
    return '<div class="gc-product-floor"></div><div class="gc-room-sideboard"><span class="gc-room-vase"></span><span class="gc-room-books"></span></div>';
  }
  function productViewButtons(frames, active, roomPreview = '', frameDetail = frames) {
    return `<div class="gc-product-thumbnails" role="group" aria-label="Product images">${[['artwork','The artwork','View artwork close up'],['room','In your home','View artwork in a room'],['frame','Frame detail','View selected frame visualization']].map(([view,label,aria]) => `<button type="button" data-product-view="${view}" aria-label="${aria}" aria-pressed="${active===view}"><span class="gc-thumb-${view}">${view === 'room' && roomPreview ? roomPreview : view === 'frame' ? frameDetail : frames}</span><span>${label}</span></button>`).join('')}</div>`;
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
      const roomStyle = productRoomScale();
      // Frame detail always shows the 18 × 24 frame so it doesn't jump around when the size changes.
      const frameDetailVisual = visual.outerHTML.replace(/\bsize-(small|medium|large)\b/, 'size-large');
      const roomPreview = `<span class="gc-room-thumbnail" style="${roomStyle}" aria-hidden="true"><span class="gc-product-wall"></span>${productRoomFurniture()}<span class="gc-product-print">${visual.outerHTML}</span></span>`;
      gallery.innerHTML = `<div class="gc-product-scene gc-home-scale-scene" data-product-scene="${esc(pdpImageView)}" style="${roomStyle}"><div class="gc-product-wall"></div>${productRoomFurniture()}<div class="gc-product-print">${pdpImageView === 'frame' ? frameDetailVisual : visual.outerHTML}<span class="gc-room-size">${esc(state.size)} inches</span></div><span class="gc-scene-note">${visual.classList.contains('artwork-frame-pending') ? 'Awaiting your artwork' : artworkReady && !sandboxMode() ? 'Your personalized artwork' : 'Design example'}</span><span class="gc-console-measure">60-inch console</span></div><p class="gc-room-scale-note" ${pdpImageView === 'room' ? '' : 'hidden'}>Shown above a 60-inch console. Approximate scale; selected print size excludes the frame.</p>${productViewButtons(visual.outerHTML, pdpImageView, roomPreview, frameDetailVisual)}`;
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
    if (state.pet) {
      const petSummary = panel.querySelector('.mini-pet');
      if (petSummary) {
        petSummary.classList.add('gc-saved-pet');
        if (upload) {
          upload.className = 'link gc-change-photo';
          upload.textContent = 'Change photo';
          petSummary.append(upload);
        }
      }
    }
    if (upload && !state.pet) {
      upload.className = 'gc-product-upload';
      upload.innerHTML = productUploadTile();
    }
    const reassurance = panel.querySelector(':scope > .small');
    if (reassurance) {
      if (upload && !state.pet) reassurance.remove();
      else reassurance.textContent = 'Free preview before you purchase.';
    }
    config.querySelector('.gc-eyebrow')?.remove();
    config.querySelector('h2')?.remove();
    const sizeLabel = config.querySelector('.label');
    if (sizeLabel) sizeLabel.textContent = 'Size (inches)';
    const sizeNote = config.querySelector('.size-note');
    if (sizeNote) info.querySelector('.product-details')?.before(sizeNote);
    const preview = panel.querySelector('[data-preview-design], [data-retry-art]');
    if (preview) {
      preview.textContent = preview.hasAttribute('data-retry-art') ? 'Retry my preview →' : 'Create my framed preview →';
      preview.classList.add('primary','full');
      // Keep the manual fallback and retry beside the configuration controls.
      config.querySelector('#add')?.before(preview);
    }
    const artworkPending = ['queued', 'running', 'processing'].includes(currentArtwork(state.current.id)?.generation_status);
    if (state.pet && !artworkReady && !creationProgress && artworkPending) {
      // The preview is already being made: say so instead of flashing "Choose your frame".
      panel.querySelector('h2').textContent = 'Your artwork is on its way';
      panel.insertAdjacentHTML('beforeend', '<p class="small">We\u2019re creating your preview now. Choose your size and frame below while you wait.</p>');
    } else if (state.pet && !artworkReady && !creationProgress) {
      panel.querySelector('h2').textContent = 'Choose your frame';
      panel.insertAdjacentHTML('beforeend', '<p class="small">Your free preview starts automatically. Pick any frame to see your pet in it.</p>');
      if (!currentArtwork(state.current.id) && !previewFrameSelected(state.current.id)) {
        config.querySelectorAll('[data-frame]').forEach(button => {
          button.classList.remove('selected');
          button.setAttribute('aria-pressed', 'false');
        });
        if (preview) preview.disabled = true;
      }
    }
    // The upload tile itself opens the preview dialog; avoid a duplicate CTA.
    const add = config.querySelector('#add');
    if (add && (!artworkReady || creationProgress?.designId === state.current.id)) {
      add.hidden = false;
      add.textContent = creationProgress || ['queued','running','processing'].includes(currentArtwork(state.current.id)?.generation_status) ? 'Creating your artwork…' : 'Preview your artwork to add to bag';
    }
    if (creationProgress?.designId === state.current.id) {
      panel.innerHTML = `<h2>${creationProgress.error ? 'Your preview needs another try' : 'Your artwork is on its way'}</h2><p ${creationProgress.error ? 'role="alert"' : 'role="status"'}>${esc(creationProgress.error || creationProgress.message)}</p>${creationProgress.error ? '<button type="button" class="primary full" data-resume-creation>Try again</button><button type="button" class="link" data-upload>Choose another photo</button>' : '<p class="small">Make it yours below. Your preview will appear here automatically.</p>'}`;
    }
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
    if (!ARTWORK_MANAGEMENT_ENABLED) return '';
    const versions = snapshot.artworks.filter(artwork => artwork.pet_photo_id === currentPhoto()?.id && artwork.design_id === designId && matchesCurrentDesign(artwork));
    const artwork = currentArtwork(designId);
    const readyVersions = versions.filter(item => item.generation_status === 'ready');
    const pending = versions.filter(item => ['queued','running','processing'].includes(item.generation_status));
    return `<div class="artwork-version-controls">${readyVersions.length ? `<label for="artworkVersion">Artwork version</label><select id="artworkVersion">${readyVersions.map(item => `<option value="${esc(item.id)}" ${item.id === artwork?.id ? 'selected' : ''}>${esc(versionLabel(item))}</option>`).join('')}</select>${artwork?.generation_status === 'ready' ? favoriteButton(artwork) : ''}` : ''}${artwork?.generation_status === 'ready' && approvedDesign(designId) ? `<button class="outline" data-regenerate="${esc(artwork.id)}" ${pending.length || regenerationRequests.get(artwork.id)?.busy ? 'disabled' : ''}>Regenerate artwork</button>` : ''}${pending.map(item => `<p class="gallery-status" role="status">${esc(versionLabel(item))}: ${esc(versionStatus(item))}</p>`).join('')}${versions.filter(item => item.generation_status === 'failed').map(item => `<p class="gallery-status" role="status">${esc(versionLabel(item))}: ${esc(versionStatus(item))}</p>`).join('')}</div>`;
  }
  render = function () {
    protectPrivateIndexing();
    const previousDetails = document.querySelector('.detail-info .product-details');
    const openSections = previousDetails?.dataset.product === state.current?.id && state.page === 'detail'
      ? [...previousDetails.querySelectorAll('details[open]')].map(section => section.dataset.productSection) : [];
    if (!ARTWORK_MANAGEMENT_ENABLED) favoriteOnly = false;
    if (!ARTWORK_SETS_ENABLED && state.page === 'set') {
      state.page = 'home';
      pdpAnchor = ''; pdpFormat = ''; curatedCategory = ''; curatedIds = [];
      setArtworkIds.clear(); builderOpen = false;
    }
    // Sample images also use expiring signed URLs. Replacing their decoded
    // nodes during background refreshes can blank the frame under the pointer.
    const sampleKey = image => {
      const url = new URL(image.getAttribute('src'), location.href);
      if (url.pathname.startsWith('/storage/v1/object/sign/')) url.search = '';
      // Local cover recovery does not change the underlying artwork identity.
      if (url.origin === location.origin && url.pathname.startsWith('/artwork/')) url.searchParams.delete('gc-image-retry');
      return JSON.stringify([url.href, image.alt, image.className, image.getAttribute('style')]);
    };
    const loadedSamples = new Map();
    document.querySelectorAll('#app .stage img:not([data-generated-preview])').forEach(image => {
      // Keep requests in flight too. Rebuilding them on every refresh can
      // repeatedly cancel a slow image before it ever gets decoded.
      if (image.complete && !image.naturalWidth) return;
      const key = sampleKey(image);
      if (!loadedSamples.has(key)) loadedSamples.set(key, []);
      loadedSamples.get(key).push(image);
    });
    // Polling and signed-URL renewal must not throw away already decoded pixels.
    // Retain only the exact artwork version; a changed selection gets a new image.
    const loadedPreviews = new Map();
    document.querySelectorAll('#app .generated-artwork-image[data-preview-key]').forEach(holder => {
      const image = holder.querySelector('img');
      if (!image || (image.complete && !image.naturalWidth)) return;
      const key = holder.dataset.previewKey;
      if (!loadedPreviews.has(key)) loadedPreviews.set(key, []);
      loadedPreviews.get(key).push(holder);
    });
    if (state.page === 'detail' && state.current) {
      const designId = state.current.id;
      // Only this design's explicit upload or existing artwork may restore its tile.
      const versions = snapshot.artworks.filter(item => item.design_id === designId && item.id !== studyExampleArtworkId && matchesCurrentDesign(item));
      const artwork = versions.find(item => item.id === selectedArtworkIds[designId]) || versions.find(item => item.generation_status === 'ready') || versions[0];
      // Study is a public-example landing page. Historical artwork alone is
      // not a new upload; only an explicit upload/gallery choice may fill it.
      const photoId = Object.hasOwn(designPhotoIds, designId) ? designPhotoIds[designId] : designId === 'sketchbook-1' ? null : artwork?.pet_photo_id;
      const photo = snapshot.photos.find(item => item.id === photoId);
      if (photo) designPhotoIds[designId] = photo.id;
      if (photo) selectedPhotoIds[photo.pet_id] = photo.id;
      state.pet = photo ? petView(photo.pet_id, photo.pet_photo_id) : null;
      if (photo && previewFrames.has(`${photo.id}:${designId}`)) {
        state.frame = previewFrames.get(`${photo.id}:${designId}`);
      }
    }
    if (state.pet || ['gallery','set','order'].includes(state.page)) window.goodcompanyAnalytics?.sensitive();
    if (state.pet) state.pet = petView(state.pet.id);
    if (state.page === 'order' && orderView) { $('#app').innerHTML = orderView; renderCart(); }
    else if (state.page === 'create') { $('#app').innerHTML = creationView(); renderCart(); }
    else if (state.page === 'set') { $('#app').innerHTML = setView(); renderCart(); }
    else if (state.page === 'gallery') {
      $('#app').innerHTML = galleryView();
      if (!ARTWORK_MANAGEMENT_ENABLED) $('.tabs [data-gallery-filter]')?.closest('.tabs')?.remove();
      if (ARTWORK_SETS_ENABLED) {
        $('.gallery-set-bar')?.replaceWith(Object.assign(document.createElement('div'), { innerHTML: builderOpen
          ? `<button class="link" data-close-builder>← Back to my artwork</button>${setBuilder()}`
          : '<aside class="gallery-duo-intro"><div><h2>Make it a pair</h2><p class="small">Two favorite styles, two pets, or a matching pair for your wall. Build a Duo when you’re ready.</p></div><button class="outline" data-open-builder>Build a Duo</button></aside>' }));
      } else {
        $('.gallery-set-bar')?.remove();
        document.querySelectorAll('.gallery-set-choice').forEach(element => element.remove());
      }
      if (ARTWORK_SETS_ENABLED && !builderOpen) document.querySelectorAll('.gallery-set-choice').forEach(element => element.remove());
      else if (ARTWORK_SETS_ENABLED && curatedCategory) {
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
      if (state.page === 'shop') {
        const petbarElement = $('.petbar');
        if (petbarElement) {
          if (state.cat === 'All') {
            // The header catalog entry starts with products, not gallery setup.
            // Keep the saved pet in state for previews and the dedicated gallery.
            const section = $('#app > .section');
            const firstProducts = section?.querySelector(':scope > .grouphead, :scope > .products');
            if (firstProducts) {
              while (section.firstElementChild !== firstProducts) section.firstElementChild.remove();
            }
          }
          const subtitle = petbarElement.querySelector('.small');
          if (subtitle) subtitle.textContent = state.pet ? 'Choose a design to preview with your saved photo.' : 'Choose a design, then upload your pet to preview it.';
          if (!state.pet) petbarElement.remove();
        }
      }
      if (state.page === 'detail' && !state.pet && !approvedDesign(state.current.id)) {
        const uploadButton = $('.detail-info [data-upload]');
        if (uploadButton) {
          uploadButton.textContent = 'Upload photo';
        }
      }
      if (state.pet && state.page === 'detail') {
        const photoOnly = !state.pet.art?.[state.current.id];
        const petCaption = $('.mini-pet .small');
        if (petCaption) {
          petCaption.textContent = 'Your generated artwork';
          petCaption.hidden = photoOnly;
        }
        $('.mini-pet')?.insertAdjacentHTML('afterend', versionControls(state.current.id));
        const artwork = currentArtwork(state.current.id);
        if (artwork?.generation_status !== 'ready' && generationAvailable()) {
          $('.mini-pet')?.insertAdjacentHTML('afterend', `<p class="gallery-status" role="status">${esc(artworkStatus(state.current.id))}</p>${approvedDesign(state.current.id) ? generationButton(state.current.id) : ''}`);
        }
      }
      if (state.page === 'detail') {
        enhanceDetail();
        document.querySelectorAll('.detail-info .product-details details').forEach(section => { section.open = openSections.includes(section.dataset.productSection); });
        const uploadButton = $('.detail-info [data-upload]');
        if (uploadButton && !uploadButton.classList.contains('gc-product-upload') && !state.pet && approvedDesign(state.current.id)) uploadButton.textContent = generationAvailable() ? 'Upload photo & preview →' : 'Save pet photo';
      }
    }
    document.querySelectorAll('#app .generated-artwork-image[data-preview-key]').forEach(holder => {
      const previous = loadedPreviews.get(holder.dataset.previewKey)?.shift();
      if (previous) {
        const image = previous.querySelector('img');
        const decoded = image.complete && image.naturalWidth > 0;
        // Signed URLs may change while a request is pending. Retain actual
        // pixels, not an outdated request that prevents a renewed URL loading.
        if (decoded || image.src === holder.querySelector('img')?.src) {
          if (decoded) previous.classList.add('is-loaded');
          holder.replaceWith(previous);
        }
      }
    });
    document.querySelectorAll('#app .stage img:not([data-generated-preview])').forEach(image => {
      const previous = loadedSamples.get(sampleKey(image))?.shift();
      if (previous) image.replaceWith(previous);
    });
    if (!generationAvailable()) {
      document.querySelectorAll('[data-upload]').forEach(button => { button.title = 'Upload and save a private photo without AI artwork'; });
    }
    if (state.page === 'shop') {
      if (state.cat === 'All') {
        // The header catalog entry starts with products, not gallery setup.
        // Keep the saved pet in state for previews and the dedicated gallery.
        const section = $('#app > .section');
        const firstProducts = section?.querySelector(':scope > .grouphead, :scope > .products');
        if (firstProducts) {
          while (section.firstElementChild !== firstProducts) section.firstElementChild.remove();
        }
      }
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
        if (!ARTWORK_SETS_ENABLED) { element.remove(); return; }
        const bundle = approvedBundle(3);
        element.innerHTML = `<div><strong>Better together.</strong> ${bundle ? `Three ${esc(state.size)} pieces for ${cartMoney(bundle.priceCents)} with ${esc(frameLabel(state.frame))}.` : 'Mix designs and pets in a Duo or Gallery set. Approved pricing appears when available.'}</div><button class="link" data-open-builder>Build your set →</button>`;
      });
    }
    if (sandboxMode()) $('#app').insertAdjacentHTML('afterbegin', `<div class="sandbox-banner" role="status">${snapshot.sandbox?.arteloTestOrders ? 'Stripe sandbox · personalized PDF → Artelo Ignored test order · no real printing or shipping' : 'Stripe sandbox mode · test payments only · no printing or shipping'}</div>`);
    const setsNav = document.querySelector('header nav [data-gallery-sets]');
    if (setsNav) setsNav.hidden = !curatedFormats.some(visibleFormat);
    optimizeDisplayImages($('#app'));
    rememberView();
    window.lucide?.createIcons();
  };
  priceInfo = function () {
    return { subtotal: (canonicalCart?.subtotalCents || 0) / 100, discount: (canonicalCart?.discountCents || 0) / 100, total: (canonicalCart?.totalCents || 0) / 100 };
  };
  cartRows = function (edit) {
    return state.cart.map((item, index) => {
      const preview = item.previewUrl ? stage(item.p, item.pet, item.frame) : '<div class="cart-preview-missing" role="img" aria-label="Saved artwork preview unavailable">Preview unavailable</div>';
      const pending = item.id.startsWith('pending-');
      const disabled = !item.available || !verifiedVariant(variantFor(item.size, item.frame)) || pending || ownershipPending || pendingOperations.some(operation => operation.uncertain);
      const sizes = sortSizes([item.size, ...configuredSizes()]);
      const frames = Object.fromEntries([...new Set([item.frame, ...configuredFrames()])].map(frame => [frame, frameLabel(frame)]));
      return `<div class="cartitem" data-cart-item="${esc(item.id)}">${preview}<div><div class="row"><span>${esc(item.p.name)}</span><span>${pending ? 'Saving selection…' : cartMoney(item.unitPriceCents * item.qty)}</span></div><div class="small">${esc(item.pet.name || 'Your pet')} · ${esc(item.p.cat)}</div>${!item.available ? '<p class="cart-unavailable" role="status">This saved artwork is unavailable. Remove it before checkout.</p>' : ''}${item.digitalAddon ? '<div class="small">Digital artwork included</div>' : ''}${edit ? `<div class="cart-options"><label>Size<select data-cart-field="size" data-item-id="${esc(item.id)}" ${disabled ? 'disabled' : ''}>${sizes.map(size => `<option ${size === item.size ? 'selected' : ''}>${esc(size)}</option>`).join('')}</select></label><label>Frame<select data-cart-field="frame" data-item-id="${esc(item.id)}" ${disabled ? 'disabled' : ''}>${Object.entries(frames).map(([value, label]) => `<option value="${esc(value)}" ${value === item.frame ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label></div><div class="qty"><button data-qty="${index},-1" aria-label="Decrease quantity" ${item.qty <= 1 || disabled ? 'disabled' : ''}>−</button><span aria-live="polite">${item.qty}</span><button data-qty="${index},1" aria-label="Increase quantity" ${item.qty >= 99 || disabled ? 'disabled' : ''}>+</button><button data-remove="${index}" class="link" ${pending ? 'disabled' : ''}>Remove</button></div>` : `<div class="small">${esc(item.size)} · ${esc(frameLabels[item.frame] || item.frame)} · Qty ${item.qty}</div>`}</div></div>`;
    }).join('');
  };
  renderCart = function () {
    const purchaseShipping = document.querySelector('[data-purchase-shipping]');
    if (purchaseShipping) purchaseShipping.textContent = purchaseShippingCopy();
    if (cartLoading) {
      $('#bag').textContent = cartRetrying ? 'Bag' : 'Bag (loading…)';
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
        const configurations = sortSizes((catalog().variants || []).map((variant, index) => ({ variant, index })).filter(({ variant }) => verifiedVariant(variant)).map(({variant,index}) => sizeLabel(variant)).filter(size => typeof size === 'string')).map(size => {
          const index = (catalog().variants || []).findIndex(variant => sizeLabel(variant) === size);
          return { variant: (catalog().variants || {})[index], index };
        });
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
    const suggestions = ARTWORK_SETS_ENABLED ? (canonicalCart.bundleSuggestions || []).filter(suggestion => [2, 3].includes(suggestion.quantity) && [suggestion.priceCents, suggestion.savingsCents, suggestion.additionalCents].every(centsValid)) : [];
    $('#cartBottom').innerHTML = state.cart.length ? `<div class="commerce-totals"><div class="totalrow"><span>Subtotal</span><span>${cartMoney(canonicalCart.subtotalCents)}</span></div>${canonicalCart.discountCents ? `<div class="totalrow"><span>${ARTWORK_SETS_ENABLED ? 'Set savings' : 'Savings'}</span><span>−${cartMoney(canonicalCart.discountCents)}</span></div>` : ''}<div class="totalrow"><span>Shipping estimate</span><span>${shippingVerified ? canonicalCart.shippingCents === 0 ? 'Free' : cartMoney(canonicalCart.shippingCents) : 'Awaiting verification'}</span></div><div class="totalrow"><span>Tax</span><span>Calculated at Stripe Checkout</span></div><div class="totalrow"><strong>Estimated total before tax</strong><strong>${shippingVerified && centsValid(canonicalCart.estimatedTotalCents) ? cartMoney(canonicalCart.estimatedTotalCents) : 'Pending shipping'}</strong></div></div>${shippingVerified && centsValid(canonicalCart.freeShippingRemainingCents) ? `<p class="small" role="status">${canonicalCart.freeShippingRemainingCents > 0 ? `${cartMoney(canonicalCart.freeShippingRemainingCents)} more after discounts to qualify for free shipping.` : 'Your bag qualifies for verified free shipping.'}</p>` : ''}${suggestions.length ? `<aside class="commerce-suggestions"><h3>Better together</h3>${suggestions.map(suggestion => `<p>${suggestion.quantity} pieces · ${cartMoney(suggestion.priceCents)} · Save ${cartMoney(suggestion.savingsCents)} · ${cartMoney(suggestion.additionalCents)} additional · ${esc(suggestion.size)} · ${esc(suggestion.frameTier)}</p>`).join('')}<button class="link" data-open-builder data-cart-upsell>Explore a set — keep your existing bag</button></aside>` : ''}<button class="primary full" id="goCheckout">Continue to Stripe Checkout →</button><p class="small">Secure hosted checkout. Shipping details and applicable tax are handled at Stripe; no card details are entered here.</p>` : '';
    const remaining = canonicalCart.freeShippingRemainingCents;
    const threshold = catalog().settings?.freeShippingThresholdCents;
    if (state.cart.length && shippingVerified && centsValid(remaining) && centsValid(threshold) && threshold > 0) {
      const progress = Math.max(0, Math.min(threshold, threshold - remaining));
      const message = remaining > 0 ? `Add ${cartMoney(remaining)} to unlock Free Shipping` : 'Free Shipping unlocked!';
      $('#cartBottom').insertAdjacentHTML('afterbegin', `<div class="gc-shipping-progress"><p role="status" aria-live="polite"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M3 5h11v12H3zM14 9h4l3 4v4h-7"/><circle cx="7" cy="18" r="2"/><circle cx="18" cy="18" r="2"/></svg><span>${esc(message)}</span></p><progress max="${threshold}" value="${progress}" aria-label="Progress toward free shipping" aria-valuetext="${esc(message)}"></progress></div>`);
    }
    const notices = canonicalCart?.notices || [];
    if (notices.length) $('#cartBottom').insertAdjacentHTML('afterbegin', `<div class="cart-notices" role="status">${notices.map(notice => `<p>${esc(notice.message || (notice.code === 'price_changed' ? 'A price or discount has changed. Your bag shows the current price.' : notice.code === 'preview_unavailable' ? 'A saved preview is temporarily unavailable.' : 'Review your saved selections before checkout.'))}</p>`).join('')}</div>`);
    if (cartError) $('#cartBottom').insertAdjacentHTML('afterbegin', `<p class="cart-unavailable" role="alert">${esc(cartError.message)} <button class="link" data-cart-refresh>${pendingOperations.some(operation => operation.uncertain) ? 'Retry saving bag' : 'Retry loading bag'}</button></p>`);
    if (pendingOperations.length) $('#cartBottom').insertAdjacentHTML('afterbegin', '<p class="small" role="status">Saving your bag…</p>');
    const checkout = $('#goCheckout');
    if (sandboxMode()) {
      $('#cartBottom').insertAdjacentHTML('afterbegin', `<p class="sandbox-banner" role="status">${snapshot.sandbox?.arteloTestOrders ? 'TEST BAG — sandbox payment → Artelo Ignored test order. No real manufacturing or shipping.' : 'TEST BAG — simulated payment only. No real order or fulfillment.'}</p>`);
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
      const artwork = currentArtwork(state.current?.id);
      if (snapshot.sandbox?.arteloTestOrders && (artwork?.generation_status !== 'ready' || !artwork.artworkVersionId)) return toast('Finish your personalized artwork before adding it to the Artelo test bag.');
      addBusy = true;
      try {
        const task = enqueue({ type: 'add', item: { photoId: photo.id, productId: state.current.id,
          ...(snapshot.sandbox?.arteloTestOrders ? { artworkId: artwork.id, artworkVersionId: artwork.artworkVersionId } : {}),
          size: state.size, frame: state.frame, quantity: 1, digitalAddon: digitalSelections.get(state.current.id) === true },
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
      const task = enqueue({ type: 'add', item: { artworkId: artwork.id, ...(artwork.artworkVersionId ? { artworkVersionId: artwork.artworkVersionId } : {}), size: state.size, frame: state.frame, quantity: 1, digitalAddon: digitalSelections.get(state.current.id) === true },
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
      // Arriving on a design page (reload, shared link) with a saved photo but no artwork yet:
      // start the free preview instead of leaving an empty frame. Existing or failed artwork is never regenerated.
      if (initial && state.page === 'detail' && state.current && currentPhoto()) {
        void requestSelectedPreview(state.current.id).catch(error => toast(error.message));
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
      // Keep retrying quietly in the background; the shopper never has to act.
      if (cartLoading) scheduleCartRecovery();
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
    $('#drop').innerHTML = '<span class="drop-icon"><i data-lucide="image-plus" aria-hidden="true"></i></span><button class="primary" id="choosePhoto" type="button">Choose a photo</button><span class="drop-or">or drag and drop here</span><span class="drop-formats">JPG, PNG, WebP, HEIC, HEIF &middot; Up to 20 MB</span>';
    window.lucide?.createIcons();
    $('#drop').classList.remove('has-photo');
    $('#generate').disabled = true; $('#generate').hidden = true;
    $('#uploadAdded').hidden = true;
    $('.upload-tip').hidden = false;
    $('#uploadStatus').classList.add('sr-only');
    $('#uploadStatus').textContent = '';
    $('#uploadError').textContent = '';
    $('#uploadWarning').textContent = '';
    $('#file').value = '';
  }
  upload = function () {
    if (uploadBusy) return;
    window.goodcompanyAnalytics?.sensitive();
    previousFocus = document.activeElement;
    modalContext = { page: state.page, current: state.current, size: state.size, frame: state.frame, cat: state.cat };
    pendingFile = null;
    $('#uploadInner').classList.add('upload-modal', 'upload-simple');
    $('#uploadInner').setAttribute('role', 'dialog');
    $('#uploadInner').setAttribute('aria-modal', 'true');
    $('#uploadInner').setAttribute('aria-labelledby', 'uploadTitle');
    $('#uploadInner').innerHTML = `<button class="close" data-close="upload" aria-label="Close upload">&#215;</button><h2 id="uploadTitle">Upload your pet</h2><p class="upload-lede">One photo is all you need to personalize any of our designs.</p><div class="drop" id="drop"></div><input type="file" id="file" accept=".jpg,.jpeg,.png,.webp,.heic,.heif,image/jpeg,image/png,image/webp,image/heic,image/heif" hidden><div class="upload-added" id="uploadAdded" hidden><span class="upload-added-label"><i data-lucide="circle-check" aria-hidden="true"></i>Photo added</span><span class="upload-added-actions"><button class="link" id="changePhoto" type="button">Change photo</button><button class="link" id="removePhoto" type="button">Remove</button></span></div><p class="upload-tip"><i data-lucide="info" aria-hidden="true"></i><span>Use a clear, well-lit photo of one pet with their face visible.</span></p><button class="primary full" id="generate" disabled hidden>Save photo</button><div class="upload-status sr-only" id="uploadStatus" role="status" aria-live="polite"></div><div class="upload-warning" id="uploadWarning"></div><div class="error" id="uploadError" role="alert"></div><p class="upload-privacy"><i data-lucide="lock" aria-hidden="true"></i><span>Your photo is private. No purchase necessary.</span></p>`;
    if (modalContext.page === 'set') {
      $('#uploadTitle').textContent = 'Personalize your gallery set';
      $('#uploadInner > p').textContent = 'Upload one photo to preview all ' + setQuantity + ' designs in your set.';
      $('#generate').textContent = 'Preview my gallery set';
    } else if (modalContext.page !== 'detail') {
      $('#generate').textContent = 'Choose artwork →';
    } else {
      $('#generate').textContent = 'Create preview →';
    }
    if (!generationAvailable() || (modalContext.page === 'detail' && !approvedDesign(modalContext.current.id))) {
      $('#generate').textContent = 'Save photo';
    }
    $('#generate').dataset.label = $('#generate').textContent;
    resetFile(); open('upload'); $('#choosePhoto').focus();
    const drop = $('#drop');
    drop.ondragover = event => { event.preventDefault(); drop.classList.add('drag'); };
    drop.ondragleave = () => drop.classList.remove('drag');
    drop.ondrop = event => { event.preventDefault(); drop.classList.remove('drag'); void chooseFile(event.dataTransfer.files[0]); };
    $('#file').onchange = event => void chooseFile(event.target.files[0]);
    drop.onclick = event => { if (!uploadBusy && event.target.closest('#choosePhoto')) $('#file').click(); };
    $('#changePhoto').onclick = () => { if (!uploadBusy) $('#file').click(); };
    $('#removePhoto').onclick = () => { if (!uploadBusy) { resetFile(); $('#choosePhoto').focus(); } };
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
    $('#drop').classList.add('has-photo');
    $('#drop img').onerror = () => { $('#drop').innerHTML = `<strong>${esc(file.name)}</strong><div class="small">Photo selected</div>`; };
    $('#uploadAdded').hidden = false;
    $('.upload-tip').hidden = true;
    $('#generate').textContent = $('#generate').dataset.label;
    $('#generate').disabled = false; $('#generate').hidden = false;
    $('#generate').focus();
    $('#uploadStatus').textContent = 'Photo added';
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
      if (pendingFile === file) $('#uploadStatus').textContent = 'Photo added';
    }
  }
  generate = async function () {
    if (!pendingFile || uploadBusy) return;
    uploadBusy = true;
    $('#generate').disabled = true;
    $('#uploadError').textContent = '';
    // The button itself shows progress; the status line stays screen-reader-only.
    $('#generate').classList.add('is-loading');
    $('#generate').setAttribute('aria-busy', 'true');
    $('#generate').innerHTML = '<span class="btn-spinner" aria-hidden="true"></span><span class="sr-only">Saving your photo</span>';
    $('#changePhoto').disabled = true; $('#removePhoto').disabled = true;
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
          pendingFile.uploadReceipt ||= await api('/uploads', { size: pendingFile.size, mimeType, petName: ($('#petName')?.value || '').trim() });
          const receipt = pendingFile.uploadReceipt;
          if (!receipt.uploaded) {
            const response = await fetch(receipt.uploadUrl, { method: 'PUT', headers: { 'content-type': mimeType, 'x-upsert': 'false' }, body: pendingFile });
            if (!response.ok) throw new Error('Photo upload failed. Please try again.');
            receipt.uploaded = true;
          }
          $('#uploadStatus').textContent = 'Processing photo';
          photo = await api('/uploads/complete', { uploadId: receipt.uploadId });
        } else {
          photo = await api(`/photos?name=${encodeURIComponent(($('#petName')?.value || '').trim())}`, pendingFile);
        }
        pendingFile.photoId = photo.photoId;
        $('#uploadStatus').textContent = 'Processing photo';
      }
      // Save the photo first; selecting artwork and then a frame starts its preview.
      await refresh();
      const photo = snapshot.photos.find(item => item.id === pendingFile.photoId);
      if (photo) { selectedPhotoIds[photo.pet_id] = photo.id; state.pet = petView(photo.pet_id); }
      Object.assign(state, modalContext);
      if (photo && modalContext.page === 'detail') designPhotoIds[modalContext.current.id] = photo.id;
      if (['home','create'].includes(modalContext.page)) {
        close('upload'); navigateCreation('create');
        toast('Photo saved. Choose your artwork and frame.');
        return;
      }
      if (!['detail','set','shop'].includes(modalContext.page)) state.page = 'gallery';
      close('upload'); render();
      if (state.page === 'set' && photo) await requestCuratedPreviews(photo.id);
      if (state.page === 'gallery') void track('gallery_viewed');
      if (state.page === 'detail' && photo) await requestSelectedPreview(state.current.id).catch(error => toast(error.message));
      if (!['detail', 'set'].includes(state.page)) toast('Your photo is saved. Choose your artwork to create your preview.');
    } catch (error) {
      $('#uploadError').textContent = error.message || "Your photo couldn't be uploaded. Please try again.";
      $('#uploadStatus').classList.remove('sr-only');
      $('#uploadStatus').textContent = error.code === 'generation_limit_reached' ? 'Generation limit reached' : 'Upload failed';
      // Offer a retry for the same photo; "Change photo" and "Remove" stay available too.
      $('#generate').textContent = 'Try again';
    } finally {
      uploadBusy = false;
      if ($('#generate')) {
        $('#generate').disabled = false;
        $('#generate').classList.remove('is-loading');
        $('#generate').removeAttribute('aria-busy');
        // A successful save closes the modal; restore the label if it is still there.
        if ($('#generate').querySelector('.btn-spinner')) $('#generate').textContent = $('#generate').dataset.label || 'Choose artwork →';
      }
      if ($('#changePhoto')) $('#changePhoto').disabled = false;
      if ($('#removePhoto')) $('#removePhoto').disabled = false;
    }
  };

  document.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.frame && state.page === 'detail' && state.pet) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (button.disabled || ownershipPending || !configuredFrames().includes(button.dataset.frame)) return;
      state.frame = button.dataset.frame;
      previewFrames.set(previewFrameKey(state.current.id), state.frame);
      render(); void track('frame_selected');
      try { await requestSelectedPreview(state.current.id); }
      catch (error) { toast(error.message); }
      return;
    }
    // Replace the legacy in-memory cart controls before their bubbling handler
    // runs. Prices and shipping must come from the saved, revisioned cart.
    if (button.matches('[data-qty], [data-remove]')) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (button.disabled || ownershipPending || pendingOperations.some(operation => operation.uncertain)) return;
      const item = state.cart.find(candidate => candidate.id === button.closest('[data-cart-item]')?.dataset.cartItem);
      if (!item || item.id.startsWith('pending-')) return;
      try {
        if (button.hasAttribute('data-remove')) await enqueue({ type: 'remove', itemId: item.id });

        else {
          const delta = Number(button.dataset.qty.split(',')[1]);

          if (![-1, 1].includes(delta) || !item.available || !verifiedVariant(variantFor(item.size, item.frame))
            || item.qty + delta < 1 || item.qty + delta > 99) return;
          await enqueue({ type: 'update', itemId: item.id, item: {}, delta });
        }
      } catch (error) { toast(error.message); }
      return;
    }
    if (button.hasAttribute('data-product-view')) {
      event.preventDefault(); event.stopImmediatePropagation();
      const view = button.dataset.productView;
      const gallery = button.closest('.gc-product-gallery');
      if (!gallery || !['artwork', 'room', 'frame'].includes(view)) return;
      pdpImageView = view;
      gallery.querySelector(':scope > .gc-product-scene')?.setAttribute('data-product-scene', view);
      gallery.querySelectorAll('[data-product-view]').forEach(item => item.setAttribute('aria-pressed', String(item.dataset.productView === view)));
      const note = gallery.querySelector('.gc-room-scale-note');
      if (note) note.hidden = view !== 'room';
      return;
    }
    if (!ARTWORK_MANAGEMENT_ENABLED && button.matches('[data-regenerate], [data-favorite], [data-gallery-filter="favorites"]')) return;
    if (!ARTWORK_SETS_ENABLED && button.matches('[data-pdp-format], [data-curated-set], [data-preview-set], [data-open-builder], [data-close-builder], [data-unset-artwork], [data-add-set], [data-gallery-sets]')) return;
    if (button.hasAttribute('data-upload')) { window.goodcompanyAnalytics?.sensitive(); void track('homepage_cta_clicked'); }
    if (button.hasAttribute('data-shop')) { void track('collection_viewed'); void track('art_style_selected'); }
    if (button.dataset.product) void track('design_selected');
    try {
      if (button.hasAttribute('data-home')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        window.goodcompanyStripe?.cancelOrderView?.();
        orderView = null;
        state.page = 'home';
        state.current = null;
        const url = new URL(location.href);
        for (const key of ['order', 'checkout', 'session_id', 'collection', 'product', 'create']) url.searchParams.delete(key);
        url.hash = '';
        history.replaceState(history.state, '', url);
        close('cart');
        close('upload');
        render();
        window.scrollTo(0, 0);
        return;
      }
      if (button.hasAttribute('data-start-shopping')) {
        creationFilter = 'All';
        upload();
        void track('homepage_cta_clicked');
      }
      else if (button.hasAttribute('data-create-filter')) {
        creationFilter = button.dataset.createFilter;
        render();
        [...document.querySelectorAll('[data-create-filter]')].find(item => item.dataset.createFilter === creationFilter)?.focus({ preventScroll: true });
        void track('art_style_selected');
      }
      else if (button.dataset.createPreview) {
        if (uploadBusy) return;
        const product = products.find(item => item.id === button.dataset.createPreview);
        if (!product) return;
        const photo = currentPhoto();
        if (photo) {
          designPhotoIds[product.id] = photo.id;
          navigateCreation('detail', product);
          void track('design_selected');
          await requestSelectedPreview(product.id);
          return;
        }
        const previous = { page: state.page, current: state.current, cat: state.cat };
        state.page = 'detail'; state.current = product; state.cat = product.cat;
        upload();
        Object.assign(state, previous);
        void track('design_selected');
      }
      else if (button.hasAttribute('data-personalize') && button.dataset.product) {
        // Personalize always asks for a photo; a saved one is never reused silently.
        if (uploadBusy) return;
        const product = products.find(item => item.id === button.dataset.product);
        if (!product) return;
        event.preventDefault(); event.stopImmediatePropagation();
        const saved = designPhoto(product.id);
        if (saved) {
          // Same design personalized earlier: keep its photo.
          selectedPhotoIds[saved.pet_id] = saved.id;
          designPhotoIds[product.id] = saved.id;
          navigateCreation('detail', product);
          void track('design_selected');
          await requestSelectedPreview(product.id);
          return;
        }
        const previous = { page: state.page, current: state.current, cat: state.cat };
        state.page = 'detail'; state.current = product; state.cat = product.cat;
        upload();
        Object.assign(state, previous);
        void track('design_selected');
      }
      else if (button.dataset.product && currentPhoto() && designPhoto(button.dataset.product)) {
        const product = products.find(item => item.id === button.dataset.product);
        if (!product) return;
        event.preventDefault(); event.stopImmediatePropagation();
        const saved = designPhoto(product.id);
        selectedPhotoIds[saved.pet_id] = saved.id;
        designPhotoIds[product.id] = saved.id;
        navigateCreation('detail', product);
        void track('product_viewed');
        await requestSelectedPreview(product.id);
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
        const definition = curatedFormats.find(set => set.category === category && set.designIds.length === 3);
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
      } else if (button.dataset.selectArtwork) {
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
        await requestSelectedPreview(button.dataset.previewDesign);
      } else if (button.dataset.retryArt) { if (state.page === 'set' && !approvedBundle(setQuantity)) return; button.disabled = true; await api('/retry', { artworkId: button.dataset.retryArt }); await refresh(); }
      else if (button.dataset.favorite) {
        const artwork = snapshot.artworks.find(item => item.id === button.dataset.favorite);
        await api('/favorite', { artworkId: artwork.id, favorite: !artwork.favorite }, 'PUT'); await refresh();
      }
      if (button.dataset.close === 'upload') previousFocus?.focus();
      if (button.dataset.product) void track('product_viewed');
    } catch (error) { button.disabled = false; toast(error.message); }
  }, true);
  document.addEventListener('change', event => {
    const digital = event.target.closest('[data-product-digital]');
    if (digital && state.page === 'detail' && state.current?.id) {
      digitalSelections.set(state.current.id, digital.checked === true);
      // Keep the button total in step with the checkbox without a full re-render.
      const addButton = document.querySelector('#add'), current = variantFor(state.size, state.frame);
      if (addButton && centsValid(current?.priceCents) && /^Add to bag/.test(addButton.textContent)) {
        addButton.textContent = `Add to bag — ${cartMoney(current.priceCents + digitalAddonCents(state.current.id))}`;
      }
      const shipping = document.querySelector('[data-purchase-shipping]');
      if (shipping) shipping.textContent = purchaseShippingCopy();
      return;
    }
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
    if (!ARTWORK_SETS_ENABLED && event.target.matches('[data-set-artwork], #setQuantity, #allSetPets')) return;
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
      if (!ARTWORK_MANAGEMENT_ENABLED) return;
      const artwork = snapshot.artworks.find(item => item.id === event.target.value && item.pet_photo_id === currentPhoto()?.id && item.design_id === state.current?.id && item.generation_status === 'ready');
      selectArtwork(artwork); render(); return;
    }
    if (event.target.id !== 'galleryPet') return;
    try { await api('/active-pet', { petId: event.target.value }, 'PUT'); photoSelectionCleared = false; state.pet = petView(event.target.value); render(); }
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
  if (ARTWORK_MANAGEMENT_ENABLED || ARTWORK_SETS_ENABLED) document.querySelector('.footer .footgrid > div:last-child')?.insertAdjacentHTML('beforeend', '<button data-gallery>My Gallery</button>');
  document.querySelector('.footer [data-shop="Sketchbook"]')?.insertAdjacentHTML('afterend', '<button data-shop="Lifestyle">Lifestyle</button>');
  document.querySelectorAll('.footer [data-shop="Oil"]').forEach(button => button.remove());
  window.lucide?.createIcons();
  try {
    const savedDesignPhotos = JSON.parse(localStorage.getItem('goodcompany-design-photos') || '{}');
    if (savedDesignPhotos && typeof savedDesignPhotos === 'object' && !Array.isArray(savedDesignPhotos)) designPhotoIds = savedDesignPhotos;
    photoSelectionCleared = localStorage.getItem('goodcompany-photo-selection-cleared') === 'true';
    const saved = JSON.parse(localStorage.getItem(viewKey) || 'null');
    if (saved) {
      if (['home','shop','detail','gallery','set','create'].includes(saved.page)) state.page = saved.page;
      if (state.page === 'set') {
        curatedCategory = typeof saved.curatedCategory === 'string' ? saved.curatedCategory : '';
        const definition = curatedFormats.find(set => set.id === saved.pdpFormat && set.designIds.includes(saved.pdpAnchor));
        if (definition && ARTWORK_SETS_ENABLED) { pdpAnchor = saved.pdpAnchor; pdpFormat = definition.id; pdpImageKey = pdpAnchor; }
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
    if (!ARTWORK_SETS_ENABLED && state.page === 'set') {
      state.page = 'home'; pdpAnchor = ''; pdpFormat = ''; curatedCategory = ''; curatedIds = [];
      setArtworkIds.clear(); builderOpen = false;
    }
    // Reset the old auto-restored Study selection once, including other test
    // dogs. The earlier pug-only reset let another saved portrait replace it.
    // New uploads and explicit gallery choices after this release still persist.
    if (localStorage.getItem('goodcompany-study-example-v2') !== 'true') {
      designPhotoIds['sketchbook-1'] = null;
      delete selectedArtworkIds['sketchbook-1'];
      localStorage.setItem('goodcompany-study-example-v2', 'true');
    }
    // Graphite drawings are historical versions, not previews of the new Ink
    // medium. Start this release on its fixed example with a fresh upload tile.
    if (localStorage.getItem('goodcompany-ink-wash-v1') !== 'true') {
      designPhotoIds['sketchbook-0'] = null;
      delete selectedArtworkIds['sketchbook-0'];
      if (state.current?.id === 'sketchbook-0') state.pet = null;
      localStorage.setItem('goodcompany-ink-wash-v1', 'true');
    }
    if (localStorage.getItem('goodcompany-rouge-v1') !== 'true') {
      designPhotoIds['sketchbook-2'] = null;
      delete selectedArtworkIds['sketchbook-2'];
      if (state.current?.id === 'sketchbook-2') state.pet = null;
      localStorage.setItem('goodcompany-rouge-v1', 'true');
    }
    if (localStorage.getItem('goodcompany-boop-v1') !== 'true') {
      designPhotoIds['character-1'] = null;
      delete selectedArtworkIds['character-1'];
      if (state.current?.id === 'character-1') state.pet = null;
      localStorage.setItem('goodcompany-boop-v1', 'true');
    }
    if (localStorage.getItem('goodcompany-martini-v1') !== 'true') {
      designPhotoIds['oil-0'] = null;
      delete selectedArtworkIds['oil-0'];
      if (state.current?.id === 'oil-0') state.pet = null;
      localStorage.setItem('goodcompany-martini-v1', 'true');
    }
    if (localStorage.getItem('goodcompany-belly-v1') !== 'true') {
      designPhotoIds['character-0'] = null;
      delete selectedArtworkIds['character-0'];
      if (state.current?.id === 'character-0') state.pet = null;
      localStorage.setItem('goodcompany-belly-v1', 'true');
    }
    if (localStorage.getItem('goodcompany-character-portrait-v1') !== 'true') {
      designPhotoIds['oil-2'] = null;
      delete selectedArtworkIds['oil-2'];
      if (state.current?.id === 'oil-2') state.pet = null;
      localStorage.setItem('goodcompany-character-portrait-v1', 'true');
    }
  } catch {}
  const navigationParams = new URLSearchParams(window.location.search);
  const requestedProduct = products.find(product => product.id === navigationParams.get('product'));
  const requestedCollection = navigationParams.get('collection');
  if (requestedProduct) { state.page = 'detail'; state.current = requestedProduct; state.cat = requestedProduct.cat; }
  else if (navigationParams.get('create') === 'artwork') state.page = 'create';
  else if (cats.includes(requestedCollection) && !(state.page === 'detail' && state.current?.cat === requestedCollection)) {
    state.page = 'shop'; state.cat = requestedCollection;
  }
  store.render = render; store.renderCart = renderCart;
  window.addEventListener('popstate', () => {
    const params = new URLSearchParams(location.search);
    const product = products.find(item => item.id === params.get('product'));
    close('upload');
    if (product) { state.page = 'detail'; state.current = product; state.cat = product.cat; }
    else if (params.get('create') === 'artwork') state.page = 'create';
    else if (cats.includes(params.get('collection'))) { state.page = 'shop'; state.cat = params.get('collection'); }
    else state.page = 'home';
    render(); window.scrollTo(0, 0);
  });
  window.goodcompanyGallery = { flushCart, refreshCart, refresh, checkoutBody, track, claim, logout,
    ownerGeneration: () => ownershipGeneration,
    showOrder: html => { orderView = html; state.page = 'order'; close('cart'); render(); },
    savingBlocked: () => Boolean(ownershipPending || pendingOperations.some(operation => operation.uncertain)) };
  // Never expose stale inline/cart-cache contents while requests are in flight.
  state.cart = [];
  renderCart();
  document.documentElement.dataset.cartInitialized = 'true';
  infoCopy.FAQ = storefrontFaq().map(([question, answer]) => `${question} ${answer}`);
  infoCopy['Shipping & returns'] = [shippingDeliveryCopy, `${shippingPolicyCopy()} We currently only ship within the contiguous United States.`, shippingReturnsCopy];
  const shippingBanner = document.querySelector('.shipping-banner');
  if (shippingBanner) {
    const threshold = catalog().settings?.freeShippingThresholdCents;
    shippingBanner.hidden = !centsValid(threshold);
    if (!shippingBanner.hidden) shippingBanner.textContent = `Free shipping on orders of ${cartMoney(threshold).replace(/\.00$/, '')} or more`;
  }
  infoCopy.Privacy = ['Your photos and artwork are stored in private storage. Temporary image links expire. Photos are sent securely to our image provider for validation and artwork creation; they are not included in analytics.',
    'A private browser cookie keeps your gallery available without an account. Clearing the cookie removes access to an unlinked guest gallery.'];
  infoCopy['How it works'] = ['Choose a design, upload your pet once, and preview your artwork. Then select your size and frame before placing your order. Your saved pet photo can be reused across designs.'];
  infoCopy.About = ['companion piece turns your favorite pet photo into personalized artwork, framed and ready to hang. Choose a design you love, preview your pet’s artwork, and select a size and frame for your home.'];
  // Render the requested public page now, not after the remote gallery read.
  // `ready` remains false until restoration; cart and checkout safeguards stay on.
  render();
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
  document.addEventListener('load', event => {
    const image = event.target;
    if (image instanceof HTMLImageElement && image.isConnected && image.hasAttribute('data-generated-preview')) {
      image.closest('.generated-artwork-image')?.classList.add('is-loaded');
    }
  }, true);
  document.addEventListener('error', event => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.isConnected) return;
    // Public covers do not need a gallery/API refresh. Retry their actual
    // request (including failures before gallery initialization) with a fresh
    // cache key, instead of leaving a cached failed response in an empty mat.
    const coverUrl = new URL(image.src, location.href);
    if (image.closest('#app .stage') && coverUrl.origin === location.origin && coverUrl.pathname.startsWith('/artwork/')) {
      const key = coverUrl.pathname;
      const attempts = Number(coverUrl.searchParams.get('gc-image-retry')) || 0;
      if (attempts < 2) {
        const nextAttempt = Math.max(attempts + 1, coverImageRetries.get(key) || 0);
        coverImageRetries.set(key, nextAttempt);
        coverUrl.searchParams.set('gc-image-retry', String(nextAttempt));
        image.src = coverUrl.href;
      }
      return;
    }
    if (image instanceof HTMLImageElement && image.hasAttribute('data-generated-preview')) {
      const holder = image.closest('.generated-artwork-image');
      holder?.classList.remove('is-loaded');
      const message = holder?.querySelector('.generated-image-status');
      if (message) message.textContent = 'Your artwork is saved. Reloading the preview…';
    }
    if (!(image instanceof HTMLImageElement) || !ready || !/^https?:/.test(image.src)) return;
    const key = image.closest('.generated-artwork-image')?.dataset.previewKey || image.closest('[data-artwork-id]')?.dataset.artworkId || image.closest('[data-cart-item]')?.dataset.cartItem || (image.closest('#app') ? image.alt : null);
    if (!key || imageRefreshes.has(key)) return;
    imageRefreshes.set(key, true); imageRefreshBusy = true;
    void (image.closest('[data-cart-item]') ? refreshCart() : refresh()).finally(() => {
      imageRefreshBusy = false;
      const message = image.closest('.generated-artwork-image')?.querySelector('.generated-image-status');
      if (message && !image.naturalWidth) message.textContent = 'Your artwork is saved. Preview unavailable—refresh to try again.';
    }).catch(() => {});
  }, true);
  setInterval(syncCart, 120_000);
  setInterval(() => {
    document.querySelectorAll('[data-pending-since]').forEach(element => {
      const label = element.querySelector('span');
      const text = waitingMessage(Date.now() - Number(element.dataset.pendingSince));
      if (label && label.textContent !== text) label.textContent = text;
    });
  }, 2000);
  setInterval(() => {
    const pending = snapshot.photos.some(photo => ['validating','processing'].includes(photo.validation_status) || (generationAvailable() && photo.validation_status === 'queued')) || snapshot.artworks.some(artwork => ['queued','running'].includes(artwork.generation_status));
    if (ready && document.visibilityState === 'visible' && (pending || Date.now() - lastRefreshed > 120_000)) void refresh();
  }, 5000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (cartLoading) return scheduleCartRecovery(true);
    if (ready) { void refresh(); syncCart(); }
  });
  window.addEventListener('online', () => { if (cartLoading) scheduleCartRecovery(true); });
})();