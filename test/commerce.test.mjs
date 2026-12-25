import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { createDatabase } from "../apps/api/src/database.mjs";
import { createApp } from "../apps/api/src/server.mjs";
import {
  createTotpCode,
  createTotpSecret,
  encryptTotpSecret,
  hashPassword
} from "../apps/api/src/auth.mjs";

let server;
let baseUrl;

beforeEach(async () => {
  server = createApp({ db: createDatabase(":memory:") });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  server.database.close();
});

async function request(path, options) {
  const response = await fetch(`${baseUrl}/api/v1${path}`, options);
  return { status: response.status, body: await response.json(), headers: response.headers };
}

test("catalog supports filtered and sorted product discovery", async () => {
  const result = await request("/products?q=mango&sort=price-asc");
  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.body.data.length, 1);
  assert.equal(result.body.data[0].name, "Alphonso Mangoes");
  assert.equal(result.body.meta.pagination.total, 1);
});

test("checkout prices on the server, snapshots items, and replays idempotently", async () => {
  const catalog = await request("/products?limit=1");
  const product = catalog.body.data[0];
  const cartId = "60a9cc1e-1e08-48b6-8c73-b5b6fe7e2ae0";
  const add = await request("/cart/items", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cartId, productId: product.id, quantity: 2 })
  });
  assert.equal(add.status, 201);
  assert.equal(add.body.data.subtotalInPaise, product.priceInPaise * 2);

  const orderInput = {
    cartId,
    name: "Avery Morgan",
    phone: "+91 98765 43210",
    address: "12 Green Lane, Apt 4",
    city: "Mumbai",
    postalCode: "400001"
  };
  const headers = { "content-type": "application/json", "Idempotency-Key": "checkout-test-0001" };
  const first = await request("/orders", { method: "POST", headers, body: JSON.stringify(orderInput) });
  assert.equal(first.status, 201);
  assert.equal(first.body.data.status, "CONFIRMED");
  assert.equal(first.body.data.paymentMethod, "CASH_ON_DELIVERY");
  assert.equal(first.body.data.items.length, 1);
  assert.equal(first.body.data.items[0].quantity, 2);

  const replay = await request("/orders", { method: "POST", headers, body: JSON.stringify(orderInput) });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.meta.replayed, true);
  assert.equal(replay.body.data.id, first.body.data.id);

  const cart = await request(`/cart?cartId=${cartId}`);
  assert.equal(cart.body.data.items.length, 0);
  const movements = server.database.prepare("SELECT quantity_delta FROM stock_movements").all();
  assert.deepEqual(movements.map(row => row.quantity_delta), [-2]);
});

test("checkout rejects reused keys with a different payload", async () => {
  const product = (await request("/products?limit=1")).body.data[0];
  const cartId = "a3d939f7-a268-4f78-9dbc-17e28fb598a6";
  await request("/cart/items", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cartId, productId: product.id, quantity: 1 })
  });
  const headers = { "content-type": "application/json", "Idempotency-Key": "checkout-test-0002" };
  const input = {
    cartId,
    name: "Avery Morgan",
    phone: "+91 98765 43210",
    address: "12 Green Lane, Apt 4",
    city: "Mumbai",
    postalCode: "400001"
  };
  const first = await request("/orders", { method: "POST", headers, body: JSON.stringify(input) });
  assert.equal(first.status, 201);

  const changed = await request("/orders", {
    method: "POST",
    headers,
    body: JSON.stringify({ ...input, name: "Different Customer" })
  });
  assert.equal(changed.status, 409);
  assert.equal(changed.body.error.code, "IDEMPOTENCY_KEY_REUSED");
});

test("inventory reservation is atomic and insufficient stock rolls back the order", async () => {
  const product = (await request("/products?limit=1")).body.data[0];
  server.database.prepare("UPDATE inventory SET available_quantity = 1 WHERE product_id = ?").run(product.id);
  const cartId = "b1a8b9a9-b183-47c6-b826-dcb1793430ab";
  const add = await request("/cart/items", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cartId, productId: product.id, quantity: 1 })
  });
  assert.equal(add.status, 201);

  server.database.prepare("UPDATE inventory SET available_quantity = 0 WHERE product_id = ?").run(product.id);
  const result = await request("/orders", {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": "checkout-test-0003" },
    body: JSON.stringify({
      cartId,
      name: "Avery Morgan",
      phone: "+91 98765 43210",
      address: "12 Green Lane, Apt 4",
      city: "Mumbai",
      postalCode: "400001"
    })
  });
  assert.equal(result.status, 409);
  assert.equal(result.body.error.code, "OUT_OF_STOCK");
  assert.equal(server.database.prepare("SELECT COUNT(*) AS count FROM orders").get().count, 0);
  assert.equal(server.database.prepare("SELECT COUNT(*) AS count FROM stock_movements").get().count, 0);
});

test("only one simultaneous checkout can reserve the final unit", async () => {
  const product = (await request("/products?limit=1")).body.data[0];
  server.database.prepare("UPDATE inventory SET available_quantity = 1 WHERE product_id = ?").run(product.id);
  const carts = [
    "330fba1d-8853-4c50-8f04-638ec45b64aa",
    "bc95bf3d-a114-46e2-957d-58ca88b052e8"
  ];
  for (const cartId of carts) {
    const added = await request("/cart/items", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cartId, productId: product.id, quantity: 1 })
    });
    assert.equal(added.status, 201);
  }

  const checkouts = await Promise.all(carts.map((cartId, index) => request("/orders", {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": `checkout-race-test-${index}` },
    body: JSON.stringify({
      cartId,
      name: `Customer ${index}`,
      phone: "+91 98765 43210",
      address: "12 Green Lane, Apt 4",
      city: "Mumbai",
      postalCode: "400001"
    })
  })));
  assert.deepEqual(checkouts.map(result => result.status).sort(), [201, 409]);
  assert.equal(server.database.prepare("SELECT COUNT(*) AS count FROM orders").get().count, 1);
  assert.equal(server.database.prepare("SELECT available_quantity AS count FROM inventory WHERE product_id = ?").get(product.id).count, 0);
});

test("separate customer sessions cannot access admin routes and can be revoked", async () => {
  const anonymousSession = await request("/customer/session");
  assert.equal(anonymousSession.status, 200);
  assert.equal(anonymousSession.body.data.authenticated, false);

  const registration = await request("/auth/customer/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      displayName: "Taylor Green",
      email: "Taylor@example.com",
      password: "marketflow-demo-password"
    })
  });
  assert.equal(registration.status, 201);
  assert.equal(registration.body.data.user.audience, "customer");

  const login = await request("/auth/customer/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "taylor@example.com", password: "marketflow-demo-password" })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Path=\/api\/v1\/customer/);
  const customerCookie = cookie.split(";")[0];
  const customerMe = await request("/customer/me", { headers: { cookie: customerCookie } });
  assert.equal(customerMe.status, 200);
  assert.equal(customerMe.body.data.audience, "customer");

  const adminMe = await request("/admin/me", { headers: { cookie: customerCookie } });
  assert.equal(adminMe.status, 401);
  const adminRoute = await request("/admin/users", { headers: { cookie: customerCookie } });
  assert.equal(adminRoute.status, 401);

  const logout = await request("/customer/logout", {
    method: "POST",
    headers: { cookie: customerCookie }
  });
  assert.equal(logout.status, 200);
  assert.equal(logout.body.data.signedOut, true);
  const afterLogout = await request("/customer/me", { headers: { cookie: customerCookie } });
  assert.equal(afterLogout.status, 401);
});

test("seller and delivery applications remain pending until approval", async () => {
  const seller = await request("/auth/seller/apply", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      displayName: "Morgan Maker",
      businessName: "Good Things Bakery",
      email: "seller@example.com",
      password: "seller-marketflow-password"
    })
  });
  assert.equal(seller.status, 202);
  assert.equal(seller.body.data.application.status, "PENDING");
  const sellerLogin = await request("/auth/seller/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "seller@example.com", password: "seller-marketflow-password" })
  });
  assert.equal(sellerLogin.status, 403);
  assert.equal(sellerLogin.body.error.code, "ACCOUNT_PENDING");

  const delivery = await request("/auth/delivery/apply", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      displayName: "Jordan Rider",
      email: "delivery@example.com",
      password: "delivery-marketflow-password",
      phone: "+91 98765 43210"
    })
  });
  assert.equal(delivery.status, 202);
  assert.equal(delivery.body.data.application.status, "PENDING");
});

test("repeated failed sign-ins lock the audience account temporarily", async () => {
  await request("/auth/customer/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      displayName: "Casey Market",
      email: "casey@example.com",
      password: "customer-marketflow-password"
    })
  });
  const options = password => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "casey@example.com", password })
  });
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const failed = await request("/auth/customer/login", options("incorrect-marketflow-password"));
    assert.equal(failed.status, 401);
  }
  const locked = await request("/auth/customer/login", options("incorrect-marketflow-password"));
  assert.equal(locked.status, 429);
  assert.equal(locked.body.error.code, "LOGIN_LOCKED");
  const correctPasswordStillLocked = await request("/auth/customer/login", options("customer-marketflow-password"));
  assert.equal(correctPasswordStillLocked.status, 429);
});

test("admin sign-in requires a valid TOTP and issues a separate short-lived cookie", async () => {
  const previousKey = process.env.ADMIN_MFA_ENCRYPTION_KEY;
  const encryptionKey = Buffer.alloc(32, 7).toString("base64");
  process.env.ADMIN_MFA_ENCRYPTION_KEY = encryptionKey;
  const email = "operator@example.com";
  const secret = createTotpSecret();
  const id = "1c42fbfb-c4e3-4be0-8913-a32ea2e89de4";
  server.database.prepare(`
    INSERT INTO users (id, email, display_name, password_hash, audience, status, mfa_secret)
    VALUES (?, ?, ?, ?, 'admin', 'ACTIVE', ?)
  `).run(id, email, "Market Operator", hashPassword("admin-marketflow-password"), encryptTotpSecret(secret));

  try {
    const withoutOtp = await request("/auth/admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "admin-marketflow-password" })
    });
    assert.equal(withoutOtp.status, 401);

    const login = await fetch(`${baseUrl}/api/v1/auth/admin/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password: "admin-marketflow-password",
        otp: createTotpCode(secret)
      })
    });
    const result = await login.json();
    assert.equal(login.status, 200);
    assert.equal(result.data.user.audience, "admin");
    const cookie = login.headers.get("set-cookie");
    assert.match(cookie, /mf_admin_session=/);
    assert.match(cookie, /Path=\/api\/v1\/admin/);
    assert.match(cookie, /Max-Age=1800/);
    const adminMe = await request("/admin/me", { headers: { cookie: cookie.split(";")[0] } });
    assert.equal(adminMe.status, 200);
  } finally {
    if (previousKey === undefined) delete process.env.ADMIN_MFA_ENCRYPTION_KEY;
    else process.env.ADMIN_MFA_ENCRYPTION_KEY = previousKey;
  }
});

test("all four entry URLs serve distinct authentication experiences", async () => {
  const pages = [
    ["/login", "Customer sign in"],
    ["/admin/login", "Admin secure sign in"],
    ["/seller/login", "Seller workspace"],
    ["/delivery/login", "Delivery partner sign in"]
  ];
  for (const [path, expectedTitle] of pages) {
    const response = await fetch(`${baseUrl}${path}`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), new RegExp(expectedTitle));
  }
});
