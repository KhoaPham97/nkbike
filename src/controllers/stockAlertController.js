const { Product } = require("../models/products");
const { StockAlertConfig, StockAlertEvent } = require("../models/stockAlert");

const toNumber = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

module.exports = {
  async getOverview(req, res) {
    try {
      const [configs, events, productCount, pendingCount] = await Promise.all([
        StockAlertConfig.find().sort({ updatedAt: -1 }).lean(),
        StockAlertEvent.find().sort({ createdAt: -1 }).limit(100).lean(),
        Product.countDocuments(),
        StockAlertEvent.countDocuments({ deliveryStatus: "pending_setup" }),
      ]);
      res.json({ success: true, data: { configs, events, productCount, pendingCount, zalo: { configured: Boolean(process.env.ZALO_OA_ACCESS_TOKEN && process.env.ZALO_GROUP_ID), channel: "user", status: process.env.ZALO_OA_ACCESS_TOKEN && process.env.ZALO_GROUP_ID ? "configured" : "not_configured", reason: process.env.ZALO_OA_ACCESS_TOKEN && process.env.ZALO_GROUP_ID ? "" : "Cần Zalo OA, nhóm chat GMF và quyền gửi tin nhóm." } } });
    } catch (error) {
      console.error("[Stock Alerts] getOverview:", error);
      res.status(500).json({ success: false, message: "Không thể tải cấu hình cảnh báo tồn kho." });
    }
  },

  async saveConfig(req, res) {
    try {
      const { productId, variantCode = "PRODUCT", threshold, enabled = true } = req.body || {};
      const parsedThreshold = Number(threshold);
      if (!productId || !Number.isInteger(parsedThreshold) || parsedThreshold < 0) {
        return res.status(400).json({ success: false, message: "Thiếu productId hoặc ngưỡng phải là số nguyên không âm." });
      }
      const product = await Product.findById(productId).select("_id").lean();
      if (!product) return res.status(404).json({ success: false, message: "Không tìm thấy sản phẩm." });
      const config = await StockAlertConfig.findOneAndUpdate(
        { productId, variantCode: String(variantCode || "PRODUCT") },
        { $set: { threshold: parsedThreshold, enabled: Boolean(enabled) } },
        { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
      );
      res.json({ success: true, data: config });
    } catch (error) {
      console.error("[Stock Alerts] saveConfig:", error);
      res.status(500).json({ success: false, message: "Không thể lưu ngưỡng cảnh báo." });
    }
  },

  async deleteConfig(req, res) {
    try {
      await StockAlertConfig.deleteOne({ _id: req.params.id });
      res.json({ success: true });
    } catch (error) {
      console.error("[Stock Alerts] deleteConfig:", error);
      res.status(500).json({ success: false, message: "Không thể xóa cấu hình cảnh báo." });
    }
  },

  async testPreview(req, res) {
    try {
      const products = await Product.find({}).select("title code type qty reservedQty variants").lean();
      const configs = await StockAlertConfig.find({ enabled: true }).lean();
      const configMap = new Map(configs.map((c) => [`${c.productId}::${c.variantCode}`, c]));
      const rows = [];
      for (const product of products) {
        const variants = Array.isArray(product.variants) && product.variants.length ? product.variants : [null];
        for (const variant of variants) {
          const key = variant ? String(variant.variantCode || variant.sku || variant._id || variant.name) : "PRODUCT";
          const config = configMap.get(`${product._id}::${key}`);
          if (!config) continue;
          const qty = variant ? toNumber(variant.qty) : toNumber(product.qty);
          const reserved = variant ? toNumber(variant.reservedQty) : toNumber(product.reservedQty);
          const availableQty = Math.max(0, qty - reserved);
          rows.push({ productId: product._id, title: product.title, code: product.code, type: product.type, variantCode: key, variantName: variant?.name || "", availableQty, threshold: config.threshold, status: availableQty <= config.threshold ? "low" : "normal" });
        }
      }
      res.json({ success: true, data: rows });
    } catch (error) {
      console.error("[Stock Alerts] testPreview:", error);
      res.status(500).json({ success: false, message: "Không thể kiểm tra trước cảnh báo." });
    }
  },
  async testZalo(req, res) {
    try {
      const { deliverToZaloGroup } = require("../jobs/lowStockAlertJob");
      const result = await deliverToZaloGroup("✅ NHẬT KHANG BIKE – Tin nhắn kiểm tra kết nối Zalo. Hệ thống cảnh báo tồn kho đã sẵn sàng.");
      if (result.status !== "sent") {
        return res.status(400).json({ success: false, message: result.error || "Gửi tin thử thất bại.", data: result });
      }
      return res.json({ success: true, message: "Đã gửi tin nhắn thử tới tài khoản Zalo.", data: result });
    } catch (error) {
      console.error("[Stock Alerts] testZalo:", error);
      return res.status(500).json({ success: false, message: "Không thể gửi tin thử tới Zalo." });
    }
  },

};
