import { createServer as createHttpServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createDatabase } from "./database.mjs";
import {
  AuthError,
  accountIdentifier,
  clearLoginFailures,
  clearSessionCookie,
  createSession,
  decryptTotpSecret,
  hashPassword,
  isLoginLocked,
  makeUserId,
  normalizeEmail,
  publicUser,
  recordFailedLogin,
  requireSession,
  revokeSession,
  verifyPassword,
  verifyTotp
} from "./auth.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDirectory = path.resolve(here, "../../storefront/public");
const freeDeliveryThreshold = 49900;
const deliveryCharge = 3500;
const jsonHeaders = {
  "content-type": "application/json; charset=utf-8",
  "x-content-type-options": "nosniff"
};

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendJson(response, status, body) {
  response.writeHead(status, { ...jsonHeaders, "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

function success(response, requestId, data, status = 200, meta = {}, headers = {}) {
  response.writeHead(status, { ...jsonHeaders, "cache-control": "no-store", ...headers });
  response.end(JSON.stringify({ success: true, data, meta: { requestId, ...meta } }));
}

function fail(response, requestId, status, code, message) {
  sendJson(response, status, {
    success: false,
    error: { code, message },
    meta: { requestId }
  });
}

function parseCartId(value) {
  if (typeof value !== "string" || !/^[0-9a-f-]{36}$/i.test(value)) {
    throw new ApiError(400, "INVALID_CART_ID", "A valid cart ID is required.");
  }
  return value;
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16_384) {
      throw new ApiError(413, "REQUEST_TOO_LARGE", "The request body is too large.");
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ApiError(400, "INVALID_JSON", "The request body must be valid JSON.");
  }
}

function ensureCart(db, cartId) {
  db.prepare("INSERT INTO carts (id) VALUES (?) ON CONFLICT(id) DO NOTHING").run(cartId);
}

function getCart(db, cartId) {
  const items = db.prepare(`
    SELECT p.id AS productId, p.sku, p.name, p.category, p.emoji, p.tone,
      p.price_in_paise AS priceInPaise, ci.quantity,
      i.available_quantity AS availableQuantity
    FROM cart_items ci
    JOIN products p ON p.id = ci.product_id
    JOIN inventory i ON i.product_id = p.id
    WHERE ci.cart_id = ?
    ORDER BY p.name
  `).all(cartId).map(item => ({ ...item, lineTotalInPaise: item.priceInPaise * item.quantity }));
  const subtotalInPaise = items.reduce((sum, item) => sum + item.lineTotalInPaise, 0);
  const shippingInPaise = subtotalInPaise === 0 || subtotalInPaise >= freeDeliveryThreshold ? 0 : deliveryCharge;

  return {
    items,
    subtotalInPaise,
    shippingInPaise,
    discountInPaise: 0,
    totalInPaise: subtotalInPaise + shippingInPaise
  };
}

function validateOrderInput(body) {
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const phone = typeof body?.phone === "string" ? body.phone.trim() : "";
  const line1 = typeof body?.address === "string" ? body.address.trim() : "";
  const city = typeof body?.city === "string" ? body.city.trim() : "";
  const postalCode = typeof body?.postalCode === "string" ? body.postalCode.trim() : "";

  if (name.length < 2 || name.length > 100) {
    throw new ApiError(400, "INVALID_NAME", "Enter a name between 2 and 100 characters.");
  }
  if (!/^[+0-9 ()-]{8,20}$/.test(phone)) {
    throw new ApiError(400, "INVALID_PHONE", "Enter a valid phone number.");
  }
  if (line1.length < 5 || line1.length > 200 || city.length < 2 || city.length > 80) {
    throw new ApiError(400, "INVALID_ADDRESS", "Enter a street address and city.");
  }
  if (!/^[a-zA-Z0-9 -]{4,12}$/.test(postalCode)) {
    throw new ApiError(400, "INVALID_POSTAL_CODE", "Enter a valid postal code.");
  }

  return { name, phone, address: { line1, city, postalCode } };
}

function createOrder(db, { cartId, requestKey, customer, requestFingerprint }) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const previous = db.prepare(`
      SELECT id, order_number AS orderNumber, request_fingerprint AS requestFingerprint
      FROM orders WHERE request_key = ?
    `).get(requestKey);
    if (previous) {
      if (previous.requestFingerprint !== requestFingerprint) {
        throw new ApiError(409, "IDEMPOTENCY_KEY_REUSED", "This idempotency key was already used for a different checkout.");
      }
      db.exec("COMMIT");
      return { order: previous, replayed: true };
    }

    const cart = getCart(db, cartId);
    if (!cart.items.length) {
      throw new ApiError(409, "CART_EMPTY", "Add an item to your cart before checking out.");
    }

    const orderId = randomUUID();
    const orderNumber = `MF-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`;
    const addressJson = JSON.stringify(customer.address);
    const insertOrder = db.prepare(`
      INSERT INTO orders (
        id, order_number, request_key, request_fingerprint, customer_name, customer_phone, address_json,
        subtotal_in_paise, shipping_in_paise, discount_in_paise, total_in_paise, status, payment_method
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertOrder.run(
      orderId,
      orderNumber,
      requestKey,
      requestFingerprint,
      customer.name,
      customer.phone,
      addressJson,
      cart.subtotalInPaise,
      cart.shippingInPaise,
      0,
      cart.totalInPaise,
      "CONFIRMED",
      "CASH_ON_DELIVERY"
    );

    const reserveStock = db.prepare(`
      UPDATE inventory
      SET available_quantity = available_quantity - ?, updated_at = CURRENT_TIMESTAMP
      WHERE product_id = ? AND available_quantity >= ?
    `);
    const insertOrderItem = db.prepare(`
      INSERT INTO order_items (id, order_id, product_id, product_name, sku, quantity, unit_price_in_paise)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertMovement = db.prepare(`
      INSERT INTO stock_movements (id, product_id, order_id, movement_type, quantity_delta)
      VALUES (?, ?, ?, 'ORDER_FULFILLED', ?)
    `);

    for (const item of cart.items) {
      const reserved = reserveStock.run(item.quantity, item.productId, item.quantity);
      if (reserved.changes !== 1) {
        throw new ApiError(409, "OUT_OF_STOCK", `${item.name} no longer has enough stock.`);
      }
      insertOrderItem.run(
        randomUUID(),
        orderId,
        item.productId,
        item.name,
        item.sku,
        item.quantity,
        item.priceInPaise
      );
      insertMovement.run(randomUUID(), item.productId, orderId, -item.quantity);
    }

    db.prepare("DELETE FROM cart_items WHERE cart_id = ?").run(cartId);
    db.exec("COMMIT");
    return { order: { id: orderId, orderNumber }, replayed: false };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function orderDetails(db, id) {
  const order = db.prepare(`
    SELECT id, order_number AS orderNumber, status, payment_method AS paymentMethod,
      subtotal_in_paise AS subtotalInPaise, shipping_in_paise AS shippingInPaise,
      discount_in_paise AS discountInPaise, total_in_paise AS totalInPaise,
      created_at AS createdAt
    FROM orders WHERE id = ?
  `).get(id);
  if (!order) return null;
  order.items = db.prepare(`
    SELECT product_name AS name, sku, quantity, unit_price_in_paise AS unitPriceInPaise
    FROM order_items WHERE order_id = ? ORDER BY rowid
  `).all(id);
  return order;
}

async function serveStatic(response, pathname) {
  const staticRoutes = {
    "/": "index.html",
    "/login": "customer-login.html",
    "/admin/login": "admin-login.html",
    "/seller/login": "seller-login.html",
    "/delivery/login": "delivery-login.html"
  };
  const requested = staticRoutes[pathname] ?? pathname.slice(1);
  const filePath = path.resolve(publicDirectory, requested);
  if (!filePath.startsWith(`${publicDirectory}${path.sep}`)) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }
  const contentTypes = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml"
  };
  try {
    const content = await readFile(filePath);
    response.writeHead(200, {
      "content-type": contentTypes[path.extname(filePath)] ?? "application/octet-stream",
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
      "content-security-policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"
    });
    response.end(content);
  } catch {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("Not found");
  }
}

function auditAuth(db, userId, audience, eventType) {
  db.prepare(`
    INSERT INTO auth_audit_events (id, user_id, audience, event_type)
    VALUES (?, ?, ?, ?)
  `).run(randomUUID(), userId ?? null, audience, eventType);
}

function validateRegistration(body, audience) {
  const displayName = typeof body?.displayName === "string" ? body.displayName.trim() : "";
  const businessName = typeof body?.businessName === "string" ? body.businessName.trim() : "";
  const phone = typeof body?.phone === "string" ? body.phone.trim() : "";
  const email = normalizeEmail(body?.email);
  if (displayName.length < 2 || displayName.length > 100) {
    throw new AuthError(400, "INVALID_NAME", "Enter a name between 2 and 100 characters.");
  }
  if (audience === "seller" && (businessName.length < 2 || businessName.length > 120)) {
    throw new AuthError(400, "INVALID_BUSINESS_NAME", "Enter a business name between 2 and 120 characters.");
  }
  if (audience === "delivery" && !/^[+0-9 ()-]{8,20}$/.test(phone)) {
    throw new AuthError(400, "INVALID_PHONE", "Enter a valid phone number.");
  }
  return { displayName, businessName, phone, email, passwordHash: hashPassword(body?.password) };
}

function registerAccount(db, audience, body) {
  const account = validateRegistration(body, audience);
  const userId = makeUserId();
  const status = audience === "customer" ? "ACTIVE" : "PENDING";
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`
      INSERT INTO users (id, email, display_name, password_hash, audience, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(userId, account.email, account.displayName, account.passwordHash, audience, status);
    if (audience === "seller") {
      db.prepare("INSERT INTO seller_profiles (user_id, business_name) VALUES (?, ?)")
        .run(userId, account.businessName);
    } else if (audience === "delivery") {
      db.prepare("INSERT INTO delivery_profiles (user_id, phone) VALUES (?, ?)")
        .run(userId, account.phone);
    }
    auditAuth(db, userId, audience, audience === "customer" ? "ACCOUNT_REGISTERED" : "APPLICATION_SUBMITTED");
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    if (String(error.message).includes("UNIQUE constraint failed: users.email")) {
      throw new AuthError(409, "ACCOUNT_EXISTS", "An account already uses that email address.");
    }
    throw error;
  }
  return { id: userId, email: account.email, audience, status };
}

function loginAccount(db, audience, body) {
  const email = normalizeEmail(body?.email);
  const identifier = accountIdentifier(audience, email);
  if (isLoginLocked(db, identifier)) {
    throw new AuthError(429, "LOGIN_LOCKED", "Too many unsuccessful sign-in attempts. Try again in 15 minutes.");
  }

  const user = db.prepare(`
    SELECT id, email, display_name AS displayName, password_hash AS passwordHash,
      audience, status, mfa_secret AS mfaSecret
    FROM users WHERE email = ? COLLATE NOCASE AND audience = ?
  `).get(email, audience);
  const passwordValid = verifyPassword(body?.password, user?.passwordHash);
  let mfaValid = audience !== "admin";
  if (audience === "admin" && user && passwordValid) {
    mfaValid = verifyTotp(
      decryptTotpSecret(user.mfaSecret),
      typeof body?.otp === "string" ? body.otp : ""
    );
  }

  if (!user || !passwordValid || !mfaValid || user.status === "DISABLED") {
    auditAuth(db, user?.id, audience, "LOGIN_FAILED");
    if (recordFailedLogin(db, identifier)) {
      throw new AuthError(429, "LOGIN_LOCKED", "Too many unsuccessful sign-in attempts. Try again in 15 minutes.");
    }
    throw new AuthError(401, "INVALID_CREDENTIALS", "Email, password, or security code is incorrect.");
  }
  if (user.status === "PENDING") {
    clearLoginFailures(db, identifier);
    auditAuth(db, user.id, audience, "LOGIN_BLOCKED_PENDING");
    throw new AuthError(403, "ACCOUNT_PENDING", "Your application is awaiting verification.");
  }

  clearLoginFailures(db, identifier);
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(new Date().toISOString());
  db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(new Date().toISOString(), user.id);
  auditAuth(db, user.id, audience, "LOGIN_SUCCEEDED");
  return { user: publicUser(user), session: createSession(db, user, audience) };
}

export function createApp({ db = createDatabase(":memory:") } = {}) {
  const server = createHttpServer(async (request, response) => {
    const requestId = randomUUID();
    const url = new URL(request.url ?? "/", "http://localhost");
    const { pathname } = url;

    try {
      if (!pathname.startsWith("/api/v1/")) {
        await serveStatic(response, pathname);
        return;
      }

      if (request.method === "GET" && pathname === "/api/v1/health") {
        success(response, requestId, { status: "ok" });
        return;
      }

      if (request.method === "POST" && pathname === "/api/v1/auth/customer/register") {
        const user = registerAccount(db, "customer", await readJson(request));
        success(response, requestId, { user }, 201);
        return;
      }

      if (request.method === "POST" && pathname === "/api/v1/auth/seller/apply") {
        const application = registerAccount(db, "seller", await readJson(request));
        success(response, requestId, { application }, 202);
        return;
      }

      if (request.method === "POST" && pathname === "/api/v1/auth/delivery/apply") {
        const application = registerAccount(db, "delivery", await readJson(request));
        success(response, requestId, { application }, 202);
        return;
      }

      const loginMatch = pathname.match(/^\/api\/v1\/auth\/(customer|admin|seller|delivery)\/login$/);
      if (request.method === "POST" && loginMatch) {
        const audience = loginMatch[1];
        const result = loginAccount(db, audience, await readJson(request));
        success(response, requestId, { user: result.user }, 200, {}, {
          "set-cookie": result.session.cookie
        });
        return;
      }

      const sessionMatch = pathname.match(/^\/api\/v1\/(customer|admin|seller|delivery)\/(me|session|logout)$/);
      if (sessionMatch && request.method === "GET" && sessionMatch[2] === "session") {
        try {
          success(response, requestId, {
            authenticated: true,
            user: requireSession(db, request, sessionMatch[1])
          });
        } catch (error) {
          if (!(error instanceof AuthError)) throw error;
          success(response, requestId, { authenticated: false });
        }
        return;
      }
      if (sessionMatch && request.method === "GET" && sessionMatch[2] === "me") {
        success(response, requestId, requireSession(db, request, sessionMatch[1]));
        return;
      }
      if (sessionMatch && request.method === "POST" && sessionMatch[2] === "logout") {
        const audience = sessionMatch[1];
        try {
          const user = requireSession(db, request, audience);
          auditAuth(db, user.id, audience, "LOGOUT");
        } catch (error) {
          if (!(error instanceof AuthError)) throw error;
        }
        revokeSession(db, request, audience);
        success(response, requestId, { signedOut: true }, 200, {}, {
          "set-cookie": clearSessionCookie(audience)
        });
        return;
      }

      const protectedAudience = pathname.match(/^\/api\/v1\/(customer|admin|seller|delivery)\/.+/);
      if (protectedAudience) requireSession(db, request, protectedAudience[1]);

      if (request.method === "GET" && pathname === "/api/v1/categories") {
        const categories = db.prepare("SELECT DISTINCT category AS name FROM products ORDER BY category").all();
        success(response, requestId, categories);
        return;
      }

      if (request.method === "GET" && pathname === "/api/v1/products") {
        const search = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
        const category = (url.searchParams.get("category") ?? "").trim().slice(0, 80);
        const sort = url.searchParams.get("sort") ?? "featured";
        const page = Math.max(1, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
        const limit = Math.min(48, Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "24", 10) || 24));
        const sortBy = {
          featured: "p.created_at DESC",
          "price-asc": "p.price_in_paise ASC",
          "price-desc": "p.price_in_paise DESC",
          name: "p.name COLLATE NOCASE ASC"
        }[sort];
        if (!sortBy) throw new ApiError(400, "INVALID_SORT", "Choose a supported sort order.");
        const where = [];
        const params = [];
        if (search) {
          where.push("(p.name LIKE ? OR p.description LIKE ? OR p.category LIKE ?)");
          const pattern = `%${search}%`;
          params.push(pattern, pattern, pattern);
        }
        if (category) {
          where.push("p.category = ?");
          params.push(category);
        }
        const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
        const total = db.prepare(`SELECT COUNT(*) AS count FROM products p ${whereSql}`).get(...params).count;
        const products = db.prepare(`
          SELECT p.id, p.sku, p.name, p.category, p.description, p.price_in_paise AS priceInPaise,
            p.compare_at_price_in_paise AS compareAtPriceInPaise, p.emoji, p.tone, p.badge,
            i.available_quantity AS availableQuantity
          FROM products p JOIN inventory i ON i.product_id = p.id
          ${whereSql}
          ORDER BY ${sortBy}
          LIMIT ? OFFSET ?
        `).all(...params, limit, (page - 1) * limit);
        success(response, requestId, products, 200, { pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
        return;
      }

      if (request.method === "GET" && pathname === "/api/v1/cart") {
        const cartId = parseCartId(url.searchParams.get("cartId"));
        ensureCart(db, cartId);
        success(response, requestId, getCart(db, cartId));
        return;
      }

      if (request.method === "POST" && pathname === "/api/v1/cart/items") {
        const body = await readJson(request);
        const cartId = parseCartId(body.cartId);
        const quantity = Number(body.quantity);
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10 || typeof body.productId !== "string") {
          throw new ApiError(400, "INVALID_CART_ITEM", "Choose a product and quantity from 1 to 10.");
        }
        ensureCart(db, cartId);
        const product = db.prepare(`
          SELECT p.name, i.available_quantity AS availableQuantity
          FROM products p JOIN inventory i ON i.product_id = p.id WHERE p.id = ?
        `).get(body.productId);
        if (!product) throw new ApiError(404, "PRODUCT_NOT_FOUND", "That product is no longer available.");
        const existing = db.prepare("SELECT quantity FROM cart_items WHERE cart_id = ? AND product_id = ?").get(cartId, body.productId);
        const nextQuantity = (existing?.quantity ?? 0) + quantity;
        if (nextQuantity > 10 || nextQuantity > product.availableQuantity) {
          throw new ApiError(409, "INSUFFICIENT_STOCK", `Only ${product.availableQuantity} ${product.name} available.`);
        }
        db.prepare(`
          INSERT INTO cart_items (cart_id, product_id, quantity) VALUES (?, ?, ?)
          ON CONFLICT(cart_id, product_id) DO UPDATE SET quantity = excluded.quantity
        `).run(cartId, body.productId, nextQuantity);
        db.prepare("UPDATE carts SET updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(cartId);
        success(response, requestId, getCart(db, cartId), 201);
        return;
      }

      const cartItemMatch = pathname.match(/^\/api\/v1\/cart\/items\/([0-9a-f-]{36})$/i);
      if (cartItemMatch && request.method === "PATCH") {
        const body = await readJson(request);
        const cartId = parseCartId(body.cartId);
        const quantity = Number(body.quantity);
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
          throw new ApiError(400, "INVALID_QUANTITY", "Quantity must be between 1 and 10.");
        }
        const product = db.prepare(`
          SELECT i.available_quantity AS availableQuantity FROM inventory i WHERE i.product_id = ?
        `).get(cartItemMatch[1]);
        if (!product) throw new ApiError(404, "PRODUCT_NOT_FOUND", "That product is no longer available.");
        if (quantity > product.availableQuantity) throw new ApiError(409, "INSUFFICIENT_STOCK", "There is not enough stock for that quantity.");
        const result = db.prepare("UPDATE cart_items SET quantity = ? WHERE cart_id = ? AND product_id = ?")
          .run(quantity, cartId, cartItemMatch[1]);
        if (result.changes !== 1) throw new ApiError(404, "CART_ITEM_NOT_FOUND", "That item is not in your cart.");
        success(response, requestId, getCart(db, cartId));
        return;
      }

      if (cartItemMatch && request.method === "DELETE") {
        const cartId = parseCartId(url.searchParams.get("cartId"));
        db.prepare("DELETE FROM cart_items WHERE cart_id = ? AND product_id = ?").run(cartId, cartItemMatch[1]);
        success(response, requestId, getCart(db, cartId));
        return;
      }

      if (request.method === "POST" && pathname === "/api/v1/orders") {
        const requestKey = request.headers["idempotency-key"];
        if (typeof requestKey !== "string" || requestKey.length < 8 || requestKey.length > 128) {
          throw new ApiError(400, "IDEMPOTENCY_KEY_REQUIRED", "Send a unique Idempotency-Key header.");
        }
        const body = await readJson(request);
        const cartId = parseCartId(body.cartId);
        const customer = validateOrderInput(body);
        const requestFingerprint = createHash("sha256")
          .update(JSON.stringify({ cartId, customer }))
          .digest("hex");
        const result = createOrder(db, { cartId, requestKey, customer, requestFingerprint });
        success(response, requestId, orderDetails(db, result.order.id), result.replayed ? 200 : 201, { replayed: result.replayed });
        return;
      }

      const orderMatch = pathname.match(/^\/api\/v1\/orders\/([0-9a-f-]{36})$/i);
      if (request.method === "GET" && orderMatch) {
        const order = orderDetails(db, orderMatch[1]);
        if (!order) throw new ApiError(404, "ORDER_NOT_FOUND", "We could not find that order.");
        success(response, requestId, order);
        return;
      }

      throw new ApiError(404, "NOT_FOUND", "The requested resource was not found.");
    } catch (error) {
      if (error instanceof AuthError) {
        fail(response, requestId, error.status, error.code, error.message);
        return;
      }
      if (error instanceof ApiError) {
        fail(response, requestId, error.status, error.code, error.message);
        return;
      }
      console.error(`[${requestId}] API request failed`, error);
      fail(response, requestId, 500, "INTERNAL_ERROR", "Something went wrong. Please try again.");
    }
  });
  server.database = db;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const port = Number.parseInt(process.env.PORT ?? "4000", 10);
  const server = createApp({ db: createDatabase() });
  server.listen(port, "0.0.0.0", () => {
    console.log(`MarketFlow is running at http://localhost:${port}`);
  });
}
