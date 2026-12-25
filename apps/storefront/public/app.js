const apiBase = "/api/v1";
const cartStorageKey = "marketflow.cart-id";
const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const state = {
  category: "",
  sort: "featured",
  query: "",
  cart: null,
  products: [],
  pagination: { total: 0 },
  wishlistOnly: false,
  savedProductIds: readSavedProductIds(),
  toastTimer: null
};
let cartId = localStorage.getItem(cartStorageKey);
if (!/^[0-9a-f-]{36}$/i.test(cartId ?? "")) {
  cartId = crypto.randomUUID();
  localStorage.setItem(cartStorageKey, cartId);
}

const byId = id => document.getElementById(id);
function readSavedProductIds() {
  try {
    const saved = JSON.parse(localStorage.getItem("marketflow.wishlist") ?? "[]");
    return Array.isArray(saved) ? saved.filter(id => typeof id === "string") : [];
  } catch {
    return [];
  }
}
const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]);
const formatMoney = paise => currency.format(paise / 100);

async function api(path, options = {}) {
  const response = await fetch(`${apiBase}${path}`, {
    ...options,
    headers: { "content-type": "application/json", ...options.headers }
  });
  const body = await response.json();
  if (!response.ok || !body.success) {
    throw new Error(body.error?.message ?? "Something went wrong. Please try again.");
  }
  return body;
}

function showToast(message) {
  const toast = byId("toast");
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove("visible"), 2600);
}

function renderCategories(categories) {
  const target = byId("categories");
  target.innerHTML = `<button class="category-chip active" type="button" data-category="">Everything <span>✳</span></button>` +
    categories.map(({ name }) => `<button class="category-chip" type="button" data-category="${escapeHtml(name)}">${escapeHtml(name)}</button>`).join("");
}

function renderProducts(products, pagination) {
  state.products = products;
  state.pagination = pagination;
  const visibleProducts = state.wishlistOnly
    ? products.filter(product => state.savedProductIds.includes(product.id))
    : products;
  byId("result-count").textContent = state.wishlistOnly
    ? `${visibleProducts.length} saved finds`
    : `${pagination.total} lovely finds`;
  byId("load-error").hidden = true;
  if (!visibleProducts.length) {
    byId("products").innerHTML = state.wishlistOnly
      ? `<div class="empty-results"><span>♡</span><strong>No saved finds just yet.</strong><p>Tap a heart on anything that catches your eye.</p></div>`
      : `<div class="empty-results"><span>🌱</span><strong>Nothing in this patch just yet.</strong><p>Try another search or category.</p></div>`;
    return;
  }
  byId("products").innerHTML = visibleProducts.map(product => `
    <article class="product-card">
      <div class="product-art tone-${escapeHtml(product.tone)}">
        ${product.badge ? `<span class="product-badge">${escapeHtml(product.badge)}</span>` : ""}
        <button class="favorite-button" type="button" aria-label="Save ${escapeHtml(product.name)} to wishlist" aria-pressed="${state.savedProductIds.includes(product.id)}">${state.savedProductIds.includes(product.id) ? "♥" : "♡"}</button>
        <span class="product-emoji" aria-hidden="true">${escapeHtml(product.emoji)}</span>
      </div>
      <div class="product-details">
        <span class="product-category">${escapeHtml(product.category)}</span>
        <div class="product-name-row"><h3 class="product-name">${escapeHtml(product.name)}</h3><span class="rating"><b>★</b> 4.9</span></div>
        <p class="product-description">${escapeHtml(product.description)}</p>
        <div class="product-buy-row">
          <span class="product-price">${formatMoney(product.priceInPaise)}${product.compareAtPriceInPaise ? ` <s>${formatMoney(product.compareAtPriceInPaise)}</s>` : ""}</span>
          <button class="add-button" type="button" data-add="${escapeHtml(product.id)}" ${product.availableQuantity < 1 ? "disabled" : ""}>
            ${product.availableQuantity < 1 ? "Sold out" : '<span aria-hidden="true">＋</span> Add'}
          </button>
        </div>
      </div>
    </article>`).join("");
}

async function loadCategories() {
  const { data } = await api("/categories");
  renderCategories(data);
}

async function loadProducts() {
  byId("load-error").hidden = true;
  byId("products").innerHTML = `<div class="empty-results"><span>✳</span><strong>Gathering the good stuff...</strong></div>`;
  const params = new URLSearchParams({ sort: state.sort, limit: "24" });
  if (state.category) params.set("category", state.category);
  if (state.query) params.set("q", state.query);
  try {
    const { data, meta } = await api(`/products?${params}`);
      renderProducts(data, meta.pagination);
  } catch {
    byId("products").innerHTML = "";
    byId("load-error").hidden = false;
    byId("result-count").textContent = "Market temporarily unavailable";
  }
}

function renderCart(cart) {
  state.cart = cart;
  const quantity = cart.items.reduce((sum, item) => sum + item.quantity, 0);
  byId("cart-count").textContent = quantity;
  byId("drawer-count").textContent = `(${quantity})`;
  byId("cart-subtotal").textContent = formatMoney(cart.subtotalInPaise);
  byId("cart-shipping").textContent = cart.shippingInPaise === 0 ? "Free" : formatMoney(cart.shippingInPaise);
  byId("cart-total").textContent = formatMoney(cart.totalInPaise);
  byId("checkout-total").textContent = formatMoney(cart.totalInPaise);
  const isEmpty = cart.items.length === 0;
  byId("cart-empty").classList.toggle("visible", isEmpty);
  byId("cart-summary").hidden = isEmpty;
  byId("cart-items").hidden = isEmpty;
  const remaining = Math.max(0, 49900 - cart.subtotalInPaise);
  byId("delivery-note").textContent = cart.subtotalInPaise >= 49900
    ? "Your delivery is on us. Thanks for shopping local ✳"
    : `Add ${formatMoney(remaining)} more and delivery is on us ✳`;
  byId("cart-items").innerHTML = cart.items.map(item => `
    <article class="cart-line">
      <div class="cart-line-art tone-${escapeHtml(item.tone)}" aria-hidden="true">${escapeHtml(item.emoji)}</div>
      <div>
        <h3 class="cart-line-name">${escapeHtml(item.name)}</h3>
        <span class="cart-line-price">${formatMoney(item.priceInPaise)} each</span>
        <div class="quantity-control" aria-label="Quantity controls for ${escapeHtml(item.name)}">
          <button type="button" data-quantity="${escapeHtml(item.productId)}" data-next="${item.quantity - 1}" aria-label="Remove one">−</button>
          <span>${item.quantity}</span>
          <button type="button" data-quantity="${escapeHtml(item.productId)}" data-next="${item.quantity + 1}" aria-label="Add one" ${item.quantity >= 10 || item.quantity >= item.availableQuantity ? "disabled" : ""}>＋</button>
        </div>
      </div>
      <span class="cart-line-total">${formatMoney(item.lineTotalInPaise)}</span>
    </article>`).join("");
}

async function refreshCart() {
  const { data } = await api(`/cart?cartId=${encodeURIComponent(cartId)}`);
  renderCart(data);
}

async function addToCart(productId) {
  const { data } = await api("/cart/items", {
    method: "POST",
    body: JSON.stringify({ cartId, productId, quantity: 1 })
  });
  renderCart(data);
  showToast("A little goodness added to your bag.");
}

async function changeQuantity(productId, nextQuantity) {
  const path = `/cart/items/${encodeURIComponent(productId)}`;
  const { data } = nextQuantity < 1
    ? await api(`${path}?cartId=${encodeURIComponent(cartId)}`, { method: "DELETE" })
    : await api(path, { method: "PATCH", body: JSON.stringify({ cartId, quantity: nextQuantity }) });
  renderCart(data);
}

function openCart() {
  byId("overlay").hidden = false;
  byId("cart-drawer").classList.add("open");
  byId("cart-drawer").setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
  byId("close-cart").focus();
}

function closeCart() {
  byId("overlay").hidden = true;
  byId("cart-drawer").classList.remove("open");
  byId("cart-drawer").setAttribute("aria-hidden", "true");
  document.body.style.overflow = "";
}

byId("categories").addEventListener("click", event => {
  const button = event.target.closest("[data-category]");
  if (!button) return;
  state.category = button.dataset.category;
  byId("categories").querySelectorAll(".category-chip").forEach(chip => chip.classList.toggle("active", chip === button));
  loadProducts();
});

byId("products").addEventListener("click", async event => {
  const favorite = event.target.closest(".favorite-button");
  if (favorite) {
    const productId = favorite.closest(".product-card").querySelector("[data-add]").dataset.add;
    const saved = state.savedProductIds.includes(productId);
    state.savedProductIds = saved
      ? state.savedProductIds.filter(id => id !== productId)
      : [...state.savedProductIds, productId];
    localStorage.setItem("marketflow.wishlist", JSON.stringify(state.savedProductIds));
    showToast(saved ? "Removed from your wishlist." : "Saved for another lovely day.");
    renderProducts(state.products, state.pagination);
    return;
  }
  const addButton = event.target.closest("[data-add]");
  if (!addButton) return;
  addButton.disabled = true;
  try {
    await addToCart(addButton.dataset.add);
  } catch (error) {
    showToast(error.message);
  } finally {
    addButton.disabled = false;
  }
});

byId("cart-items").addEventListener("click", async event => {
  const button = event.target.closest("[data-quantity]");
  if (!button) return;
  button.disabled = true;
  try {
    await changeQuantity(button.dataset.quantity, Number(button.dataset.next));
  } catch (error) {
    showToast(error.message);
    await refreshCart();
  }
});

byId("search-form").addEventListener("submit", event => event.preventDefault());
byId("search-input").addEventListener("input", event => {
  clearTimeout(state.searchTimer);
  state.searchTimer = setTimeout(() => {
    state.query = event.target.value.trim();
    loadProducts();
  }, 180);
});
byId("sort-select").addEventListener("change", event => {
  state.sort = event.target.value;
  loadProducts();
});
byId("wishlist-button").addEventListener("click", () => {
  state.wishlistOnly = !state.wishlistOnly;
  byId("wishlist-button").setAttribute("aria-pressed", String(state.wishlistOnly));
  byId("wishlist-button").setAttribute("aria-label", state.wishlistOnly ? "Show all products" : "Wishlist");
  renderProducts(state.products, state.pagination);
  byId("shop").scrollIntoView({ behavior: "smooth" });
});
byId("account-button").addEventListener("click", () => {
  showToast("Customer accounts are coming in the identity milestone.");
});
byId("retry-products").addEventListener("click", loadProducts);
byId("open-cart").addEventListener("click", async () => {
  try {
    await refreshCart();
    openCart();
  } catch (error) {
    showToast(error.message);
  }
});
byId("close-cart").addEventListener("click", closeCart);
byId("continue-shopping").addEventListener("click", closeCart);
byId("overlay").addEventListener("click", closeCart);
byId("checkout-button").addEventListener("click", () => {
  if (!state.cart?.items.length) return;
  closeCart();
  byId("checkout-error").hidden = true;
  byId("checkout-dialog").showModal();
});
byId("close-checkout").addEventListener("click", () => byId("checkout-dialog").close());
byId("checkout-form").addEventListener("submit", async event => {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('[type="submit"]');
  const errorText = byId("checkout-error");
  const fields = new FormData(event.currentTarget);
  const customer = Object.fromEntries(fields.entries());
  submit.disabled = true;
  submit.textContent = "Placing your order...";
  errorText.hidden = true;
  try {
    const { data: order } = await api("/orders", {
      method: "POST",
      headers: { "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ ...customer, cartId })
    });
    byId("checkout-dialog").close();
    byId("success-order-number").textContent = order.orderNumber;
    byId("success-total").textContent = formatMoney(order.totalInPaise);
    byId("success-dialog").showModal();
    event.currentTarget.reset();
    await refreshCart();
  } catch (error) {
    errorText.textContent = error.message;
    errorText.hidden = false;
  } finally {
    submit.disabled = false;
    submit.innerHTML = `Place my order <span id="checkout-total">${formatMoney(state.cart?.totalInPaise ?? 0)}</span>`;
  }
});
byId("close-success").addEventListener("click", () => byId("success-dialog").close());
byId("done-order").addEventListener("click", () => byId("success-dialog").close());
byId("success-dialog").addEventListener("close", () => {
  document.body.style.overflow = "";
  window.scrollTo({ top: 0, behavior: "smooth" });
});
byId("newsletter-form").addEventListener("submit", event => {
  event.preventDefault();
  showToast("Thanks for being here. The good notes are coming soon.");
  event.currentTarget.reset();
});
document.addEventListener("keydown", event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    byId("search-input").focus();
  }
  if (event.key === "Escape" && byId("cart-drawer").classList.contains("open")) closeCart();
});

Promise.all([loadCategories(), loadProducts(), refreshCart()]).catch(error => showToast(error.message));
