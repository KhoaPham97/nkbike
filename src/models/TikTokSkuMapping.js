const mongoose = require("mongoose");

const schema = new mongoose.Schema({
  shopId: { type: String, required: true, trim: true, index: true },
  productId: { type: String, required: true, trim: true },
  skuId: { type: String, required: true, trim: true },
  sellerSku: { type: String, default: "", trim: true },
  internalProductId: { type: mongoose.Schema.Types.ObjectId, ref: "products", required: true },
  variantCode: { type: String, required: true, trim: true },
  quantityMultiplier: { type: Number, default: 1, min: 1 },
  allowStockSync: { type: Boolean, default: false },
  warehouseId: { type: String, default: "" },
  isActive: { type: Boolean, default: true },
}, { timestamps: true, versionKey: false });

schema.index({ shopId: 1, skuId: 1 }, { unique: true });
module.exports = mongoose.models.TikTokSkuMapping || mongoose.model("TikTokSkuMapping", schema);
