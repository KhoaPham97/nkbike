const express = require("express");
const router = express.Router();

const { auth, adminOnly } = require("../middlewares/auth");

const shopeeController = require("../controllers/shopeeController");
const shopeeOrderController = require("../controllers/shopeeOrderController");
const shopeeRawDataBackfillController = require("../controllers/shopeeRawDataBackfillController");
const shopeePrintController = require("../controllers/shopeePrintController");
const shopeeOfficialPrintController = require("../controllers/shopeeOfficialPrintController");
const shopeeStockController = require("../controllers/shopeeStockController");
const shopeeAutoStockController = require("../controllers/shopeeAutoStockController");
const shopeeRevenueController = require("../controllers/shopeeRevenueController");
const shopeeProductAnalyticsController = require("../controllers/shopeeProductAnalyticsController");
const shopeeProductManagementController = require("../controllers/shopeeProductManagementController");
const shopeeStockSyncController = require("../controllers/shopeeStockSyncController");
const shopeeReturnController = require("../controllers/shopeeReturnController");
const shopeeChatController = require("../controllers/shopeeChatController");
const shopeeChatReviewTaskController = require("../controllers/shopeeChatReviewTaskController");
const adminAuth = [auth, adminOnly];
const ShopeeOrderNotification = require("../models/ShopeeOrderNotification");
const shopeeDocumentController = require("../controllers/shopeeDocumentController");
const ShopeeOrderSyncRun = require("../models/ShopeeOrderSyncRun");
const { runShopeeOrderSync } = require("../jobs/shopeeOrderSyncJob");
const { isBackgroundJobsEnabled } = require("../utils/backgroundJobs");

// =====================================================
// AUTHENTICATION & SHOP MANAGEMENT
// =====================================================

router.post("/auth", ...adminAuth, shopeeController.connectShopee);

router.get("/callback", shopeeController.shopeeCallback);

router.get("/shops", ...adminAuth, shopeeController.getShopeeShops);

router.post(
  "/refresh-token",
  ...adminAuth,
  shopeeController.refreshShopeeToken,
);

router.delete(
  "/shops/:shopId",
  ...adminAuth,
  shopeeController.disconnectShopeeShop,
);


/* SHOPEE CHAT - requires Chat API permission on the Open Platform app */
router.get("/chat/conversations", ...adminAuth, shopeeChatController.getConversations);
router.get("/chat/conversations/:conversationId/messages", ...adminAuth, shopeeChatController.getMessages);
router.post("/chat/conversations/:conversationId/messages", ...adminAuth, shopeeChatController.sendMessage);
router.post("/chat/conversations/:conversationId/read", ...adminAuth, shopeeChatController.markRead);
router.get("/chat/review-tasks", ...adminAuth, shopeeChatReviewTaskController.getReviewTasks);
router.patch("/chat/review-tasks/:taskId", ...adminAuth, shopeeChatReviewTaskController.updateReviewTask);

// =====================================================
// ORDER SYNC
// =====================================================

router.get("/orders", ...adminAuth, shopeeOrderController.getOrdersAsync);

// Đồng bộ RawData lịch sử theo từng trang; không chạy logic tồn kho.
router.get("/rawdata-backfill/status", ...adminAuth, shopeeRawDataBackfillController.getRawDataBackfillStatus);
router.post("/rawdata-backfill/start", ...adminAuth, shopeeRawDataBackfillController.startRawDataBackfill);
router.post("/rawdata-backfill/run", ...adminAuth, shopeeRawDataBackfillController.runRawDataBackfillPage);

// Lấy dữ liệu logistics chính thức từ Shopee để tự thiết kế vận đơn PDF.
router.post(
  "/orders/:orderSn/waybill-data",
  ...adminAuth,
  shopeePrintController.getSelfDesignWaybillDataAsync,
);

// Lấy loại vận đơn Shopee hỗ trợ cho các kiện đã chọn.
router.post("/waybills/parameters", ...adminAuth, shopeeOfficialPrintController.getParameters);

// Yêu cầu Shopee tạo file vận đơn gốc (tối đa 50 kiện).
router.post("/waybills/create", ...adminAuth, shopeeOfficialPrintController.createDocuments);

// Kiểm tra trạng thái tạo file vận đơn.
router.post("/waybills/result", ...adminAuth, shopeeOfficialPrintController.getResult);

// Tải PDF vận đơn gốc do Shopee trả về.
router.post("/waybills/download", ...adminAuth, shopeeOfficialPrintController.downloadDocuments);

router.get(
  "/orders/:orderSn",
  ...adminAuth,
  shopeeOrderController.getOrderDetailAsync,
);

router.get(
  "/sync/status",
  ...adminAuth,
  shopeeOrderController.getSyncStatusAsync,
);

// =====================================================
// SHOPEE ORDER SYNC MONITOR
// =====================================================

router.get("/sync-runs/status", ...adminAuth, async (req, res) => {
  try {
    const [running, latest] = await Promise.all([
      ShopeeOrderSyncRun.findOne({ status: "running" }).select("-shopResults").sort({ startedAt: -1 }).lean(),
      ShopeeOrderSyncRun.findOne({ status: { $ne: "running" } }).select("-orders -shopResults").sort({ startedAt: -1 }).lean(),
    ]);
    return res.json({
      success: true,
      intervalMinutes: 5,
      timezone: "Asia/Ho_Chi_Minh",
      backgroundJobsEnabled: isBackgroundJobsEnabled(),
      running,
      latest,
    });
  } catch (error) {
    console.error("[Shopee Sync Monitor] Status failed:", error);
    return res.status(500).json({ success: false, message: "Không tải được trạng thái đồng bộ." });
  }
});

router.get("/sync-runs/history", ...adminAuth, async (req, res) => {
  try {
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
    const runs = await ShopeeOrderSyncRun.find({})
      .select("-orders")
      .sort({ startedAt: -1 })
      .limit(limit)
      .lean();
    return res.json({ success: true, runs });
  } catch (error) {
    console.error("[Shopee Sync Monitor] History failed:", error);
    return res.status(500).json({ success: false, message: "Không tải được lịch sử đồng bộ." });
  }
});

router.get("/sync-runs/:id", ...adminAuth, async (req, res) => {
  try {
    const run = await ShopeeOrderSyncRun.findById(req.params.id).lean();
    if (!run) return res.status(404).json({ success: false, message: "Không tìm thấy lần đồng bộ." });
    return res.json({ success: true, run });
  } catch (error) {
    console.error("[Shopee Sync Monitor] Detail failed:", error);
    return res.status(500).json({ success: false, message: "Không tải được chi tiết đồng bộ." });
  }
});

router.post("/sync-runs/run", ...adminAuth, async (req, res) => {
  try {
    const result = await runShopeeOrderSync({ trigger: "manual" });
    return res.status(result.success ? 200 : result.skipped ? 409 : 500).json(result);
  } catch (error) {
    console.error("[Shopee Sync Monitor] Manual run failed:", error);
    return res.status(500).json({ success: false, message: error.message || "Không thể chạy đồng bộ." });
  }
});

// =====================================================
// SKU MAPPING
// =====================================================

router.get(
  "/management/sku-mappings",
  ...adminAuth,
  shopeeController.getSkuMappingsAsync,
);

router.post(
  "/management/sku-mappings",
  ...adminAuth,
  shopeeController.createSkuMappingAsync,
);

router.put(
  "/management/sku-mappings/:id",
  ...adminAuth,
  shopeeController.updateSkuMappingAsync,
);

router.delete(
  "/management/sku-mappings/:id",
  ...adminAuth,
  shopeeController.deleteSkuMappingAsync,
);

router.post(
  "/management/sku-mappings/auto-match",
  ...adminAuth,
  shopeeController.autoMatchSkuMappingsAsync,
);

// =====================================================
// STOCK MANAGEMENT
// =====================================================

// Tổng quan tồn kho Shopee
router.get(
  "/stock/summary",
  ...adminAuth,
  shopeeStockController.getStockSummaryAsync,
);

// Danh sách giao dịch tồn kho
router.get(
  "/stock/transactions",
  ...adminAuth,
  shopeeStockController.getStockTransactionsAsync,
);

// Danh sách đơn cần xử lý kho
router.get(
  "/stock/pending-orders",
  ...adminAuth,
  shopeeStockController.getPendingStockOrdersAsync,
);

// Chi tiết trạng thái kho của đơn
router.get(
  "/stock/orders/:orderSn",
  ...adminAuth,
  shopeeStockController.getOrderStockDetailAsync,
);

// Giữ tồn kho cho đơn
router.post(
  "/stock/orders/:orderSn/reserve",
  ...adminAuth,
  shopeeStockController.reserveOrderStockAsync,
);

// Xác nhận trừ kho FIFO
router.post(
  "/stock/orders/:orderSn/deduct",
  ...adminAuth,
  shopeeStockController.deductOrderStockAsync,
);

// Giải phóng tồn kho khi đơn bị hủy
router.post(
  "/stock/orders/:orderSn/release",
  ...adminAuth,
  shopeeStockController.releaseOrderStockAsync,
);

// =====================================================
// ORDER STOCK OPERATIONS
// =====================================================

// Xem trước phân bổ FIFO
router.post(
  "/orders/:orderSn/stock/preview",
  ...adminAuth,
  shopeeStockController.previewStockDeductionAsync,
);

// Xuất kho theo đơn
router.post(
  "/orders/:orderSn/stock/deduct",
  ...adminAuth,
  shopeeStockController.deductStockAsync,
);

// Lịch sử giao dịch kho theo đơn
router.get(
  "/orders/:orderSn/stock/history",
  ...adminAuth,
  shopeeStockController.getStockHistoryAsync,
);

// Tiếp nhận hàng hoàn
router.post(
  "/orders/:orderSn/returns/receive",
  ...adminAuth,
  shopeeStockController.receiveReturnAsync,
);

// =====================================================
// AUTO STOCK MANAGEMENT
// =====================================================

router.get(
  "/auto-stock/orders",
  ...adminAuth,
  shopeeAutoStockController.getAutoStockOrdersAsync,
);

router.get(
  "/auto-stock/history",
  ...adminAuth,
  shopeeAutoStockController.getAutoStockHistoryAsync,
);

router.get(
  "/auto-stock/settings",
  ...adminAuth,
  shopeeAutoStockController.getAutoStockSettingsAsync,
);

router.put(
  "/auto-stock/settings",
  ...adminAuth,
  shopeeAutoStockController.updateAutoStockSettingsAsync,
);

router.post(
  "/auto-stock/run",
  ...adminAuth,
  shopeeAutoStockController.runAutoStockNowAsync,
);

router.post(
  "/auto-stock/process-selected",
  ...adminAuth,
  shopeeAutoStockController.processSelectedOrdersAsync,
);
// =====================================================
// PRODUCT SALES ANALYTICS
// =====================================================
router.get("/analytics/products", ...adminAuth, shopeeProductAnalyticsController.getProductSalesAnalytics);

// =====================================================
// REVENUE / FINANCE
// =====================================================

router.get(
  "/revenue/overview",
  ...adminAuth,
  shopeeRevenueController.getRevenueOverviewAsync,
);

router.get(
  "/revenue/report",
  ...adminAuth,
  shopeeRevenueController.getRevenueReportAsync,
);

router.get(
  "/revenue/orders",
  ...adminAuth,
  shopeeRevenueController.getRevenueOrdersAsync,
);

// =====================================================
// SHOPEE LIVE PRODUCT MANAGEMENT
// =====================================================

// Danh sách sản phẩm trực tiếp từ Shopee
router.get(
  "/management/products",
  ...adminAuth,
  shopeeProductManagementController.getProducts,
);

// Chi tiết sản phẩm và phân loại
router.get(
  "/management/products/:itemId",
  ...adminAuth,
  shopeeProductManagementController.getProductDetail,
);

// Cập nhật tên, mô tả, cân nặng, kích thước
router.put(
  "/management/products/:itemId",
  ...adminAuth,
  shopeeProductManagementController.updateProductInfo,
);

// Cập nhật giá từng phân loại
router.put(
  "/management/products/:itemId/prices",
  ...adminAuth,
  shopeeProductManagementController.updateProductPrices,
);

// Cập nhật tồn kho từng phân loại
router.put(
  "/management/products/:itemId/stock",
  ...adminAuth,
  shopeeProductManagementController.updateProductStock,
);
// =====================================================
// SHOPEE AUTO STOCK SYNC
// =====================================================

// Trạng thái đồng bộ
router.get(
  "/stock-sync/status",
  ...adminAuth,
  shopeeStockSyncController.getStatusAsync,
);

// Cấu hình đồng bộ
router.get(
  "/stock-sync/settings",
  ...adminAuth,
  shopeeStockSyncController.getSettingsAsync,
);

// Cập nhật cấu hình bật/tắt
router.put(
  "/stock-sync/settings",
  ...adminAuth,
  shopeeStockSyncController.updateSettingsAsync,
);

// Chạy đồng bộ thủ công
router.post(
  "/stock-sync/run",
  ...adminAuth,
  shopeeStockSyncController.runNowAsync,
);

// Đồng bộ tồn kho các sản phẩm Shopee được chọn
router.post(
  "/stock-sync/run-selected",
  ...adminAuth,
  shopeeStockSyncController.runSelectedAsync,
);

// Lịch sử đồng bộ
router.get(
  "/stock-sync/history",
  ...adminAuth,
  shopeeStockSyncController.getHistoryAsync,
);

// =====================================================
// SHOPEE RETURNS / REFUNDS
// =====================================================

// Đồng bộ hàng hoàn từ Shopee
router.post(
  "/returns/sync",
  ...adminAuth,
  shopeeReturnController.syncReturnsAsync,
);

// Danh sách hàng hoàn
router.get("/returns", ...adminAuth, shopeeReturnController.getReturnsAsync);

// Đối soát toàn bộ lịch sử phiếu hoàn (chỉ đọc, không cộng kho).
router.get(
  "/returns/audit-history",
  ...adminAuth,
  shopeeReturnController.auditReturnHistoryAsync,
);

// Chi tiết một yêu cầu hoàn
router.get(
  "/returns/:returnSn",
  ...adminAuth,
  shopeeReturnController.getReturnDetailAsync,
);

// Xác nhận hàng đã về kho
router.post(
  "/returns/:returnSn/receive",
  ...adminAuth,
  shopeeReturnController.receiveReturnAsync,
);

// Kiểm tra hàng hoàn
router.post(
  "/returns/:returnSn/inspect",
  ...adminAuth,
  shopeeReturnController.inspectReturnAsync,
);

// Chọn lưu kho hoặc không lưu kho
router.post(
  "/returns/:returnSn/resolve",
  ...adminAuth,
  shopeeReturnController.resolveReturnStockAsync,
);

// Phục hồi tồn kho cho các phiếu đã đánh dấu lưu kho nhưng thiếu giao dịch kho.
router.post(
  "/returns/resync-marked",
  ...adminAuth,
  shopeeReturnController.resyncMarkedReturnsAsync,
);
// =====================================================
// SHOPEE FINANCE DOCUMENTS
// =====================================================
router.get("/documents/revenue-chart", ...adminAuth, shopeeDocumentController.getRevenueChart);
router.get("/documents", ...adminAuth, shopeeDocumentController.listDocuments);
router.get("/documents/:id/view", ...adminAuth, shopeeDocumentController.viewDocument);
router.post("/documents/sync", ...adminAuth, shopeeDocumentController.syncMonth);
router.post("/documents/:id/poll", ...adminAuth, shopeeDocumentController.pollOne);
router.get("/documents/:id/download", ...adminAuth, shopeeDocumentController.downloadDocument);

// =====================================================
// PERSISTENT SHOPEE ORDER NOTIFICATIONS
// =====================================================

router.get("/notifications", ...adminAuth, async (req, res) => {
  try {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const notifications = await ShopeeOrderNotification.find({}).sort({ notifiedAt: -1 }).limit(limit).lean();
    const unreadCount = await ShopeeOrderNotification.countDocuments({ read: false });
    return res.json({ success: true, notifications, unreadCount });
  } catch (error) {
    console.error("[Shopee Notifications] Load failed:", error);
    return res.status(500).json({ success: false, message: "Không tải được thông báo Shopee." });
  }
});

router.patch("/notifications/:id/read", ...adminAuth, async (req, res) => {
  try {
    const notification = await ShopeeOrderNotification.findByIdAndUpdate(req.params.id, { $set: { read: true } }, { new: true }).lean();
    if (!notification) return res.status(404).json({ success: false, message: "Không tìm thấy thông báo." });
    return res.json({ success: true, notification });
  } catch (error) {
    console.error("[Shopee Notifications] Mark read failed:", error);
    return res.status(500).json({ success: false, message: "Không thể cập nhật thông báo." });
  }
});

router.patch("/notifications/read-all", ...adminAuth, async (req, res) => {
  try {
    await ShopeeOrderNotification.updateMany({ read: false }, { $set: { read: true } });
    return res.json({ success: true });
  } catch (error) {
    console.error("[Shopee Notifications] Mark all read failed:", error);
    return res.status(500).json({ success: false, message: "Không thể cập nhật thông báo." });
  }
});

module.exports = router;
