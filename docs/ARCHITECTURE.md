# MarketFlow architecture

MarketFlow starts as a small modular monolith: one Node.js process serves the storefront and a versioned JSON API. The API owns catalog reads, cart calculations, stock changes, and order creation. The browser is a client only; it never supplies authoritative prices or totals.

```text
Customer / Admin / Seller / Delivery browser experiences
           │ separate entry URLs + audience-scoped cookies
           ▼
Node.js API ───── SQLite (local learning database)
     │                  ├── audience-separated sessions
     │                  └── authentication audit and lockout records
     └── commerce transaction: order + item snapshots + stock ledger
```

## Boundaries in this milestone

- **Catalog:** product discovery, category filtering, search, sorting, and pagination.
- **Cart:** anonymous UUID-based carts with server-calculated integer-paise totals.
- **Inventory:** one available-stock count per product. Order creation conditionally decrements stock within a `BEGIN IMMEDIATE` transaction and records an append-only movement row.
- **Orders:** checkout validates customer/address input, snapshots names, SKUs, quantities, and unit prices, and requires an idempotency key.
- **Storefront:** static files are served by the API on the same origin, with a restrictive content security policy. Wishlist selections are browser-local demo state, not a customer account feature.
- **Identity:** customer, admin, seller, and delivery have separate sign-in URLs, server-side account audiences, distinct HttpOnly cookies and guarded API namespaces. Admin credentials are CLI-provisioned and require TOTP MFA.

SQLite is intentionally used for this dependency-free local foundation. It is not a substitute for the blueprint's production PostgreSQL, Redis, Prisma, NestJS, or worker deployment. The schema and domain seams are kept explicit so those can be introduced as later milestones rather than represented by nonfunctional stubs.

## Current trust and payment boundaries

This is a learning/demo application, not a production marketplace. Checkout currently creates a cash-on-delivery demo order. Email OTP, Google OAuth, password recovery, admin invitation links, seller/delivery application review tooling, and full role dashboards still need provider and application work. Passwords use scrypt; session tokens are random, stored hashed, and scoped to an account audience; admin TOTP secrets are AES-GCM encrypted with `ADMIN_MFA_ENCRYPTION_KEY`. Cart IDs are anonymous bearer identifiers and are not authenticated customer identity. Do not expose this instance to public traffic or use it to process real payments or personal data.

## Next architectural milestones

1. Replace SQLite with PostgreSQL migrations and repository interfaces; keep integer paise or use an exact decimal type.
2. Add email verification/recovery, invitation-based administrator onboarding, application review, explicit permissions, and authenticated customer order ownership.
3. Separate seller listings and owned inventory from shared product/catalog data.
4. Add payment intents and signed, deduplicated provider webhooks before accepting online payment.
5. Add warehouse reservations with expiry, fulfilment states, return/refund workflows, and delivery assignments.
6. Add an outbox and idempotent background workers; introduce Redis only for demonstrated cache/queue needs.
7. Add the role-specific admin, seller, warehouse, and delivery applications.
