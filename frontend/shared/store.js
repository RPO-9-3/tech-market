(() => {
  const appRoot = document.querySelector("#app");
  const api = {
    catalog: "/api/catalog/products",
    orders: "/api/orders",
    support: "/api/support-requests",
    me: "/api/auth/me",
    register: "/api/auth/register",
    login: "/api/auth/login",
    logout: "/api/auth/logout",
    myOrders: "/api/orders/mine",
    adminMe: "/api/admin/me",
    adminLogin: "/api/admin/login",
    adminLogout: "/api/admin/logout",
    adminOrders: "/api/admin/orders"
  };
  const cartStorageKey = "techmarket-cart-v1";
  const currency = new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
    maximumFractionDigits: 0
  });
  const orderRegion = "Саратов, Россия";
  const paymentMethodLabels = {
    cash_on_receipt: "Наличными при получении",
    card_on_receipt: "Банковской картой при получении"
  };
  const orderStatusTransitions = {
    "Ожидает подтверждения": ["Подтверждён", "Отменён"],
    "Подтверждён": ["В обработке", "Отменён"],
    "В обработке": ["Выполнен", "Отменён"],
    "Выполнен": [],
    "Отменён": []
  };

  let products = [];
  let catalogError = "";
  let cart = readCart();
  let searchText = "";
  let sortMode = "recommended";
  let toastTimeout = 0;
  let lastOrder = null;
  let lastSupportRequest = null;
  let currentUser = null;
  let accountOrders = [];
  let accountOrdersLoading = false;
  let accountOrdersError = "";
  let adminAuthenticated = false;
  let adminOrders = [];
  let adminOrdersLoading = false;
  let adminOrdersError = "";
  const supportContacts = {
    telegram: "@TechMarket_SupBot",
    phone: "+7 (986) 981-30-22",
    email: "zhakvaliev.damir@gmail.com"
  };

  function readCart() {
    try {
      const savedCart = JSON.parse(localStorage.getItem(cartStorageKey) || "{}");
      if (!savedCart || typeof savedCart !== "object" || Array.isArray(savedCart)) {
        return {};
      }
      return Object.fromEntries(
        Object.entries(savedCart)
          .filter(([id, quantity]) => /^\d+$/.test(id) && Number.isInteger(quantity) && quantity > 0)
          .map(([id, quantity]) => [id, Math.min(quantity, 10)])
      );
    } catch {
      return {};
    }
  }

  function saveCart() {
    try {
      localStorage.setItem(cartStorageKey, JSON.stringify(cart));
    } catch {
      showToast("Не удалось сохранить корзину в этом браузере.", true);
    }
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "\"": "&quot;",
      "'": "&#39;"
    })[character]);
  }

  function normalizeRussianPhone(value) {
    const input = String(value || "").trim();
    if (!input || !/^[+()\d\s-]+$/.test(input)) {
      return "";
    }
    const compact = input.replace(/[()\s-]/g, "");
    if (!/^(?:\+?7|8)?[3-9]\d{9}$/.test(compact)) {
      return "";
    }
    const digits = input.replace(/\D/g, "");
    const nationalNumber = digits.length === 11 && (digits.startsWith("7") || digits.startsWith("8"))
      ? digits.slice(1)
      : digits.length === 10
        ? digits
        : "";

    return /^[3-9]\d{9}$/.test(nationalNumber) ? `+7${nationalNumber}` : "";
  }

  function paymentMethodLabel(method) {
    return paymentMethodLabels[method] || "Не выбран";
  }

  function orderStatusClass(status) {
    return ({
      "Ожидает подтверждения": "is-pending",
      "Подтверждён": "is-confirmed",
      "В обработке": "is-processing",
      "Выполнен": "is-completed",
      "Отменён": "is-cancelled"
    })[status] || "is-pending";
  }

  function safeImageName(value) {
    return /^[a-z0-9-]+\.(jpg|png|webp)$/i.test(value) ? value : "";
  }

  function imageUrl(product) {
    return `/web/assets/products/${encodeURIComponent(safeImageName(product.image))}?v=2`;
  }

  function showToast(message, isError = false) {
    const toast = document.querySelector("#toast");
    if (!toast) {
      return;
    }
    toast.textContent = message;
    toast.classList.toggle("is-error", isError);
    toast.classList.add("is-visible");
    window.clearTimeout(toastTimeout);
    toastTimeout = window.setTimeout(() => toast.classList.remove("is-visible"), 2800);
  }

  function formatPrice(value) {
    return currency.format(value);
  }

  function pluralize(value, one, few, many) {
    const lastTwoDigits = value % 100;
    const lastDigit = value % 10;
    if (lastDigit === 1 && lastTwoDigits !== 11) {
      return one;
    }
    if ([2, 3, 4].includes(lastDigit) && ![12, 13, 14].includes(lastTwoDigits)) {
      return few;
    }
    return many;
  }

  function getCartProducts() {
    return Object.entries(cart)
      .map(([id, quantity]) => ({
        product: products.find((item) => item.id === Number(id)),
        quantity
      }))
      .filter((item) => item.product && item.quantity > 0);
  }

  function getCartTotals() {
    const items = getCartProducts();
    return {
      items,
      quantity: items.reduce((sum, item) => sum + item.quantity, 0),
      price: items.reduce((sum, item) => sum + item.product.price * item.quantity, 0)
    };
  }

  function updateCartBadge() {
    const badge = document.querySelector("#cart-count");
    if (!badge) {
      return;
    }
    badge.textContent = String(getCartTotals().quantity);
  }

  function setServiceStatus(isOnline) {
    const status = document.querySelector("#service-status");
    const label = document.querySelector("#service-label");
    if (!status || !label) {
      return;
    }
    status.classList.toggle("is-online", isOnline);
    status.classList.toggle("is-offline", !isOnline);
    label.textContent = isOnline ? "Сервисы работают" : "Сервисы недоступны";
  }

  function updateAccountLink() {
    const link = document.querySelector("#account-link");
    if (!link) {
      return;
    }
    link.textContent = currentUser ? "Аккаунт" : "Войти";
    link.setAttribute(
      "aria-label",
      currentUser ? `Аккаунт: ${currentUser.name}` : "Войти или создать аккаунт"
    );
  }

  function getRoute() {
    const pathname = window.location.pathname.replace(/\/+$/, "");
    const routePath = pathname === "/web" || pathname === "/web/"
      ? ""
      : pathname.startsWith("/web/")
        ? pathname.slice("/web/".length)
        : "";

    if (!routePath) {
      const previousHashRoute = window.location.hash.slice(1);
      if (previousHashRoute === "catalog") {
        return { name: "catalog", category: "Все товары" };
      }
      if (previousHashRoute === "how-to-order") {
        return { name: "how-to-order" };
      }
      return { name: "home" };
    }
    if (routePath === "catalog") {
      const category = new URLSearchParams(window.location.search).get("category") || "Все товары";
      return { name: "catalog", category };
    }
    if (routePath === "how-to-order") {
      return { name: "how-to-order" };
    }
    if (routePath === "about") {
      return { name: "about" };
    }
    if (routePath === "support") {
      return { name: "support" };
    }
    if (routePath === "cart") {
      return { name: "cart" };
    }
    if (routePath === "account") {
      return { name: "account" };
    }
    if (routePath === "admin") {
      return { name: "admin" };
    }
    if (routePath === "admin") {
      return { name: "admin" };
    }
    const productMatch = routePath.match(/^product\/(\d+)$/);
    if (productMatch) {
      return { name: "product", productId: Number(productMatch[1]) };
    }
    return { name: "not-found" };
  }

  function setActiveNavigation(routeName) {
    const activeKey = routeName === "product" ? "catalog" : routeName;
    document.querySelectorAll("[data-nav-key]").forEach((link) => {
      const isCurrent = link.dataset.navKey === activeKey;
      link.classList.toggle("is-current", isCurrent);
      if (isCurrent) {
        link.setAttribute("aria-current", "page");
      } else {
        link.removeAttribute("aria-current");
      }
    });
  }

  function navigate(href) {
    const destination = new URL(href, window.location.href);
    if (destination.origin !== window.location.origin) {
      window.location.assign(destination.href);
      return;
    }
    if (lastOrder && getRoute().name === "cart") {
      lastOrder = null;
    }
    window.history.pushState({}, "", `${destination.pathname}${destination.search}`);
    renderRoute();
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  function productCard(product) {
    const stock = product.stock > 0
      ? '<span class="stock-label"><i></i>В наличии</span>'
      : '<span class="stock-label is-empty">Нет в наличии</span>';

    return `
      <article class="product-card">
        <a class="product-image-link" href="/web/product/${product.id}" data-nav-link aria-label="Подробнее: ${escapeHtml(product.name)}">
          <div class="product-image-wrap">
            <span class="product-category-tag">${escapeHtml(product.category)}</span>
            <img src="${imageUrl(product)}" alt="${escapeHtml(product.name)}" loading="lazy">
          </div>
        </a>
        <div class="product-card-info">
          <a class="product-title-link" href="/web/product/${product.id}" data-nav-link>
            <h3>${escapeHtml(product.name)}</h3>
          </a>
          <p class="product-description">${escapeHtml(product.description)}</p>
          <div class="product-card-bottom">
            <div class="product-price-block">
              <strong>${formatPrice(product.price)}</strong>
              ${stock}
            </div>
            <button
              class="add-button"
              type="button"
              data-add-to-cart="${product.id}"
              aria-label="Добавить ${escapeHtml(product.name)} в корзину"
              ${product.stock < 1 ? "disabled" : ""}
            >
              <span>В корзину</span>
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M5 12h14M13 6l6 6-6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </button>
          </div>
        </div>
      </article>
    `;
  }

  function productGrid(items, extraClass = "") {
    return `<div class="product-grid ${extraClass}">${items.map(productCard).join("")}</div>`;
  }

  function renderHome() {
    const featured = products.find((product) => product.id === 3) || products[0];
    const categoryDetails = [
      { name: "Процессоры", symbol: "CPU", description: "Основа вычислительной мощности" },
      { name: "Видеокарты", symbol: "GPU", description: "Для игр и работы с графикой" },
      { name: "Память", symbol: "RAM", description: "Оперативная память для системы" },
      { name: "Накопители", symbol: "SSD", description: "Место для системы и файлов" },
      { name: "Корпуса и питание", symbol: "ПК", description: "Корпус и блок питания" }
    ];

    return `
      <div class="page page-home">
        <section class="home-hero">
          <div class="home-hero-copy">
            <p class="eyebrow">Комплектующие для ПК</p>
            <h1>Соберите компьютер<br>под свои задачи</h1>
            <p class="hero-description">Процессоры, видеокарты, память и накопители собраны в одном каталоге. Гости могут собрать корзину, а для заказа нужен аккаунт.</p>
            <div class="hero-actions">
              <a class="button button-primary" href="/web/catalog" data-nav-link>
                Перейти в каталог
                <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path d="M5 12h14M13 6l6 6-6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
              </a>
              <span class="hero-items-count"><strong>${products.length}</strong> ${pluralize(products.length, "товар", "товара", "товаров")} в каталоге</span>
            </div>
            <p class="hero-note"><span></span>Цена и наличие указаны в карточке товара.</p>
          </div>
          <div class="home-feature">
            <div class="feature-photo">
              <a href="/web/product/${featured.id}" data-nav-link aria-label="Посмотреть ${escapeHtml(featured.name)}">
                <img src="${imageUrl(featured)}" alt="${escapeHtml(featured.name)}">
              </a>
            </div>
            <div class="feature-caption">
              <div>
                <span>${escapeHtml(featured.category)}</span>
                <h2>${escapeHtml(featured.name)}</h2>
              </div>
              <strong>${formatPrice(featured.price)}</strong>
            </div>
          </div>
        </section>

        <section class="home-section">
          <div class="section-heading">
            <div>
              <p class="eyebrow">Быстрый выбор</p>
              <h2>Найдите нужную категорию</h2>
            </div>
            <a class="section-link" href="/web/catalog" data-nav-link>Весь каталог <span aria-hidden="true">→</span></a>
          </div>
          <div class="category-grid">
            ${categoryDetails.map((category) => {
              const count = products.filter((product) => product.category === category.name).length;
              return `
                <a class="category-tile" href="/web/catalog?category=${encodeURIComponent(category.name)}" data-nav-link>
                  <span class="category-symbol">${category.symbol}</span>
                  <span class="category-title">${category.name}</span>
                  <span class="category-description">${category.description}</span>
                  <span class="category-count">${count} ${pluralize(count, "товар", "товара", "товаров")}</span>
                </a>
              `;
            }).join("")}
          </div>
        </section>

        <section class="home-section home-products">
          <div class="section-heading">
            <div>
              <p class="eyebrow">В каталоге</p>
              <h2>Комплектующие</h2>
            </div>
            <a class="section-link" href="/web/catalog" data-nav-link>Смотреть все <span aria-hidden="true">→</span></a>
          </div>
          ${productGrid(products.slice(0, 4))}
        </section>

        <section class="home-about">
          <div>
            <p class="eyebrow">О TechMarket</p>
            <h2>Комплектующие для тех, кто собирает свой компьютер</h2>
            <p>Просматривайте каталог без регистрации, а после входа оформляйте заказы и следите за их статусом.</p>
          </div>
          <a class="button button-secondary" href="/web/about" data-nav-link>Подробнее о сайте <span aria-hidden="true">→</span></a>
        </section>
      </div>
    `;
  }

  function renderCatalog(route) {
    const categories = ["Все товары", ...new Set(products.map((product) => product.category))];
    const validCategory = categories.includes(route.category) ? route.category : "Все товары";
    const categoryButtons = categories.map((category) => `
      <button
        class="filter-button${category === validCategory ? " is-selected" : ""}"
        type="button"
        data-category-filter="${escapeHtml(category)}"
        aria-pressed="${category === validCategory}"
      >${escapeHtml(category)}</button>
    `).join("");

    return `
      <div class="page page-catalog">
        <nav class="breadcrumbs" aria-label="Хлебные крошки">
          <a href="/web/" data-nav-link>Главная</a><span>/</span><span>Каталог</span>
        </nav>
        <div class="page-heading catalog-page-heading">
          <div>
            <p class="eyebrow">Каталог TechMarket</p>
            <h1>Комплектующие</h1>
            <p>Выберите категорию или найдите товар по названию.</p>
          </div>
          <span class="catalog-total">${products.length} позиций</span>
        </div>

        <section class="catalog-controls" aria-label="Поиск и фильтры">
          <label class="search-field">
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="10.8" cy="10.8" r="6.6" stroke="currentColor" stroke-width="1.7"/>
              <path d="m16 16 4.2 4.2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>
            </svg>
            <span class="visually-hidden">Поиск товаров</span>
            <input id="search-input" type="search" placeholder="Например, RTX 4060" value="${escapeHtml(searchText)}" autocomplete="off">
          </label>
          <label class="sort-field">
            <span>Сортировка</span>
            <select id="sort-select">
              <option value="recommended"${sortMode === "recommended" ? " selected" : ""}>По умолчанию</option>
              <option value="price-asc"${sortMode === "price-asc" ? " selected" : ""}>Сначала дешевле</option>
              <option value="price-desc"${sortMode === "price-desc" ? " selected" : ""}>Сначала дороже</option>
              <option value="name-asc"${sortMode === "name-asc" ? " selected" : ""}>По названию</option>
            </select>
          </label>
        </section>

        <div class="filter-row" id="category-filters">${categoryButtons}</div>
        <div class="catalog-result-heading">
          <p id="catalog-count"></p>
          <span class="price-date">Цены сверены 22.12.2026</span>
          <a href="/web/how-to-order" data-nav-link>Как оформить заказ?</a>
        </div>
        <div id="catalog-results"></div>
      </div>
    `;
  }

  function filteredProducts(category) {
    const normalizedSearch = searchText.trim().toLocaleLowerCase("ru");
    const filtered = products.filter((product) => {
      const matchesCategory = category === "Все товары" || product.category === category;
      const searchableText = `${product.name} ${product.category} ${product.description}`.toLocaleLowerCase("ru");
      return matchesCategory && (!normalizedSearch || searchableText.includes(normalizedSearch));
    });

    if (sortMode === "price-asc") {
      filtered.sort((first, second) => first.price - second.price);
    } else if (sortMode === "price-desc") {
      filtered.sort((first, second) => second.price - first.price);
    } else if (sortMode === "name-asc") {
      filtered.sort((first, second) => first.name.localeCompare(second.name, "ru"));
    }
    return filtered;
  }

  function renderCatalogResults(category) {
    const results = document.querySelector("#catalog-results");
    const count = document.querySelector("#catalog-count");
    if (!results || !count) {
      return;
    }

    const categories = ["Все товары", ...new Set(products.map((product) => product.category))];
    const activeCategory = categories.includes(category) ? category : "Все товары";
    const visibleProducts = filteredProducts(activeCategory);
    count.textContent = `Найдено: ${visibleProducts.length}`;
    results.innerHTML = visibleProducts.length
      ? productGrid(visibleProducts)
      : `
        <div class="empty-message">
          <h2>По этому запросу ничего не найдено</h2>
          <p>Измените поиск или выберите другую категорию.</p>
          <button class="button button-secondary" type="button" data-clear-search>Сбросить фильтры</button>
        </div>
      `;
  }

  function renderProduct(route) {
    const product = products.find((item) => item.id === route.productId);
    if (!product) {
      return renderNotFound();
    }

    const related = products
      .filter((item) => item.id !== product.id && item.category === product.category)
      .slice(0, 4);

    return `
      <div class="page page-product">
        <nav class="breadcrumbs" aria-label="Хлебные крошки">
          <a href="/web/" data-nav-link>Главная</a><span>/</span>
          <a href="/web/catalog" data-nav-link>Каталог</a><span>/</span>
          <span>${escapeHtml(product.name)}</span>
        </nav>
        <section class="product-detail">
          <div class="detail-image">
            <span class="product-category-tag">${escapeHtml(product.category)}</span>
            <img src="${imageUrl(product)}" alt="${escapeHtml(product.name)}">
          </div>
          <div class="detail-copy">
            <p class="eyebrow">${escapeHtml(product.category)}</p>
            <h1>${escapeHtml(product.name)}</h1>
            <p class="detail-description">${escapeHtml(product.description)}</p>
            <p class="detail-stock ${product.stock > 0 ? "" : "is-empty"}">
              <span></span>${product.stock > 0 ? "В наличии" : "Нет в наличии"}
            </p>
            <div class="detail-buy">
              <div>
                <strong>${formatPrice(product.price)}</strong>
                <span>Цена за 1 шт.</span>
              </div>
              <button
                class="button button-primary"
                type="button"
                data-add-to-cart="${product.id}"
                ${product.stock < 1 ? "disabled" : ""}
              >Добавить в корзину <span aria-hidden="true">+</span></button>
            </div>
            <div class="detail-note">
              <strong>Перед оформлением</strong>
              <p>Заказ можно оформить после входа в аккаунт. Оплата — наличными или картой при получении; онлайн-списания нет.</p>
            </div>
          </div>
        </section>
        ${related.length ? `
          <section class="home-section related-products">
            <div class="section-heading">
              <div><p class="eyebrow">Из этой категории</p><h2>Похожие комплектующие</h2></div>
              <a class="section-link" href="/web/catalog?category=${encodeURIComponent(product.category)}" data-nav-link>Все товары <span aria-hidden="true">→</span></a>
            </div>
            ${productGrid(related)}
          </section>
        ` : ""}
      </div>
    `;
  }

  function renderHowToOrder() {
    return `
      <div class="page page-guide">
        <nav class="breadcrumbs" aria-label="Хлебные крошки">
          <a href="/web/" data-nav-link>Главная</a><span>/</span><span>Как заказать</span>
        </nav>
        <header class="page-heading guide-heading">
          <div>
            <p class="eyebrow">Покупателям</p>
            <h1>Как проходит заказ</h1>
            <p>Оформление заказа и его статус доступны зарегистрированным пользователям.</p>
          </div>
        </header>
        <ol class="guide-steps">
          <li>
            <span class="guide-step-number">01</span>
            <div><h2>Соберите корзину</h2><p>Найдите комплектующие в каталоге и проверьте цену и наличие в карточке товара.</p></div>
          </li>
          <li>
            <span class="guide-step-number">02</span>
            <div><h2>Войдите в аккаунт</h2><p>Создайте аккаунт с именем, email, российским номером и паролем или войдите в существующий.</p></div>
          </li>
          <li>
            <span class="guide-step-number">03</span>
            <div><h2>Оформите и отслеживайте</h2><p>Выберите оплату при получении. Номер, состав и статус заказа появятся в личном кабинете.</p></div>
          </li>
        </ol>
        <section class="guide-note">
          <div class="guide-note-mark" aria-hidden="true">i</div>
          <div>
            <h2>Отмена и оплата</h2>
            <p>Заказ можно отменить в аккаунте, пока он ожидает подтверждения. Оплата наличными или картой производится при получении; сайт не принимает данные карты и не списывает деньги онлайн.</p>
          </div>
        </section>
        <div class="guide-actions">
          <a class="button button-primary" href="/web/catalog" data-nav-link>Открыть каталог <span aria-hidden="true">→</span></a>
          <a class="text-link" href="/web/account" data-nav-link>Войти или создать аккаунт</a>
          <a class="text-link" href="/web/support" data-nav-link>Поддержка</a>
        </div>
      </div>
    `;
  }

  function renderAbout() {
    return `
      <div class="page page-about">
        <nav class="breadcrumbs" aria-label="Хлебные крошки">
          <a href="/web/" data-nav-link>Главная</a><span>/</span><span>О сайте</span>
        </nav>
        <header class="page-heading about-heading">
          <div>
            <p class="eyebrow">О TechMarket</p>
            <h1>Комплектующие и заказы</h1>
            <p>TechMarket помогает подобрать детали для домашнего компьютера и держать заказы в одном аккаунте.</p>
          </div>
        </header>
        <section class="about-intro">
          <div>
            <h2>Для выбора комплектующих</h2>
            <p>Каталог объединяет детали для сборки и обновления ПК. Поиск, категории и страницы товаров помогают сравнить модели, цены и указанное наличие.</p>
            <p>Гости могут изучать сайт и собирать корзину. Заказ оформляется после входа в аккаунт; там же доступны его номер, состав, статус и отмена до подтверждения.</p>
          </div>
          <div class="about-region">
            <span>Регион оформления</span>
            <strong>Саратов, Россия</strong>
            <p>Наличие проверяется повторно при создании заказа.</p>
          </div>
        </section>
        <section class="about-points">
          <article>
            <span>КАТАЛОГ</span>
            <h2>Поиск и выбор</h2>
            <p>Можно просматривать товары без аккаунта, находить модели поиском и откладывать выбранные позиции в корзину.</p>
          </article>
          <article>
            <span>АККАУНТ</span>
            <h2>История заказов</h2>
            <p>Оформленные заказы сохраняются в профиле. Пока заказ ожидает подтверждения, его можно отменить.</p>
          </article>
          <article>
            <span>ОПЛАТА</span>
            <h2>При получении</h2>
            <p>Доступны наличные или банковская карта при получении. Онлайн-оплата не подключена; способ получения согласуется отдельно.</p>
          </article>
        </section>
        <div class="about-action">
          <p>Нужна пошаговая инструкция по корзине и заказу?</p>
          <a class="button button-primary" href="/web/how-to-order" data-nav-link>Как заказать <span aria-hidden="true">→</span></a>
        </div>
      </div>
    `;
  }

  function formatOrderDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return "Дата неизвестна";
    }
    return new Intl.DateTimeFormat("ru-RU", {
      dateStyle: "medium",
      timeStyle: "short"
    }).format(date);
  }

  function renderAccountOrder(order) {
    const isPending = order.status === "Ожидает подтверждения";
    const statusClass = orderStatusClass(order.status);
    const items = Array.isArray(order.items) ? order.items : [];

    return `
      <article class="account-order-card">
        <header class="account-order-header">
          <div>
            <span>Заказ</span>
            <strong>${escapeHtml(order.id)}</strong>
          </div>
          <span class="account-order-status ${statusClass}">${escapeHtml(order.status)}</span>
        </header>
        <p class="account-order-date">Создан ${escapeHtml(formatOrderDate(order.createdAt))}</p>
        <div class="account-order-items">
          ${items.map((item) => `
            <div>
              <span>${escapeHtml(item.productName)} <small>× ${item.quantity}</small></span>
              <strong>${formatPrice(item.lineTotal)}</strong>
            </div>
          `).join("")}
        </div>
        <footer class="account-order-footer">
          <div>
            <span>Итого по каталогу</span>
            <strong>${formatPrice(order.total)}</strong>
          </div>
          <span class="account-order-payment">${escapeHtml(paymentMethodLabel(order.paymentMethod))} · ${escapeHtml(order.paymentStatus || "Не оплачено")}</span>
          ${isPending ? `<button class="button button-secondary" type="button" data-cancel-order="${escapeHtml(order.id)}">Отменить заказ</button>` : ""}
        </footer>
      </article>
    `;
  }

  function renderAccount() {
    if (!currentUser) {
      return `
        <div class="page page-account">
          <nav class="breadcrumbs" aria-label="Хлебные крошки">
            <a href="/web/" data-nav-link>Главная</a><span>/</span><span>Аккаунт</span>
          </nav>
          <header class="page-heading account-heading">
            <div>
              <p class="eyebrow">Личный кабинет</p>
              <h1>Войти или создать аккаунт</h1>
              <p>Каталог доступен гостям. Для оформления заказа потребуется аккаунт.</p>
            </div>
          </header>
          <div class="account-auth-grid">
            <section class="account-panel">
              <p class="eyebrow">Уже есть аккаунт?</p>
              <h2>Вход</h2>
              <form id="login-form" novalidate>
                <label for="login-email">Email</label>
                <input id="login-email" name="email" type="email" maxlength="254" autocomplete="email" placeholder="name@example.com" required>
                <label for="login-password">Пароль</label>
                <input id="login-password" name="password" type="password" maxlength="128" autocomplete="current-password" required>
                <p class="form-error" id="login-error" role="alert" hidden></p>
                <button class="button button-primary" id="login-submit" type="submit">Войти</button>
              </form>
              <p class="account-note">Восстановление пароля пока не подключено.</p>
            </section>
            <section class="account-panel">
              <p class="eyebrow">Впервые здесь?</p>
              <h2>Регистрация</h2>
              <form id="register-form" novalidate>
                <label for="register-name">Имя</label>
                <input id="register-name" name="name" type="text" maxlength="60" autocomplete="name" placeholder="Имя" required>
                <label for="register-email">Email</label>
                <input id="register-email" name="email" type="email" maxlength="254" autocomplete="email" placeholder="name@example.com" required>
                <label for="register-phone">Российский номер телефона</label>
                <input id="register-phone" name="phone" type="tel" inputmode="tel" maxlength="22" autocomplete="tel" placeholder="+7 (900) 000-00-00" required>
                <label for="register-password">Пароль</label>
                <input id="register-password" name="password" type="password" minlength="8" maxlength="128" autocomplete="new-password" required>
                <label for="register-password-confirm">Повторите пароль</label>
                <input id="register-password-confirm" name="passwordConfirm" type="password" minlength="8" maxlength="128" autocomplete="new-password" required>
                <p class="form-error" id="register-error" role="alert" hidden></p>
                <button class="button button-primary" id="register-submit" type="submit">Создать аккаунт</button>
              </form>
              <p class="account-note">Email и телефон не подтверждаются кодом. Используйте отдельный пароль; восстановление пока недоступно.</p>
            </section>
          </div>
        </div>
      `;
    }

    const ordersContent = accountOrdersLoading
      ? `<p class="account-empty-state">Загружаем историю заказов…</p>`
      : accountOrdersError
        ? `<div class="account-load-error"><p>${escapeHtml(accountOrdersError)}</p><button class="button button-secondary" type="button" data-reload-orders>Повторить</button></div>`
        : accountOrders.length
          ? `<div class="account-order-list">${accountOrders.map(renderAccountOrder).join("")}</div>`
          : `<p class="account-empty-state">Заказов пока нет. Добавьте товары в корзину, чтобы оформить первый.</p>`;

    return `
      <div class="page page-account">
        <nav class="breadcrumbs" aria-label="Хлебные крошки">
          <a href="/web/" data-nav-link>Главная</a><span>/</span><span>Аккаунт</span>
        </nav>
        <header class="page-heading account-heading">
          <div>
            <p class="eyebrow">Личный кабинет</p>
            <h1>Мой аккаунт</h1>
            <p>Данные профиля и история заказов.</p>
          </div>
          <button class="button button-secondary" type="button" data-logout>Выйти</button>
        </header>
        <section class="account-profile">
          <div>
            <p class="eyebrow">Профиль покупателя</p>
            <h2>${escapeHtml(currentUser.name)}</h2>
          </div>
          <div class="account-profile-details">
            <div><span>Email</span><strong>${escapeHtml(currentUser.email)}</strong></div>
            <div><span>Телефон</span><strong>${escapeHtml(currentUser.phone)}</strong></div>
          </div>
        </section>
        <section class="account-orders">
          <div class="section-heading">
            <div><p class="eyebrow">Покупки</p><h2>История заказов</h2></div>
          </div>
          ${ordersContent}
        </section>
      </div>
    `;
  }

  function renderAdminOrder(order) {
    const allowedStatuses = orderStatusTransitions[order.status] || [];
    const items = Array.isArray(order.items) ? order.items : [];
    const statusControl = allowedStatuses.length
      ? `
        <div class="admin-status-controls">
          <label>
            <span>Следующий статус</span>
            <select data-admin-status-select>
              ${allowedStatuses.map((status) => `<option value="${escapeHtml(status)}">${escapeHtml(status)}</option>`).join("")}
            </select>
          </label>
          <button class="button button-secondary" type="button" data-admin-set-status="${escapeHtml(order.id)}">Обновить статус</button>
        </div>
      `
      : `<span class="admin-terminal-note">${order.status === "Отменён" ? "Заказ отменён" : "Заказ завершён"}</span>`;

    return `
      <article class="admin-order-card">
        <header>
          <div>
            <strong>${escapeHtml(order.id)}</strong>
            <span class="account-order-status ${orderStatusClass(order.status)}">${escapeHtml(order.status)}</span>
          </div>
          <strong>${formatPrice(order.total)}</strong>
        </header>
        <div class="admin-order-customer">
          <strong>${escapeHtml(order.customerName || "Покупатель")}</strong>
          <span>${escapeHtml(order.phone || "Номер не указан")}</span>
          <span>${escapeHtml(order.city || "Саратов")}, ${escapeHtml(order.country || "Россия")}</span>
          <span>Создан ${escapeHtml(formatOrderDate(order.createdAt))}</span>
        </div>
        <div class="account-order-items">
          ${items.map((item) => `
            <div>
              <span>${escapeHtml(item.productName)} <small>× ${item.quantity}</small></span>
              <strong>${formatPrice(item.lineTotal)}</strong>
            </div>
          `).join("")}
        </div>
        <footer class="admin-order-footer">
          <span>Оплата: ${escapeHtml(paymentMethodLabel(order.paymentMethod))} · ${escapeHtml(order.paymentStatus || "Не оплачено")}</span>
          ${statusControl}
        </footer>
      </article>
    `;
  }

  function renderAdmin() {
    if (!adminAuthenticated) {
      return `
        <div class="page page-admin">
          <nav class="breadcrumbs" aria-label="Хлебные крошки">
            <a href="/web/" data-nav-link>Главная</a><span>/</span><span>Оператор</span>
          </nav>
          <header class="page-heading">
            <div>
              <p class="eyebrow">Управление заказами</p>
              <h1>Вход оператора</h1>
              <p>Эта страница предназначена для сотрудника, который подтверждает заказы.</p>
            </div>
          </header>
          <section class="admin-login-card">
            <form id="admin-login-form" novalidate>
              <label for="admin-key">Локальный ключ оператора</label>
              <input id="admin-key" name="key" type="password" autocomplete="current-password" required>
              <p class="form-error" id="admin-login-error" role="alert" hidden></p>
              <button class="button button-primary" id="admin-login-submit" type="submit">Войти в режим оператора</button>
            </form>
            <p>Ключ создаётся при первом запуске и хранится в <code>backend/order-service/data/admin-key.txt</code>. Не публикуйте этот файл.</p>
          </section>
        </div>
      `;
    }

    const content = adminOrdersLoading
      ? `<p class="account-empty-state">Загружаем заказы…</p>`
      : adminOrdersError
        ? `<div class="account-load-error"><p>${escapeHtml(adminOrdersError)}</p><button class="button button-secondary" type="button" data-admin-refresh>Повторить</button></div>`
        : adminOrders.length
          ? `<div class="admin-order-list">${adminOrders.map(renderAdminOrder).join("")}</div>`
          : `<p class="account-empty-state">Заказов пока нет.</p>`;

    return `
      <div class="page page-admin">
        <nav class="breadcrumbs" aria-label="Хлебные крошки">
          <a href="/web/" data-nav-link>Главная</a><span>/</span><span>Оператор</span>
        </nav>
        <header class="page-heading">
          <div>
            <p class="eyebrow">Управление заказами</p>
            <h1>Очередь заказов</h1>
            <p>Подтвердите заказ, отметьте обработку или завершите его.</p>
          </div>
          <button class="button button-secondary" type="button" data-admin-logout>Выйти</button>
        </header>
        <section class="admin-orders">
          <div class="section-heading">
            <div><p class="eyebrow">Заказы покупателей</p><h2>Саратов</h2></div>
            <button class="button button-secondary" type="button" data-admin-refresh>Обновить</button>
          </div>
          ${content}
        </section>
      </div>
    `;
  }

  function renderSupportContacts() {
    const channels = [];
    if (supportContacts.telegram) {
      const handle = supportContacts.telegram.replace(/^@/, "");
      channels.push(`
        <div class="support-channel support-channel-telegram">
          <img src="/web/assets/telegram-bot-icon.png" alt="" width="54" height="54">
          <span class="support-channel-copy">
            <span class="support-channel-label">Telegram-бот</span>
            <strong>@${escapeHtml(handle)}</strong>
            <span class="support-channel-status">Пока не отвечает на сообщения</span>
          </span>
        </div>
      `);
    }
    if (supportContacts.phone) {
      channels.push(`
        <div class="support-channel">
          <span class="support-channel-label">Телефон</span><strong>${escapeHtml(supportContacts.phone)}</strong>
        </div>
      `);
    }
    if (supportContacts.email) {
      channels.push(`
        <div class="support-channel">
          <span class="support-channel-label">Электронная почта</span><strong>${escapeHtml(supportContacts.email)}</strong>
        </div>
      `);
    }
    return `<div class="support-channels">${channels.join("")}</div>`;
  }

  function renderSupport() {
    const successMessage = lastSupportRequest
      ? `
        <div class="support-success" role="status">
          <span class="success-icon" aria-hidden="true">✓</span>
          <div>
            <strong>Обращение сохранено</strong>
            <p>Номер обращения: <b>${escapeHtml(lastSupportRequest.id)}</b>. Ответ отправляется вручную на ${escapeHtml(lastSupportRequest.email)}.</p>
          </div>
        </div>
      `
      : "";

    return `
      <div class="page page-support">
        <nav class="breadcrumbs" aria-label="Хлебные крошки">
          <a href="/web/" data-nav-link>Главная</a><span>/</span><span>Поддержка</span>
        </nav>
        <header class="page-heading support-heading">
          <div>
            <p class="eyebrow">Помощь покупателю</p>
            <h1>Поддержка</h1>
            <p>Опишите вопрос и оставьте контакты для ответа.</p>
          </div>
        </header>
        ${successMessage}
        <section class="support-form-card">
          <div class="support-form-intro">
            <p class="eyebrow">Обратная связь</p>
            <h2>Задать вопрос</h2>
            <p>Оставьте контакты и опишите вопрос. Обращение сохранится и получит номер; ответ по email отправляется вручную.</p>
          </div>
          <form id="support-form" novalidate>
            <div class="support-form-grid">
              <label for="support-name"><span class="support-label-title">Ваше имя</span>
                <input id="support-name" name="customerName" type="text" maxlength="60" autocomplete="name" placeholder="Имя">
              </label>
              <label for="support-email"><span class="support-label-title">Электронная почта</span>
                <input id="support-email" name="email" type="email" maxlength="254" autocomplete="email" placeholder="example@mail.ru">
              </label>
              <label for="support-phone"><span class="support-label-title">Телефон <small>(необязательно)</small></span>
                <input id="support-phone" name="phone" type="tel" inputmode="tel" maxlength="22" autocomplete="tel" placeholder="+7 (900) 000-00-00">
              </label>
              <label for="support-subject"><span class="support-label-title">Тема</span>
                <input id="support-subject" name="subject" type="text" maxlength="100" placeholder="Вопрос о товаре">
              </label>
            </div>
            <label class="support-message-label" for="support-message"><span class="support-label-title">Сообщение</span>
              <textarea id="support-message" name="message" rows="5" maxlength="2000" placeholder="Напишите, чем мы можем помочь" required></textarea>
            </label>
            <p class="form-error" id="support-form-error" role="alert" hidden></p>
            <button class="button button-primary" id="support-submit" type="submit">Отправить вопрос <span aria-hidden="true">→</span></button>
            <p class="support-privacy">Укажите действующий email, чтобы с вами можно было связаться.</p>
          </form>
        </section>
        <section class="support-faq">
          <div class="section-heading">
            <div><p class="eyebrow">Частые вопросы</p><h2>Перед тем как написать</h2></div>
          </div>
          <details>
            <summary>Как узнать, есть ли товар в наличии?</summary>
            <p>Остаток показан в карточке товара и проверяется ещё раз при оформлении заказа.</p>
          </details>
          <details>
            <summary>Как оформить заказ?</summary>
            <p>Создайте аккаунт или войдите в существующий, добавьте товары в корзину и выберите оплату при получении. Заказ и его статус появятся в личном кабинете.</p>
          </details>
          <details>
            <summary>Как отменить заказ?</summary>
            <p>Откройте личный кабинет и отмените заказ, пока его статус — «Ожидает подтверждения».</p>
          </details>
          <details>
            <summary>Можно ли оплатить заказ на сайте?</summary>
            <p>Нет. Выберите оплату наличными или картой при получении. Сайт не принимает данные карты и не списывает деньги онлайн.</p>
          </details>
        </section>
        <section class="support-contact-card" aria-label="Контакты поддержки">
          <div>
            <p class="eyebrow">Другие способы связи</p>
            <h2>Контакты</h2>
            <p>Почта, телефон и Telegram-бот.</p>
          </div>
          ${renderSupportContacts()}
        </section>
      </div>
    `;
  }

  function cartItemRow(item) {
    const { product, quantity } = item;
    return `
      <article class="cart-row">
        <a class="cart-row-image" href="/web/product/${product.id}" data-nav-link>
          <img src="${imageUrl(product)}" alt="${escapeHtml(product.name)}" loading="lazy">
        </a>
        <div class="cart-row-info">
          <span>${escapeHtml(product.category)}</span>
          <a href="/web/product/${product.id}" data-nav-link><h2>${escapeHtml(product.name)}</h2></a>
          <div class="quantity-control" aria-label="Количество товара">
            <button type="button" data-quantity-change="-1" data-product-id="${product.id}" aria-label="Уменьшить количество">−</button>
            <span>${quantity}</span>
            <button type="button" data-quantity-change="1" data-product-id="${product.id}" aria-label="Увеличить количество" ${quantity >= Math.min(product.stock, 10) ? "disabled" : ""}>+</button>
          </div>
        </div>
        <strong class="cart-row-total">${formatPrice(product.price * quantity)}</strong>
        <button class="remove-item" type="button" data-remove-item="${product.id}" aria-label="Убрать ${escapeHtml(product.name)} из корзины">Убрать</button>
      </article>
    `;
  }

  function renderCartPage() {
    if (lastOrder) {
      const savedItems = Array.isArray(lastOrder.items) ? lastOrder.items : [];
      const orderItemsSummary = `
        <div class="order-items-summary">
          <h2>Состав заказа</h2>
          ${savedItems.map((item) => `
            <div class="order-item-summary">
              <span>${escapeHtml(item.productName)} <small>× ${item.quantity}</small></span>
              <strong>${formatPrice(item.lineTotal)}</strong>
            </div>
          `).join("")}
        </div>
      `;

      return `
        <div class="page page-cart">
          <nav class="breadcrumbs" aria-label="Хлебные крошки">
            <a href="/web/" data-nav-link>Главная</a><span>/</span><span>Заказ оформлен</span>
          </nav>
          <section class="order-success">
            <div class="success-icon" aria-hidden="true">✓</div>
            <p class="eyebrow">${escapeHtml(lastOrder.city || "Саратов")} · заказ сохранён</p>
            <h1>Заказ оформлен</h1>
            <p>Статус — «${escapeHtml(lastOrder.status || "Ожидает подтверждения")}». Способ и срок получения согласуются отдельно.</p>
            <div class="success-order-number"><span>Номер заказа</span><strong>${escapeHtml(lastOrder.id)}</strong></div>
            ${orderItemsSummary}
            <div class="success-total"><span>Итого по каталогу</span><strong>${formatPrice(lastOrder.total)}</strong></div>
            <div class="success-payment"><span>Способ оплаты</span><strong>${escapeHtml(paymentMethodLabel(lastOrder.paymentMethod))}</strong></div>
            <p class="success-disclaimer">Деньги не списывались. Сайт не принимает и не хранит данные банковской карты.</p>
            <a class="button button-primary" href="/web/catalog" data-nav-link>Вернуться в каталог <span aria-hidden="true">→</span></a>
          </section>
        </div>
      `;
    }

    const totals = getCartTotals();
    if (!totals.items.length) {
      return `
        <div class="page page-cart">
          <nav class="breadcrumbs" aria-label="Хлебные крошки">
            <a href="/web/" data-nav-link>Главная</a><span>/</span><span>Корзина</span>
          </nav>
          <section class="empty-cart">
            <div class="empty-cart-icon" aria-hidden="true">＋</div>
            <p class="eyebrow">Ваша корзина</p>
            <h1>Здесь пока пусто</h1>
            <p>Выберите комплектующие в каталоге — они появятся здесь.</p>
            <a class="button button-primary" href="/web/catalog" data-nav-link>Перейти в каталог <span aria-hidden="true">→</span></a>
          </section>
        </div>
      `;
    }

    const checkoutPanel = currentUser
      ? `
        <aside class="checkout-card">
          <p class="eyebrow">Регион заказа</p>
          <div class="checkout-region">${escapeHtml(orderRegion)}</div>
          <h2>Оформление заказа</h2>
          <div class="checkout-total"><span>Итого по каталогу</span><strong>${formatPrice(totals.price)}</strong></div>
          <div class="checkout-profile">
            <div><span>Покупатель</span><strong>${escapeHtml(currentUser.name)}</strong></div>
            <div><span>Телефон</span><strong>${escapeHtml(currentUser.phone)}</strong></div>
            <a href="/web/account" data-nav-link>Данные аккаунта</a>
          </div>
          <p class="checkout-caption">Выберите способ оплаты. Заказ сохранится в истории вашего аккаунта.</p>
          <form id="checkout-form" novalidate>
            <fieldset class="payment-methods">
              <legend>Оплата при получении</legend>
              <label class="payment-option">
                <input type="radio" name="paymentMethod" value="cash_on_receipt" required>
                <span><strong>Наличными</strong><small>При получении заказа</small></span>
              </label>
              <label class="payment-option">
                <input type="radio" name="paymentMethod" value="card_on_receipt" required>
                <span><strong>Банковской картой</strong><small>При получении заказа</small></span>
              </label>
            </fieldset>
            <p class="checkout-fulfillment-note">Способ, срок получения и возможная стоимость доставки в Саратове согласуются отдельно.</p>
            <p class="form-error" id="form-error" role="alert" hidden></p>
            <button class="button button-primary checkout-button" id="checkout-submit" type="submit">Оформить заказ <span aria-hidden="true">→</span></button>
          </form>
          <p class="checkout-privacy">Онлайн-оплата не подключена: сайт не запрашивает данные карты и не списывает деньги.</p>
        </aside>
      `
      : `
        <aside class="checkout-card checkout-guest">
          <p class="eyebrow">Заказы в аккаунте</p>
          <h2>Войдите, чтобы заказать</h2>
          <p class="checkout-caption">Корзина сохранится. После входа можно оформить заказ, видеть его статус и отменить до подтверждения.</p>
          <a class="button button-primary checkout-button" href="/web/account" data-nav-link>Войти или создать аккаунт <span aria-hidden="true">→</span></a>
          <p class="checkout-privacy">Гости могут просматривать товары и собирать корзину без регистрации.</p>
        </aside>
      `;

    return `
      <div class="page page-cart">
        <nav class="breadcrumbs" aria-label="Хлебные крошки">
          <a href="/web/" data-nav-link>Главная</a><span>/</span><span>Корзина</span>
        </nav>
        <div class="page-heading">
          <div><p class="eyebrow">Проверьте список</p><h1>Корзина</h1></div>
          <span class="catalog-total">${totals.quantity} ${pluralize(totals.quantity, "товар", "товара", "товаров")}</span>
        </div>
        <div class="cart-layout">
          <section class="cart-list" aria-label="Товары в корзине">
            ${totals.items.map(cartItemRow).join("")}
            <a class="continue-link" href="/web/catalog" data-nav-link>← Вернуться к каталогу</a>
          </section>
          ${checkoutPanel}
        </div>
      </div>
    `;
  }

  function renderNotFound() {
    return `
      <section class="not-found">
        <p class="eyebrow">Страница не найдена</p>
        <h1>Похоже, такой страницы нет</h1>
        <a class="button button-primary" href="/web/" data-nav-link>На главную <span aria-hidden="true">→</span></a>
      </section>
    `;
  }

  function renderCatalogUnavailable() {
    return `
      <section class="catalog-unavailable">
        <p class="eyebrow">Каталог временно недоступен</p>
        <h1>Не удалось загрузить товары</h1>
        <p>${escapeHtml(catalogError || "Проверьте, запущен ли сервис каталога.")}</p>
        <button class="button button-primary" type="button" data-retry-catalog>Повторить загрузку</button>
      </section>
    `;
  }

  function renderRoute() {
    const route = getRoute();
    setActiveNavigation(route.name);
    updateCartBadge();
    updateAccountLink();

    if (catalogError && ["home", "catalog", "product", "cart"].includes(route.name)) {
      document.querySelector("#route-view").innerHTML = renderCatalogUnavailable();
      return;
    }

    const routeView = document.querySelector("#route-view");
    if (route.name === "home") {
      routeView.innerHTML = renderHome();
      return;
    }
    if (route.name === "catalog") {
      routeView.innerHTML = renderCatalog(route);
      renderCatalogResults(route.category);
      return;
    }
    if (route.name === "product") {
      routeView.innerHTML = renderProduct(route);
      return;
    }
    if (route.name === "how-to-order") {
      routeView.innerHTML = renderHowToOrder();
      return;
    }
    if (route.name === "about") {
      routeView.innerHTML = renderAbout();
      return;
    }
    if (route.name === "account") {
      routeView.innerHTML = renderAccount();
      document.querySelector("#login-form")?.addEventListener("submit", submitLogin);
      document.querySelector("#register-form")?.addEventListener("submit", submitRegister);
      return;
    }
    if (route.name === "admin") {
      routeView.innerHTML = renderAdmin();
      document.querySelector("#admin-login-form")?.addEventListener("submit", submitAdminLogin);
      return;
    }
    if (route.name === "admin") {
      routeView.innerHTML = renderAdmin();
      document.querySelector("#admin-login-form")?.addEventListener("submit", submitAdminLogin);
      return;
    }
    if (route.name === "support") {
      routeView.innerHTML = renderSupport();
      document.querySelector("#support-form")?.addEventListener("submit", submitSupportRequest);
      return;
    }
    if (route.name === "cart") {
      routeView.innerHTML = renderCartPage();
      document.querySelector("#checkout-form")?.addEventListener("submit", submitOrder);
      return;
    }
    routeView.innerHTML = renderNotFound();
  }

  async function loadProducts() {
    const response = await fetch(api.catalog, { cache: "no-store" });
    const data = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(data)) {
      throw new Error(data?.error || "Сервис каталога не ответил.");
    }

    products = data;
    cart = Object.fromEntries(Object.entries(cart).flatMap(([id, quantity]) => {
      const product = products.find((item) => item.id === Number(id));
      if (!product || product.stock < 1) {
        return [];
      }
      return [[id, Math.min(quantity, product.stock, 10)]];
    }));
    saveCart();
    catalogError = "";
  }

  async function checkServices() {
    const checks = await Promise.allSettled([
      fetch("/api/catalog/health", { cache: "no-store" }),
      fetch("/api/orders-health", { cache: "no-store" })
    ]);
    const isOnline = checks.every((check) => check.status === "fulfilled" && check.value.ok);
    setServiceStatus(isOnline);
  }

  async function loadCurrentUser() {
    try {
      const response = await fetch(api.me, { cache: "no-store", credentials: "same-origin" });
      const data = await response.json().catch(() => null);
      currentUser = response.ok && data?.user ? data.user : null;
    } catch {
      currentUser = null;
    }
    updateAccountLink();
    return currentUser;
  }

  async function loadAccountOrders() {
    if (!currentUser) {
      accountOrders = [];
      accountOrdersLoading = false;
      accountOrdersError = "";
      return;
    }

    accountOrdersLoading = true;
    accountOrdersError = "";
    try {
      const response = await fetch(api.myOrders, {
        cache: "no-store",
        credentials: "same-origin"
      });
      const data = await response.json().catch(() => null);
      if (response.status === 401) {
        currentUser = null;
        accountOrders = [];
        updateAccountLink();
        throw new Error("Сессия завершилась. Войдите в аккаунт ещё раз.");
      }
      if (!response.ok || !Array.isArray(data?.orders)) {
        throw new Error(data?.error || "Не удалось загрузить историю заказов.");
      }
      accountOrders = data.orders;
    } catch (error) {
      accountOrdersError = error.message || "Не удалось загрузить историю заказов.";
    } finally {
      accountOrdersLoading = false;
    }
  }

  async function loadAdminSession() {
    try {
      const response = await fetch(api.adminMe, { cache: "no-store", credentials: "same-origin" });
      const data = await response.json().catch(() => null);
      adminAuthenticated = response.ok && data?.admin === true;
    } catch {
      adminAuthenticated = false;
    }
    return adminAuthenticated;
  }

  async function loadAdminOrders() {
    if (!adminAuthenticated) {
      adminOrders = [];
      adminOrdersLoading = false;
      adminOrdersError = "";
      return;
    }

    adminOrdersLoading = true;
    adminOrdersError = "";
    try {
      const response = await fetch(api.adminOrders, {
        cache: "no-store",
        credentials: "same-origin"
      });
      const data = await response.json().catch(() => null);
      if (response.status === 401) {
        adminAuthenticated = false;
        adminOrders = [];
        throw new Error("Сессия оператора завершилась. Войдите ещё раз.");
      }
      if (!response.ok || !Array.isArray(data?.orders)) {
        throw new Error(data?.error || "Не удалось загрузить очередь заказов.");
      }
      adminOrders = data.orders;
    } catch (error) {
      adminOrdersError = error.message || "Не удалось загрузить очередь заказов.";
    } finally {
      adminOrdersLoading = false;
    }
  }

  function addToCart(productId) {
    const product = products.find((item) => item.id === productId);
    if (!product) {
      return;
    }

    const currentQuantity = Number(cart[productId] || 0);
    if (currentQuantity >= Math.min(product.stock, 10)) {
      showToast("Достигнуто максимальное количество этого товара.", true);
      return;
    }

    cart[productId] = currentQuantity + 1;
    lastOrder = null;
    saveCart();
    updateCartBadge();
    showToast(`${product.name} добавлен в корзину.`);
  }

  function changeQuantity(productId, difference) {
    const product = products.find((item) => item.id === productId);
    const currentQuantity = Number(cart[productId] || 0);
    if (!product || currentQuantity < 1) {
      return;
    }

    const updatedQuantity = currentQuantity + difference;
    if (updatedQuantity < 1) {
      delete cart[productId];
    } else if (updatedQuantity <= Math.min(product.stock, 10)) {
      cart[productId] = updatedQuantity;
    }
    saveCart();
    updateCartBadge();
    if (getRoute().name === "cart") {
      renderRoute();
    }
  }

  async function submitAdminLogin(event) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const key = String(formData.get("key") || "");
    const submitButton = document.querySelector("#admin-login-submit");
    const errorMessage = document.querySelector("#admin-login-error");

    errorMessage.hidden = true;
    if (key.length < 32) {
      errorMessage.textContent = "Введите локальный ключ оператора.";
      errorMessage.hidden = false;
      document.querySelector("#admin-key")?.focus();
      return;
    }

    submitButton.disabled = true;
    submitButton.textContent = "Проверяем ключ…";
    try {
      const response = await fetch(api.adminLogin, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        signal: AbortSignal.timeout(12000),
        body: JSON.stringify({ key })
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || data?.admin !== true) {
        throw new Error(data?.error || "Не удалось войти в режим оператора.");
      }
      adminAuthenticated = true;
      await loadAdminOrders();
      renderRoute();
      showToast("Режим оператора включён.");
    } catch (error) {
      errorMessage.textContent = error.name === "TimeoutError"
        ? "Сервис заказов не ответил. Попробуйте ещё раз."
        : error.message || "Не удалось войти.";
      errorMessage.hidden = false;
    } finally {
      if (submitButton.isConnected) {
        submitButton.disabled = false;
        submitButton.textContent = "Войти в режим оператора";
      }
    }
  }

  async function logoutAdmin() {
    try {
      const response = await fetch(api.adminLogout, {
        method: "POST",
        credentials: "same-origin",
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) {
        throw new Error("Не удалось завершить сессию оператора.");
      }
      adminAuthenticated = false;
      adminOrders = [];
      renderRoute();
      showToast("Режим оператора выключен.");
    } catch (error) {
      showToast(error.message || "Не удалось выйти из режима оператора.", true);
    }
  }

  async function setAdminOrderStatus(orderId, button) {
    const card = button.closest(".admin-order-card");
    const nextStatus = card?.querySelector("[data-admin-status-select]")?.value || "";
    if (!nextStatus) {
      return;
    }

    button.disabled = true;
    button.textContent = "Сохраняем…";
    try {
      const response = await fetch(`${api.adminOrders}/${encodeURIComponent(orderId)}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        signal: AbortSignal.timeout(12000),
        body: JSON.stringify({ status: nextStatus })
      });
      const data = await response.json().catch(() => null);
      if (response.status === 401) {
        adminAuthenticated = false;
        adminOrders = [];
        renderRoute();
        showToast("Сессия оператора завершилась. Войдите снова.", true);
        return;
      }
      if (!response.ok || !data?.order) {
        throw new Error(data?.error || "Не удалось обновить статус.");
      }
      adminOrders = adminOrders.map((order) => order.id === orderId ? data.order : order);
      renderRoute();
      showToast(`Статус ${orderId}: ${nextStatus}.`);
    } catch (error) {
      button.disabled = false;
      button.textContent = "Обновить статус";
      showToast(error.message || "Не удалось обновить статус.", true);
    }
  }

  async function submitLogin(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const submitButton = document.querySelector("#login-submit");
    const errorMessage = document.querySelector("#login-error");
    const formData = new FormData(form);
    const email = String(formData.get("email") || "").trim();
    const password = String(formData.get("password") || "");

    errorMessage.hidden = true;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !password) {
      errorMessage.textContent = "Введите email и пароль.";
      errorMessage.hidden = false;
      return;
    }

    submitButton.disabled = true;
    submitButton.textContent = "Входим…";
    try {
      const response = await fetch(api.login, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        signal: AbortSignal.timeout(12000),
        body: JSON.stringify({ email, password })
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.user) {
        throw new Error(data?.error || "Не удалось войти.");
      }
      currentUser = data.user;
      updateAccountLink();
      await loadAccountOrders();
      renderRoute();
      showToast("Вы вошли в аккаунт.");
    } catch (error) {
      errorMessage.textContent = error.name === "TimeoutError"
        ? "Сервис аккаунтов не ответил. Попробуйте ещё раз."
        : error.message || "Не удалось войти.";
      errorMessage.hidden = false;
    } finally {
      if (submitButton.isConnected) {
        submitButton.disabled = false;
        submitButton.textContent = "Войти";
      }
    }
  }

  async function submitRegister(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const submitButton = document.querySelector("#register-submit");
    const errorMessage = document.querySelector("#register-error");
    const formData = new FormData(form);
    const name = String(formData.get("name") || "").trim();
    const email = String(formData.get("email") || "").trim().toLowerCase();
    const phone = normalizeRussianPhone(formData.get("phone"));
    const password = String(formData.get("password") || "");
    const passwordConfirm = String(formData.get("passwordConfirm") || "");

    errorMessage.hidden = true;
    if (name.length < 2 || name.length > 60) {
      errorMessage.textContent = "Введите имя от 2 до 60 символов.";
      errorMessage.hidden = false;
      document.querySelector("#register-name")?.focus();
      return;
    }
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errorMessage.textContent = "Введите корректный email.";
      errorMessage.hidden = false;
      document.querySelector("#register-email")?.focus();
      return;
    }
    if (!phone) {
      errorMessage.textContent = "Введите российский номер в формате +7 (900) 000-00-00.";
      errorMessage.hidden = false;
      document.querySelector("#register-phone")?.focus();
      return;
    }
    if (password.length < 8 || password.length > 128) {
      errorMessage.textContent = "Пароль должен содержать от 8 до 128 символов.";
      errorMessage.hidden = false;
      document.querySelector("#register-password")?.focus();
      return;
    }
    if (password !== passwordConfirm) {
      errorMessage.textContent = "Пароли не совпадают.";
      errorMessage.hidden = false;
      document.querySelector("#register-password-confirm")?.focus();
      return;
    }

    submitButton.disabled = true;
    submitButton.textContent = "Создаём аккаунт…";
    try {
      const response = await fetch(api.register, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        signal: AbortSignal.timeout(12000),
        body: JSON.stringify({ name, email, phone, password })
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.user) {
        throw new Error(data?.error || "Не удалось создать аккаунт.");
      }
      currentUser = data.user;
      updateAccountLink();
      await loadAccountOrders();
      renderRoute();
      showToast("Аккаунт создан.");
    } catch (error) {
      errorMessage.textContent = error.name === "TimeoutError"
        ? "Сервис аккаунтов не ответил. Попробуйте ещё раз."
        : error.message || "Не удалось создать аккаунт.";
      errorMessage.hidden = false;
    } finally {
      if (submitButton.isConnected) {
        submitButton.disabled = false;
        submitButton.textContent = "Создать аккаунт";
      }
    }
  }

  async function logoutUser() {
    try {
      const response = await fetch(api.logout, {
        method: "POST",
        credentials: "same-origin",
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) {
        throw new Error("Не удалось завершить сессию.");
      }
      currentUser = null;
      accountOrders = [];
      accountOrdersError = "";
      lastOrder = null;
      updateAccountLink();
      renderRoute();
      showToast("Вы вышли из аккаунта.");
    } catch (error) {
      showToast(error.message || "Не удалось выйти из аккаунта.", true);
    }
  }

  async function cancelAccountOrder(orderId, button) {
    if (!window.confirm(`Отменить заказ ${orderId}?`)) {
      return;
    }

    button.disabled = true;
    button.textContent = "Отменяем…";
    try {
      const response = await fetch(`${api.orders}/${encodeURIComponent(orderId)}/cancel`, {
        method: "POST",
        credentials: "same-origin",
        signal: AbortSignal.timeout(12000)
      });
      const data = await response.json().catch(() => null);
      if (response.status === 401) {
        currentUser = null;
        accountOrders = [];
        accountOrdersError = "";
        lastOrder = null;
        updateAccountLink();
        renderRoute();
        showToast("Сессия завершилась. Войдите в аккаунт.", true);
        return;
      }
      if (!response.ok || !data?.order) {
        throw new Error(data?.error || "Не удалось отменить заказ.");
      }
      accountOrders = accountOrders.map((order) => order.id === orderId ? data.order : order);
      renderRoute();
      showToast("Заказ отменён.");
    } catch (error) {
      button.disabled = false;
      button.textContent = "Отменить заказ";
      showToast(error.message || "Не удалось отменить заказ.", true);
    }
  }

  async function submitOrder(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const submitButton = document.querySelector("#checkout-submit");
    const errorMessage = document.querySelector("#form-error");
    if (!currentUser) {
      navigate("/web/account");
      return;
    }
    const formData = new FormData(form);
    const paymentMethod = String(formData.get("paymentMethod") || "");
    const items = Object.entries(cart).map(([productId, quantity]) => ({
      productId: Number(productId),
      quantity
    }));

    errorMessage.hidden = true;
    if (!Object.hasOwn(paymentMethodLabels, paymentMethod)) {
      errorMessage.textContent = "Выберите оплату наличными или картой при получении.";
      errorMessage.hidden = false;
      document.querySelector('input[name="paymentMethod"]')?.focus();
      return;
    }
    if (items.length === 0) {
      showToast("Сначала добавьте товар в корзину.", true);
      return;
    }

    submitButton.disabled = true;
    submitButton.textContent = "Сохраняем заказ…";
    try {
      const response = await fetch(api.orders, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        signal: AbortSignal.timeout(12000),
        body: JSON.stringify({
          paymentMethod,
          items
        })
      });
      const data = await response.json().catch(() => null);
      if (response.status === 401) {
        currentUser = null;
        accountOrders = [];
        lastOrder = null;
        updateAccountLink();
        renderRoute();
        showToast("Сессия завершилась. Войдите в аккаунт, чтобы оформить заказ.", true);
        return;
      }
      if (!response.ok || !data?.order) {
        throw new Error(data?.error || "Не удалось сохранить заказ.");
      }

      lastOrder = data.order;
      accountOrders = [data.order, ...accountOrders];
      cart = {};
      saveCart();
      renderRoute();
      showToast("Заказ оформлен.");
    } catch (error) {
      errorMessage.textContent = error.name === "TimeoutError"
        ? "Сервис заказов не ответил. Проверьте, что запущено окно TechMarket Orders."
        : error.message || "Не удалось оформить заказ. Проверьте подключение и повторите попытку.";
      errorMessage.hidden = false;
      document.querySelector("#form-error")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    } finally {
      const currentButton = document.querySelector("#checkout-submit");
      if (currentButton) {
        currentButton.disabled = false;
        currentButton.innerHTML = 'Оформить заказ <span aria-hidden="true">→</span>';
      }
    }
  }

  async function submitSupportRequest(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const submitButton = document.querySelector("#support-submit");
    const errorMessage = document.querySelector("#support-form-error");
    const formData = new FormData(form);
    const customerName = String(formData.get("customerName") || "").trim();
    const email = String(formData.get("email") || "").trim();
    const rawPhone = String(formData.get("phone") || "").trim();
    const phone = rawPhone ? normalizeRussianPhone(rawPhone) : "";
    const subject = String(formData.get("subject") || "").trim() || "Вопрос по товарам";
    const message = String(formData.get("message") || "").trim();

    errorMessage.hidden = true;
    if (customerName.length < 2 || customerName.length > 60) {
      errorMessage.textContent = "Введите имя от 2 до 60 символов.";
      errorMessage.hidden = false;
      document.querySelector("#support-name")?.focus();
      return;
    }
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errorMessage.textContent = "Укажите корректный адрес электронной почты.";
      errorMessage.hidden = false;
      document.querySelector("#support-email")?.focus();
      return;
    }
    if (rawPhone && !phone) {
      errorMessage.textContent = "Введите российский номер в формате +7 (900) 000-00-00 или оставьте поле пустым.";
      errorMessage.hidden = false;
      document.querySelector("#support-phone")?.focus();
      return;
    }
    if (subject.length < 2 || subject.length > 100) {
      errorMessage.textContent = "Тема должна содержать от 2 до 100 символов.";
      errorMessage.hidden = false;
      document.querySelector("#support-subject")?.focus();
      return;
    }
    if (message.length < 10 || message.length > 2000) {
      errorMessage.textContent = "Сообщение должно содержать от 10 до 2000 символов.";
      errorMessage.hidden = false;
      document.querySelector("#support-message")?.focus();
      return;
    }

    submitButton.disabled = true;
    submitButton.textContent = "Отправляем…";
    try {
      const response = await fetch(api.support, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ customerName, email, phone, subject, message })
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.supportRequest) {
        throw new Error(data?.error || "Не удалось сохранить обращение.");
      }

      lastSupportRequest = { ...data.supportRequest, email };
      renderRoute();
      showToast("Обращение принято.");
    } catch (error) {
      errorMessage.textContent = error.name === "TimeoutError"
        ? "Сервис поддержки не ответил. Попробуйте ещё раз или напишите нам на email."
        : error.message || "Не удалось отправить обращение. Попробуйте ещё раз.";
      errorMessage.hidden = false;
      document.querySelector("#support-form-error")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    } finally {
      const currentButton = document.querySelector("#support-submit");
      if (currentButton) {
        currentButton.disabled = false;
        currentButton.innerHTML = 'Отправить вопрос <span aria-hidden="true">→</span>';
      }
    }
  }

  function attachListeners() {
    appRoot.addEventListener("click", (event) => {
      const navigationLink = event.target.closest("[data-nav-link]");
      if (navigationLink && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.button === 0) {
        event.preventDefault();
        navigate(navigationLink.href);
        return;
      }

      const logoutButton = event.target.closest("[data-logout]");
      if (logoutButton) {
        logoutUser();
        return;
      }

      const cancelOrderButton = event.target.closest("[data-cancel-order]");
      if (cancelOrderButton) {
        cancelAccountOrder(cancelOrderButton.dataset.cancelOrder, cancelOrderButton);
        return;
      }

      if (event.target.closest("[data-reload-orders]")) {
        loadAccountOrders().then(renderRoute);
        return;
      }

      if (event.target.closest("[data-admin-logout]")) {
        logoutAdmin();
        return;
      }

      const adminStatusButton = event.target.closest("[data-admin-set-status]");
      if (adminStatusButton) {
        setAdminOrderStatus(adminStatusButton.dataset.adminSetStatus, adminStatusButton);
        return;
      }

      if (event.target.closest("[data-admin-refresh]")) {
        loadAdminOrders().then(renderRoute);
        return;
      }

      const addButton = event.target.closest("[data-add-to-cart]");
      if (addButton) {
        addToCart(Number(addButton.dataset.addToCart));
        return;
      }

      const categoryButton = event.target.closest("[data-category-filter]");
      if (categoryButton) {
        const selectedCategory = categoryButton.dataset.categoryFilter;
        const url = new URL(window.location.href);
        url.searchParams.set("category", selectedCategory);
        window.history.replaceState({}, "", `${url.pathname}${url.search}`);
        document.querySelectorAll("[data-category-filter]").forEach((button) => {
          const isSelected = button.dataset.categoryFilter === selectedCategory;
          button.classList.toggle("is-selected", isSelected);
          button.setAttribute("aria-pressed", String(isSelected));
        });
        renderCatalogResults(selectedCategory);
        return;
      }

      const quantityButton = event.target.closest("[data-quantity-change]");
      if (quantityButton) {
        changeQuantity(Number(quantityButton.dataset.productId), Number(quantityButton.dataset.quantityChange));
        return;
      }

      const removeButton = event.target.closest("[data-remove-item]");
      if (removeButton) {
        delete cart[removeButton.dataset.removeItem];
        saveCart();
        updateCartBadge();
        renderRoute();
        return;
      }

      if (event.target.closest("[data-clear-search]")) {
        searchText = "";
        sortMode = "recommended";
        const url = new URL(window.location.href);
        url.searchParams.delete("category");
        window.history.replaceState({}, "", `${url.pathname}${url.search}`);
        renderRoute();
        return;
      }

      if (event.target.closest("[data-retry-catalog]")) {
        const retryButton = event.target.closest("[data-retry-catalog]");
        retryButton.disabled = true;
        loadProducts()
          .then(() => {
            renderRoute();
            checkServices();
          })
          .catch((error) => {
            catalogError = error.message || "Не удалось загрузить каталог.";
            renderRoute();
          });
      }
    });

    appRoot.addEventListener("input", (event) => {
      if (event.target.id === "search-input") {
        searchText = event.target.value;
        const route = getRoute();
        renderCatalogResults(route.category || "Все товары");
      }
    });

    appRoot.addEventListener("change", (event) => {
      if (event.target.id === "sort-select") {
        sortMode = event.target.value;
        const route = getRoute();
        renderCatalogResults(route.category || "Все товары");
      }
    });

    window.addEventListener("popstate", () => {
      if (lastOrder && getRoute().name !== "cart") {
        lastOrder = null;
      }
      renderRoute();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "/" && getRoute().name === "catalog" &&
          !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) {
        event.preventDefault();
        document.querySelector("#search-input")?.focus();
      }
    });
  }

  async function initialize() {
    try {
      const shellResponse = await fetch("/shared/app-shell.html", { cache: "no-store" });
      if (!shellResponse.ok) {
        throw new Error("Не удалось загрузить оболочку сайта.");
      }
      appRoot.innerHTML = await shellResponse.text();
    } catch {
      appRoot.innerHTML = '<div class="page-loading">Не удалось загрузить интерфейс. Перезапустите веб-сервер.</div>';
      return;
    }

    attachListeners();
    updateCartBadge();
    const [catalogResult, , userResult, adminResult] = await Promise.allSettled([
      loadProducts(),
      checkServices(),
      loadCurrentUser(),
      loadAdminSession()
    ]);
    if (catalogResult.status === "rejected") {
      catalogError = catalogResult.reason?.message || "Сервис каталога недоступен.";
    }
    if (userResult.status === "fulfilled" && userResult.value) {
      await loadAccountOrders();
    }
    if (adminResult.status === "fulfilled" && adminResult.value) {
      await loadAdminOrders();
    }
    renderRoute();
  }

  initialize();
})();
