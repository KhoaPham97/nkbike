const cron = require("node-cron");
const { isBackgroundJobsEnabled } = require("../utils/backgroundJobs");
const axios = require("axios");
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

async function deliverToZaloUser(message) {
  const accessToken = String(process.env.ZALO_OA_ACCESS_TOKEN || "").trim();
  const userId = String(process.env.ZALO_USER_ID || "").trim();
  if (!accessToken || !userId) {
    return { status: "pending_setup", error: "Thiếu ZALO_OA_ACCESS_TOKEN hoặc ZALO_USER_ID." };
  }
  if (message.length > 2000) message = message.slice(0, 1950) + "\n... Danh sách còn lại vui lòng xem trong nk-admin.";
  try {
    const response = await axios.post(
      "https://openapi.zalo.me/v3.0/oa/message/cs",
      { recipient: { user_id: userId }, message: { text: message } },
      { headers: { access_token: accessToken, "Content-Type": "application/json" }, timeout: 15000 },
    );
    if (Number(response?.data?.error) !== 0) {
      return { status: "failed", error: response?.data?.message || `Zalo API error ${response?.data?.error}` };
    }
    return { status: "sent", error: "" };
  } catch (error) {
    return { status: "failed", error: error?.response?.data?.message || error.message || "Không gửi được tin Zalo." };
  }
}


async function ensureDefaultStockAlertConfigs() {
  const products = await Product.find({})
    .select("_id variants")
    .lean();
  const operations = [];

  for (const product of products) {
    const variants = Array.isArray(product.variants) && product.variants.length
      ? product.variants
      : [null];

    for (const variant of variants) {
      const variantCode = variant
        ? String(variant.variantCode || variant.sku || variant._id || variant.name || "PRODUCT")
        : "PRODUCT";
      operations.push({
        updateOne: {
          filter: { productId: product._id, variantCode },
          update: { $setOnInsert: { threshold: 50, enabled: true, belowThreshold: false } },
          upsert: true,
        },
      });
    }
  }

  if (operations.length) {
    await StockAlertConfig.bulkWrite(operations, { ordered: false });
  }
  return operations.length;
}

async function sendDailyLowStockReport() {
  await ensureDefaultStockAlertConfigs();
  const configs = await StockAlertConfig.find({ enabled: true }).lean();
  if (!configs.length) return { checked: 0, low: 0, status: "no_configs" };

  const products = await Product.find({ _id: { $in: configs.map((c) => c.productId) } })
    .select("title code type qty reservedQty variants")
    .lean();
  const productMap = new Map(products.map((p) => [String(p._id), p]));
  const lowItems = [];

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
    const threshold = number(config.threshold);
    const isBelow = availableQty <= threshold;

    if (isBelow) lowItems.push({ product, variant, availableQty, threshold });

    await StockAlertConfig.updateOne(
      { _id: config._id },
      { $set: { belowThreshold: isBelow, lastCheckedQty: availableQty, ...(isBelow ? { lastTriggeredAt: new Date() } : {}) } },
    );
  }

  lowItems.sort((a, b) => a.availableQty - b.availableQty || String(a.product.title).localeCompare(String(b.product.title), "vi"));
  const dateLabel = new Date().toLocaleDateString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
  const lines = [
    "📋 NHẬT KHANG BIKE – BÁO CÁO TỒN KHO BUỔI SÁNG",
    `Ngày: ${dateLabel}`,
    `Số sản phẩm/biến thể cần chú ý: ${lowItems.length}`,
    "",
  ];
  if (!lowItems.length) {
    lines.push("✅ Tồn kho ổn định. Không có sản phẩm nào chạm ngưỡng cảnh báo.");
  } else {
    lowItems.forEach((item, index) => {
      const { product, variant, availableQty, threshold } = item;
      const typeName = ({ 1: "Xe đạp", 2: "Xe điện", 3: "Xe ba gác" })[String(product.type)] || "Khác";
      lines.push(
        `${index + 1}. ${product.title || "Chưa đặt tên"}`,
        `   ${typeName} | Mã: ${product.code || "—"}${variant ? ` | ${variant.name || variant.variantCode || "Biến thể"}` : ""}`,
        `   Còn: ${availableQty} (ngưỡng: ${threshold})`,
      );
    });
  }

  const delivery = await deliverToZaloUser(lines.join("\n"));
  console.log("[Daily Low Stock Report]", { checked: configs.length, low: lowItems.length, delivery });
  return { checked: configs.length, low: lowItems.length, ...delivery };
}

async function checkLowStock() {
  return sendDailyLowStockReport();
}

function startLowStockAlertJob() {
  if (!isBackgroundJobsEnabled()) {
    console.log("[Daily Low Stock Report] Background jobs disabled; skipped.");
    return null;
  }
  const task = cron.schedule("0 8 * * *", async () => {
    try {
      await sendDailyLowStockReport();
    } catch (error) {
      console.error("[Daily Low Stock Report] Lỗi gửi báo cáo:", error);
    }
  }, { timezone: "Asia/Ho_Chi_Minh" });
  return task;
}

module.exports = { startLowStockAlertJob, checkLowStock, deliverToZaloUser, ensureDefaultStockAlertConfigs, sendDailyLowStockReport };
