# Native Cloudflare Workers Migration Audit

Audit source: `main` at commit `d6790ed94097c78677e726634a8cd67861c882e7`.
Scope: repository structure and runtime entry points. This is an inventory, not a claim that the backend has been migrated.

## Current runtime

- Express 4 application, started by `index.js`.
- Mongoose `^8.16.4`; MongoDB URI is read from `MONGODB_URI`.
- HTTP server plus Socket.IO.
- `node-cron`/long-running job modules are started from the server entry point.
- Existing root `worker.js` is a gateway/proxy and forwards to the Render origin. It is not the native backend.
- Existing native Worker scaffold returns health status and 501 for routes that have not been migrated.

## Repository inventory

| Area | Count | Notes |
|---|---:|---|
| API route modules | 31 | Mounted in `app.js`; route files need endpoint-level inventory |
| Controllers | 49 | Business logic, many depend on Mongoose and Express request/response |
| Models | 56 | Existing MongoDB collections/schemas must remain compatible |
| Services | 19 | Includes Shopee, TikTok, storage and inventory services |
| Background jobs | 8 | Must be redesigned for scheduled/queued execution |
| Middleware | 8 | Auth, admin auth, upload and request handling |
| Socket modules | 5 | Socket.IO needs a Workers WebSocket/Durable Objects design |
| Total tracked files | 198 | Recursive Git tree inventory at audit commit |

## Route mounts in app.js

- Root-mounted: auth, product, user, cart, Stripe checkout, PayPal checkout.
- `/api`: category.
- `/api/order` and `/api/orders`: order.
- `/api/admin/order-outcomes`: order outcome analytics.
- `/api/customers`: customers.
- `/api/inventory`, `/api/inventory-history`, `/api/inventory-batch`: inventory.
- `/api/analytics`, `/api/settings`, `/api/admin`, `/api/vehicles`.
- `/api/admin/cost-management`, `/api/admin/sku`.
- `/api/shopee`, `/api/shopee/management`, `/api/shopee/inventory`, `/api/shopee/reviews`.
- `/api/tiktok`, `/api/tax`, `/api/stock-alerts`, `/api/media`, `/api/packaging-videos`, `/api/zalo-mini-app`.
- `/api/chat` is additionally mounted in `index.js`.

## Compatibility findings and blockers

1. **MongoDB connection architecture:** Cloudflare's current MongoDB guidance supports the native Node.js MongoDB driver over TCP and recommends a Durable Object to persist the client between requests. Cloudflare documents Mongoose support on Workers for Mongoose 9+, while this repository currently uses Mongoose 8.16.4. The Durable Object must own database operations; MongoClient/Db/Collection instances cannot be passed back to the Worker. Therefore this is not a drop-in change to the current global Mongoose connection.
2. **Express/runtime:** the current app imports Node-oriented middleware and starts a Node HTTP server. The Worker needs a Fetch-handler architecture or a verified adapter, with route/controller boundaries refactored.
3. **Background jobs:** eight jobs currently start with the long-running server. Move work to Cron Triggers and/or Queues with idempotency, locks, retries and bounded execution. Do not run old and new schedulers simultaneously.
4. **Realtime:** Socket.IO server modules cannot be copied as-is. Design WebSocket endpoints and Durable Objects for connection/state coordination; update clients only after contract tests.
5. **Uploads/storage:** review Multer/Buffer/filesystem assumptions. Keep Cloudinary/R2 only where their API and free-tier limits meet the requirements.
6. **Third-party integrations:** Shopee, TikTok Shop, Zalo, Stripe/PayPal and MISA/tax flows require secrets, signature/raw-body verification, retry handling and webhook contract tests.
7. **Large requests/files:** current Express JSON/urlencoded limits reach 50 MB in some paths. Worker request/body and execution constraints require upload flows to use direct-to-storage uploads and small metadata requests.

## Recommended migration order

1. Build Worker runtime foundation, CORS, error handling, request validation, authentication and a MongoDB Durable Object proof-of-connection using a test collection.
2. Migrate read-only product/category/vehicle/settings APIs and compare response contracts.
3. Migrate customer/cart/order APIs; preserve order lifecycle and stock reservation invariants.
4. Migrate inventory batches, inventory history, reservation reconciliation and cost reporting.
5. Migrate Shopee/TikTok/Zalo integrations and webhooks, including raw-body/signature validation.
6. Migrate tax/MISA, media, packaging videos and payment callbacks.
7. Replace cron jobs with scheduled/queued jobs; implement idempotency and observability.
8. Replace Socket.IO behavior with WebSockets/Durable Objects and update clients.
9. Run regression, load, security and reconciliation tests; then switch frontend API origin.
10. Keep Render and the proxy available as rollback until the new Worker passes production verification.

## Safety rules

- Do not change the production API origin in nk-admin or Zalo Mini App during migration.
- Do not disable Render or delete the existing proxy until the native Worker passes all critical tests.
- Do not alter, migrate, or clear the MongoDB database as part of this code migration.
- Store credentials only as Cloudflare secrets; never commit connection strings or API keys.
- Migrate one bounded route group at a time and retain current JSON/status/auth behavior unless a versioned change is explicitly approved.

## Immediate next engineering task

Implement and test the MongoDB Durable Object boundary against a non-production/test collection. Validate Mongoose 9 compatibility and the exact Atlas network access configuration before porting business controllers. No production route should be switched until this proof passes.
