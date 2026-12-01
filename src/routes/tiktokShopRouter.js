const express = require("express");
const router = express.Router();
const { auth, adminOnly } = require("../middlewares/auth");
const controller = require("../controllers/tiktokShopController");

const admin = [auth, adminOnly];

// Public OAuth callback and webhook endpoints; state/signature are validated in controller.
router.get("/callback", controller.callback);
router.post("/webhooks", controller.webhook);

router.get("/auth/url", ...admin, controller.getAuthUrl);
router.get("/shops", ...admin, controller.getShops);
router.delete("/shops/:shopId", ...admin, controller.disconnectShop);

router.get("/orders", ...admin, controller.getOrders);
router.post("/orders/sync", ...admin, controller.syncOrders);
router.get("/products", ...admin, controller.getProducts);
router.post("/products/sync", ...admin, controller.syncProducts);
router.get("/returns", ...admin, controller.getReturns);
router.post("/returns/sync", ...admin, controller.syncReturns);
router.get("/internal-products", ...admin, controller.getInternalProducts);
router.get("/sku-mappings", ...admin, controller.getMappings);
router.post("/sku-mappings", ...admin, controller.saveMapping);
router.post("/stock-sync/run", ...admin, controller.syncStock);
router.get("/analytics", ...admin, controller.getAnalytics);

module.exports = router;
