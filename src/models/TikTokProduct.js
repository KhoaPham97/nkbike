const mongoose = require("mongoose");

const skuSchema = new mongoose.Schema({
  skuId: { type: String, default: "" },
  sellerSku: { type: String, default: "" },
  skuName: { type: String, default: "" },
  price: { type: Number, default: 0 },
  currency: { type: String, default: "VND" },
  inventory: { type: Number, default: 0 },
}, { _id: false });

const schema = new mongoose.Schema({
  shopId: { type: String, required: true, index: true },
  productId: { type: String, required: true },
  title: { type: String, default: "" },
  status: { type: String, default: "" },
  image: { type: String, default: "" },
  skus: { type: [skuSchema], default: [] },
  rawData: { type: mongoose.Schema.Types.Mixed, default: {} },
  lastSyncedAt: { type: Date, default: Date.now },
}, { timestamps: true, versionKey: false });

schema.index({ shopId: 1, productId: 1 }, { unique: true });
schema.index({ shopId: 1, "skus.sellerSku": 1 });
module.exports = mongoose.models.TikTokProduct || mongoose.model("TikTokProduct", schema);
