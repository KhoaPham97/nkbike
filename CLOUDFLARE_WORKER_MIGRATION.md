# Nhật Khang Bike — Cloudflare Worker migration

## Current migration scope

The Worker is now a standalone API entry point. It no longer proxies requests to Render.

Implemented in this migration stage:
- `/__worker_health`: Worker runtime health.
- `/api/health`: checks connectivity to MongoDB Atlas database `nhatkhang`.
- `POST /api/signin`: admin sign-in using the existing `users` collection, bcryptjs password verification, HS256 JWT, and persisted token list.
- `GET /api/settings`: reads or initializes the existing `settings` collection using the current Nhật Khang Bike defaults.
- `PUT /api/settings`: updates settings; requires an authenticated admin token.
- `POST /api/settings/reset`: restores defaults; requires an authenticated admin token.

Not yet migrated:
- Product/catalog, cart, customer, order, inventory, Shopee, TikTok, Zalo, tax, media, packaging video, analytics, Stripe/PayPal, sockets, and scheduled jobs.

## Required Cloudflare Worker secrets

Set these in the Cloudflare Worker settings (or with Wrangler secrets):
- `MONGODB_URI`: the existing MongoDB Atlas connection string. The Worker explicitly selects database `nhatkhang`.
- `JWT_SECRET`: the same signing secret currently used by the existing backend. Do not generate a different value, or existing tokens will not verify consistently.

Never commit either secret to Git.

## Deploy

From the backend repository:

```bash
npm install
npx wrangler secret put MONGODB_URI
npx wrangler secret put JWT_SECRET
npx wrangler deploy
```

Use the existing Atlas cluster and ensure its Network Access rules permit Cloudflare Workers outbound connections. Do not create or migrate to a new database.

## Smoke tests

```bash
curl https://nkbike.phamdangkhoa0403.workers.dev/__worker_health
curl https://nkbike.phamdangkhoa0403.workers.dev/api/health
curl https://nkbike.phamdangkhoa0403.workers.dev/api/settings
```

The health endpoint should report MongoDB connected before testing sign-in and settings updates.
