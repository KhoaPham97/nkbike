# Cloudflare standalone migration — implementation inventory

This file is the source-of-truth checklist for replacing the Express/Render API with Cloudflare Workers while retaining the existing MongoDB Atlas database `nhatkhang`.

## Status rules
- `DONE` means implemented in Worker, build-tested, and contract-tested against the existing frontend.
- `IN PROGRESS` means code exists but parity or production validation is incomplete.
- `NOT STARTED` means Express is still the only implementation.
- A route returning HTTP 200 is not sufficient evidence of parity.

## Current Worker status\n\nThe Wrangler service name is `nkbike-api-staging` so a new deployment will not target the owner-suspended `nkbike` service. This is a staging target only; do not switch production traffic until route parity and tests are complete.

| Capability | Status | Notes |
|---|---|---|
| Worker runtime health | IN PROGRESS | `/__worker_health`; runtime only, not database health |
| MongoDB health | IN PROGRESS | Direct MongoDB driver connection; validate Atlas connectivity in deployed Worker |
| Admin sign-in | IN PROGRESS | `POST /api/signin`; compare token shape, role rules, expiry and token persistence with existing auth controller |
| Settings GET/PUT/reset | IN PROGRESS | Existing settings contract/defaults must be checked field-for-field; preserve timestamps and schema behavior |
| Category APIs | IN PROGRESS | `GET /api/categorys`, `GET /api/categorys/:id`, `POST /api/categorys`, `PATCH /api/categorys/:id`, `DELETE /api/categorys/:id` ported to Worker; mutations require admin authorization; contract tests and deployed validation pending |

## HTTP route migration inventory

Routes mounted by `app.js` and the additional chat route mounted by `index.js`:

| Express route mount | Required API parity | Status |
|---|---|---|
| `/api/signin`, `/api/signup`, `/api/signout` | Login, registration and token revocation are implemented in Worker; still require contract tests against production data and frontend | IN PROGRESS |
| `/api` category routes | Category list/create/update/delete and public category behavior | IN PROGRESS | Native MongoDB collection `categories`; read endpoints public, mutations admin-only in Worker |
| `/api/products`, `/api/product` | Public catalog, search, category, reviews, admin CRUD, top selling, rating updates | NOT STARTED |
| user routes | User profile, account management, permissions | NOT STARTED |
| cart routes | Cart read/write and customer authorization | NOT STARTED |
| Stripe checkout | Checkout/session/webhook/payment status | NOT STARTED |
| PayPal checkout | Checkout/capture/webhook/payment status | NOT STARTED |
| `/api/order`, `/api/orders` | Create/list/detail/status, debt, price/variant sync, stock sync/rollback, best sellers | NOT STARTED |
| `/api/admin/order-outcomes` | Order outcome analytics | NOT STARTED |
| `/api/customers` | Customer CRUD, lookup and customer purchase data | NOT STARTED |
| `/api/inventory` | Receipts, import drafts, reservations, reconciliation, zero-cost sync | NOT STARTED |
| `/api/inventory-history` | Inventory history and audit trail | NOT STARTED |
| `/api/inventory-batch` | Batch import, allocations, deductions, rebuild/backfill, reconciliation, cost and identity edits | NOT STARTED |
| `/api/analytics` | Visit tracking and dashboard analytics | NOT STARTED |
| `/api/settings` | Read/update/reset settings | IN PROGRESS |
| `/api/admin` | Admin password change and administrative operations | NOT STARTED |
| `/api/vehicles` | Vehicle catalog and related operations | NOT STARTED |
| `/api/admin/cost-management` | Cost history and cost management | NOT STARTED |
| `/api/shopee` | OAuth, shops, tokens, orders, raw-data backfill, waybills, sync monitor, SKU mapping, stock, returns, revenue, chat, reviews, documents | NOT STARTED |
| `/api/shopee/management` | Shopee product/management operations | NOT STARTED |
| `/api/shopee/inventory` | Shopee inventory and stock operations | NOT STARTED |
| `/api/admin/sku` | SKU management | NOT STARTED |
| `/api/shopee/reviews` | Review operations and automation | NOT STARTED |
| `/api/tiktok` | OAuth, webhook signature verification, shops, products, orders, returns, SKU mapping, stock sync, analytics | NOT STARTED |
| `/api/tax` | Tax overview, source sync, tax entries, separate individual/company profiles | NOT STARTED |
| `/api/stock-alerts` | Low-stock alerts and settings | NOT STARTED |
| `/api/media` | List/upload/update/delete media and Cloudinary URL migration | NOT STARTED |
| `/api/packaging-videos` | Order lookup, signed upload, completion, protected playback | NOT STARTED |
| `/api/zalo-mini-app` | Customer identity linking, signed webhook, consent revocation/data-erasure workflow | NOT STARTED |
| `/api/chat` | Chat APIs and customer/admin authorization | NOT STARTED |

## Background jobs and realtime features

The current Express entry point starts these jobs and Socket.IO handlers. They must be moved to Cloudflare-compatible scheduled/queue/DO designs; they cannot be assumed to run inside a request handler.

| Component | Required behavior | Status |
|---|---|---|
| Shopee auto stock job | Periodic stock synchronization, single-run lock, logs | NOT STARTED |
| Shopee order sync job | Scheduled order sync, run history, notifications | NOT STARTED |
| Shopee auto review job | Automated review response task processing | NOT STARTED |
| Shopee review sync job | Review synchronization and progress | NOT STARTED |
| Shopee stock sync job | Scheduled stock updates and transaction log | NOT STARTED |
| Shopee document job | Document/waybill task processing | NOT STARTED |
| Low-stock alert job | Threshold checks and Zalo/notification delivery | NOT STARTED |
| Inventory reservation reconciliation | Reconcile reserved counters against source orders | NOT STARTED |
| Chat Socket.IO | Realtime chat | NOT STARTED |
| Stock notification Socket.IO | Realtime stock events | NOT STARTED |
| Order notification Socket.IO | Realtime order events | NOT STARTED |
| Shopee order Socket.IO | Realtime Shopee order events | NOT STARTED |
| Shopee review Socket.IO | Realtime review events | NOT STARTED |

## Non-negotiable compatibility requirements

1. Keep the existing Atlas cluster and database name `nhatkhang`; do not create a replacement database.
2. Preserve existing collection names, ObjectIds, indexes, field names, legacy data, and token compatibility.
3. Port controller behavior and middleware authorization, not just route names.
4. Preserve request/response JSON contracts expected by `nk-admin`, storefront, and Zalo Mini App.
5. Keep Shopee/TikTok/Zalo webhook raw-body/signature verification intact.
6. Preserve inventory invariants: reserve on order creation, release on cancellation/completion as appropriate, deduct physical stock exactly once, and make retries idempotent.
7. Keep marketplace credentials and signing secrets in Worker secrets, never source control.
8. Use Cloudflare Cron Triggers/Queues/Durable Objects where suitable. MongoDB connectivity should be implemented and load-tested using the Cloudflare-supported MongoDB pattern; a Durable Object can retain the MongoClient between requests.
9. Do not remove Render or switch production traffic until Worker parity tests pass and rollback is prepared.
10. Add route-level tests for success, validation, authentication, authorization, duplicate webhook delivery, retries, and failure cases.

## Recommended implementation sequence

1. Authentication, users, settings, categories, products, vehicles, customers, cart.
2. Orders and inventory reservations, receipts, batches, history, cost management, SKU and stock alerts.
3. Shopee core OAuth/orders/products/stock/returns/revenue, then chat/reviews/waybills/documents.
4. TikTok OAuth/webhooks/orders/products/returns/stock.
5. Zalo Mini App identity/webhooks, tax, media, packaging videos, payments, analytics.
6. Scheduled jobs, notifications/realtime, observability, security review and end-to-end regression.
7. Deploy to a staging Worker, run full contract tests, then switch the Admin API base URL and production traffic.

## Release gate

Do not mark the migration complete until every route group and background component above is DONE, the Worker build and automated tests pass, deployed MongoDB connectivity is verified, and the full admin/storefront/marketplace workflows pass without Render API dependency.
