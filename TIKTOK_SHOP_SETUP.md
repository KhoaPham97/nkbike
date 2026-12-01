# TikTok Shop Open API – NHẬT KHANG BIKE

This integration is isolated from Shopee and uses the official TikTok Shop Partner API.

## Backend environment

Configure these secrets on the Render backend (never in the frontend or GitHub secrets committed to source):

- `TIKTOK_APP_KEY`: App key from TikTok Shop Partner Center.
- `TIKTOK_APP_SECRET`: App secret from TikTok Shop Partner Center.
- `TIKTOK_SERVICE_ID`: Seller authorization service ID.
- `TIKTOK_REDIRECT_URI`: `https://nkbike.onrender.com/api/tiktok/callback` (must exactly match Partner Center).
- `TIKTOK_ADMIN_REDIRECT_URL`: Admin URL after OAuth, e.g. `https://nk-admin.onrender.com/admin/tiktok`.

Webhook URL to configure in Partner Center:
`https://nkbike.onrender.com/api/tiktok/webhooks`

The callback and webhook must use the public HTTPS backend domain. If the backend's public URL changes, update Partner Center and the environment variables together.

## Required Partner Center permissions

Enable/request only the capabilities needed by the modules:

- `seller.authorization.info` – retrieve authorized shops and shop cipher.
- `seller.order.info` – read order lists and details.
- `seller.product.basic` – read product and SKU data.
- `seller.product.write` – update SKU inventory.
- `seller.return_refund.basic` – read return/refund cases.
- `seller.finance.info` – required for a future settlement/fee reconciliation report.

The seller must authorize the application after the required scopes are approved. The code checks API response errors; an authorization without the required scopes will be rejected by TikTok.

## Implemented API paths

- `GET /api/tiktok/auth/url` – generate a single-use OAuth state and seller authorization URL.
- `GET /api/tiktok/callback` – validate state, exchange code, save tokens, fetch authorized shops.
- `GET /api/tiktok/shops`, `DELETE /api/tiktok/shops/:shopId`.
- `POST /api/tiktok/orders/sync`, `GET /api/tiktok/orders`.
- `POST /api/tiktok/products/sync`, `GET /api/tiktok/products`.
- `POST /api/tiktok/returns/sync`, `GET /api/tiktok/returns`.
- `GET/POST /api/tiktok/sku-mappings`.
- `POST /api/tiktok/stock-sync/run` – updates TikTok inventory only for explicitly mapped SKUs with stock sync enabled and a warehouse ID configured.
- `GET /api/tiktok/analytics` – reports based on locally synced orders.

## Important behavior and release checklist

- Tokens are stored server-side in MongoDB and excluded from normal model projections.
- OAuth state expires after 15 minutes and is single-use.
- API requests are signed server-side; the app secret is never exposed to the browser.
- Webhook requests are verified against the raw request body before accepting them.
- Stock sync uses internal available quantity (`qty - reservedQty`) and the configured quantity multiplier. It does not push unmapped SKUs.
- The current dashboard revenue chart is calculated from synced orders with status `COMPLETED`; it is not a TikTok settlement statement or net payout report. A finance/settlement report requires the `seller.finance.info` permission and its market-enabled finance endpoints.
- Order synchronization currently fetches the API page returned by TikTok and exposes `nextPageToken`; repeat the sync request with that token for additional pages. Without an explicit date range, the first request checks the last 7 days of updates.
- Do not enable automated stock deductions/holds from incoming orders until the store's order-state and return-stock workflow has been validated against a TikTok test shop. The current stock module only publishes mapped available stock to TikTok.
- Before production: configure Partner Center callback/webhook URLs, approve scopes, set Render environment variables, add the backend outbound IP to the app IP allowlist if enabled, authorize a development/test shop, then verify OAuth, order/product/return pagination and inventory updates.

Official references:
- https://partner.tiktokshop.com/docv2/page/common-parameters
- https://partner.tiktokshop.com/docv2/page/api-versioning
- https://partner.tiktokshop.com/docv2/page/6507ead7b99d5302be949ba9
- https://partner.tiktokshop.com/docv2/page/6503081a56e2bb0289dd6d7d
- https://partner.tiktokshop.com/docv2/page/get-order-list-202309
- https://partner.tiktokshop.com/docv2/page/update-inventory
- https://partner.tiktokshop.com/docv2/page/search-returns-202602
