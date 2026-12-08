const cron = require("node-cron");
const { Product } = require("../models/products");
const { StockAlertConfig, StockAlertEvent } = require("../models/stockAlert");

const number = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

const buildMessage = ({ product, variant, availableQty, threshold }) =>
  [
    "⚠️ NHẬT KHANG BIKE – CẢNH BÁO TỒN KHO",
    `Sản phẩm: ${product.title || "Chưa đặt tên"}`,
    `Mã: ${product.code || "—"}`,
    `Nhóm: ${({ 1: "Xe đạp", 2: "Xe điện", 3: "Xe ba gác" })[String(product.type)] || "Khác"}`,
    variant ? `Phân loại: ${variant.name || "—"}` : "",
    `Mã biến thể: ${variant?.variantCode || variant?.sku || "—"}`,
    `Tồn khả dụng: ${availableQty}`,
    `Ngưỡng cảnh báo: ${threshold}`,
    "Vui lòng kiểm tra và lên kế hoạch nhập hàng.",
  ].filter(Boolean).join("\n");

async function checkLowStock() {
  const configs = await StockAlertConfig.find({ enabled: true }).lean();
  if (!configs.length) return { checked: 0, triggered: 0 };

  const products = await Product.find({ _id: { $in: configs.map((c) => c.productId) } })
    .select("title code type qty reservedQty variants")
    .lean();
  const productMap = new Map(products.map((p) => [String(p._id), p]));
  let triggered = 0;

  for (const config of configs) {
    const product = productMap.get(String(config.productId));
    if (!product) continue;
    const variant = config.variantCode === "PRODUCT"
      ? null
      : (product.variants || []).find((v) => String(v.variantCode || v.sku || v._id || v.name) === config.variantCode);
    if (config.variantCode !== "PRODUCT" && !variant) continue;

    const physicalQty = variant ? number(variant.qty) : number(product.qty);
    const reservedQty = variant ? number(variant.reservedQty) : number(product.reservedQty);
    const availableQty = Math.max(0, physicalQty - reservedQty);
    const isBelow = availableQty <= number(config.threshold);

    if (isBelow && !config.belowThreshold) {
      const message = buildMessage({ product, variant, availableQty, threshold: config.threshold });
      // Zalo delivery intentionally remains pending until a supported sender and
      // authorized destination are configured. Never fake a successful send.
      await StockAlertEvent.create({
        productId: product._id,
        productTitle: product.title || "",
        productCode: product.code || "",
        productType: product.type || "",
        variantCode: config.variantCode,
        variantName: variant?.name || "",
        availableQty,
        threshold: config.threshold,
        message,
        deliveryStatus: "pending_setup",
        deliveryError: "Chưa có Zalo OA/kênh gửi tin nhóm được xác thực.",
      });
      triggered += 1;
    }

    await StockAlertConfig.updateOne(
      { _id: config._id },
      { $set: { belowThreshold: isBelow, lastCheckedQty: availableQty, ...(isBelow && !config.belowThreshold ? { lastTriggeredAt: new Date() } : {}) } },
    );
  }

  return { checked: configs.length, triggered };
}

function startLowStockAlertJob() {
  const task = cron.schedule("*/5 * * * *", async () => {
    try {
      const result = await checkLowStock();
      if (result.triggered) console.log("[Low Stock Alert] Có cảnh báo mới:", result);
    } catch (error) {
      console.error("[Low Stock Alert] Lỗi kiểm tra:", error);
    }
  }, { timezone: "Asia/Ho_Chi_Minh" });
  checkLowStock().catch((error) => console.error("[Low Stock Alert] Initial check:", error));
  return task;
}

module.exports = { startLowStockAlertJob, checkLowStock };
