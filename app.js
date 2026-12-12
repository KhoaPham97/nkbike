const express = require("express");
const bodyParser = require("body-parser");
const cors = require("cors");
const morgan = require("morgan");

const dotenv = require("dotenv");
dotenv.config();

const app = express();

// Centralized CORS policy for storefront/admin frontends and local development.
const allowedOrigins = new Set([
  "https://nk-admin.phamdangkhoa0403.workers.dev",
  "https://nk-admin.onrender.com",
  "https://nkbike.phamdangkhoa0403.workers.dev",
  "https://zalo-app.onrender.com",
  "http://localhost:3000",
  "http://localhost:2999",
  "http://localhost:5173",
]);

const corsOptions = {
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) return callback(null, true);
    return callback(new Error(`CORS blocked origin: ${origin}`));
  },
  credentials: true,
  methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "Accept", "Origin", "X-Requested-With", "X-ZEvent-Signature"],
  optionsSuccessStatus: 204,
  maxAge: 86400,
};

app.use(cors(corsOptions));

if (process.env.NODE_ENV === "development") app.use(morgan("dev"));

app.use(express.urlencoded({ limit: "50mb", extended: true }));
// Preserve the exact TikTok webhook bytes for HMAC verification before JSON parsing.
app.use(express.json({
  limit: "50mb",
  verify(req, _res, buffer) {
    if (req.originalUrl.startsWith("/api/tiktok/webhooks")) {
      req.rawBody = Buffer.from(buffer);
    }
  },
}));

app.get("/api/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
    service: "nkbike-api",
    timestamp: new Date().toISOString(),
  });
});

const authRoute = require("./src/routes/authRoute");
const productRoute = require("./src/routes/productRoute");
const userRoute = require("./src/routes/userRoute");
const orderRoute = require("./src/routes/orderRoute");
const stripeCheckoutRoute = require("./src/routes/stripeCheckoutRoute");
const paypalCheckoutRoute = require("./src/routes/paypalCheckoutRoute");
const cartRoute = require("./src/routes/cartRoute");
const categoryRoute = require("./src/routes/categoryRoute");
const customerRouter = require("./src/routes/customerRoute");
const inventoryRouter = require("./src/routes/inventoryRouter");
const analyticsRoutes = require("./src/routes/analyticsRoutes");
const settingsRoutes = require("./src/routes/settings");
const adminRoutes = require("./src/routes/admin");
const InventoryHistory = require("./src/routes/inventoryHistoryRouter");
const vehicleRoutes = require("./src/routes/vehicleRoutes");
const inventoryBatchRoutes = require("./src/routes/inventoryBatch");
const costRoutes = require("./src/routes/costRoutes");
const shopeeRouter = require("./src/routes/shopeeRouter");
const shopeeManagementRouter = require("./src/routes/shopeeManagementRouter");
const shopeeInventoryRouter = require("./src/routes/shopeeInventoryRouter");
const skuRoutes = require("./src/routes/skuRoutes");
const shopeeReviewRoutes = require("./src/routes/shopeeReviewRoutes");
const mediaRoutes = require("./src/routes/mediaRoute");
const packagingVideoRoutes = require("./src/routes/packagingVideoRoute");
const orderOutcomeAnalyticsRoute = require("./src/routes/orderOutcomeAnalyticsRoute");
const tiktokShopRouter = require("./src/routes/tiktokShopRouter");
const taxRoutes = require("./src/routes/taxRoutes");
const stockAlertRoutes = require("./src/routes/stockAlertRoutes");
const zaloMiniAppWebhookRoute = require("./src/routes/zaloMiniAppWebhookRoute");

require("./src/db/mongoose");

app.use(authRoute);
app.use("/api", categoryRoute);
app.use(productRoute);
app.use(userRoute);
app.use(cartRoute);
app.use(stripeCheckoutRoute);
app.use(paypalCheckoutRoute);
app.use("/api/order", orderRoute);
app.use("/api/admin/order-outcomes", orderOutcomeAnalyticsRoute);
app.use("/api/orders", orderRoute);
app.use("/api/customers", customerRouter);
app.use("/api/inventory", inventoryRouter);
app.use("/api/analytics", analyticsRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/inventory-history", InventoryHistory);
app.use("/api/vehicles", vehicleRoutes);
app.use("/api/inventory-batch", inventoryBatchRoutes);
app.use("/api/admin/cost-management", costRoutes);
app.use("/api/shopee", shopeeRouter);
app.use("/api/shopee/management", shopeeManagementRouter);
app.use("/api/shopee/inventory", shopeeInventoryRouter);
app.use("/api/admin/sku", skuRoutes);
app.use("/api/shopee/reviews", shopeeReviewRoutes);
app.use("/api/tiktok", tiktokShopRouter);
app.use("/api/tax", taxRoutes);
app.use("/api/stock-alerts", stockAlertRoutes);
app.use("/api/media", mediaRoutes);
app.use("/api/packaging-videos", packagingVideoRoutes);
app.use("/api/zalo-mini-app", zaloMiniAppWebhookRoute);

module.exports = app;
