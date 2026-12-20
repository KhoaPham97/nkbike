# Nhật Khang Bike — Native Cloudflare Workers backend

## Safety status

This is an isolated migration target. It is **not production-ready** and must
not replace the current API gateway until the migration checklist is complete.
It deliberately does not proxy requests to Render. Unmigrated routes return
HTTP 501 so that missing business logic cannot be mistaken for a successful API.

The existing root `worker.js` and `wrangler.jsonc` remain untouched.

## Deploy preview

From the repository root:

```sh
npx wrangler deploy --config worker-native/wrangler.jsonc
```

This deploys a separate Worker named `nkbike-native-backend`; it does not
change the existing `nkbike` Worker or nk-admin API URL.

## Required migration work

- [ ] Inventory every Express router, middleware, model, controller and service.
- [ ] Select and verify a Cloudflare-compatible MongoDB Atlas connection strategy.
      Do not copy Atlas credentials into source control. Test driver compatibility,
      TLS, pooling, request concurrency, and connection lifecycle in Workers.
- [ ] Migrate authentication, JWT verification, password hashing and role checks.
- [ ] Migrate product, category, customer, cart, order and payment routes.
- [ ] Migrate inventory, reservations, batch costing, history and reconciliation.
- [ ] Migrate Shopee OAuth, order sync, stock sync, reviews and document jobs.
- [ ] Migrate TikTok Shop OAuth, webhooks and signature verification using raw bytes.
- [ ] Migrate Zalo Mini App webhook and identity linking.
- [ ] Migrate tax, MISA/e-invoice integrations, analytics and settings.
- [ ] Migrate Cloudinary/media and packaging video upload/download authorization.
- [ ] Replace Socket.IO with a compatible realtime design (for example Durable Objects).
- [ ] Move scheduled jobs to Cron Triggers/Queues with idempotency, locking and retry.
- [ ] Add contract tests comparing old and new API status, payload and side effects.
- [ ] Verify secrets/bindings in Cloudflare; no secrets in Git.
- [ ] Run read-only smoke tests, then controlled write tests against existing Atlas data.
- [ ] Switch nk-admin/storefront/Zalo API origins only after all critical routes pass.
- [ ] Keep a rollback path until orders, inventory and marketplace sync are verified.

## Existing backend inventory

The current Express app mounts auth, product, user, cart, Stripe, PayPal, order,
customer, inventory, analytics, settings, admin, inventory history, vehicle,
inventory batch, cost management, Shopee, Shopee management, Shopee inventory,
SKU, Shopee reviews, media, packaging videos, order outcomes, TikTok, tax,
stock alerts and Zalo Mini App routes. The separate server also mounts chat and
Socket.IO namespaces/handlers and starts scheduled jobs.

Do not run legacy scheduled jobs in parallel with their migrated equivalents:
that can duplicate stock changes, reviews, marketplace orders or notifications.
