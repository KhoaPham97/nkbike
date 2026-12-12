const mongoose = require("mongoose");

const itemSchema = new mongoose.Schema({
  productId: { type: String, default: "" },
  skuId: { type: String, default: "" },
  sellerSku: { type: String, default: "" },
  productName: { type: String, default: "" },
  skuName: { type: String, default: "" },
  quantity: { type: Number, default: 0 },
  unitPrice: { type: Number, default: 0 },
  productIdInternal: { type: mongoose.Schema.Types.ObjectId, ref: "products", default: null },
  variantCode: { type: String, default: "" },
  mappingStatus: { type: String, enum: ["unmapped", "mapped", "ambiguous"], default: "unmapped" },
}, { _id: false });

const schema = new mongoose.Schema({
  shopId: { type: String, required: true, index: true },
  orderId: { type: String, required: true },
  status: { type: String, default: "", index: true },
  trackingNumber: { type: String, default: "", trim: true, index: true },
  buyerUserId: { type: String, default: "" },
  buyerMessage: { type: String, default: "" },
  recipientName: { type: String, default: "" },
  recipientPhone: { type: String, default: "" },
  recipientAddress: { type: String, default: "" },
  totalAmount: { type: Number, default: 0 },
  currency: { type: String, default: "VND" },
  createTime: Date,
  updateTime: Date,
  items: { type: [itemSchema], default: [] },
  rawData: { type: mongoose.Schema.Types.Mixed, default: {} },
  lastSyncedAt: { type: Date, default: Date.now },
}, { timestamps: true, versionKey: false });

schema.index({ shopId: 1, orderId: 1 }, { unique: true });
schema.index({ shopId: 1, status: 1, createTime: -1 });
module.exports = mongoose.models.TikTokOrder || mongoose.model("TikTokOrder", schema);
