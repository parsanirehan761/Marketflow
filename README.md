# MarketFlow

**Good things, grown close.** MarketFlow is a commerce-platform learning project: a responsive neighborhood grocery storefront backed by a versioned API and transactional inventory/order foundation.

## Run locally

Requirements: Node.js **22.5+**. The local demo uses Node's built-in SQLite module and has no npm dependencies.

```sh
cp .env.example .env
npm start
```

Open [http://localhost:4000](http://localhost:4000). The SQLite database is created at `data/marketflow.sqlite` on first run and seeded with sample products. Set `PORT` or `DATABASE_PATH` to override the defaults. To reset demo data, stop the server and remove only `data/marketflow.sqlite`.

## What's working

- Responsive storefront with search, category filters, sorting, catalog cards, locally saved wishlist, cart drawer, quantity controls, and checkout.
- JSON API at `/api/v1` with request IDs, validation, pagination, and a consistent response envelope.
- Server-authoritative prices and delivery calculation (free over ₹499).
- SQLite persistence with foreign keys, product/SKU uniqueness, order-item price snapshots, and a stock-movement ledger.
- Atomic order/stock updates, conditional availability checks, and checkout idempotency.
- Separate customer, admin, seller, and delivery sign-in URLs with audience-scoped HttpOnly sessions; mandatory TOTP MFA for provisioned admins.
- Customer self-registration; seller and delivery applications stay pending until approved. Admins have no public registration route.
- Cash-on-delivery demo checkout and order confirmation.
- Focused API integration tests using Node's built-in test runner.

## Separate authentication entry points

- Customer: [http://localhost:4000/login](http://localhost:4000/login)
- Admin: [http://localhost:4000/admin/login](http://localhost:4000/admin/login)
- Seller: [http://localhost:4000/seller/login](http://localhost:4000/seller/login)
- Delivery: [http://localhost:4000/delivery/login](http://localhost:4000/delivery/login)

Before provisioning an administrator, generate a private MFA-encryption key and put it in the ignored `.env` file:

```sh
openssl rand -base64 32
# Set the output as ADMIN_MFA_ENCRYPTION_KEY in .env.
node --env-file=.env apps/api/src/provision-admin.mjs admin@example.com "MarketFlow Operator"
```

The provisioning command prompts for the password without echoing it and displays a TOTP setup secret once. Add it to an authenticator before using `/admin/login`. Never commit `.env` or share the setup secret. Admin sessions expire after 30 minutes; customer sessions after 7 days; seller and delivery sessions after 8 hours.

## Engineering commands

```sh
npm run dev       # restart API when source changes
npm test          # auth, catalog, checkout, idempotency, and stock tests
npm run check     # JavaScript syntax checks
```

## Project map

```text
apps/
  api/src/             HTTP API, identity, checkout rules, and SQLite schema/seed
  storefront/public/   storefront plus four sign-in experiences
docs/
  API.md                endpoint and response contract
  AUTHENTICATION.md     audience and session security model
  ARCHITECTURE.md       boundaries, trust model, and next milestones
test/
  commerce.test.mjs     API integration tests
```

## Deliberate scope

This is a working foundation, not the complete enterprise acceptance criteria from the project brief. Authentication is an initial implementation: email OTP, Google sign-in, password recovery, admin invitation links, application review UI, and the full role dashboards are not yet integrated. PostgreSQL/Prisma, online payments and webhooks, returns/refunds, background jobs, live tracking, production deployment, and observability remain future milestones. The current demo checkout is not suitable for real customer data, public deployment, or real payments. See [the authentication notes](docs/AUTHENTICATION.md) and [architecture notes](docs/ARCHITECTURE.md) before extending it.

## Safety notes

- Never trust browser totals; checkout recomputes price and stock on the server.
- Never store card data or payment secrets in this project.
- Cart IDs identify anonymous demo carts; they are not authentication.
- Do not expose demo endpoints to the public internet.
