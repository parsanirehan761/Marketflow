# API contract

Base URL: `http://localhost:4000/api/v1`

Successful responses use `{ "success": true, "data": ..., "meta": { "requestId": "..." } }`. Errors use `{ "success": false, "error": { "code": "...", "message": "..." }, "meta": { "requestId": "..." } }`.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/health` | Health check |
| GET | `/categories` | List catalog categories |
| GET | `/products?q=&category=&sort=&page=&limit=` | Search, filter, sort, paginate products |
| GET | `/cart?cartId=` | Read a cart and server-calculated totals |
| POST | `/cart/items` | Add `{ cartId, productId, quantity }` |
| PATCH | `/cart/items/:productId` | Set `{ cartId, quantity }` |
| DELETE | `/cart/items/:productId?cartId=` | Remove an item |
| POST | `/orders` | Create a demo COD order; requires `Idempotency-Key` |
| GET | `/orders/:id` | Read an order by its UUID |
| POST | `/auth/customer/register` | Register a customer |
| POST | `/auth/{customer,admin,seller,delivery}/login` | Sign in to the selected audience; admin requires TOTP |
| POST | `/auth/seller/apply` | Submit a pending seller application |
| POST | `/auth/delivery/apply` | Submit a pending delivery application |
| GET | `/{customer,admin,seller,delivery}/session` | Check whether the matching browser session is active |
| GET | `/{customer,admin,seller,delivery}/me` | Read the matching server-side session |
| POST | `/{customer,admin,seller,delivery}/logout` | Revoke the matching session |

Money values in API responses are integer paise (`priceInPaise`, `totalInPaise`, etc.). Checkout accepts `cartId`, `name`, `phone`, `address`, `city`, and `postalCode`; it does not accept a client-computed amount. Product quantities are limited to 1–10 per cart line.

Order creation responds with `201` for a new order or `200` when an identical request is replayed with the same idempotency key. Reusing the key for a different normalized checkout payload responds with `409 IDEMPOTENCY_KEY_REUSED`. Insufficient stock responds with `409 OUT_OF_STOCK` and rolls back the order and movement writes.

Authentication sessions use separate HttpOnly cookies and server-owned audience checks; sending a customer session to an admin route does not authorize the request. Admins are provisioned using the local operator CLI, and seller/delivery accounts remain pending until approved. See [AUTHENTICATION.md](AUTHENTICATION.md) for session policies and provider limitations.
