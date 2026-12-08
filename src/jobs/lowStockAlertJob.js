const cron = require("node-cron");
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

async function deliverToZaloGroup(message) {
  const accessToken = String(process.env.ZALO_OA_ACCESS_TOKEN || "").trim();
  const groupId = String(process.env.ZALO_GROUP_ID || "").trim();
  if (!accessToken || !groupId) {
    return { status: "pending_setup", error: "Thiếu ZALO_OA_ACCESS_TOKEN hoặc ZALO_GROUP_ID." };
  }
  try {
    const response = await axios.post(
      "https://openapi.zalo.me/v3.0/oa/group/message",
      { recipient: { group_id: groupId }, message: { text: message } },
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

async function checkLowStock() {
  await ensureDefaultStockAlertConfigs();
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

    if (isBelow) {
      let event = null;
      if (!config.belowThreshold) {
        const message = buildMessage({ product, variant, availableQty, threshold: config.threshold });
        event = await StockAlertEvent.create({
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
          deliveryError: "Đang chờ gửi",
        });
        triggered += 1;
      } else {
        // Retry any unsent alert after OA credentials are added or a temporary API error.
        event = await StockAlertEvent.findOne({
          productId: product._id,
          variantCode: config.variantCode,
          deliveryStatus: { $in: ["pending_setup", "failed"] },
        }).sort({ createdAt: -1 });
      }

      if (event) {
        const delivery = await deliverToZaloGroup(event.message);
        event.deliveryStatus = delivery.status;
        event.deliveryError = delivery.error;
        event.availableQty = availableQty;
        await event.save();
      }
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

module.exports = { startLowStockAlertJob, checkLowStock, deliverToZaloGroup, ensureDefaultStockAlertConfigs };
