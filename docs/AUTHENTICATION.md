# Authentication foundation

## Separate entry points

| Audience | Local URL | Provisioning |
| --- | --- | --- |
| Customer | `/login` | Public email/password registration |
| Admin | `/admin/login` | Trusted operator runs the CLI provisioner; no public registration |
| Seller | `/seller/login` | Apply from the seller portal; account remains pending |
| Delivery | `/delivery/login` | Apply from the delivery portal; account remains pending |

The local development server uses separate paths. Production can map the same experiences to `marketflow.com`, `admin.marketflow.com`, `seller.marketflow.com`, and `delivery.marketflow.com` behind HTTPS and a deliberate CORS/session deployment policy.

## Server-side isolation

- Accounts have a server-owned `audience` and status in SQLite. The browser cannot select or change its audience.
- The API issues a different random, `HttpOnly`, `SameSite=Lax` cookie for each audience, scoped to `/api/v1/{audience}`. Cookies are `Secure` when `NODE_ENV=production`.
- Only a hash of each random session token is stored. Customer sessions live 7 days; admin sessions 30 minutes; seller and delivery sessions 8 hours.
- `/api/v1/{audience}/me` and role-prefixed API namespaces verify the matching audience and active status on the server. A customer cookie cannot satisfy the admin guard.
- Passwords use Node's scrypt with per-password random salts. Five failed passwords/MFA codes for an account trigger a 15-minute login lockout. Login and provisioning events are recorded without storing passwords or submitted OTPs.
- Admin MFA uses six-digit TOTP with a one-step clock window. The TOTP secret is encrypted at rest using AES-256-GCM and the private 32-byte base64 key in `ADMIN_MFA_ENCRYPTION_KEY`.
- Admins are not self-registered. A trusted operator provisions them through `apps/api/src/provision-admin.mjs`; the script requires a TTY, hides password input, and prints the TOTP enrollment secret only once.
- Seller and delivery applications are persisted with `PENDING` status; successful credentials do not grant access until an operator approves the account.

## API

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | `/api/v1/auth/customer/register` | Register a customer |
| POST | `/api/v1/auth/customer/login` | Start a customer session |
| POST | `/api/v1/auth/admin/login` | Admin email/password/TOTP login |
| POST | `/api/v1/auth/seller/apply` | Submit a seller application |
| POST | `/api/v1/auth/seller/login` | Sign in only after seller approval |
| POST | `/api/v1/auth/delivery/apply` | Submit a delivery application |
| POST | `/api/v1/auth/delivery/login` | Sign in only after delivery approval |
| GET | `/api/v1/{audience}/me` | Read the matching session |
| POST | `/api/v1/{audience}/logout` | Revoke the matching session |

The admin route namespace is guarded even when a future route is not yet implemented. Admin account creation is intentionally not exposed over the public API.

## Deliberately not wired yet

Email/phone OTP delivery, email verification, Google OAuth, password reset, admin invitation links, admin-controlled seller/delivery review, MFA recovery codes, account recovery, and external identity providers need provider credentials and additional recovery/security design. The UI and API do not pretend these are active. Customer email addresses are not verified in this milestone; do not use production accounts or real personal data.
